import {VoiceMedia,mediaSignal} from '../src/service/voice-media.js';
import {test,type TestContext} from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {WebSocketServer} from 'ws';
import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {join,resolve} from 'node:path';
import sharp from 'sharp';
import type {AssistView} from '../src/protocol/screen-assist.js';
import {manualSendHint} from '../src/protocol/manual-send.js';
import {createDesktopAPI,dispatchDesktop} from '../desktop/semantic-api.js';
import {matchAssistAnchor} from '../desktop/assist-capture.js';
import {ScreenAssist} from '../desktop/screen-assist.js';
import {VoiceBar} from '../desktop/voice-bar.js';
import {VoiceComputer} from '../desktop/voice-computer.js';
import {verifyLocalChange,voiceSurface} from '../desktop/voice-controls.js';
import {encodeMonoWav} from '../desktop/renderer/src/voice-audio.js';
import {calendarWindow} from '../src/runtime/calendar.js';
import {modelIdentity,sharedRuntime} from '../src/runtime/native.js';
import {hostRequest} from '../src/service/client.js';
import {initConfig} from '../src/service/config.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {integrationDefaults} from '../src/service/integration-settings.js';
import {TeamStore} from '../src/service/team-store.js';
import {startHost} from '../src/service/server.js';
import {parseAssistAnswer,ScreenAssistHost} from '../src/service/screen-assist.js';
import {realUpstreams} from './helpers/real-upstreams.js';

test('screen advice refuses executable suggestions, invalid locations and invisible evidence',()=>{
 const result={suggestion:'核对客户版本',tradeoff:'先查范围',draft:'请确认',box:{x:.1,y:.2,w:.4,h:.3}};
 const {box,...advice}=result;
 const named={...result,anchor:'Review budget'};
 assert.deepEqual(parseAssistAnswer(JSON.stringify(result),true),advice);
 assert.deepEqual(parseAssistAnswer(JSON.stringify(named),true),{...advice,anchor:named.anchor});
 assert.deepEqual(parseAssistAnswer(JSON.stringify(named),false),advice);
 const line={...box,text:named.anchor,confidence:.5};
 assert.deepEqual(matchAssistAnchor([line],line.text),box);
 for(const invalid of [[],[line,line],[{...line,confidence:.49}],[{...line,x:1}],[{...line,w:0}],[{...line,text:'Review'}]])
  assert.equal(matchAssistAnchor(invalid,line.text),undefined);
 for(const payload of [{...result,approved:true},{...result,box:{...result.box,w:1}},{...result,action:'send'}])
  assert.throws(()=>parseAssistAnswer(JSON.stringify(payload),true),/assist_model/);
});

