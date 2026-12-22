import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {VoiceComputer} from '../desktop/voice-computer.js';
import {createAssistCapture} from '../desktop/assist-capture.js';
import {VoiceControlSession} from '../src/service/voice-control.js';

const forbidden=():never=>assert.fail('unexpected planner, generic action or dispatch');

test('未绑定的会话不能读写编辑器',async()=>{
 const capture=createAssistCapture();
 try{
  await assert.rejects(capture.writeConversation(randomUUID(),'乐闻','早上好',new AbortController().signal,
   {check:forbidden,close(){}},forbidden,forbidden),/assist_changed/);
 }finally{capture.close();}
});

test('口述写入只领取一次，先核对目标，写入后只指向发送，接管、草稿、目标变化或结果未知均不重放',async()=>{
 for(const mode of ['current','list','unknown','existing','changed','takeover','ambiguous','disabled','empty','otherApp'] as const){
  const text='明天见。[测试]';
  const question=(mode==='otherApp'?'在星海':'')+'给乐闻发一条消息'+(mode==='empty'?'':'，说'+text);
  const session=new VoiceControlSession();
  const controlId=session.audio({action:'transcribe',id:randomUUID(),audioBase64:''},0,1).finish({text:question})!;
  const id=randomUUID(),events:string[]=[];
  const send={x:0.8,y:0.9,w:0.1,h:0.05};
  const computer=new VoiceComputer({
   async frontControl(){return {id,app:'协作',label:'协作',identity:'one',windowKey:'first'};},
   startControl(){},watchInput(){return {async check(){if(mode==='takeover')throw Error('assist_taken_over');},close(){}};},
   async openConversation(current,name,signal,watch,check,dispatch){
    assert.equal(current,id);assert.equal(name,'乐闻');signal.throwIfAborted();
    if(mode==='ambiguous')return 'ambiguous';
    if(mode!=='list'||events.includes('open'))return forbidden();
    await check();await watch.check();dispatch();events.push('open');
    return 'opened';
   },
   async writeConversation(current,name,value,signal,watch,check,dispatch){
    assert.equal(current,id);assert.equal(name,'乐闻');assert.equal(value,text);signal.throwIfAborted();
    if(mode==='existing')throw Error('assist_entry_not_empty');
    if(mode==='ambiguous'||mode==='list'&&!events.includes('open'))return;
    await check();await watch.check();
    dispatch();events.push('write');
    if(mode==='unknown')throw Error('assist_capture');
    return {name,send};
   },
   guide(current,hint){
    if(hint){assert.equal(current,id);assert.deepEqual(hint,{kind:'point',text:'',...send});events.push('guide');}
   },
   applicationSource:forbidden,controlList:forbidden,perform:forbidden,observe:forbidden,close(){}
  });
  try{
   await computer.followFront();
   const run=computer.run({question,sequence:1,controlId,guard(){},localNavigation:true,directEntry:mode!=='disabled',request:forbidden,
    claimApplication:forbidden,claimConversation:forbidden,async claimMessage(){
     const message=session.claimMessage(controlId,1,0);
     assert.throws(()=>session.claimMessage(controlId,1,0),/assist_stale/);
     if(mode==='changed')return {...message,name:'其他人'};
     return message;
    },async revalidate(){}});
   if(mode==='unknown'||mode==='changed'||mode==='takeover'){
    await assert.rejects(run,{message:{unknown:'assist_effect_unknown',changed:'assist_invalid',takeover:'assist_taken_over'}[mode]});
   }else{
    assert.match(JSON.stringify(await run),{current:/尚未发送/,list:/尚未发送/,existing:/保留原内容/,ambiguous:/同名/,disabled:/开启窗口操作/,empty:/发什么/,otherApp:/请先切到/}[mode]);
   }
   assert.ok(!events.includes('guide'));
   computer.acceptGuide(1);computer.acceptGuide(1);
   assert.deepEqual(events,mode==='current'?['write','guide']:mode==='list'?['open','write','guide']:mode==='unknown'?['write']:[],mode);
  }finally{computer.close();}
 }
});
