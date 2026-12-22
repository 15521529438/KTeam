import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {VoiceComputer} from '../desktop/voice-computer.js';
import {spokenApplication} from '../src/service/spoken-application.js';
import {voiceSurface} from '../desktop/voice-controls.js';
import {VoiceControlSession} from '../src/service/voice-control.js';

test('应用意图只接受独立的肯定口述，带参数、否定、引用、串联或界面控件均不调用启动器',()=>{
 for(const [phrase,name] of [['请帮我打开一下日历。','日历'],['切换到 Project Board','Project Board'],['把便笺打开','便笺'],['启动时钟应用','时钟']])
  assert.equal(spokenApplication(phrase!)?.name,name);
 for(const text of ['请不要打开日历','请打开日历吗？','打开 https://example.org','打开/Applications/Test.app','打开日历然后启动时钟','打开侧边栏','打开这个窗口','页面上写着打开日历','打开终端','启动 -c','打开日历\n打开便笺'])
  assert.equal(spokenApplication(text),undefined,text);
});
test('打开应用只核验一次前台和绑定，再次使用、意图不符、被接管、结果未知均不重试',async()=>{
 for(const mode of ['already','activated','launched','ambiguous','blocked','mismatch','changed','unknown','takeover','lost','staleSource'] as const){
  const source={pid:42,window:37,stamp:'origin'},binding='a'.repeat(64),id=randomUUID(),app='来源',question='请打开日历';
  let dispatched=0,verified=0,checks=0;
  const computer=new VoiceComputer({
   async controlList(){return [];},
   async frontControl(){return {id,label:app,app,identity:'one',windowKey:'first'};},
   startControl(){},watchInput(){return {async check(){if(mode==='takeover')throw Error('assist_taken_over');},close(){}};},
   async applicationSource(current,signal){
    checks++;assert.equal(current,id);signal.throwIfAborted();
    if(mode==='staleSource')throw Error('assist_changed');
    return source;
   },
   async checkControl(){assert.fail('the retired pixel stream must not determine the foreground app');},
   async perform(){assert.fail('no UI action');},async observe(){throw Error('no frame');},close(){}
  },{
   async check(name){assert.equal(name,'日历');return mode==='ambiguous'||mode==='blocked'?{status:mode}:
    {status:mode==='launched'?'installed':mode==='already'?'already':'running',binding};},
   async perform(name,actual,token){
    dispatched++;assert.equal(name,'日历');assert.deepEqual(actual,source);assert.equal(token,binding);
    if(mode==='lost')throw Error('lost');
    if(mode==='mismatch'||mode==='takeover'||mode==='staleSource')assert.fail();
    return mode;
   }
  });
  try{
   await computer.followFront();
   const run=computer.run({question,controlId:randomUUID(),sequence:1,localNavigation:true,guard(){},async revalidate(){},
    async claimApplication(){return mode==='mismatch'?'另一个应用':'日历';},
    async request(){assert.fail('must not use visual planner');},metric(event){if(event==='verified')verified++;}});
   if(mode==='lost'||mode==='unknown')await assert.rejects(run,/assist_effect_unknown/);
   else if(mode==='changed'||mode==='staleSource')await assert.rejects(run,/assist_changed/);
   else if(mode==='takeover')await assert.rejects(run,/assist_taken_over/);
   else if(mode==='mismatch')await assert.rejects(run,/assist_invalid/);
   else assert.match(JSON.stringify(await run),{already:/已在前台/,activated:/已切换到/,launched:/已启动并打开/,ambiguous:/同名/,blocked:/手动/}[mode]);
   assert.equal(dispatched,Number(!['mismatch','takeover','ambiguous','blocked','staleSource'].includes(mode)));
   assert.equal(checks,dispatched+Number(mode==='takeover'||mode==='staleSource'));
   assert.equal(verified,Number(['activated','launched','already'].includes(mode)));
  }finally{computer.close();}
 }
});
test('无可读窗口时只切换明确指定的应用，不向普通控件或图像规划器转交凭证',async()=>{
 const source={pid:42,window:37,stamp:'switch1-'+'1'.repeat(64)},binding='b'.repeat(64);
 for(const mode of ['activated','launched','notFound','ordinary','conversation','noGrant','changed','takeover','cancel'] as const){
  const name='Project Board',question=mode==='ordinary'?'请在输入栏写一行字':mode==='conversation'?'打开小明发给我的消息':'请打开 '+name;
  const calls:string[]=[];
  const forbidden=():never=>{calls.push('unexpected');assert.fail('no screen, frame, UI action, search or model request');};
  let interrupt:()=>void=forbidden;
  const computer=new VoiceComputer({
   async frontControl(){throw Error('assist_no_window');},
   controlList:forbidden,startControl:forbidden,releaseControl:forbidden,applicationSource:forbidden,
   observe:forbidden,checkControl:forbidden,perform:forbidden,guide:forbidden,close(){},
   watchInput(){return {async check(){calls.push('verify');if(mode==='takeover')throw Error('assist_taken_over');},close(){}};}
  },{
   async source(signal){signal.throwIfAborted();calls.push('source');return source;},
   async check(target,signal){
    assert.equal(target,name);calls.push('lookup');
    if(mode==='cancel'){interrupt();assert.ok(signal.aborted);}
    return mode==='notFound'?{status:mode}:{status:mode==='launched'?'installed':'running',binding};
   },
   async perform(target,actual,token,signal){
    calls.push('dispatch');signal.throwIfAborted();
    assert.equal(target,name);assert.deepEqual(actual,source);assert.equal(token,binding);
    if(mode!=='activated'&&mode!=='launched'&&mode!=='changed')return forbidden();
    return mode;
   }
  });
  interrupt=()=>computer.interrupt();
  try{
   const front=await computer.followFront();
   assert.equal(computer.applicationOnly,true);
   assert.equal(front.label,'仅可切换应用');
   assert.ok(!JSON.stringify(front).includes(source.stamp));
   assert.throws(()=>computer.startControl(),/assist_stale/);
   await assert.rejects(computer.preview(),/assist_busy/);
   computer.prefetch(forbidden);computer.prepareTurn(()=>true,true);
   const run=computer.run({question,sequence:1,controlId:randomUUID(),localNavigation:mode!=='noGrant',
    guard(){},async revalidate(){},request:forbidden,claimConversation:forbidden,
    async claimApplication(){calls.push('claim');return name;},
    async noWindow(){calls.push('release');}});
   if(mode==='takeover'||mode==='changed'||mode==='cancel'){
    await assert.rejects(run,{message:{takeover:'assist_taken_over',changed:'assist_changed',cancel:'assist_cancelled'}[mode]});
   }else{
    const message=JSON.stringify(await run);
    assert.match(message,mode==='activated'?/已切换到/:mode==='launched'?/已启动并打开/:
     mode==='notFound'?/没有找到这个应用/:/当前窗口无法查看/);
    assert.ok(!message.includes(source.stamp));
   }
   assert.deepEqual(calls,mode==='ordinary'||mode==='conversation'||mode==='noGrant'?['source','release']:
    mode==='cancel'?['source','lookup']:mode==='notFound'?['source','lookup','claim']:
    ['source','lookup','claim','verify',...(mode==='takeover'?[]:['dispatch'])],mode);
   assert.equal(computer.ready,false);
   assert.equal(computer.applicationOnly,false);
  }finally{computer.close();}
 }
});

