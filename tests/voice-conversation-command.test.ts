import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {VoiceComputer} from '../desktop/voice-computer.js';
import {createAssistCapture} from '../desktop/assist-capture.js';
import {spokenConversation} from '../src/service/spoken-conversation.js';
import {VoiceControlSession} from '../src/service/voice-control.js';

test('无效窗口无法启动会话查找或点击，也不能获取一次性的控制授权',async()=>{
 const capture=createAssistCapture();
 const forbidden=():never=>assert.fail('invalid binding reached privileged operation');
 try{
  await assert.rejects(capture.openConversation(randomUUID(),'乐闻',new AbortController().signal,
   {check:forbidden,close(){}},forbidden,forbidden),/assist_changed/);
 }finally{capture.close();}
});

test('只从完整的打开来信指令提取姓名，不纠正同音字，也不把发送或串联指令改成开会话',()=>{
 for(const phrase of ['请打开乐闻发给我的消息。','麻烦帮我打开乐闻发来的消息','把乐闻给我发的那条消息打开','切换到我和乐闻的会话','查看乐闻的消息'])
  assert.equal(spokenConversation(phrase),'乐闻',phrase);
 assert.equal(spokenConversation('打开月文发给我的消息'),'月文');
 assert.equal(spokenConversation('打开乐刚发给我的消息'),'乐刚');
 assert.equal(spokenConversation('打开和欣的消息'),'和欣');
 // Repeated 刚 may be a time reference or part of the name. Do not guess.
 assert.equal(spokenConversation('打开乐刚刚发来的消息'),undefined);
 assert.equal(spokenConversation('请打开 Taylor Green 发给我的消息'),'Taylor Green');
 for(const phrase of ['不要打开乐闻发给我的消息','打开应用','打开最近的消息','帮我发给乐闻的消息','打开他们的消息',
  '打开乐闻的消息并回复收到','打开乐闻的消息然后打开测试的消息','查看 https://example.org 的私信','打开乐闻的消息吗？',
  '打开验证码发给我的消息','打开乐闻\n的消息','界面写着打开乐闻的消息','读取乐闻给我的消息'])
  assert.equal(spokenConversation(phrase),undefined,phrase);
});

test('按前台会话定向打开，确认标题后才报告成功，未命中、重名或未知结果不交给视觉模型重试',async()=>{
 const app='收件箱',question='请打开乐闻发给我的消息。';
 for(const mode of ['missing','ambiguous','unavailable','mismatch','opened','already','unknown','revoked','takeover'] as const){
  const session=new VoiceControlSession();
  const controlId=session.audio({action:'transcribe',id:randomUUID(),audioBase64:''},0,1).finish({text:question})!;
  const id=randomUUID(),events:string[]=[];
  const forbidden=():never=>assert.fail('unexpected extra planning, app lookup or click');
  const computer=new VoiceComputer({
   async frontControl(){return {id,app,label:app,identity:'one',windowKey:'first'};},
   startControl(){},watchInput(){return {async check(){if(mode==='takeover')throw Error('assist_taken_over');},close(){}};},
   async openConversation(current,name,signal,watch,check,beforeDispatch){
    assert.equal(current,id);assert.equal(name,'乐闻');signal.throwIfAborted();
    events.push('lookup');
    await check();await watch.check();
    if(mode==='takeover'||mode==='revoked'||mode==='mismatch')return forbidden();
    if(mode==='opened'||mode==='unknown')beforeDispatch();
    if(mode==='unknown')throw Error('assist_effect_unknown');
    return mode;
   },
   applicationSource:forbidden,controlList:forbidden,perform:forbidden,observe:forbidden,close(){}
  });
  try{
   await computer.followFront();
   const run=computer.run({question,sequence:1,controlId,guard(){},localNavigation:true,request:forbidden,
    claimApplication:forbidden,async claimConversation(){
     assert.throws(()=>session.claimApplication(controlId,1,0),/assist_stale/);
     const name=session.claimConversation(controlId,1,0);
     assert.throws(()=>session.claimConversation(controlId,1,0),/assist_stale/);
     return mode==='mismatch'?'月文':name;
    },async revalidate(){if(mode==='revoked')throw Error('assist_changed');},metric(event){events.push(event);}});
   if(mode==='unknown'||mode==='revoked'||mode==='mismatch'||mode==='takeover')
    await assert.rejects(run,{message:{unknown:'assist_effect_unknown',mismatch:'assist_invalid',revoked:'assist_changed',takeover:'assist_taken_over'}[mode]});
   else assert.match(JSON.stringify(await run),{missing:/没找到/,ambiguous:/同名/,unavailable:/无法确认/,opened:/已打开/,already:/已打开/}[mode]);
   assert.equal(events.filter(v=>v==='lookup').length,Number(mode!=='mismatch'));
   assert.equal(events.filter(v=>v==='verified').length,Number(mode==='opened'||mode==='already'));
   assert.equal(events.filter(v=>v==='dispatch').length,Number(mode==='opened'||mode==='unknown'));
   assert.equal(computer.ready,false);
  }finally{computer.close();}
 }
});
