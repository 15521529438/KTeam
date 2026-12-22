import {randomUUID} from 'node:crypto';
import {readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {VoiceBar} from '../desktop/voice-bar.js';
import {VoiceComputer,type Progress} from '../desktop/voice-computer.js';
import {voiceSurface} from '../desktop/voice-controls.js';
import {VoicePerformance} from '../desktop/voice-performance.js';
import {VoiceTiming} from '../desktop/voice-timing.js';
import {privateTempDir} from './helpers/private-temp.js';

function fixture(t:TestContext){
 const root=privateTempDir(join(tmpdir(),'kteam-voice-latency-'));
 const metrics=new VoicePerformance(root);
 t.after(()=>{metrics.stop();rmSync(root,{recursive:true,force:true});});
 const read=()=>readFileSync(join(root,'voice-performance.jsonl'),'utf8').trimEnd().split('\n')
  .map(line=>JSON.parse(line) as Record<string,number>);
 return {metrics,read};
}

test('停顿、计划、首次定位、派发、动作受理、首步生效与最终复核分别计时',t=>{
 const {metrics,read}=fixture(t);
 let now=100;
 const clock=new VoiceTiming(()=>now,metrics);
 clock.start();now=500;clock.end(100);
 now=515;
 const turn=clock.turn(1);
 turn.usage({calls:2,inputTokens:40,outputTokens:10,modelMs:40,corrected:false,usageReported:true,
  localModelCalls:1,localReadCalls:1,localModelFallbacks:1,localModelMs:15,localInputTokens:12,localOutputTokens:4});
 now=520;turn.metric('plan');
 now=522;turn.metric('target');
 now=540;turn.metric('dispatch');
 now=560;turn.metric('driverAck',20);turn.metric('accepted');
 now=565;turn.metric('accepted');
 turn.metric('panelLauncherGone',12);turn.metric('panelToolbar',19);turn.metric('panelInverse',22);turn.metric('panelBody',24);
 turn.metric('panelPriorRead',4);turn.metric('panelBodyReadStart',13);turn.metric('panelBodyReadEnd',21);
 turn.metric('panelPriorRead',18);
 turn.metric('panelBody',30);
 now=620;turn.metric('verified');
 now=630;turn.metric('plan');turn.metric('target');
 now=640;turn.metric('dispatch');
 now=690;turn.metric('driverAck',50);turn.metric('accepted');
 now=780;turn.metric('verified');
 now=890;turn.finish();turn.finish(true);
 const [row]=read();
 assert.ok(row);
 assert.partialDeepStrictEqual(row,{calls:2,inputTokens:40,outputTokens:10,localModelCalls:1,localReadCalls:1,localModelFallbacks:1,
  localModelMs:15,localInputTokens:12,localOutputTokens:4});
 assert.deepEqual([row.panelLauncherGoneMs,row.panelInverseMs,row.panelBodyMs],[12,22,24]);
 assert.equal(row.panelToolbarMs,19);
 assert.deepEqual([row.panelPriorReadMs,row.panelBodyReadStartMs,row.panelBodyReadEndMs],[4,13,21]);
 assert.deepEqual([row.stopToTurnMs,row.stopToPlanMs,row.stopToTargetMs,row.stopToDispatchMs,row.stopToAcceptedMs],
  [115,120,122,140,160]);
 assert.deepEqual([row.stopToEffectMs,row.stopToVerifiedMs,row.stopToAnswerMs],[220,380,490]);
 assert.deepEqual([row.driverAckMs,row.driverAck2Ms,row.effect1Ms,row.effect2Ms,row.verified],[20,50,80,140,2]);
});

test('只读答复、取消、驱动失败、受理后效果不明均不得生成整轮复核成功时间',t=>{
 const {metrics,read}=fixture(t);
 const clock=new VoiceTiming(()=>500,metrics);
 const answer=clock.turn(1);
 answer.metric('plan');answer.metric('accepted');answer.finish();
 const rejected=clock.turn(2);
 rejected.metric('target');rejected.finish();
 const failed=clock.turn(3);
 failed.metric('dispatch');failed.metric('driverAck',20);failed.finish(true);
 failed.metric('accepted');failed.metric('verified');
 const unknown=clock.turn(4);
 unknown.metric('dispatch');unknown.metric('accepted');unknown.finish(true);
 const partial=clock.turn(5);
 partial.metric('dispatch');partial.metric('accepted');partial.metric('verified');
 partial.metric('dispatch');partial.metric('accepted');partial.finish(true,true);
 const next=clock.turn(6);next.finish();
 const rows=read();
 assert.deepEqual(rows.map(row=>row.stopToAcceptedMs),[undefined,undefined,undefined,0,0,undefined]);
 assert.deepEqual(rows.map(row=>row.verified),[0,0,0,0,1,0]);
 assert.deepEqual(rows.map(row=>row.stopToEffectMs),[undefined,undefined,undefined,undefined,0,undefined]);
 for(const row of rows)assert.equal(row.stopToVerifiedMs,undefined);
 assert.equal(rows[0]!.stopToTargetMs,undefined);
 assert.equal(rows[1]!.stopToDispatchMs,undefined);
 assert.equal(rows[2]!.driverAckMs,20);
});

test('受理信号只发送一次，隔离通知异常，不能代替后续效果复核或在心跳中重播',async t=>{
 const {metrics,read}=fixture(t);
 const windowId=randomUUID(),notices:Progress[]=[];
 let changed=false,calls=0;
 const target={roomId:'r',botId:'b'};
 const bar=new VoiceBar(async(_route,raw)=>{
  const request=raw as {action:string;step?:number};
  if(request.action==='inspectVoice')return {ok:true,stamp:'host',provider:'https://model.test',asr:'https://audio.test',model:'vision',streaming:false};
  if(request.action==='voiceAudio')return {ok:true,text:'操作请求',controlId:randomUUID()};
  if(request.action==='controlStep')return {ok:true,plan:request.step===1?{action:'click',id:1}:{action:'answer',text:'已核对'}};
  return {ok:true};
 },undefined,()=>new VoiceComputer({
  async controlList(){return [{id:windowId,label:'窗口',app:'示例',frontmost:true}];},
  async observe(){
   const png=Buffer.from(changed?'after':'before');
   const button={role:'AXButton',actions:['AXPress'],enabled:true,frame:{x:20,y:30,w:110,h:26},label:changed?'上一页':'下一页',element_token:'snapshot:1'};
   const {surface}=voiceSurface('示例','窗口',{x:0,y:0,width:640,height:480},[button],png);
   return {app:'示例',frame:{png,width:640,height:480},surface};
  },
  async perform(_id,_before,_action,_signal,dispatch,_image,_watch,_receipt,report){
   calls++;dispatch!();
   report!('driverAck',12);
   assert.equal(notices.filter(p=>p.pulse).length,0);
   report!('accepted',1);report!('accepted',1);
   assert.equal(notices.filter(p=>p.pulse).length,1);
   const heartbeat=await send({action:'heartbeat',id});
   assert.equal(heartbeat.progress?.pulse,undefined);
   changed=true;
  },close(){}
 }),{performance:metrics,notify(_id,progress){
  notices.push(progress);
  if(progress.pulse)throw Error('simulated_panel_loss');
 }});
 t.after(()=>bar.close());
 const send=(input:unknown):Promise<any>=>bar.invoke(target,input);
 const {stamp}=await send({action:'inspect',control:true});
 const {id}=await send({action:'begin',confirmed:true,control:true,stamp});
 await send({action:'audio',id,packet:{action:'transcribe',id:randomUUID(),audioBase64:Buffer.alloc(128).toString('base64')}});
 const reply=await send({action:'draft',id,question:'操作请求',sequence:1});
 assert.equal(reply.answer.suggestion,'已核对');
 assert.equal(calls,1);
 assert.deepEqual(notices.filter(p=>p.pulse),[{sequence:1,step:1,message:'',pulse:true}]);
 const [row]=read();
 assert.ok(row);
 assert.ok(row.stopToTargetMs!<=row.stopToDispatchMs!&&row.stopToDispatchMs!<=row.stopToAcceptedMs!);
 assert.ok(row.stopToAcceptedMs!<=row.stopToVerifiedMs!&&row.stopToVerifiedMs!<=row.stopToAnswerMs!);
 assert.equal(row.verified,1);
});

test('自然停声只补查较早的成功预读，刷新过期或变化的画面，真正规划仍校验最新权限和窗口',async t=>{
 let now=0;
 t.mock.method(performance,'now',()=>now);
 const tick=()=>new Promise<void>(resolve=>setImmediate(resolve));
 for(const mode of ['recent','stable','changed','expired','slow','late','denied','blocked','cancel','replaced'] as const){
  const id=randomUUID(),frames:Buffer[]=[],checks:string[]=[],plans:string[]=[];
  let resume!:()=>void,checking!:AbortSignal;
  const computer=new VoiceComputer({
   async controlList(){return [{id,app:'示例',label:'窗口',frontmost:true}];},
   async observe(){
    const revision=String(frames.length),png=Buffer.from(revision);
    const title=mode==='replaced'&&revision==='2'?'切换后的窗口':'窗口';
    frames.push(png);
    const {surface}=voiceSurface('示例',title,{x:0,y:0,width:640,height:480},[],png);
    return {app:'示例',frame:{png,width:640,height:480},surface,native:true,capturedAt:now,revision};
   },
   async checkControl(_id,signal,revision){
    checks.push(revision!);
    if(mode==='denied'&&checks.length===1||mode==='blocked'&&checks.length===2)throw Error('assist_permission');
    if(mode==='slow'&&checks.length===2)now+=1350;
    if(mode==='cancel'&&checks.length===2){
     checking=signal;
     await new Promise<void>(resolve=>{resume=resolve;});
     return false;
    }
    return !((mode==='changed'||mode==='replaced')&&checks.length===2||mode==='late'&&checks.length===3);
   },
   async perform(){assert.fail('预读不能派发操作');},close(){}
  });
  try{
   await computer.preview();computer.prefetch();await tick();
   now+=mode==='expired'?1300:200;
   computer.prepareTurn(()=>true);await tick();
   now+=mode==='expired'?50:mode==='recent'?149:180;
   computer.prepareTurn(()=>true,true);computer.prepareTurn(()=>true,true);
   await tick();
   if(mode==='cancel'){
    computer.interrupt();assert.equal(checking.aborted,true);resume();await tick();
    assert.equal(frames.length,2);
   }else{
    const refreshed=['changed','expired','slow','replaced'].includes(mode);
    assert.equal(frames.length,refreshed?3:2,mode);
    const run=computer.run({sequence:1,controlId:randomUUID(),guard(){},async revalidate(){},
     request:async payload=>{
      plans.push(Buffer.from(String(payload.png),'base64').toString());
      return {action:'answer',text:'已查看'};
     }});
    if(mode==='denied'||mode==='blocked'||mode==='replaced'){
     await assert.rejects(run,mode==='replaced'?/assist_changed/:/assist_permission/);
     assert.deepEqual(plans,[]);
    }else{
     await run;
     assert.deepEqual(plans,[refreshed||mode==='late'?'2':'1'],mode);
    }
    const expected=mode==='denied'?['1']:mode==='expired'?['1','2']:
     mode==='recent'||mode==='blocked'||mode==='replaced'?['1','1']:['1','1',refreshed?'2':'1'];
    assert.deepEqual(checks,expected,mode);
   }
   assert.ok(frames.every(png=>png.every(byte=>byte===0)),mode);
  }finally{computer.close();}
 }
});