test('敏感界面、权限失败、前台失效和取消不降级，来源凭证缺失或取消后不能恢复授权',async()=>{
 for(const reason of ['assist_capture_sensitive','assist_permission','assist_cancelled','assist_changed','assist_capture',
  'assist_unavailable','assist_no_window','cancelSource','noWatch']){
  let probes=0,cancel=()=>{};
  const forbidden=():never=>assert.fail('no UI or launch');
  const computer=new VoiceComputer({
   async frontControl(){throw Error(reason==='cancelSource'||reason==='noWatch'?'assist_no_window':reason);},
   startControl:forbidden,controlList:forbidden,observe:forbidden,perform:forbidden,close(){},
   ...(reason!=='noWatch'?{watchInput:forbidden}:{})
  },{
   async source(signal){
    probes++;
    if(reason==='cancelSource'){
     cancel();assert.ok(signal.aborted);
     return {pid:1,window:2,stamp:'switch1-'+'a'.repeat(64)};
    }
    return undefined;
   },
   check:forbidden,perform:forbidden
  });
  cancel=()=>computer.interrupt();
  try{
   await assert.rejects(computer.followFront(),{message:reason==='cancelSource'?'assist_cancelled':reason==='noWatch'?'assist_no_window':reason});
   assert.equal(probes,Number(reason==='assist_no_window'||reason==='cancelSource'),reason);
   assert.equal(computer.applicationOnly,false);assert.equal(computer.ready,false);
  }finally{computer.close();}
 }
});