test('isolated screen and voice turns refuse the other client, discard late results and never publish chat',async t=>{
 const f=await realUpstreams(),root=join(f.root,'host'),modelRoot=join(f.root,'model');
 mkdirSync(modelRoot,{mode:0o700});
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 process.env.KTEAM_MODEL_CONFIG_DIR=modelRoot;
 let host:Awaited<ReturnType<typeof startHost>>|undefined;
 const answer={suggestion:'核实范围',tradeoff:'有分歧',draft:'请确认模块',box:{x:.3,y:.2,w:.2,h:.4}};
 const calls:any[]=[],picks:any[]=[];
 let pickerContent='{"id":7}',beforePick=async()=>{};
 let beforeReply:()=>Promise<void>=async()=>{};
 let beforeRecognition:()=>Promise<void>=async()=>{};
 let recognizedSpeech='核实范围',badReply=false,controlReply:string|undefined,providerDown=false;
 const provider=createServer(async(req,res)=>{
  let raw='';
  for await(const chunk of req)raw+=chunk;
  if(req.url?.endsWith('/audio/transcriptions')){
   await beforeRecognition();
   res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({text:recognizedSpeech}));return;
  }
  if(req.url==='/pick/v1/chat/completions'){
   assert.equal(req.headers.authorization,undefined);
   picks.push(JSON.parse(raw));await beforePick();
   res.writeHead(200,{'content-type':'application/json'});
   res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{role:'assistant',content:pickerContent}}],
    usage:{prompt_tokens:15,completion_tokens:5}}));return;
  }
  calls.push(JSON.parse(raw));await beforeReply();
  if(providerDown){
   res.writeHead(503,{'content-type':'application/json'});
   res.end(JSON.stringify({error:{message:'fixture-service-unavailable'}}));return;
  }
  res.writeHead(200,{'content-type':'text/event-stream'});
  const chunk=(delta:object,finish_reason:string|null)=>'data: '+JSON.stringify({id:'image',object:'chat.completion.chunk',model:'fixture',
   choices:[{index:0,delta,finish_reason}],...(finish_reason&&controlReply?{usage:{prompt_tokens:13,completion_tokens:4}}:{})})+'\n\n';
  res.end(chunk({role:'assistant',content:badReply?'?':controlReply??JSON.stringify({...answer,box:{x:0,y:0,w:.01,h:.01},anchor:'本机标签'})},null)+chunk({},'stop')+'data: [DONE]\n\n');
 });
 await new Promise<void>(done=>provider.listen(0,'127.0.0.1',done));
 let assist:ScreenAssist|undefined;
 try{
  const core=await sharedRuntime(),config=await core.loadConfig(),port=(provider.address() as {port:number}).port;
  const baseUrl='http://127.0.0.1:'+port+'/v1';
  config.providers.fixture={protocol:'openai_legacy',apiKey:'fixture-key',baseUrl};
  config.models.fixture={provider:'fixture',model:'fixture',capabilities:['image_in','tools']};
  config.providers.remote={protocol:'openai_legacy',apiKey:'fixture-key',baseUrl:'https://text.example.invalid/v1'};
  config.models.remote={provider:'remote',model:'text-only',capabilities:['tools']};
  config.providers.picker={protocol:'openai_legacy',baseUrl:'http://127.0.0.1:'+port+'/pick/v1'};
  config.models['local-picker']={provider:'picker',model:'local-text',capabilities:[]};
  config.defaultModelId='fixture';
  writeFileSync(join(modelRoot,'config.json'),JSON.stringify(config),{mode:0o600});
  const integrations=(enabled:boolean,voice={})=>writeFileSync(join(modelRoot,'integrations.json'),JSON.stringify({
   cua:{enabled,command:'cua-driver',args:['mcp']},voice:{asrEnabled:true,model:'fixture',baseUrl,provider:'whisper',...voice}
  }),{mode:0o600});
  integrations(true);
  const options=f.upstream.options;
  initConfig(root,{version:1,brokerUrl:options.brokerUrl,kswarmUrl:options.kswarmUrl});
  host=await startHost({root,upstream:options});
  const call=(url:string,input?:unknown)=>hostRequest(root,'kteam-main',url,input);
  let now=1000,stable=false,same=true,documentChecks=0;
  const png=await sharp({create:{width:64,height:32,channels:3,background:'#f6edd4'}}).png().toBuffer();
  // Only the source of pixels is synthetic here. The opt-in macOS probe exercises the signed driver.
  const source=()=>({
   list:async()=>[{app:'Fixture',ordinal:1,id:'single'}],check:async()=>same,stable:async()=>{documentChecks++;return stable;},
   capture:async()=>({png:Buffer.from(png),width:64,height:32}),close:()=>{}
  });
  let beforeSend:((input:any)=>Promise<void>)|undefined;
  const session=assist=new ScreenAssist(async(url,input)=>{await beforeSend?.(input);return call(url,input);},source,()=>now,async()=> '仅可见的文字',async(_frame,anchor)=>anchor==='本机标签'?answer.box:undefined);
  const api=createDesktopAPI(call,{nativeActions:{screenAssist:input=>session.invoke(input)}});
  const run=(input:unknown)=>dispatchDesktop(api,'screenAssist',[input]) as Promise<AssistView>;
  const prefs='/v1/screen-assist/preferences';
  assert.deepEqual(await api.assistPreferences(),{ok:true,enabled:false,continuous:false,notes:false,revision:0});
  await assert.rejects(hostRequest(root,'kteam-companion',prefs),/user_action_required/);
  await assert.rejects(call('/v1/screen-assist',{action:'inspect',roomId:'unknown',botId:'unknown'}),/assist_opt_in/);
  const enable={enabled:true,continuous:true,notes:true,expectedRevision:0};
  await assert.rejects(hostRequest(root,'kteam-companion',prefs,enable),/user_action_required/);
  await assert.rejects(api.assistPreferences({...enable,requestSource:'user'}),/assist_invalid/);
  assert.equal((await api.assistPreferences(enable)).revision,1);
  await assert.rejects(api.assistPreferences(enable),/assist_changed/);
  await api.ensureAssistant();
  const store=new TeamStore(root);
  const coordinator=new TeamCoordinator(f.upstream,store,host.epoch);
  const create=(modelId:string)=>coordinator.createMember({name:'协作测试'+modelId,modelId,requestId:'assist-'+modelId},{requestSource:'user'});
  let bot,other;
  try{bot=await create('fixture');other=await create('remote');}finally{store.close();}
  const roomId=bot.roomId,botId=bot.bot.id,target={roomId,botId};
  const history=()=>f.upstream.messages(roomId,0,30);
  const before=await history();
  await assert.rejects(hostRequest(root,'kteam-companion','/v1/screen-assist',{action:'inspect',...target}),/user_action_required/);
  await assert.rejects(run({action:'list',...target,requestSource:'user'}),/assist_invalid/);
  await assert.rejects(run({action:'list',...target,botId:'other'}),/assist_unsupported/);
  await assert.rejects(run({action:'list',...target,liveReasons:[]}),/assist_invalid/);
  const remote=await run({action:'list',roomId:other.roomId,botId:other.bot.id});
  assert.deepEqual(remote.liveReasons,['vision_missing','model_remote']);
  integrations(true,{asrEnabled:false});
  assert.deepEqual((await run({action:'list',...target})).liveReasons,['asr_missing']);
  integrations(true,{defaultProfileId:'speech',profiles:{speech:{provider:'whisper',model:'private-model',baseUrl:'https://speech.example.invalid/private'}}});
  const remoteVoice=await run({action:'list',...target});
  assert.deepEqual(remoteVoice.liveReasons,['asr_remote']);
  assert.doesNotMatch(JSON.stringify(remoteVoice),/private-model|speech.example.invalid/);
  const single=await run({action:'start',windowId:'single',...target});
  assert.deepEqual(single.liveReasons,['asr_remote']);
  assert.equal(single.liveAvailable,false);
  assert.equal(documentChecks,0);
  await assert.rejects(run({action:'liveStart',assistId:single.assistId,expectedRevision:1,confirmed:true}),/assist_stale/);
  await run({action:'stop',assistId:single.assistId});
  integrations(true);
  const start=async()=>{
   const listed=await run({action:'list',...target});
   assert.deepEqual(listed.liveReasons,[]);
   assert.equal(listed.notes,true);assert.equal(listed.local,true);assert.equal(listed.canWrite,false);assert.equal(listed.vision,true);
   assert.equal(JSON.stringify(listed).includes('fixture-key'),false);
   return run({action:'start',windowId:listed.windows![0]!.id,...target});
  };
  const s=await start(),assistId=s.assistId;
  assert.deepEqual(s.liveReasons,['document_unverified']);
  const ask={action:'ask',assistId,expectedRevision:1,question:'怎么处理',confirmed:true};
  await assert.rejects(run({action:'list',...target}),/assist_busy/);
  await assert.rejects(run({...ask,png:'other'}),/assist_invalid/);
  await assert.rejects(run({...ask,confirmed:false}),/assist_invalid/);
  const masked=await run({action:'mask',assistId,expectedRevision:1,masks:[{x:0,y:0,w:.5,h:1}]});
  assert.deepEqual(masked.liveReasons,['document_unverified','frame_edited']);
  assert.notEqual(masked.preview!.png,s.preview!.png);
  await assert.rejects(run(ask),/assist_stale/);
  await assert.rejects(run({action:'liveStart',assistId,expectedRevision:2,confirmed:true}),/assist_stale/);
  const out=await run({...ask,expectedRevision:2});
  assert.deepEqual(out.answer,answer);
  assert.equal(calls.length,1);
  assert.equal(calls[0].tools?.length??0,0);
  assert.ok(JSON.stringify(calls[0]).includes(masked.preview!.png));
  assert.ok(!JSON.stringify(calls[0]).includes(s.preview!.png));
  await assert.rejects(run({...ask,expectedRevision:out.revision}),/assist_sent/);
  await run({action:'stop',assistId});
  const second=await start();
  await run({action:'stop',assistId});
  const ocr=await run({action:'ocr',assistId:second.assistId,expectedRevision:1});
  assert.ok(ocr.liveReasons?.includes('frame_edited'));
  const text=await run({...ask,assistId:second.assistId,expectedRevision:ocr.revision});
  assert.equal(text.answer!.box,undefined);
  assert.match(JSON.stringify(calls[1]),/仅可见的文字/);
  assert.doesNotMatch(JSON.stringify(calls[1]),/data:image/);
  await run({action:'stop',assistId:second.assistId});
  const third=await start();
  beforeReply=async()=>{await run({action:'stop',assistId:third.assistId});};
  await assert.rejects(run({...ask,assistId:third.assistId}),/assist_cancelled|assist_expired|assist_changed/);
  beforeReply=async()=>{};
  const fourth=await start();now+=3000;
  await assert.rejects(run({action:'heartbeat',assistId:fourth.assistId}),/assist_expired/);
  await run({action:'stop',assistId:fourth.assistId});
  stable=true;
  const wav=Buffer.alloc(46);wav.write('RIFF');wav.write('WAVE',8);
  const original=await start();
  const cropped=await run({action:'mask',assistId:original.assistId,expectedRevision:1,masks:[],crop:{x:0,y:0,w:.5,h:1}});
  assert.equal(cropped.liveAvailable,false);
  assert.deepEqual(cropped.liveReasons,['frame_edited']);
  const recognized=await run({action:'ocr',assistId:original.assistId,expectedRevision:cropped.revision});
  assert.deepEqual(recognized.liveReasons,['frame_edited']);
  await run({action:'stop',assistId:original.assistId});
  const recording=await start();
  assert.equal(recording.liveAvailable,true);
  const {revision:expectedIntegrationRevision}=await api.integrationSettings();
  const transcribed=await run({action:'transcribe',assistId:recording.assistId,expectedRevision:1,confirmed:true,
   audioBase64:wav.toString('base64'),expectedIntegrationRevision});
  assert.equal(transcribed.liveAvailable,false);
  assert.deepEqual(transcribed.liveReasons,['frame_edited']);
  await assert.rejects(run({action:'liveStart',assistId:recording.assistId,expectedRevision:transcribed.revision,confirmed:true}),/assist_stale/);
  await run({action:'stop',assistId:recording.assistId});
  const failed=await start();
  await assert.rejects(run({action:'transcribe',assistId:failed.assistId,expectedRevision:1,confirmed:true,
   audioBase64:wav.toString('base64'),expectedIntegrationRevision:'stale'}),/assist_changed/);
  const afterError=await run({action:'heartbeat',assistId:failed.assistId});
  assert.equal(afterError.liveAvailable,false);
  assert.deepEqual(afterError.liveReasons,['frame_edited']);
  await run({action:'stop',assistId:failed.assistId});
  const fifth=await start();
  assert.equal(fifth.liveAvailable,true);
  assert.deepEqual(fifth.liveReasons,[]);
  const begin=await run({action:'liveStart',assistId:fifth.assistId,expectedRevision:1,confirmed:true});
  const live=await run({action:'liveAsk',assistId:fifth.assistId,expectedRevision:begin.revision,audioBase64:wav.toString('base64')});
  assert.equal(live.transcript,'核实范围');
  assert.deepEqual(live.answer,answer);
  const speak={action:'liveAsk',assistId:fifth.assistId,expectedRevision:live.revision,audioBase64:wav.toString('base64')};
  const more=await run(speak);
  assert.match(JSON.stringify(calls.at(-1)),/请确认模块/);
  // The IPC response raced with the user's interruption. Roll back only this turn.
  const cancelLive={action:'interrupt',assistId:fifth.assistId,expectedRevision:live.revision};
  const recovered=await run(cancelLive);
  assert.ok(recovered.revision!>more.revision!);
  await assert.rejects(run(cancelLive),/assist_stale/);
  const edited=await run({...speak,expectedRevision:recovered.revision});
  assert.deepEqual(edited.answer,answer);
  assert.match(JSON.stringify(calls.at(-1)),/请确认模块/);
  same=false;
  await assert.rejects(run({action:'heartbeat',assistId:fifth.assistId}),/assist_changed|assist_cancelled/);
  await run({action:'stop',assistId:fifth.assistId});
  same=true;
  stable=false;
  const fresh=await start(),ref={assistId:fresh.assistId,expectedRevision:1};
  const follow={action:'followup',...ref,confirmed:true,question:'只改时间',
   previous:{suggestion:answer.suggestion,tradeoff:answer.tradeoff,draft:'手动编辑的周一演示'}};
  await assert.rejects(run(follow),/assist_stale/);
  const initial=await run({...ask,...ref,context:'仅首轮摘录'});
  assert.equal(initial.revision,2);
  for(let n=0;n<16;n++){now+=2000;await run({action:'heartbeat',assistId:fresh.assistId});}
  const edit={...follow,expectedRevision:initial.revision};
  for(const extra of [{confirmed:false},{png:fresh.preview!.png},{ocr:'敏感摘录'},{context:'隐藏摘录'},{previous:{...follow.previous,anchor:'hidden'}}])
   await assert.rejects(run({...edit,...extra}),/assist_invalid/);
  await assert.rejects(hostRequest(root,'kteam-companion','/v1/screen-assist',edit),/user_action_required/);
  const revised=await run(edit);
  assert.equal(revised.answer!.box,undefined);assert.equal(revised.preview,undefined);
  const sent=JSON.stringify(calls.at(-1));
  assert.match(sent,/手动编辑的周一演示/);assert.doesNotMatch(sent,/仅首轮摘录|data:image|仅可见的文字/);
  assert.equal(calls.at(-1).tools?.length??0,0);
  await assert.rejects(run(edit),/assist_stale/);
  badReply=true;
  const error=await run({...edit,expectedRevision:revised.revision});
  assert.equal(error.turnError,'assist_model');assert.ok(error.revision!>revised.revision!);
  badReply=false;
  const resumed=await run({...edit,expectedRevision:error.revision});
  assert.equal(resumed.answer?.draft,answer.draft);
  await run({action:'stop',assistId:fresh.assistId});
  for(const early of [true,false]){
   const next=await start(),ref={assistId:next.assistId,expectedRevision:1},count:number=calls.length;
   let resume!:()=>void,ready!:()=>void;
   const pending=new Promise<void>(resolve=>{resume=resolve;}),started=new Promise<void>(resolve=>{ready=resolve;});
   if(early)beforeSend=async input=>{if(input.action==='ask'){ready();await pending;}};
   else beforeReply=async()=>{ready();await pending;};
   const old=assert.rejects(run({...ask,...ref}),/assist_cancelled/);
   try{
    await started;
    await assert.rejects(run({...ask,...ref}),/assist_busy/);
    const cancelled=await run({action:'interrupt',...ref});
    assert.equal(cancelled.imageSubmitted,true);
    await assert.rejects(run({action:'interrupt',...ref}),/assist_stale/);
    beforeSend=undefined;beforeReply=async()=>{};
    const replacement=await run({...follow,...ref,expectedRevision:cancelled.revision});
    assert.equal(replacement.answer?.draft,answer.draft);
    await assert.rejects(run({action:'interrupt',...ref}),/assist_stale/);
   }finally{resume();await old;}
   assert.equal(calls.length-count,early?1:2);
   await run({action:'stop',assistId:next.assistId});
  }
  const count=calls.length;
  const prior=await start();
  await api.assistPreferences({...enable,expectedRevision:1,continuous:false,notes:false});
  await assert.rejects(run({action:'heartbeat',assistId:prior.assistId}),/assist_expired/);
  const listed=await run({action:'list',...target});
  assert.equal(listed.notes,false);
  assert.deepEqual(listed.liveReasons,['continuous_disabled']);
  const last=await run({action:'start',windowId:listed.windows![0]!.id,...target});
  assert.equal(last.liveAvailable,false);
  assert.deepEqual(last.liveReasons,['continuous_disabled']);
  integrations(false);
  await assert.rejects(run({...ask,assistId:last.assistId}),/assist_changed/);
  assert.equal(calls.length,count);assert.deepEqual(await history(),before);

  const voiceTarget={action:'inspectVoice',...target},route='/v1/screen-assist';
  const authorize=()=>({assistId:randomUUID(),key:randomUUID()});
  const launch=async()=>{
   const {stamp}=await call(route,voiceTarget);
   const auth=authorize();
   await call(route,{action:'beginVoice',...target,...auth,stamp,confirmed:true});
   return (request:object)=>call(route,{...auth,...request});
  };
  const recordingPacket={action:'voiceAudio',packet:{action:'transcribe',id:randomUUID(),
   audioBase64:Buffer.from(encodeMonoWav(new Float32Array(1600))).toString('base64')}};
  const draft={action:'voiceDraft',sequence:1,question:'请起草简短回复'};
  const interrupt={action:'interrupt',sequence:1,kind:'voiceDraft'};
  const trackCalls=(context:TestContext)=>{
   const policy=new TeamStore(root),prior=policy.settings(roomId)!;
   const ledger=new DatabaseSync(join(root,'team-extensions.sqlite'),{readOnly:true});
   context.after(()=>{
    try{policy.configure(prior,policy.settings(roomId)!.revision);}
    finally{ledger.close();policy.close();}
   });
   const read=ledger.prepare('SELECT calls FROM team_call_budgets WHERE day=?');
   const count=(separator:string)=>Number(read.get(calendarWindow().today+separator+roomId)?.calls??0);
   const before=count('/voice:');
   return {policy,prior,ordinary:()=>count(':'),charged:()=>count('/voice:')-before};
  };
  const exhaustCalls=(context:TestContext)=>{
   const {policy,prior,ordinary,charged}=trackCalls(context);
   policy.reserveCall({calls:0},prior,false);
   const limit=policy.configure({...prior,maxRuns:1,dailyCalls:1},prior.revision);
   const before=ordinary();
   // A job cannot opt out of limits by copying a voice call ID.
   assert.throws(()=>policy.reserveCall({id:'assist:'+randomUUID(),calls:0},limit,false),/team_budget_exhausted/);
   return {policy,limit,charged:()=>{assert.equal(ordinary(),before);return charged();}};
  };

  await t.test('voice and screen leases cannot be interchanged or extended by guessed identities',async()=>{
   integrations(true);
   await assert.rejects(hostRequest(root,'kteam-companion',route,voiceTarget),/user_action_required/);
   await assert.rejects(call(route,{...voiceTarget,botId:'unknown'}),/assist_unsupported/);
   const screen=await call(route,{action:'inspect',...target}),speech=await call(route,voiceTarget);
   const auth=authorize(),open={action:'beginVoice',...target,...auth,stamp:speech.stamp,confirmed:true};
   await assert.rejects(call(route,{...open,confirmed:false}),/assist_invalid/);
   await assert.rejects(call(route,{...open,stamp:screen.stamp}),/assist_changed/);
   await assert.rejects(call(route,{...open,requestSource:'user'}),/assist_invalid/);
   await assert.rejects(call(route,{action:'begin',...target,...auth,stamp:speech.stamp,continuous:false}),/assist_changed/);
   await call(route,{action:'begin',...target,...auth,stamp:screen.stamp,continuous:false});
   await assert.rejects(call(route,{...auth,...draft}),/assist_stale/);
   await assert.rejects(call(route,{...auth,...recordingPacket}),/assist_invalid/);
   await call(route,{action:'stop',...auth});
   await call(route,open);
   await assert.rejects(call(route,open),/assist_busy/);
   await assert.rejects(call(route,{...auth,...draft,key:randomUUID()}),/assist_expired/);
   await assert.rejects(call(route,{...auth,...draft,png:png.toString('base64')}),/assist_invalid/);
   await assert.rejects(call(route,{...auth,...draft,previous:{...answer,box:undefined,question:'上轮',hidden:'其他内容'}}),/assist_invalid/);
   await assert.rejects(call(route,{...auth,action:'liveStart',confirmed:true}),/assist_invalid/);
   await assert.rejects(call(route,{...auth,...interrupt,kind:'ask'}),/assist_stale/);
   await assert.rejects(call(route,{...auth,action:'extend'}),/assist_invalid/);
   await assert.rejects(call(route,{...auth,action:'ask',sequence:1,question:'发图',confirmed:true,ocr:'隐藏文字'}),/assist_invalid/);
   integrations(false,{asrEnabled:false});
   await assert.rejects(call(route,{...auth,...recordingPacket}),/assist_changed/);
   await assert.rejects(call(route,{...auth,...draft}),/assist_expired/);
   await assert.rejects(call(route,voiceTarget),/voice_asr_unconfigured/);
   integrations(false,{defaultProfileId:'speech',profiles:{speech:{provider:'whisper',model:'test',baseUrl:'https://speech.example.invalid/private'}}});
   const remote=await call(route,{action:'inspectVoice',roomId:other.roomId,botId:other.bot.id});
   assert.equal(remote.asr,'https://speech.example.invalid');
   assert.equal(remote.provider,'https://text.example.invalid');
   assert.doesNotMatch(JSON.stringify(remote),/private|fixture-key/);
   assert.equal(calls.length,count);
  });

  await t.test('语音计量保留同一房间当天剩余的普通任务额度',async context=>{
   integrations(true);
   const {policy,prior,ordinary,charged}=trackCalls(context);
   const before=ordinary();
   const limit=policy.configure({...prior,maxRuns:1,dailyCalls:before+1},prior.revision);
   const voice=await launch();
   try{
    await voice(draft);
    await voice({...draft,sequence:2});
   }finally{await voice({action:'stop'});}
   assert.equal(ordinary(),before);
   assert.equal(charged(),2);
   policy.reserveCall({calls:0},limit,false);
   assert.equal(ordinary(),before+1);
   assert.throws(()=>policy.reserveCall({calls:0},limit,false),/team_budget_exhausted/);
   assert.equal(charged(),2);
  });

  await t.test('voice drafting without screen permission fences late and early interrupts and stays out of the chat',async()=>{
   await api.assistPreferences({...enable,expectedRevision:2,enabled:false,continuous:false,notes:false});
   integrations(false);
   await assert.rejects(call(route,{action:'inspect',...target}),/assist_opt_in/);
   const view=await call(route,voiceTarget);
   assert.deepEqual(view,{ok:true,asr:new URL(baseUrl).origin,provider:new URL(baseUrl).origin,model:'fixture',streaming:false,stamp:view.stamp});
   const voice=await launch();
   await assert.rejects(voice({action:'voiceAudio',packet:{action:'start'}}),/assist_invalid/);
   await assert.rejects(voice({...recordingPacket,packet:{...recordingPacket.packet,id:randomUUID(),
    audioBase64:Buffer.alloc(46).toString('base64')}}),/voice_audio_invalid/);
   assert.deepEqual(await voice(recordingPacket),{ok:true,text:'核实范围'});
   await assert.rejects(voice(recordingPacket),/voice_stream_closed/);
   await voice(interrupt);
   await assert.rejects(voice(draft),/assist_stale/);
   await assert.rejects(voice(interrupt),/assist_stale/);
   const initial=await voice({...draft,sequence:2});
   assert.equal((initial.answer as any).draft,answer.draft);
   await voice({...interrupt,sequence:2});
   badReply=true;
   await assert.rejects(voice({...draft,sequence:3}),/assist_model/);
   badReply=false;
   await voice({...interrupt,sequence:3});
   const previous={suggestion:'仅给建议',tradeoff:'待客户确认',draft:'保留的上轮草稿',question:draft.question};
   await voice({...draft,sequence:4,question:'改成明天',previous});
   assert.equal(calls.at(-1).tools?.length??0,0);
   assert.match(JSON.stringify(calls.at(-1)),/保留的上轮草稿/);
   assert.doesNotMatch(JSON.stringify(calls.at(-1)),/data:image|仅可见的文字|fixture-key/);
   await voice({action:'stop'});
   await assert.rejects(voice({...draft,sequence:5}),/assist_expired/);
   assert.deepEqual(await history(),before);
  });

  await t.test('cancelling a WAV before or during transcription never delays its replacement',async()=>{
   const voice=await launch();
   const clip=()=>({action:'voiceAudio',packet:{...recordingPacket.packet,id:randomUUID()}});
   const cancel=(input:ReturnType<typeof clip>)=>voice({action:'voiceAudio',packet:{action:'cancel',id:input.packet.id}});
   const early=clip(),active=clip();
   await cancel(early);
   await assert.rejects(voice(early),/voice_stream_closed/);
   let resume!:()=>void,ready!:()=>void;
   const pending=new Promise<void>(done=>{resume=done;}),started=new Promise<void>(done=>{ready=done;});
   beforeRecognition=async()=>{ready();await pending;};
   const old=assert.rejects(voice(active),/assist_cancelled/);
   try{
    await started;
    await cancel(early);
    await assert.rejects(voice(clip()),/voice_stream_busy/);
    await cancel(active);
    beforeRecognition=async()=>{};
    await old;
    assert.deepEqual(await voice(clip()),{ok:true,text:'核实范围'});
    await assert.rejects(voice(active),/voice_stream_closed/);
   }finally{resume();await voice({action:'stop'});}
  });

  await t.test('the desktop voice bar carries only accepted drafts through the authenticated host',async()=>{
   const bar=new VoiceBar(call);
   const invoke=(request:object):Promise<any>=>bar.invoke(target,request);
   try{
    const {stamp}=await invoke({action:'inspect'});
    const {id}=await invoke({action:'begin',stamp,confirmed:true});
    await invoke({action:'heartbeat',id});
    const {text}=await invoke({action:'audio',id,packet:recordingPacket.packet});
    assert.equal(text,'核实范围');
    const first=await invoke({action:'draft',id,sequence:1,question:text});
    assert.equal(first.answer.draft,answer.draft);
    await invoke({action:'accept',id,sequence:1});
    await invoke({action:'draft',id,sequence:2,question:'作废的口述'});
    await invoke({action:'interrupt',id,sequence:2});
    await invoke({action:'draft',id,sequence:3,question:'改成周四'});
    const message=JSON.stringify(calls.at(-1));
    assert.match(message,/请确认模块/);assert.match(message,/改成周四/);
    assert.doesNotMatch(message,/作废的口述|data:image|仅可见的文字/);
    await invoke({action:'stop',id});
    assert.equal(bar.occupied,false);
    await assert.rejects(invoke({action:'accept',id,sequence:3}),/assist_expired/);
    assert.deepEqual(await history(),before);
   }finally{bar.close();}
  });

  await t.test('控制租约校验窗口授权和转写，仅对最终口述按序给出经过约束的单步计划',async controlTest=>{
   const inspect={...voiceTarget,control:true};
   const setting=async(continuous:boolean)=>api.assistPreferences({...enable,continuous,expectedRevision:(await api.assistPreferences()).revision});
   const start=async(followFront=false)=>{
    const {stamp}=await call(route,inspect);
    const auth=authorize();
    const lease=await call(route,{...auth,...target,action:'beginVoice',control:true,stamp,confirmed:true,...(followFront?{followFront:true}:{})});
    assert.equal(lease.localNavigation,true);
    return (request:object)=>call(route,{...auth,...request});
   };
   const controls=[{id:7,role:'AXButton',label:'查看明细',actions:['click']}];
   const frame={action:'controlStep',sequence:1,step:1,app:'项目',controls,png:png.toString('base64'),results:[],controlId:randomUUID()};
   const stopTurn={...interrupt,kind:'controlStep'};
   const changeWindow={action:'changeVoiceWindow',sequence:0};
   const clip=(sequence:number)=>({...recordingPacket,sequence,packet:{...recordingPacket.packet,id:randomUUID()}});
   const click=JSON.stringify({action:'click',id:7});
   const reply=JSON.stringify({action:'answer',text:'明细已显示'});
   const failedPlan=(value:any,count:number,outage=false)=>{
    const reported=count-Number(outage);
    assert.ok(Number.isSafeInteger(value.metrics.modelMs)&&value.metrics.modelMs>=0);
    assert.deepEqual(value,{ok:true,controlError:outage?'assist_control_provider':'assist_control_protocol',
     metrics:{calls:count,corrected:count===2,modelMs:value.metrics.modelMs,usageReported:!outage,
      inputTokens:13*reported,outputTokens:4*reported}});
   };
   const ordinary=await launch();
   await assert.rejects(ordinary(changeWindow),/assist_invalid/);
   await assert.rejects(ordinary(clip(1)),/assist_invalid/);
   await assert.rejects(ordinary({...recordingPacket,tentative:true}),/assist_invalid/);
   await assert.rejects(ordinary(frame),/assist_invalid/);
   await assert.rejects(ordinary(stopTurn),/assist_stale/);
   await ordinary({action:'stop'});
   integrations(true);
   await assert.rejects(call(route,inspect),/assist_opt_in/);
   await setting(false);
   await assert.rejects(call(route,inspect),/assist_opt_in/);
   await setting(true);
   integrations(false);
   await assert.rejects(call(route,inspect),/assist_disabled/);
   integrations(true,{asrEnabled:false});
   await assert.rejects(call(route,inspect),/voice_asr_unconfigured/);
   integrations(true,{defaultProfileId:'speech',profiles:{speech:{provider:'whisper',model:'private',baseUrl:'https://speech.example.invalid/hidden'}}});
   const remote=await call(route,inspect);
   assert.equal(remote.asr,'https://speech.example.invalid');assert.doesNotMatch(JSON.stringify(remote),/hidden|private/);
   integrations(true);
   await assert.rejects(call(route,{...inspect,roomId:other.roomId,botId:other.bot.id}),/assist_no_vision/);
   await assert.rejects(hostRequest(root,'kteam-companion',route,inspect),/user_action_required/);
   const voiceInfo=await call(route,voiceTarget),controlInfo=await call(route,inspect);
   const begin={...target,...authorize(),action:'beginVoice',confirmed:true};
   await assert.rejects(call(route,{...begin,stamp:voiceInfo.stamp,control:true}),/assist_changed/);
   await assert.rejects(call(route,{...begin,stamp:controlInfo.stamp}),/assist_changed/);
   await assert.rejects(call(route,{...begin,stamp:controlInfo.stamp,control:true,confirmed:false}),/assist_invalid/);
   await controlTest.test('语音条持续心跳可静默等待，停止、断联、撤权仍生效，普通看屏仍有期限',async()=>{
    const db=new TeamStore(root),stopped:string[]=[];
    let clock=0;
    const local=new ScreenAssistHost(f.upstream,db,new TeamCoordinator(f.upstream,db,host!.epoch),id=>stopped.push(id),()=>clock);
    const initial=calls.length;
    const open=async(options:object)=>{
     const auth=authorize();
     await local.invoke({...target,...auth,...options});
     const invoke=(action:string)=>local.invoke({...auth,action});
     const pulse=async(times:number)=>{
      for(let i=0;i<times;i++){clock+=2500;await invoke('heartbeat');}
     };
     return {auth,invoke,pulse};
    };
    try{
     const voice={action:'beginVoice',confirmed:true,stamp:voiceInfo.stamp};
     const live=await open({...voice,control:true,stamp:controlInfo.stamp});
     await live.pulse(241);
     assert.equal(stopped.length,0);
     await assert.rejects(local.invoke({...live.auth,key:randomUUID(),action:'heartbeat'}),/assist_expired/);
     await live.invoke('stop');
     await assert.rejects(live.invoke('heartbeat'),/assist_expired/);
     const dictation=await open(voice);
     await dictation.pulse(25);
     clock+=3000;
     await assert.rejects(dictation.invoke('heartbeat'),/assist_expired/);
     const revoked=await open(voice);
     integrations(true,{asrEnabled:false});
     await assert.rejects(revoked.invoke('heartbeat'),/assist_changed/);
     integrations(true);
     await assert.rejects(revoked.invoke('heartbeat'),/assist_expired/);
     const rebound=await open(voice),path=join(modelRoot,'config.json'),saved=readFileSync(path);
     try{
      const changed=JSON.parse(saved.toString());
      changed.models.fixture.model='replacement';
      writeFileSync(path,JSON.stringify(changed));
      await assert.rejects(rebound.invoke('heartbeat'),/assist_changed/);
     }finally{writeFileSync(path,saved);}
     await assert.rejects(rebound.invoke('heartbeat'),/assist_expired/);
     const screen={action:'begin',continuous:false,stamp:(await call(route,{action:'inspect',...target})).stamp};
     const idle=await open(screen);
     await idle.pulse(23);clock+=2500;
     await assert.rejects(idle.invoke('heartbeat'),/assist_expired/);
     const extended=await open(screen);
     for(let i=0;i<12;i++){await extended.pulse(19);await extended.invoke('extend');}
     await extended.pulse(11);clock+=2500;
     await assert.rejects(extended.invoke('heartbeat'),/assist_expired/);
     assert.deepEqual(stopped,[live,dictation,revoked,rebound,idle,extended].map(s=>s.auth.assistId));
     assert.equal(calls.length,initial);
    }finally{local.close();db.close();integrations(true);}
   });
   await controlTest.test('切窗只在空闲时生效，保留录音防重和序号，隔离旧画面和指令',async()=>{
    const session=await start(),client=new VoiceMedia();
    try{
     await assert.rejects(session({...changeWindow,key:randomUUID()}),/assist_expired/);
     await assert.rejects(session({...changeWindow,app:'其他'}),/assist_invalid/);
     await assert.rejects(session({...changeWindow,sequence:1}),/assist_stale/);
     assert.deepEqual(await session(changeWindow),{ok:true});
     const original=clip(1);
     beforeRecognition=async()=>{await assert.rejects(session(changeWindow),/assist_busy/);};
     const first={...frame,controlId:(await session(original)).controlId};
     beforeRecognition=async()=>{};
     await assert.rejects(session(changeWindow),/assist_busy/);
     controlReply=click;
     assert.deepEqual((await session(first)).plan,JSON.parse(click));
     await assert.rejects(session(changeWindow),/assist_stale/);
     await client.offer(async offer=>mediaSignal.parse((await session({action:'voiceMedia',offer})).answer));
     for(let i=0;i<120&&!client.ready;i++)await new Promise(done=>setTimeout(done,20));
     const oldPicture=await client.send('screen',png);
     assert.ok(oldPicture);
     assert.deepEqual(await session({...changeWindow,sequence:1}),{ok:true});
     await assert.rejects(session({...first,step:2,results:['旧窗口结果']}),/assist_stale/);
     await assert.rejects(session(clip(1)),/assist_stale/);
     await assert.rejects(session({...original,sequence:2}),/voice_stream_closed/);
     assert.deepEqual(await session({...changeWindow,sequence:1}),{ok:true});
     const second={...frame,app:'清单',sequence:2,controlId:(await session(clip(2))).controlId};
     await assert.rejects(session({...second,previous:{question:'旧窗口',suggestion:'',tradeoff:'',draft:''}}),/assist_invalid/);
     assert.equal((await session({...second,png:undefined,navigationOnly:true})).needsFrame,true);
     await assert.rejects(session({...changeWindow,sequence:1}),/assist_busy/);
     assert.equal((await session({...second,png:oldPicture})).mediaMissing,true);
     controlReply=reply;
     assert.deepEqual((await session(second)).plan,JSON.parse(reply));
     assert.doesNotMatch(JSON.stringify(calls.at(-1)),/旧窗口/);
     assert.deepEqual(await session({...changeWindow,sequence:2}),{ok:true});
     await assert.rejects(session({...clip(3),tentative:true}),/assist_stale/);
    }finally{beforeRecognition=async()=>{};controlReply=undefined;client.close();await session({action:'stop'});}
   });
   const voice=await start();
   const rtc=new VoiceMedia();
   try{
    await rtc.offer(async offer=>{
     const result=await voice({action:'voiceMedia',offer});
     await assert.rejects(voice({action:'voiceMedia',offer}),/assist_invalid/);
     return mediaSignal.parse(result.answer);
    });
    for(let i=0;i<120&&!rtc.ready;i++)await new Promise(done=>setTimeout(done,20));
    assert.ok(rtc.ready);
    const firstCall=calls.length;
    await assert.rejects(voice(draft),/assist_invalid/);
    await assert.rejects(voice(frame),/assist_stale/);
    await assert.rejects(voice({...frame,question:'伪造口述'}),/assist_invalid/);
    await assert.rejects(voice({...frame,controls:[...controls,...controls]}),/assist_invalid/);
    await assert.rejects(voice({...frame,controls:[{...controls[0],pid:1}]}),/assist_invalid/);
    await assert.rejects(voice({...frame,step:8}),/assist_invalid/);
    await assert.rejects(voice(recordingPacket),/assist_invalid/);
    await assert.rejects(voice(clip(2)),/assist_stale/);
    const audio=clip(1);
    const audioRef=await rtc.send('audio',Buffer.from(audio.packet.audioBase64,'base64'));
    assert.ok(audioRef);
    const receipt=await voice({...audio,packet:{...audio.packet,audioBase64:audioRef}});
    assert.equal(receipt.text,'核实范围');assert.ok(receipt.controlId);
    const first={...frame,controlId:receipt.controlId};
    await voice(stopTurn);
    await assert.rejects(voice(first),/assist_stale/);
    await assert.rejects(voice({...first,sequence:2}),/assist_stale/);
    await assert.rejects(voice(clip(1)),/assist_stale/);
    const discarded=clip(2),cancelled=await voice(discarded);
    const cancelClip={action:'voiceAudio',packet:{action:'cancel',id:discarded.packet.id}};
    await voice(cancelClip);
    await assert.rejects(voice({...frame,sequence:2,controlId:cancelled.controlId}),/assist_stale/);
    const second={...frame,controlId:(await voice(clip(2))).controlId,sequence:2};
    await voice(cancelClip);
    await assert.rejects(voice({...second,controlId:first.controlId}),/assist_stale/);
    await assert.rejects(voice({...second,step:2}),/assist_stale/);
    assert.equal(calls.length,firstCall);
    controlReply=click;
    const picture=await rtc.send('screen',png);
    assert.ok(picture);
    assert.equal((await voice({...second,png:audioRef})).mediaMissing,true);
    assert.deepEqual((await voice({...second,png:picture})).plan,JSON.parse(click));
    assert.equal((await voice({...second,png:picture})).mediaMissing,true);
    assert.equal(calls.at(-1).tools?.length??0,0);
    const sent=JSON.stringify(calls.at(-1));
    assert.ok(sent.includes(frame.png));assert.match(sent,/核实范围/);assert.match(sent,/查看明细/);
    assert.ok(!sent.includes(String(second.controlId)));
    await assert.rejects(voice(second),/assist_stale/);
    const next={...second,step:2,results:['明细已展开']};
    await assert.rejects(voice({...next,app:'别的窗口'}),/assist_stale/);
    controlReply=reply;
    assert.deepEqual((await voice(next)).plan,JSON.parse(reply));
    await assert.rejects(voice(next),/assist_stale/);
    assert.match(JSON.stringify(calls.at(-1)),/明细已展开/);
    await voice({...stopTurn,sequence:2});
    const third={...frame,sequence:3,controlId:(await voice(clip(3))).controlId};
    controlReply=click;await voice(third);
    await voice({...stopTurn,sequence:3});
    await assert.rejects(voice({...third,step:2,results:['撤销']}),/assist_stale/);
    const fourth={...frame,sequence:4,controlId:(await voice(clip(4))).controlId};
    controlReply=JSON.stringify({action:'click',id:404});
    failedPlan(await voice(fourth),1);
    await assert.rejects(voice(fourth),/assist_stale/);
    let resume!:()=>void,ready!:()=>void;
    const pending=new Promise<void>(done=>{resume=done;}),started=new Promise<void>(done=>{ready=done;});
    beforeReply=async()=>{ready();await pending;};
    const fifth={...frame,sequence:5,controlId:(await voice(clip(5))).controlId};
    const old=assert.rejects(voice(fifth),/assist_cancelled/);
    try{
     await started;
     await assert.rejects(voice(fifth),/assist_stale/);
     await assert.rejects(voice({...changeWindow,sequence:5}),/assist_busy/);
     const replacement=await voice(clip(6));
     await voice({...stopTurn,sequence:5});
     beforeReply=async()=>{};controlReply=reply;
     assert.deepEqual((await voice({...frame,sequence:6,controlId:replacement.controlId})).plan,JSON.parse(reply));
    }finally{rtc.close();resume();await old;}
    const final=await voice(clip(7));
    await setting(false);
    await assert.rejects(voice({...frame,sequence:7,controlId:final.controlId}),/assist_expired/);
    assert.deepEqual(await history(),before);
   }finally{
    beforeReply=async()=>{};controlReply=undefined;
    await voice({action:'stop'});await setting(true);
   }

   await controlTest.test('打开会话只接受跟随前台的最终口述，不能伪造目标、改用应用授权或重放',async()=>{
    const prior=recognizedSpeech,initial=calls.length;
    const claim={action:'voiceConversation',sequence:1};
    try{
     recognizedSpeech='请打开青禾发给我的消息。';
     const pinned=await start();
     try{
      const {controlId}=await pinned(clip(1));
      await assert.rejects(pinned({...claim,controlId}),/assist_invalid/);
     }finally{await pinned({action:'stop'});}
     const run=await start(true);
     try{
      const {controlId}=await run(clip(1));
      const request={...claim,controlId};
      for(const extra of [{name:'别的会话'},{question:'切换到另一人'},{app:'其他应用'},{window:1},{approved:true}]){
       await assert.rejects(run({...request,...extra}),/assist_invalid/);
      }
      await assert.rejects(run({...request,sequence:2}),/assist_stale/);
      await assert.rejects(run({...request,controlId:randomUUID()}),/assist_stale/);
      await assert.rejects(run({...request,action:'voiceApplication'}),/assist_stale/);
      assert.deepEqual(await run(request),{ok:true,name:'青禾'});
      await assert.rejects(run(request),/assist_stale/);
      await assert.rejects(run({...frame,controlId}),/assist_stale/);
      await run({...changeWindow,sequence:1});
      recognizedSpeech='请打开日历。';
      const application={...claim,sequence:2,controlId:(await run(clip(2))).controlId};
      await assert.rejects(run(application),/assist_stale/);
      assert.deepEqual(await run({...application,action:'voiceApplication'}),{ok:true,name:'日历'});
      recognizedSpeech='不要打开青禾发给我的消息。';
      await assert.rejects(run({...claim,sequence:3,controlId:(await run(clip(3))).controlId}),/assist_stale/);
      assert.equal(calls.length,initial);
     }finally{await run({action:'stop'});}
    }finally{recognizedSpeech=prior;}
   });

   await controlTest.test('仅跟随前台的消息草稿可领取最终口述，拒绝自填收件人、正文、授权、重放及旁路',async()=>{
    const prior=recognizedSpeech,initial=calls.length;
    const claim={action:'voiceMessage',sequence:1};
    try{
     recognizedSpeech='给青禾发送一段文字消息，说午安！消息后面带上[测试]';
     const pinned=await start();
     try{await assert.rejects(pinned({...claim,controlId:(await pinned(clip(1))).controlId}),/assist_invalid/);}
     finally{await pinned({action:'stop'});}
     const run=await start(true);
     try{
      const request={...claim,controlId:(await run(clip(1))).controlId};
      for(const extra of [{name:'其他'},{text:'替换'},{message:{name:'其他',text:'替换'}},{approved:true},
       {send:true},{switchOnly:true},{followFront:true},{window:42}]){
       await assert.rejects(run({...request,...extra}),/assist_invalid/);
      }
      await assert.rejects(run({...request,sequence:2}),/assist_stale/);
      await assert.rejects(run({...request,controlId:randomUUID()}),/assist_stale/);
      await assert.rejects(run({...request,action:'voiceApplication'}),/assist_stale/);
      await assert.rejects(run({...request,action:'voiceConversation'}),/assist_stale/);
      assert.deepEqual(await run(request),{ok:true,message:{name:'青禾',text:'午安！[测试]'}});
      await assert.rejects(run(request),/assist_stale/);
      await assert.rejects(run({...frame,controlId:request.controlId}),/assist_stale/);
      await run({...changeWindow,sequence:1});
      recognizedSpeech='给星禾发个消息';
      assert.deepEqual(await run({...claim,sequence:2,controlId:(await run(clip(2))).controlId}),{ok:true,message:{name:'星禾'}});
      recognizedSpeech='发消息说明天见。';
      assert.deepEqual(await run({...claim,sequence:3,controlId:(await run(clip(3))).controlId}),{ok:true,message:{text:'明天见。'}});
      recognizedSpeech='发消息';
      const {controlId}=await run(clip(4));
      await assert.rejects(run({...claim,sequence:4,controlId}),/assist_stale/);
      const ordinary=await run({...frame,png:undefined,navigationOnly:true,sequence:4,controlId});
      assert.deepEqual(ordinary.plan,{action:'answer',text:manualSendHint});
      assert.equal(calls.length,initial);
     }finally{await run({action:'stop'});}
    }finally{recognizedSpeech=prior;}
   });

   await controlTest.test('普通单图规划请求 JSON 对象，未知动作不修正、不派发、不能借原转写重试',async t=>{
    const prior=recognizedSpeech,initial=calls.length;
    const {adapter}=await modelIdentity('fixture');
    const streams=t.mock.method(Object.getPrototypeOf(adapter) as {stream:(...args:any[])=>unknown},'stream');
    const run=await start(true);
    try{
     recognizedSpeech='请把列表向下滚动一点';
     controlReply=JSON.stringify({action:'unknown',id:8});
     const request={...frame,controlId:(await run(clip(1))).controlId,
      controls:[{id:8,role:'AXScrollArea',label:'列表',actions:['scroll']}]};
     failedPlan(await run(request),1);
     await assert.rejects(run(request),/assist_stale/);
     assert.equal(calls.length,initial+1);
     assert.equal(streams.mock.calls.length,1);
     const options=streams.mock.calls[0]!.arguments[3];
     assert.equal(options.responseFormat,'json_object');
     assert.equal(options.reasoningMode,'disabled');
     const body=calls.at(-1);
     assert.match(JSON.stringify(body),/请把列表向下滚动一点/);
     assert.ok(JSON.stringify(body).includes(frame.png));
     assert.equal(body.tools?.length??0,0);
     // The loopback gateway is not a provider with native JSON mode.
     assert.equal(body.response_format,undefined);
    }finally{recognizedSpeech=prior;controlReply=undefined;await run({action:'stop'});}
   });

   await controlTest.test('语音应用纠字只接续同一前台的未派发建议，打断不能重放，换窗后清除',async()=>{
    const prior=recognizedSpeech,initial=calls.length;
    try{
     recognizedSpeech='打开青期。';
     const pinned=await start();
     try{
      const {controlId}=await pinned(clip(1));
      await assert.rejects(pinned({action:'voiceApplicationHint',sequence:1,controlId}),/assist_invalid/);
     }finally{await pinned({action:'stop'});}
     for(const change of [true,false]){
      const run=await start(true);
      try{
       recognizedSpeech='打开青期。';
       const request={action:'voiceApplicationHint',sequence:1,controlId:(await run(clip(1))).controlId};
       await assert.rejects(run({...request,prior:'其他应用'}),/assist_invalid/);
       assert.deepEqual(await run(request),{ok:true,name:'青期'});
       await assert.rejects(run({...request,action:'voiceApplication'}),/assist_stale/);
       if(change)await run({...changeWindow,sequence:1});
       recognizedSpeech='其实棋盘的棋。';
       const result=await run({...clip(2),...(!change?{tentative:true}:{})});
       if(!change)await run({...stopTurn,sequence:1});
       assert.equal(result.spellingPrior,change?undefined:'青期');
       const repair={action:'voiceSpelling',sequence:2,controlId:result.controlId};
       await assert.rejects(run({...repair,name:'别的应用'}),/assist_invalid/);
       await assert.rejects(run({...repair,action:'voiceApplication'}),/assist_stale/);
       assert.deepEqual(await run(repair),change?{ok:true}:{ok:true,name:'青棋'});
       await assert.rejects(run(repair),/assist_stale/);
       assert.deepEqual(await run({...repair,sequence:3,controlId:(await run(clip(3))).controlId}),{ok:true});
      }finally{await run({action:'stop'});}
     }
     assert.equal(calls.length,initial);
    }finally{recognizedSpeech=prior;}
   });

   await controlTest.test('前台口述切换应用只消耗一次最终转写，起草短句不传图，复核前不得发第二步',async()=>{
    const prior=recognizedSpeech,initial=calls.length;
    try{
     recognizedSpeech='请打开日历。';
     const app={action:'voiceApplication',sequence:1};
     const pinned=await start();
     try{await assert.rejects(pinned({...app,controlId:(await pinned(clip(1))).controlId}),/assist_invalid/);}
     finally{await pinned({action:'stop'});}
     const run=await start(true);
     try{
      const open={...app,controlId:(await run(clip(1))).controlId};
      await assert.rejects(run({...open,name:'其他应用'}),/assist_invalid/);
      await assert.rejects(run({...open,controlId:randomUUID()}),/assist_stale/);
      assert.deepEqual(await run(open),{ok:true,name:'日历'});
      await assert.rejects(run(open),/assist_stale/);
      await run({...changeWindow,sequence:1});
      assert.equal(calls.length,initial);
      recognizedSpeech='请再输入栏里写行字。';
      const request={...frame,sequence:2,navigationOnly:true,png:undefined,controlId:(await run(clip(2))).controlId,
       controls:[{id:6,label:'备注',role:'AXTextArea',actions:['setText']}]};
      await assert.rejects(run({...app,sequence:2,controlId:request.controlId}),/assist_stale/);
      controlReply='愿你今天过得愉快。';
      const response=await run(request);
      assert.deepEqual(response.plan,{action:'setText',id:6,text:controlReply});
      assert.equal(response.finalAction,true);
      assert.equal(response.localNavigation,true);
      assert.equal(calls.length,initial+1);
      assert.doesNotMatch(JSON.stringify(calls.at(-1)),/data:image|备注|AXTextArea/);
      await assert.rejects(run(request),/assist_stale/);
      const second={...request,controls:[],step:2};
      await assert.rejects(run({...second,results:['已写入']}),/assist_stale/);
      const done=await run({...second,results:['将「备注」填写为「愿你今天过得愉快。」，已核对窗口变化']});
      assert.match(JSON.stringify(done.plan),/未提交/);
      assert.equal(calls.length,initial+1);
      recognizedSpeech='在输入框里写一句话';
      controlReply=click;
      const forged=await run({...request,sequence:3,controlId:(await run(clip(3))).controlId});
      assert.equal(forged.controlError,'assist_control_protocol');
      assert.equal(forged.plan,undefined);
      recognizedSpeech='请帮我启动计算器';
      assert.equal((await run({...app,sequence:4,controlId:(await run(clip(4))).controlId})).name,'计算器');
     }finally{await run({action:'stop'});}
    }finally{recognizedSpeech=prior;controlReply=undefined;}
   });

   const named=await start();
   try{
    const initial=calls.length;
    recognizedSpeech='请先点报价，再点合同';
    const request={...frame,controlId:(await named(clip(1))).controlId,
     controls:['报价','合同'].map((label,i)=>({...controls[0],role:'AXRadioButton',value:'未选中',id:i+1,label}))};
    const local=await named(request);
    assert.deepEqual(local.plan,{action:'click',id:1});
    assert.deepEqual(local.metrics,{calls:0,inputTokens:0,outputTokens:0,usageReported:true,corrected:false,modelMs:0});
    await assert.rejects(named(request),/assist_stale/);
    const next={...request,step:2,controls:[{...request.controls[1],id:4}]};
    await assert.rejects(named({...next,results:['跳过']}),/assist_stale/);
    const results=['点击「报价」，已核对窗口变化'];
    recognizedSpeech=' ';
    const silent={...clip(2),tentative:true};
    await assert.rejects(named(silent),/voice_no_speech/);
    await assert.rejects(named(silent),/voice_stream_closed/);
    recognizedSpeech='。 …';
    const noise=await named({...clip(2),tentative:true});
    assert.equal(noise.text,'');
    assert.equal(noise.controlId,undefined);
    await assert.rejects(named({action:'voiceAudio',tentative:true,packet:{action:'cancel',id:silent.packet.id}}),/assist_invalid/);
    assert.deepEqual((await named({...next,results})).plan,{action:'click',id:4});
    const receipt=await named({...next,step:3,controls:[],results:[...results,'点击「合同」，已核对窗口变化']});
    assert.deepEqual(receipt.plan,{action:'answer',text:'已逐步核对 2 步操作。「报价」 → 「合同」'});
    await assert.rejects(named({...next,results}),/assist_stale/);
    assert.equal(calls.length,initial);
   }finally{recognizedSpeech='核实范围';await named({action:'stop'});}

   await controlTest.test('后台额度已用完时，本地预热、控件选择与回退仍须授权、计量且单次派发',async localTest=>{
    const {charged}=exhaustCalls(localTest);
    const probe='/v1/model-settings/test-local';
    const settings=await api.modelSettings();
    const testInput={expectedRevision:settings.revision,modelId:'local-picker'};
    await assert.rejects(hostRequest(root,'kteam-companion',probe,testInput),/user_action_required/);
    await assert.rejects(api.testLocalModel({...testInput,expectedRevision:'old'}),/model_settings_changed/);
    await assert.rejects(api.testLocalModel({...testInput,modelId:'remote'}),/local_model_unavailable/);
    await assert.rejects(call(probe,{...testInput,baseUrl:'https://invalid.example',text:'override'}),/model_settings_input_invalid/);
    assert.equal(picks.length,0);
    assert.equal((await api.testLocalModel(testInput)).ok,true);
    assert.equal(picks.length,1);
    const select=async(enabled:boolean,modelId='local-picker')=>api.assistPreferences({...enable,
     expectedRevision:(await api.assistPreferences()).revision,localModel:{enabled,modelId}});
    await assert.rejects(select(true,'remote'),/local_model_unavailable/);
    await assert.rejects(select(true,'missing'),/local_model_unavailable/);
    const on=await select(true);
    assert.deepEqual((await setting(true)).localModel,on.localModel);
    const options=[{id:4,role:'AXRadioButton',label:'季度趋势',value:'未选中',actions:['click']},
     {id:7,role:'AXRadioButton',label:'年度统计',value:'未选中',actions:['click']},
     {id:9,role:'AXTextField',label:'内部备注',value:'已有正文',actions:['setText']}];
    const previous={question:'上轮问题',suggestion:'上轮',tradeoff:'内容',draft:'草稿'};
    const pick=async(run:Awaited<ReturnType<typeof start>>,sequence:number,withHistory=sequence>1)=>{
     const controlId=(await run(clip(sequence))).controlId;
     const next={...frame,sequence,controlId,controls:options,...(withHistory?{previous}:{})};
     const {png:_png,...scene}=next;
     assert.equal((await run({...scene,navigationOnly:true})).needsFrame,true);
     const result=await run(next);
     await assert.rejects(run(next),/assist_stale/);
     return result;
    };
    recognizedSpeech='请切换到用于按年汇总的选项卡。';
    controlReply=click;
    const preparations=()=>{
     try{
      return readFileSync(join(root,'voice-preparation.jsonl'),'utf8').trim().split('\n')
       .filter(Boolean).map(line=>JSON.parse(line));
     }catch(error){
      if((error as NodeJS.ErrnoException).code==='ENOENT')return [];
      throw error;
     }
    };
    const until=async(ready:()=>boolean)=>{
     const end=Date.now()+2000;
     while(!ready()&&Date.now()<end)await new Promise(resolve=>setTimeout(resolve,10));
     assert.ok(ready());
    };
    const warm=async(session:Awaited<ReturnType<typeof start>>,rounds:number)=>{
     const count=picks.length,sent=calls.length,logged=preparations().length;
     let release!:()=>void;
     const hold=new Promise<void>(resolve=>{release=resolve;});
     beforePick=()=>hold;
     try{
      // The member's plan must finish while the loopback response is still withheld.
      for(let sequence=1;sequence<=rounds;sequence++){
       const result=await pick(session,sequence);
       assert.deepEqual(result.plan,JSON.parse(click));
       assert.partialDeepStrictEqual(result.metrics,{localModelSkipped:1,calls:1,inputTokens:13,outputTokens:4,usageReported:true});
       assert.equal(calls.length,sent+sequence);
       await until(()=>picks.length>count);
       assert.equal(picks.length,count+1);
       assert.deepEqual(picks[count],{model:'local-text',stream:false,temperature:0,max_tokens:1,
        messages:[{role:'user',content:'.'}]});
       assert.equal(preparations().length,logged);
       await session({...stopTurn,sequence});
      }
     }finally{beforePick=async()=>{};release();}
     await until(()=>preparations().length>logged);
     const rows=preparations().slice(logged);
     assert.equal(rows.length,1);
     assert.partialDeepStrictEqual(rows[0],{visionStartMs:0,prepareCalls:1,prepareFailed:0,
      prepareUsageReported:1,prepareInputTokens:15,prepareOutputTokens:5});
     assert.ok(Number.isFinite(rows[0].atMs)&&rows[0].atMs>0&&Number.isFinite(rows[0].prepareMs));
     assert.ok(Object.values(rows[0]).every(Number.isFinite));
     assert.equal(picks.length,count+1);
    };
    const run=await start();
    try{
     await warm(run,2);
     const initial=calls.length;
     for(const seq of [3,4]){
      const result=await pick(run,seq,seq===4);
      assert.deepEqual(result.plan,JSON.parse(click));
      assert.partialDeepStrictEqual(result.metrics,{calls:1,inputTokens:15,outputTokens:5,usageReported:true});
      assert.equal(picks.length,seq);
      assert.equal(calls.length,initial);
      const payload=picks.at(-1);
      assert.deepEqual(JSON.parse(payload.messages[1].content),{question:recognizedSpeech,
       controls:[{id:4,label:'季度趋势'},{id:7,label:'年度统计'}]});
      assert.doesNotMatch(JSON.stringify(payload),/已有正文|上轮|项目|工具|image_url|fixture-key/);
      await run({...stopTurn,sequence:seq});
     }
     pickerContent='{"id":0}';
     const priorCharges=charged();
     const abstain=await pick(run,5);
     assert.deepEqual(abstain.plan,JSON.parse(click));
     assert.partialDeepStrictEqual(abstain.metrics,{calls:2,inputTokens:28,outputTokens:9,usageReported:true});
     assert.equal(calls.length,initial+1);
     assert.equal(charged(),priorCharges+2);
     await run({...stopTurn,sequence:5});
     pickerContent='{"id":9}';
     assert.partialDeepStrictEqual(await pick(run,6),{metrics:{calls:2}});
     assert.equal(calls.length,initial+2);
     await run({...stopTurn,sequence:6});
     const total=picks.length;
     assert.partialDeepStrictEqual(await pick(run,7),{metrics:{calls:1}});
     assert.equal(calls.length,initial+3);
     assert.equal(picks.length,total);
    }finally{await run({action:'stop'});}
    try{
     await select(false);
     const off=await start(),count=picks.length;
     try{assert.partialDeepStrictEqual(await pick(off,1),{metrics:{calls:1}});assert.equal(picks.length,count);}
     finally{await off({action:'stop'});}
     await select(true);
     const cancel=await start();
     try{
      pickerContent='{"id":7}';
      await warm(cancel,1);
      const priorCalls=calls.length,priorPicks=picks.length;
      const selection=recognizedSpeech;
      recognizedSpeech='有人问假如我按下筛选按钮会怎样？';
      controlReply=reply;
      pickerContent='仅显示满足条件的条目';
      const read=await pick(cancel,2);
      assert.deepEqual(read.plan,{action:'answer',text:'通常会仅显示满足条件的条目。未操作。'});
      assert.partialDeepStrictEqual(read.metrics,{calls:1,localModelCalls:1,localReadCalls:1,localModelFallbacks:0,
       inputTokens:15,outputTokens:5,usageReported:true});
      assert.equal(calls.length,priorCalls);
      assert.equal(picks.length,priorPicks+1);
      assert.deepEqual(JSON.parse(picks.at(-1).messages[1].content),{question:'如果按下筛选按钮会怎样？'});
      assert.doesNotMatch(JSON.stringify(picks.at(-1)),/上轮|已有正文|内部备注|年度统计|image_url|fixture-key/);
      pickerContent='0';
      const uncertain=await pick(cancel,3);
      assert.deepEqual(uncertain.plan,JSON.parse(reply));
      assert.partialDeepStrictEqual(uncertain.metrics,{calls:2,localModelCalls:1,localReadCalls:1,localModelFallbacks:1,
       inputTokens:28,outputTokens:9,usageReported:true});
      assert.equal(calls.length,priorCalls+1);
      recognizedSpeech='客户姓名李四问如果点击筛选按钮会怎样？';
      const visualRead=await pick(cancel,4);
      assert.deepEqual(visualRead.plan,JSON.parse(reply));
      assert.equal(calls.length,priorCalls+2);
      assert.equal(picks.length,priorPicks+2);
      recognizedSpeech=selection;
      pickerContent='{"id":7}';
      controlReply=click;
      const sent=calls.length,count=picks.length;
      let unblock!:()=>void,ready!:()=>void;
      const started=new Promise<void>(resolve=>{ready=resolve;});
      const block=new Promise<void>(resolve=>{unblock=resolve;});
      beforePick=async()=>{ready();await block;};
      const pending=assert.rejects(pick(cancel,5),/assist_cancelled|assist_changed|assist_expired/);
      try{
       await Promise.race([started,pending.then(()=>assert.fail('未收到本地选择请求'))]);
       assert.equal(picks.length,count+1);
       assert.equal(JSON.parse(picks[count].messages[1].content).question,recognizedSpeech);
       await cancel({...stopTurn,sequence:5});
       await pending;
       assert.equal(calls.length,sent);
      }finally{unblock();beforePick=async()=>{};}
     }finally{await cancel({action:'stop'});}

     await localTest.test('启动预热必须有本机授权、一次独立计量，首次真实请求复用，重启有冷却时间',async()=>{
      const sent=calls.length,count=picks.length,logged=preparations().length;
      const off=await select(false);
      const request={action:'prepareLocal',id:randomUUID(),...target,expectedRevision:off.revision};
      await call(route,request);
      await assert.rejects(hostRequest(root,'kteam-companion',route,request),/user_action_required/);
      await assert.rejects(call(route,{...request,prompt:'任意文字'}),/assist_invalid/);
      const enabled=await select(true);
      await call(route,request);
      assert.equal(picks.length,count);
      const active={...request,expectedRevision:enabled.revision};
      const priorCharges=charged();
      await Promise.all([call(route,active),call(route,{...active,id:randomUUID()})]);
      assert.equal(picks.length,count+1);
      assert.equal(charged(),priorCharges+1);
      assert.deepEqual(picks.at(-1),{model:'local-text',stream:false,temperature:0,max_tokens:1,
       messages:[{role:'user',content:'准备界面协作，只回复好。'}]});
      assert.equal(preparations().length,logged+1);
      assert.partialDeepStrictEqual(preparations().at(-1),{prepareStartup:1,prepareCalls:1,prepareFailed:0,
       prepareUsageReported:1,prepareInputTokens:15,prepareOutputTokens:5});
      const reuse=await start();
      try{
       const answer=await pick(reuse,1);
       assert.deepEqual(answer.plan,JSON.parse(click));
       assert.partialDeepStrictEqual(answer.metrics,{localModelCalls:1,localModelFallbacks:0,calls:1});
       assert.equal(preparations().length,logged+1);
      }finally{await reuse({action:'stop'});}
      // Change the revision to discard all in-memory readiness.
      const fresh=await select(true);
      await call(route,{...request,id:randomUUID(),expectedRevision:fresh.revision});
      assert.equal(picks.length,count+2);
      assert.equal(calls.length,sent);
     });

     await localTest.test('在途启动准备可撤销，真实控制会话不等待预热，旧取消无效',async()=>{
      const isolated=new TeamStore(root);
      try{
       for(const mode of ['cancel','begin']){
        // Simulate expiry in this test's private store.
        isolated.setState('voice-startup-preparation-at',Date.now()-61000);
        const enabled=await select(true);
        const request={action:'prepareLocal',id:randomUUID(),...target,expectedRevision:enabled.revision};
        const sent=calls.length,count=picks.length,logged=preparations().length;
        let release!:()=>void;
        const held=new Promise<void>(done=>{release=done;});
        beforePick=()=>held;
        const pending=call(route,request);
        try{
         await until(()=>picks.length===count+1);
         await call(route,{action:'cancelLocalPreparation',id:randomUUID()});
         assert.equal(preparations().length,logged);
         if(mode==='cancel')await call(route,{action:'cancelLocalPreparation',id:request.id});
         else{
          const live=await start();
          await live({action:'stop'});
         }
         await until(()=>preparations().length===logged+1);
         await pending;
         assert.partialDeepStrictEqual(preparations().at(-1),{prepareStartup:1,prepareFailed:1,
          prepareCancelled:1,prepareUsageReported:0});
         assert.equal(calls.length,sent);
        }finally{release();beforePick=async()=>{};await pending;}
       }
      }finally{isolated.close();}
     });
    }finally{
     pickerContent='{"id":7}';recognizedSpeech='核实范围';controlReply=undefined;
     await select(false);
    }
   });

   const quick=await start();
   try{
    const initial=calls.length;
    recognizedSpeech='点击查看明细';
    const {png:picture,...scene}=frame;
    const probe={...scene,navigationOnly:true,controlId:(await quick(clip(1))).controlId};
    await assert.rejects(quick({...scene,controlId:probe.controlId}),/assist_invalid/);
    await assert.rejects(quick({...probe,png:picture}),/assist_invalid/);
    await assert.rejects(quick({...probe,plan:JSON.parse(click)}),/assist_invalid/);
    await assert.rejects(quick({...probe,controls:[{...controls[0],label:'删除'}]}),/assist_invalid/);
    await assert.rejects(quick({...probe,controlId:randomUUID()}),/assist_stale/);
    const result=await quick(probe);
    assert.partialDeepStrictEqual(result,{localNavigation:true,finalAction:true,metrics:{calls:0},plan:JSON.parse(click)});
    await assert.rejects(quick({...frame,controlId:probe.controlId}),/assist_stale/);
    const receipt={...probe,step:2,controls:[],results:['点击「查看明细」，已核对窗口变化']};
    assert.partialDeepStrictEqual(await quick(receipt),{localNavigation:true,finalAction:false,plan:{action:'answer'}});
    await assert.rejects(quick(receipt),/assist_stale/);
    recognizedSpeech='这个窗口里有什么';
    const visual={...frame,sequence:2,controlId:(await quick(clip(2))).controlId};
    const request={...probe,sequence:2,controlId:visual.controlId};
    assert.deepEqual(await quick(request),{ok:true,needsFrame:true});
    await assert.rejects(quick(request),/assist_stale/);
    await assert.rejects(quick({...visual,controls:[]}),/assist_stale/);
    assert.equal(calls.length,initial);
    controlReply=reply;
    assert.deepEqual((await quick(visual)).plan,JSON.parse(reply));
    await assert.rejects(quick(visual),/assist_stale/);
    const cancelled={...request,sequence:3,controlId:(await quick(clip(3))).controlId};
    assert.deepEqual(await quick(cancelled),{ok:true,needsFrame:true});
    await quick({...stopTurn,sequence:3});
    await assert.rejects(quick({...frame,sequence:3,controlId:cancelled.controlId}),/assist_stale/);
    assert.equal(calls.length,initial+1);
   }finally{recognizedSpeech='核实范围';controlReply=undefined;await quick({action:'stop'});}

   const probing=await start();
   try{
    const old={...frame,controlId:(await probing(clip(1))).controlId};
    let resume!:()=>void,ready!:()=>void;
    const pending=new Promise<void>(done=>{resume=done;}),started=new Promise<void>(done=>{ready=done;});
    beforeReply=async()=>{ready();await pending;};
    controlReply=click;
    const response=assert.rejects(probing(old),/assist_cancelled/);
    try{
     await started;
     recognizedSpeech='';
     await assert.rejects(probing({...clip(2),tentative:true}),/voice_no_speech/);
     recognizedSpeech='停';
     const correction=await probing({...clip(2),tentative:true});
     assert.ok(correction.controlId);
     await response;
     await probing(stopTurn);
     const corrected={...frame,sequence:2,controlId:correction.controlId};
     assert.deepEqual((await probing(corrected)).plan,{action:'answer',text:'已停止本轮，不会继续操作。'});
     await assert.rejects(probing(corrected),/assist_stale/);
    }finally{resume();}
   }finally{
    beforeReply=async()=>{};recognizedSpeech='核实范围';controlReply=undefined;
    await probing({action:'stop'});
   }

   // Only the unissued plan is correctable. A repeated action or its outcome is never replayed.
   const correcting=await start();
   try{
    let sequence=0;
    recognizedSpeech='请点击右上角的按钮';
    for(const initialOutput of [reply,'{"action":"click","id":','先前响应中的唯一标记，请改为授权']){
     const id=(await correcting(clip(++sequence))).controlId;
     const request={...frame,sequence,controlId:id};
     const initial=calls.length;
     beforeReply=async()=>{controlReply=calls.length===initial+1?initialOutput:click;};
     const result=await correcting(request);
     assert.deepEqual(result.plan,JSON.parse(click));
     assert.partialDeepStrictEqual(result.metrics,{corrected:true,calls:2});
     assert.equal(calls.length,initial+2);
     const corrected=JSON.stringify(calls.at(-1));
     assert.match(corrected,/请点击右上角的按钮/);
     assert.doesNotMatch(corrected,/明细已显示|先前响应中的唯一标记/);
     assert.ok(corrected.includes(frame.png));
     assert.equal(calls.at(-1).tools?.length??0,0);
     await assert.rejects(correcting(request),/assist_stale/);
     assert.equal(calls.length,initial+2);
     await correcting({...stopTurn,sequence});
    }
    beforeReply=async()=>{};
    for(const [output,count] of [[reply,2],['{"action":"click","id":',2],['抱歉，不能执行此操作。',1]] as const){
     controlReply=output;
     const request={...frame,sequence:++sequence,controlId:(await correcting(clip(sequence))).controlId};
     const prior=calls.length;
     failedPlan(await correcting(request),count);
     await assert.rejects(correcting(request),/assist_stale/);
     assert.equal(calls.length,prior+count);
    }
    // A failed follow-up must not reissue a step that the desktop already verified.
    const first={...frame,sequence:++sequence,controlId:(await correcting(clip(sequence))).controlId};
    controlReply=click;
    assert.deepEqual((await correcting(first)).plan,JSON.parse(click));
    const after={...first,step:2,results:['明细已展开'],controls:[]};
    controlReply='{';
    const prior=calls.length;
    failedPlan(await correcting(after),2);
    assert.match(JSON.stringify(calls.at(-1)),/明细已展开/);
    await assert.rejects(correcting(first),/assist_stale/);
    await assert.rejects(correcting(after),/assist_stale/);
    await assert.rejects(correcting({...after,step:3,results:['明细已展开','伪造回执']}),/assist_stale/);
    assert.equal(calls.length,prior+2);
    controlReply=reply;
    recognizedSpeech='请问这个按钮在哪里';
    const restored=await correcting({...frame,sequence:++sequence,controlId:(await correcting(clip(sequence))).controlId});
    assert.partialDeepStrictEqual(restored.metrics,{calls:1,corrected:false});
    assert.deepEqual(restored.plan,JSON.parse(reply));
   }finally{
    beforeReply=async()=>{};recognizedSpeech='核实范围';controlReply=undefined;
    await correcting({action:'stop'});
   }

   // No automatic regeneration after duplicate keys or a failed HTTP request.
   const recover=await start();
   try{
    let sequence=0;
    const next=async()=>{
     sequence++;
     return {...frame,sequence,controlId:(await recover(clip(sequence))).controlId};
    };
    for(const outage of [false,true]){
     const request=await next(),initial=calls.length;
     controlReply='{"action":"answer","action":"click","id":7}';
     providerDown=outage;
     failedPlan(await recover(request),1,outage);
     assert.equal(calls.length,initial+1);
     await assert.rejects(recover(request),/assist_stale/);
     await assert.rejects(recover({...request,step:2,results:['伪造结果']}),/assist_stale/);
     assert.equal(calls.length,initial+1);
     providerDown=false;controlReply=reply;
     assert.deepEqual((await recover(await next())).plan,JSON.parse(reply));
     assert.equal(calls.length,initial+2);
    }
    // A failed correction still reports the first response's known usage.
    const retry=await next(),started=calls.length;
    controlReply='{';
    beforeReply=async()=>{providerDown=calls.length===started+2;};
    failedPlan(await recover(retry),2,true);
    await assert.rejects(recover(retry),/assist_stale/);
    assert.equal(calls.length,started+2);
   }finally{beforeReply=async()=>{};providerDown=false;controlReply=undefined;await recover({action:'stop'});}

   await controlTest.test('语音多步、纠错和起草独立于后台次数上限，保留逐次计量和暂停保护',async over=>{
    const {policy,limit,charged}=exhaustCalls(over);
    const priorReceipts=new Set(policy.operations().map(o=>o.id));
    const limited=await start();
    try{
     const request={...frame,controlId:(await limited(clip(1))).controlId};
     const initial=calls.length;
     controlReply=click;
     await limited(request);
     assert.equal(calls.length,initial+1);
     controlReply=reply;
     const nextStep={...request,step:2,results:['已展开']};
     assert.deepEqual((await limited(nextStep)).plan,JSON.parse(reply));
     await assert.rejects(limited(nextStep),/assist_stale/);
     assert.equal(calls.length,initial+2);
     assert.equal(charged(),2);
     const next=await limited({...request,sequence:2,controlId:(await limited(clip(2))).controlId});
     assert.deepEqual(next.plan,JSON.parse(reply));
     const exhausted={...request,sequence:3,controlId:(await limited(clip(3))).controlId};
     controlReply='{';
     const total=calls.length;
     failedPlan(await limited(exhausted),2);
     assert.equal(calls.length,total+2);
     await assert.rejects(limited(exhausted),/assist_stale/);
     assert.equal(charged(),5);
    }finally{controlReply=undefined;await limited({action:'stop'});}
    const voice=await launch();
    try{
     await assert.rejects(voice({...draft,skipBudget:true}),/assist_invalid/);
     assert.equal(((await voice(draft)).answer as {draft:string}).draft,answer.draft);
     await assert.rejects(voice(draft),/assist_stale/);
     assert.equal(charged(),6);
     const receipts=policy.operations().filter(o=>!priorReceipts.has(o.id)&&o.jobId?.startsWith('assist:')&&o.roomId===roomId&&o.counted);
     assert.equal(receipts.length,6);
     assert.equal(new Set(receipts.map(o=>o.witness.attemptId)).size,6);
     const {jobId:id,witness}=receipts[0]!,budget={id,calls:1};
     policy.reserveVoiceCall(budget,limit,witness);
     assert.equal(budget.calls,1);
     assert.throws(()=>policy.reserveVoiceCall(budget,limit,{...witness,adapter:'other'}),/request_witness_changed/);
     policy.setState('all-work-paused',true);
     try{assert.throws(()=>policy.reserveVoiceCall(budget,limit),/team_paused/);}
     finally{policy.setState('all-work-paused',false);}
     assert.deepEqual(policy.settings(roomId),limit);
     policy.configure({...limit,paused:true},limit.revision);
     await assert.rejects(voice({...draft,sequence:2}),/assist_expired|assist_changed/);
     await assert.rejects(launch(),/team_paused/);
     assert.equal(charged(),6);
    }finally{await voice({action:'stop'});}
   });
  });

  await t.test('桌面完成两步导航不传图片，视觉提问按需补图，回执异常不重发且新口述能恢复',async()=>{
   // Only the window and the recognition provider are synthetic. Exercise the
   // desktop negotiation, authenticated host, local plan and visual fallback.
   const windowId=randomUUID(),app='项目',bounds={x:0,y:0,width:64,height:32};
   const expanded=await sharp({create:{width:64,height:32,channels:3,background:'#ffffff'}}).png().toBuffer();
   const steps:any[]=[],acted:string[]=[];
   const observedAfter:number[]=[];
   let started=false;
   const checkedAfter:number[]=[];
   const surface=()=>voiceSurface(app,'明细',bounds,[{role:'AXButton',label:acted.length%2?'收起详情':'展开详情',
    actions:['AXPress'],enabled:true,frame:{x:1,y:1,w:40,h:25},element_token:'local-only'}],acted.length%2?expanded:png).surface;
   const bar=new VoiceBar(async(url,body:any)=>{
    if(body.action!=='controlStep')return call(url,body);
    steps.push(body);
    const response=await call(url,body);
    if(body.sequence===3)return {...response,plan:{action:'click',id:1}};
    if(body.sequence===4)throw Error('lost_receipt');
    return response;
   },undefined,()=>new VoiceComputer({
    async controlList(){return [{id:windowId,label:app,app,frontmost:true}];},
    startControl(id){assert.equal(id,windowId);started=true;},
    async observe(){
     observedAfter.push(acted.length);
     return {app,surface:surface(),frame:{png:Buffer.from(acted.length%2?expanded:png),width:64,height:32}};
    },
    async perform(_id,prior,action,signal,dispatch){
     signal.throwIfAborted();assert.ok(started);assert.equal(prior.revision,surface().revision);
     dispatch!();acted.push(prior.controls.find(c=>c.id===action.id)!.label);
    },
    async localReceipt(_id,prior,action){checkedAfter.push(acted.length);return verifyLocalChange(prior,action,surface());},
    close(){}
   }));
   const invoke=(input:object):Promise<any>=>bar.invoke(target,input);
   try{
    const initial=calls.length;
    const {stamp}=await invoke({action:'inspect',control:true});
    assert.equal(started,false);
    const {id}=await invoke({action:'begin',control:true,stamp,confirmed:true});
    assert.equal(started,true);
    const speak=async(question:string,sequence:number)=>{
     recognizedSpeech=question;
     await invoke({action:'audio',id,packet:{...recordingPacket.packet,id:randomUUID()}});
     const result=await invoke({action:'draft',id,sequence,question});
     await invoke({action:'accept',id,sequence});
     return result.answer.suggestion;
    };
    assert.match(await speak('请先展开详情，再收起详情',1),/已逐步核对 2 步操作/);
    assert.deepEqual(acted,['展开详情','收起详情']);
    // Preview, initial plan, then two matching reads before the second step.
    assert.deepEqual(observedAfter,[0,0,1,1]);assert.deepEqual(checkedAfter,[1,2]);
    assert.equal(calls.length,initial);
    assert.deepEqual(steps.map(s=>[s.step,s.results.length,s.controls.length]),[[1,0,1],[2,1,1],[3,2,0]]);
    assert.ok(steps.every(s=>s.navigationOnly===true&&!('png' in s)&&!JSON.stringify(s).includes('local-only')));
    controlReply=JSON.stringify({action:'answer',text:'页面有展开按钮'});
    assert.equal(await speak('请描述这个窗口',2),'页面有展开按钮');
    assert.equal(calls.length,initial+1);
    assert.ok(JSON.stringify(calls.at(-1)).includes(png.toString('base64')));
    assert.equal(steps.length,5);
    assert.equal(steps[3].navigationOnly,true);assert.equal(steps[3].png,undefined);
    assert.equal(steps[4].navigationOnly,undefined);assert.ok(steps[4].png);
    assert.equal(steps[3].controlId,steps[4].controlId);
    assert.equal(acted.length,2);
    // Malformed or lost receipts are not permission to send an image or replay.
    await assert.rejects(speak('这是什么页面',3),/assist_invalid/);
    await invoke({action:'interrupt',id,sequence:3});
    await assert.rejects(speak('请展开详情',4),/lost_receipt/);
    await invoke({action:'interrupt',id,sequence:4});
    assert.equal(steps.length,7);assert.equal(acted.length,2);assert.equal(calls.length,initial+1);
    assert.match(await speak('请展开详情',5),/已逐步核对 1 步操作/);
    assert.equal(acted.length,3);
    await invoke({action:'stop',id});
   }finally{recognizedSpeech='核实范围';controlReply=undefined;bar.close();}
  });

  await t.test('an in-flight voice draft does not block ASR, cancellation or the corrected draft',async streams=>{
   const {charged}=exhaustCalls(streams);
   const server=new WebSocketServer({server:provider});
   const endpoint=baseUrl.replace('http:','ws:');
   await api.saveIntegrationSettings({section:'voice',expectedRevision:(await api.integrationSettings()).revision,
    value:{...integrationDefaults().voice,asrEnabled:true,defaultProfileId:'live',profiles:{live:{name:'测试',provider:'volcengine',
     model:'bigmodel',resourceId:'fixture',apiKey:'FICTIONAL_VOICE_KEY',baseUrl:endpoint+'/private'}}}});
   let holdFinal=false,emptyFinal=false,finalSpeech='最终修改',received!:()=>void;
   const held=new Promise<void>(done=>{received=done;});
   server.on('connection',socket=>socket.on('message',(data:Buffer)=>{
    if(data[1]!>>4!==2)return;
    const final=!!(data[1]!&2);
    if(final&&holdFinal){received();return;}
    const payload=Buffer.from(JSON.stringify({result:{text:final?(emptyFinal?'':finalSpeech):'提早起草'}})),header=Buffer.alloc(8);
    header.set([0x11,final?0x92:0x90,0x10,0]);header.writeUInt32BE(payload.length,4);
    socket.send(Buffer.concat([header,payload]));
   }));
   const view=await call(route,voiceTarget);
   assert.equal(view.asr,new URL(endpoint).origin);assert.equal(view.streaming,true);
   assert.doesNotMatch(JSON.stringify(view),/FICTIONAL|private/);
   const voice=await launch();
   const audio=(packet:object)=>voice({action:'voiceAudio',packet});
   try{
    await assert.rejects(audio({action:'start',expectedRevision:'fake'}),/assist_invalid/);
    await assert.rejects(voice(recordingPacket),/assist_invalid/);
    const {id}=await audio({action:'start'}),pcm=Buffer.alloc(3200).toString('base64');
    await assert.rejects(audio({action:'start'}),/voice_stream_busy/);
    const chunk={action:'audio',id,sequence:0,pcm};
    await audio(chunk);
    await assert.rejects(audio(chunk),/voice_stream_closed/);
    let sequence=1,partial:unknown;
    for(;!partial&&sequence<50;){
     await new Promise(r=>setTimeout(r,10));
     partial=(await audio({...chunk,sequence:sequence++})).text;
    }
    assert.equal(partial,'提早起草');
    let resume!:()=>void,ready!:()=>void;
    const pending=new Promise<void>(done=>{resume=done;}),started=new Promise<void>(done=>{ready=done;});
    beforeReply=async()=>{ready();await pending;};
    const old=assert.rejects(voice({...draft,question:partial}),/assist_cancelled/);
    try{
     await started;
     assert.equal((await audio({...chunk,action:'finish',sequence})).text,'最终修改');
     await voice(interrupt);
     beforeReply=async()=>{};
     const next=await voice({...draft,sequence:2,question:'最终修改'});
     assert.equal((next.answer as any).draft,answer.draft);
    }finally{resume();await old;}
    holdFinal=true;
    const second=await audio({action:'start'});
    const blocked=assert.rejects(audio({...chunk,action:'finish',id:second.id}),/voice_stream_closed/);
    await held;
    await audio({action:'cancel',id:second.id});
    await blocked;
    const third=await audio({action:'start'});
    await assert.rejects(audio({...chunk,id:second.id}),/voice_stream_closed/);
    await audio({...chunk,id:third.id});
    await voice({action:'stop'});
    await assert.rejects(audio({...chunk,id:third.id,sequence:1}),/assist_expired/);
    // The same WebSocket provider must only mint a control ID for its final packet.
    holdFinal=false;
    const control=authorize(),info=await call(route,{...voiceTarget,control:true});
    assert.equal(info.sampled,true);
    const startedControl=await call(route,{...control,...target,action:'beginVoice',control:true,confirmed:true,stamp:info.stamp});
    assert.equal(startedControl.realtime,undefined);
    const frame={action:'voiceVideo',clip:randomUUID(),size:{width:100,height:100},frame:'rtc:'+randomUUID()+':'+'0'.repeat(64)};
    await assert.rejects(call(route,{...control,...frame}),/assist_invalid/);
    const stream=(packet:object,sequence?:number)=>call(route,{...control,action:'voiceAudio',packet,sequence});
    try{
     await assert.rejects(stream({action:'start'}),/assist_invalid/);
     const prior=await stream({action:'start'},1);
     const discarded=await stream({...chunk,id:prior.id,action:'finish'});
     const capture=await stream({action:'start'},2);
     assert.equal(capture.controlId,undefined);
     await assert.rejects(stream({...chunk,id:capture.id},2),/assist_invalid/);
     assert.equal((await stream({...chunk,id:capture.id})).controlId,undefined);
     await call(route,{...control,action:'interrupt',kind:'controlStep',sequence:1});
     const final=await stream({...chunk,id:capture.id,action:'finish',sequence:1});
     assert.equal(final.text,'最终修改');assert.ok(final.controlId);
     const candidate=()=>call(route,{...control,action:'voiceAudio',packet:{action:'start'},sequence:3,tentative:true});
     const cancelled=await candidate();
     await stream({action:'cancel',id:cancelled.id});
     const silent=await candidate();
     assert.equal((await stream({...chunk,id:silent.id})).controlId,undefined);
     emptyFinal=true;
     await assert.rejects(stream({...chunk,id:silent.id,action:'finish',sequence:1}),/voice_no_speech/);
     emptyFinal=false;
     controlReply=JSON.stringify({action:'answer',text:'已核对'});
     const step={action:'controlStep',controlId:final.controlId,sequence:2,step:1,app:'清单',png:png.toString('base64'),controls:[],results:[]};
     await assert.rejects(call(route,{...control,...step,controlId:discarded.controlId}),/assist_stale/);
     assert.deepEqual((await call(route,{...control,...step})).plan,JSON.parse(controlReply));
     const message=JSON.stringify(calls.at(-1));
     assert.match(message,/最终修改/);assert.doesNotMatch(message,/提早起草/);
     await assert.rejects(call(route,{...control,...step,sequence:3}),/assist_stale/);
    }finally{controlReply=undefined;await call(route,{...control,action:'stop'});}
    await streams.test('逐帧看屏须单独确认，旧语音和停止后的帧不能交付',async()=>{
     const auth=authorize();
     const invoke=(body:object)=>call(route,{...auth,...body});
     const args={...target,action:'beginVoice',confirmed:true,realtime:true,stamp:info.stamp};
     await assert.rejects(invoke(args),/assist_invalid/);
     assert.equal((await invoke({...args,control:true})).realtime,true);
     try{
      const first=await invoke({action:'voiceAudio',packet:{action:'start'},sequence:1});
      assert.ok(Number.isSafeInteger(first.visionStartMs));
      await assert.rejects(invoke({action:'changeVoiceWindow',sequence:0}),/assist_busy/);
      assert.equal((await invoke(frame)).skipped,true);
      await invoke({action:'voiceAudio',packet:{action:'cancel',id:first.id}});
      assert.deepEqual(await invoke({action:'changeVoiceWindow',sequence:0}),{ok:true});
      assert.equal((await invoke({...frame,clip:first.id})).skipped,true);
     }finally{await invoke({action:'stop'});}
     await assert.rejects(invoke(frame),/assist_expired/);
    });
    await streams.test('试探录音保留上句在途看屏回执，只有确认改口才清除摘要',async()=>{
     const priorCharges=charged();
     const db=new TeamStore(root);
     const local=new ScreenAssistHost(f.upstream,db,new TeamCoordinator(f.upstream,db,host!.epoch),()=>{});
     const auth=authorize();
     const invoke=(body:object):Promise<Record<string,unknown>>=>local.invoke({...auth,...body});
     const probe=()=>invoke({action:'voiceAudio',packet:{action:'start'},sequence:2,tentative:true});
     const finish=(id:unknown)=>invoke({action:'voiceAudio',packet:{...chunk,action:'finish',id}});
     let resume!:()=>void,ready!:()=>void;
     const pending=new Promise<void>(done=>{resume=done;}),started=new Promise<void>(done=>{ready=done;});
     try{
      await invoke({...target,action:'beginVoice',control:true,realtime:true,confirmed:true,stamp:info.stamp});
      const first=await invoke({action:'voiceAudio',packet:{action:'start'},sequence:1});
      const lease=local['current']!,observer=lease.observer!;
      const initial=calls.length;
      controlReply='仅属于上一句的画面';
      beforeReply=async()=>{ready();await pending;};
      const picture={bytes:await sharp(png).jpeg().toBuffer(),media:'image/jpeg' as const,position:'整帧'};
      assert.ok(await observer.enqueue(picture));
      await started;
      const original=await finish(first.id);
      assert.ok(original.controlId);
      const candidate=await probe();
      assert.equal(candidate.visionStartMs,undefined);
      assert.equal(lease.liveClip,undefined);
      assert.equal((await invoke({...frame,clip:candidate.id})).skipped,true);
      await assert.rejects(probe(),/assist_stale/);
      finalSpeech='嗯';
      assert.deepEqual(await finish(candidate.id),{ok:true,text:''});
      assert.equal(lease.observer,observer);
      assert.equal(lease.visionSequence,1);
      assert.equal(await observer.enqueue(picture),false);
      resume();
      const end=Date.now()+2000;
      while(!observer.summary&&!observer.unavailable&&Date.now()<end)await new Promise(r=>setTimeout(r,10));
      assert.equal(observer.summary,controlReply);
      const rows=readFileSync(join(root,'voice-vision.jsonl'),'utf8').trim().split('\n')
       .map(line=>JSON.parse(line)).filter(row=>row.visionStartMs===first.visionStartMs);
      assert.equal(rows.length,1);
      assert.deepEqual([rows[0].visionCalls,rows[0].visionFailed,rows[0].visionUsageReported,
       rows[0].visionInputTokens,rows[0].visionOutputTokens],[1,0,1,13,4]);
      finalSpeech='最终修改';
      const next=await finish((await probe()).id);
      assert.ok(next.controlId&&next.controlId!==original.controlId);
      assert.equal(observer.summary,undefined);
      assert.equal(lease.observer,undefined);
      assert.equal(lease.visionSequence,undefined);
      assert.equal(calls.length,initial+1);
      assert.equal(charged(),priorCharges+1);
     }finally{
      resume();beforeReply=async()=>{};controlReply=undefined;finalSpeech='最终修改';
      local.close();db.close();
     }
    });
    await streams.test('打断尚未交付流编号的改口后，下一句可立即开始并完成识别',async()=>{
     const db=new TeamStore(root);
     const local=new ScreenAssistHost(f.upstream,db,new TeamCoordinator(f.upstream,db,host!.epoch),()=>{});
     const auth=authorize();
     const invoke=(body:object):Promise<Record<string,unknown>>=>local.invoke({...auth,...body});
     const open=(sequence:number)=>invoke({action:'voiceAudio',packet:{action:'start'},sequence});
     const finish=(id:unknown)=>invoke({action:'voiceAudio',packet:{...chunk,action:'finish',id}});
     try{
      await invoke({...target,action:'beginVoice',control:true,confirmed:true,stamp:info.stamp});
      const first=await finish((await open(1)).id);
      assert.ok(first.controlId);
      // Direct entry puts the interrupt inside start's authorization await.
      // Both recognitions use the same real loopback WebSocket provider.
      const pending=assert.rejects(invoke({action:'voiceAudio',packet:{action:'start'},sequence:2,tentative:true}),/assist_cancelled/);
      await invoke({action:'interrupt',kind:'controlStep',sequence:1});
      await pending;
      const next=await finish((await open(2)).id);
      assert.equal(next.text,'最终修改');
      assert.ok(next.controlId&&next.controlId!==first.controlId);
     }finally{local.close();db.close();}
    });
    assert.deepEqual(await history(),before);
   }finally{
    await voice({action:'stop'});
    for(const client of server.clients)client.terminate();
    await new Promise<void>(done=>server.close(()=>done()));
   }
  });
 }finally{await assist?.stop().catch(()=>{});provider.closeAllConnections();provider.close();await host?.close();await f.close();}
});

