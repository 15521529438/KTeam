import {findOwnerMessage} from '../src/service/room-reads.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join,resolve} from 'node:path';
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {realUpstreams} from './helpers/real-upstreams.js';
import {sharedRuntime,modelIdentity} from '../src/runtime/native.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {saveBotProfile} from '../src/service/bot-profile.js';
import {initConfig} from '../src/service/config.js';
import {startHost} from '../src/service/server.js';
import {hostRequest} from '../src/service/client.js';
import {createDesktopAPI} from '../desktop/semantic-api.js';
import {attachmentMessageView,artifactReplyAttachment} from '../src/protocol/message-attachments.js';
async function until<T>(read:()=>Promise<T|false|undefined>,options:{timeoutMs?:number;phase?:string;diagnose?:()=>Promise<unknown>}={}){const end=Date.now()+(options.timeoutMs??20000);while(Date.now()<end){const value=await read();if(value)return value;await new Promise(resolve=>setTimeout(resolve,20));}throw Error((options.phase??'artifact_fixture')+'_timeout'+(options.diagnose?':'+JSON.stringify(await options.diagnose()):''));}
async function proofHost(root:string,configRoot:string,upstream:any){const app=process.env.KTEAM_PACKAGED_APP;if(!app)return startHost({root,upstream});const build=join(app,'Contents/Resources/app.asar.unpacked/build');let output='';const child=spawn(join(app,'Contents/MacOS/KTeam'),[join(build,'host.cjs')],{env:{...process.env,ELECTRON_RUN_AS_NODE:'1',KTEAM_DATA_DIR:root,KTEAM_MODEL_CONFIG_DIR:configRoot,KTEAM_RUNTIME_ENTRY:join(build,'shared/kteam-runtime.mjs'),KTEAM_NATIVE_CHILD:join(build,'native-child.cjs')},stdio:['ignore','pipe','pipe']});child.stdout.on('data',data=>output=(output+data).slice(-8000));child.stderr.on('data',data=>output=(output+data).slice(-8000));const close=async()=>{if(child.exitCode!==null||child.signalCode!==null)return;child.kill('SIGTERM');await new Promise<void>(resolve=>{const timer=setTimeout(()=>child.kill('SIGKILL'),8000);child.once('exit',()=>{clearTimeout(timer);resolve();});});};try{await until(async()=>{if(child.exitCode!==null)throw Error('artifact_host_exited:'+output);try{await hostRequest(root,'kteam-main','/v1/handshake');return true;}catch{return false;}});return {close};}catch(error){await close();throw error;}}
for(const method of ['interrupted','write','terminal'] as const)test(method==='interrupted'
 ? 'a long Room preserves an actual approved file effect when its answer is interrupted'
 : method==='terminal'?'a terminal update delivers the revised file as a clickable Room attachment':'a generated file is sent on its own and opens as an immutable Room attachment',async()=>{
 const interrupted=method==='interrupted';
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');const f=await realUpstreams(),root=join(f.root,'host'),configRoot=join(f.root,'config'),workspace=join(f.root,'workspace'),previous=process.env.KTEAM_MODEL_CONFIG_DIR;mkdirSync(root,{mode:0o700});mkdirSync(configRoot);mkdirSync(workspace);process.env.KTEAM_MODEL_CONFIG_DIR=configRoot;const path=join(workspace,'fictional-output.md');let requests=0,release!:()=>void;const held=new Promise<void>(resolve=>release=resolve);let host:{close:()=>Promise<void>}|undefined;
 if(method==='terminal')writeFileSync(path,'# Earlier version\n');
 const command=process.platform==='win32'?'echo Actual fictional output >> "'+path+'" && type "'+path+'"':
  "printf 'Actual fictional output\\n' >> "+JSON.stringify(path)+" && wc -l "+JSON.stringify(path);
 const provider=createServer(async(req,res)=>{let raw='';for await(const chunk of req)raw+=chunk;requests++;res.writeHead(200,{'content-type':'text/event-stream'});const delta=requests===1?{role:'assistant',tool_calls:[{index:0,id:'actual-file-write',type:'function',function:method==='terminal'?{name:'bash',arguments:JSON.stringify({command,workdir:workspace})}:
 {name:'write',arguments:JSON.stringify({file_path:path,content:'# Actual fictional output\nWritten before interruption.\n'})}}]}:{role:'assistant',content:interrupted?'UNDELIVERED_FICTIONAL_DRAFT':'报告：[fictional-output.md](<'+path+'>)'};res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture',choices:[{index:0,delta,finish_reason:null}]})+'\n\n');if(interrupted&&requests!==1)await held;res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture',choices:[{index:0,delta:{},finish_reason:requests===1?'tool_calls':'stop'}],usage:{prompt_tokens:10,completion_tokens:5}})+'\n\n');res.end('data: [DONE]\n\n');});await new Promise<void>(resolve=>provider.listen(0,'127.0.0.1',resolve));
 try{const core=await sharedRuntime(),config=await core.loadConfig();config.providers.openai={protocol:'openai_legacy',apiKey:'fixture-key',baseUrl:'http://127.0.0.1:'+(provider.address() as any).port+'/v1'};config.models.fixture={provider:'openai',model:'fixture'};config.defaultModelId='fixture';writeFileSync(join(configRoot,'config.json'),JSON.stringify(config));initConfig(root,{version:1,brokerUrl:f.upstream.options.brokerUrl,kswarmUrl:f.upstream.options.kswarmUrl,brokerTokenFile:join(root,'broker-token'),kswarmTokenFile:join(root,'kswarm-token')});writeFileSync(join(root,'broker-token'),f.upstream.options.brokerToken,{mode:0o600});writeFileSync(join(root,'kswarm-token'),f.upstream.options.kswarmToken,{mode:0o600});const store=new TeamStore(root),coordinator=new TeamCoordinator(f.upstream,store,1,{catalog:async()=>({defaultModelId:'fixture'}),identity:modelIdentity}),member=await coordinator.createMember({name:'文件效果验收员',modelId:'fixture',requestId:'real-artifact-effect'},{requestSource:'user'});await saveBotProfile(f.upstream,store,{botId:member.bot.id,expectedRevision:0,description:'合成产物验证',instructions:'只处理虚构资料',participation:'auto',workspace,followup:false});store.setState('assistant-proactivity',{enabled:false});store.close();const historyActor={sessionId:'long-room-runtime-fixture',requestSource:'user',actor:{kind:'user',userId:'user.local'},issuedAt:new Date().toISOString()};for(let index=0;index<36;index++){const saved=f.broker.room.sendRoomMessage({roomId:member.roomId,kind:'text',text:'synthetic history '+index+':'+('\u5408\u6210'.repeat(12000)),threadId:'thread-'+member.roomId,responsePolicy:'none',contextScope:{kind:'room_only'},idempotencyKey:'long-room-runtime-'+index},historyActor);assert.equal(saved.ok,true);}await assert.rejects(f.upstream.getTeam(member.roomId),/upstream_response_too_large/);host=await proofHost(root,configRoot,f.upstream.options);const api=createDesktopAPI((route,value)=>hostRequest(root,'kteam-main',route,value));await api.send({roomId:member.roomId,text:'Write the fictional Markdown output, then explain it.',id:'msg_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'});const approval=await until(async()=>(await api.toolApprovals()).approvals[0],{timeoutMs:process.platform==='win32'?60000:20000,phase:'artifact_approval',diagnose:async()=>({requests,jobs:(await api.work(member.roomId)).jobs.slice(0,5).map((job:any)=>({state:job.state,code:job.code,executionPhase:job.execution?.phase,waitKind:job.handoffWait?.kind}))})});await api.decideToolApproval({id:approval.id,expectedHash:approval.hash,decision:'allow_once'});const page=await until(async()=>{const value=await api.generatedFiles({roomId:member.roomId});return value.items.length?value:undefined;});assert.equal(page.items.length,1);assert.equal(page.items[0].name,'fictional-output.md');await until(async()=>requests===2);
 if(!interrupted){
  const artifact=await until(()=>findOwnerMessage(f.upstream,member.roomId,value=>!!artifactReplyAttachment(value)),{phase:'file_message'});
  const file=artifactReplyAttachment(artifact)?.attachments[0];
  assert.equal(file?.name,'fictional-output.md');
  const reply=await f.upstream.conversationMessage(member.roomId,artifact.sourceRef.artifactReplyMessageId);
  assert.equal(reply.message.sourceRef.taskRef,artifact.sourceRef.taskRef);
  assert(reply.message.roomSequence<artifact.roomSequence);
  assert.equal(artifact.responsePolicy,'none');
  const view:any=await hostRequest(root,'kteam-main','/v1/conversation-view/updates',{roomId:member.roomId,tail:true});
  const projected=(view.messages.messages??view.messages).find((message:any)=>message.messageId===artifact.messageId);
  assert.equal(attachmentMessageView(projected)?.attachments[0]?.fileId,file?.fileId);
  const latest=async()=>(await api.teams()).rooms.find((room:any)=>room.roomId===member.roomId)?.lastMessage;
  const sidebar=await latest();
  assert.equal(sidebar?.messageId,artifact.messageId);
  assert.equal(sidebar?.text,'fictional-output.md');
  assert.doesNotMatch(JSON.stringify(sidebar),/kteam_message_with_attachments|fileId|sha256/);
  await until(async()=>(await api.work(member.roomId)).jobs.find((job:any)=>job.state==='delivered'));
  writeFileSync(path,'Changed independently after delivery');
  const preview=await api.previewMessageAttachment({roomId:member.roomId,messageId:artifact.messageId,fileId:file!.fileId});
  assert.match(preview.preview,/Actual fictional output/);
  if(method==='terminal')assert.match(preview.preview,/Earlier version/);
  await host.close();
  host=await proofHost(root,configRoot,f.upstream.options);
  assert.deepEqual(await latest(),sidebar);
  assert.equal(requests,2);
  if(method==='write'){
   const {roomId}=member;
   const prior=(await api.work(roomId)).jobs.find((j:any)=>j.results?.some((r:any)=>r.messageId===reply.message.messageId));
   const input={roomId,jobId:prior.id,id:'msg_'+'a'.repeat(32),mode:'append',text:'确认验收，请提供最终文件。'};
   const queued=await api.appendWorkInput(input);
   const followup=await until(async()=>(await api.work(roomId)).jobs.find((j:any)=>j.id===queued.receipt.queuedJobId&&j.state==='delivered'),{phase:'followup',timeoutMs:60000});
   const finalId=followup.results[0].messageId;
   const tail=(await api.conversationHistory({roomId,tail:true})).messages;
   const cards=tail.filter((m:any)=>m.artifactReplyMessageId===finalId);
   assert.equal(cards.length,1);
   assert.equal(cards[0].roomSequence>tail.find((m:any)=>m.messageId===finalId).roomSequence,true);
   assert.equal(attachmentMessageView(cards[0])?.attachments[0]?.fileId,file!.fileId);
   assert.equal((await api.previewMessageAttachment({roomId,messageId:cards[0].messageId,fileId:file!.fileId})).preview,preview.preview);
   assert.equal((await api.appendWorkInput(input)).reused,true);
   assert.equal((await latest()).messageId,cards[0].messageId);
  }
  return;
 }
 const memberFiles=await api.generatedFiles({roomId:member.roomId,botId:member.bot.id});assert.equal(memberFiles.items.length,1);const memberLibrary=await api.memberLibrary({botId:member.bot.id,roomId:member.roomId});assert.equal(memberLibrary.files.count,1);assert.equal(memberLibrary.memory.state,'unavailable');assert.equal(memberLibrary.memory.reason,'memory_review_busy');assert.equal(requests,2);assert.match(readFileSync(path,'utf8'),/Actual fictional output/);assert.equal(await findOwnerMessage(f.upstream,member.roomId,message=>message.sender.kind==='agent'&&message.sourceRef?.kind==='aimp_reply'),undefined);const toolCallId=page.items[0].toolCallId;await host.close();host=await proofHost(root,configRoot,f.upstream.options);const restored=await api.generatedFiles({roomId:member.roomId});assert.equal(restored.items.length,1);assert.equal(restored.items[0].id,page.items[0].id);assert.ok(['unknown','stopped','blocked'].includes(restored.items[0].workState));assert.equal((await hostRequest(root,'kteam-main','/v1/teams/'+member.roomId+'/generated-file-open?toolCallId='+toolCallId)).path,path);assert.equal(requests,2);writeFileSync(path,'changed externally');await assert.rejects(hostRequest(root,'kteam-main','/v1/teams/'+member.roomId+'/generated-file-open?toolCallId='+toolCallId),/generated_file_changed/);assert.equal(requests,2);
 }finally{release();await host?.close();provider.closeAllConnections();await new Promise<void>(resolve=>provider.close(()=>resolve()));if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previous;await f.close();}
});