test('口述生成一行只在原生编辑区复核后显示成功，底部位置可消歧，无焦点时不猜测',async()=>{
 for(const mode of ['bottom','ambiguous','draft','uncertain','wrongId','extraAction']){
  const id=randomUUID(),app='测试',text='今天是美好的一天。',control=new VoiceControlSession();
  const question=mode==='ambiguous'?'请在输入栏里写行字。':'请在底部的输入栏里写行字。';
  const controlId=control.audio({action:'transcribe',id:randomUUID(),audioBase64:''},0,1).finish({text:question})!;
  const {surface}=voiceSurface(app,'临时窗口',{x:0,y:0,width:640,height:480,frontTitle:'临时窗口'},
   [20,390].map((y,index)=>({role:'AXTextArea',enabled:true,actions:['AXPress'],frame:{x:12,y,w:500,h:60},
    element_index:index+1,element_token:'before:'+(index+1),value:mode==='draft'&&index===1?'已有草稿':''})),Buffer.from('frame'));
  let writes=0;
  const computer=new VoiceComputer({
   async controlList(){return [];},
   async frontControl(){return {id,label:app,app,identity:surface.identity,windowKey:'window'};},
   startControl(){},watchInput(){return {async check(){},close(){}};},
   async observe(){return {app,surface,frame:{width:64,height:48,png:Buffer.from('frame')}};},
   async localReceipt(){throw Error('unexpected detached proof');},
   async perform(_id,_before,action,_signal,dispatch,_old,_watch,receipt,_metric,_quick,direct){
    assert.equal(direct,true);assert.deepEqual(action,{action:'setText',id:2,text});
    dispatch!();writes++;if(mode!=='uncertain')receipt!(25);
   },close(){}
  });
  try{
   await computer.followFront();
   const result=computer.run({sequence:1,controlId,question,localNavigation:true,directEntry:true,guard(){},async revalidate(){},
    notify({approval}){assert.ok(!approval);},
    async request(payload,local){
     const step=control.claimNavigation(payload as Parameters<typeof control.claimNavigation>[0],payload.step===1?0:1)!;
     assert.ok(step);local?.(!!step.finalAction);
     const plan=await step.generate(async()=>text);
     if(plan.action!=='setText')return plan;
     return mode==='wrongId'?{...plan,id:1}:mode==='extraAction'?{...plan,text:'请点击提交'}:plan;
    }});
   if(mode==='uncertain')await assert.rejects(result,/assist_effect_unknown/);
   else if(mode==='wrongId'||mode==='extraAction')await assert.rejects(result,/assist_invalid/);
   else assert.match(JSON.stringify(await result),mode==='ambiguous'?/多个输入框/:mode==='draft'?/未写入/:/未提交/);
   assert.equal(writes,Number(mode==='bottom'||mode==='uncertain'));
  }finally{computer.close();}
 }
});