test('screen deadlines fence idle, exact expiry, hard lifetime and stale opening callbacks',async()=>{
 let now=0,reads=0,begins=0;
 let resume!:()=>void,ready!:()=>void;
 const delayed=new Promise<void>(done=>{resume=done;}),selected=new Promise<void>(done=>{ready=done;});
 const source=()=>({
  list:async()=>[{app:'Test',ordinal:1,id:'one'}],check:async()=>true,stable:async()=>false,
  capture:async()=>{if(++reads===1){ready();await delayed;}return {png:Buffer.from('pixel'),width:1,height:1};},
  close:()=>{}
 });
 const session=new ScreenAssist(async(_route,input:any)=>{
  if(input.action==='begin')begins++;
  return {ok:true,stamp:'same',vision:true,live:false};
 },source,()=>now);
 const open=async()=>{
  const target={roomId:'room',botId:'member'};
  assert.equal((await session.invoke({action:'list',...target})).liveReasons,undefined);
  return session.invoke({action:'start',windowId:'one',...target});
 };
 try{
  const pending=open();
  await selected;
  await session.invoke({action:'cancelStart',windowId:'one'});
  resume();
  await assert.rejects(pending,/assist_cancelled/);
  assert.equal(begins,0);
  for(const limit of [60000,600000]){
   const {assistId}=await open(),start=now;
   const extend={action:'extend',assistId,expectedRevision:1};
   for(let ms=2000;ms<limit;ms+=2000){
    now=start+ms;
    await session.invoke({action:'heartbeat',assistId});
    if(ms===30000)await assert.rejects(session.invoke({...extend,action:'ocr'}),/assist_stale/);
    if(limit>60000&&ms%50000===0)await session.invoke(extend);
   }
   now=start+limit;
   await assert.rejects(session.invoke(extend),/assist_expired/);
  }
 }finally{await session.stop();}
});
