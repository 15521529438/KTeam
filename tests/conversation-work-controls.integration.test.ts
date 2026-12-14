import {encodeAttachmentMessage} from '../src/protocol/message-attachments.js';
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {realUpstreams} from './helpers/real-upstreams.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {CollaborationService,LOCAL_HUMAN} from '../src/service/collaboration.js';
import {previewMessageReference} from '../src/service/message-references.js';
import {conversationWork} from '../src/protocol/conversation-work.js';
import {currentRecoveryJob} from '../src/protocol/work-recovery-view.js';

test('conversation header shows each active job once and prioritizes its existing approval',()=>{
 const rows=conversationWork('one',[
  {id:'running',roomId:'one',state:'running',toolTrace:[{name:'read',state:'completed'}]},
  {id:'model',roomId:'one',state:'running',toolTrace:[{name:'model_request_started',state:'running'}]},
  {id:'waiting',roomId:'one',state:'waiting'},
  {id:'done',roomId:'one',state:'delivered'},
  {id:'other',roomId:'two',state:'running'},
 ],[{id:'approval',roomId:'peer',rootJobId:'waiting'}]);
 assert.deepEqual(rows.map(row=>[row.job.id,row.attention?.id,row.progress]),[['waiting','approval',undefined],['running',undefined,'read'],['model',undefined,'正在等待模型响应']]);
});

test('the header renders a current timeout only until the conversation work resumes or is delivered',async()=>{
 const {build}=await import('esbuild');
 const {renderToStaticMarkup}=await import('react-dom/server');
 const {createElement}=await import('react');
 const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
 const {pathToFileURL}=await import('node:url');
  const output=await build({stdin:{contents:"export {stagedControlLabel} from './desktop/renderer/src/work-control-symbol';export {ConversationWorkControls,ConversationRunProgress} from './desktop/renderer/src/conversation-work-controls';export {WorkRecoveryNotice} from './desktop/renderer/src/work-recovery';export {Composer} from './desktop/renderer/src/components';",resolveDir:process.cwd(),loader:'tsx'},bundle:true,platform:'node',format:'esm',write:false,packages:'external'});
  const directory=mkdtempSync(join(process.cwd(),'node_modules/.kteam-work-header-')),file=join(directory,'render.mjs');
  const previous=(globalThis as any).window;
  (globalThis as any).window={kteam:{}};
  try{
   writeFileSync(file,output.outputFiles[0]!.text);
   const {ConversationWorkControls,ConversationRunProgress,WorkRecoveryNotice,stagedControlLabel,Composer}=await import(pathToFileURL(file).href);
  const roomId='product',stop={id:'original',roomId,state:'blocked',stopNotice:{confirmed:true,cause:'timeout',lastProgressAt:'2026-12-03T00:59:43Z'}};
  const reply={id:'discussion-reply',roomId,state:'delivered',trigger:'group-response'};
  const recovery={jobId:stop.id};
  const render=(jobs:any[])=>renderToStaticMarkup(createElement(ConversationWorkControls,{
   roomId,jobs,attention:[],bots:[],disabled:false,recoveryJob:currentRecoveryJob(roomId,jobs,recovery),
   onOpen(){},onAttention(){},onAppend(){},onStop(){},
  }));
  assert.match(render([reply,stop]),/工作已停止 · 执行超时/);
  assert.match(render([reply,stop]),/查看工作/);
  const running=render([{id:'retry',roomId,state:'running',trigger:'recovery'},reply,stop]);
  assert.match(running,/1 项工作进行中/);
  assert.doesNotMatch(running,/执行超时/);
  assert.equal(render([reply,{id:'retry',roomId,state:'delivered',trigger:'recovery'},stop]),'');
  const manual={...stop,state:'stopped',reason:'team_stopped',stopNotice:{...stop.stopNotice,cause:'manual'}};
  const summary={jobId:manual.id,canContinue:true,hasGeneratedFiles:true};
  const header=(job:any,disabled=false)=>renderToStaticMarkup(createElement(ConversationWorkControls,{
   roomId,jobs:[job],attention:[],bots:[],disabled,recoveryJob:job,
   onOpen(){},onAttention(){},onAppend(){},onStop(){},onContinue(){},onFiles(){},
  }));
  const notice=(job:any)=>renderToStaticMarkup(createElement(WorkRecoveryNotice,{
   recovery:summary,job,bots:[],reconnecting:false,busy:false,onContinue(){},
  }));
  assert.match(header(manual),/role="img" aria-label="工作已手动停止"[^>]*>⏹️<\/span>/);
  assert.match(header(manual),/查看工作/);
  assert.match(header(manual),/aria-label="继续这项工作"[^>]*>▶️<\/button>/);
  assert.match(header(manual),/查看已生成的文件/);
  assert.match(header(manual,true),/disabled="">▶️<\/button>/);
  assert.match(renderToStaticMarkup(stagedControlLabel('stop')),/aria-label="已停止"[^>]*>⏹️<\/span>/);
  for(const status of ['continue','resumed'])assert.match(renderToStaticMarkup(stagedControlLabel(status)),/>▶️<\/span>/);
  assert.equal(stagedControlLabel('stop_requested'),'停止结果待确认');
  assert.equal(stagedControlLabel('review'),'需核对执行结果');
  assert.equal(notice(manual),'');
  const uncertain={...manual,stopNotice:{...manual.stopNotice,confirmed:false}};
  assert.match(header(uncertain),/停止结果待核对/);
  assert.doesNotMatch(header(uncertain),/继续这项工作/);
  assert.match(notice(uncertain),/工作中断了/);
  const runningJob={id:'running-job',roomId,state:'running',activeBotId:'bot-1',toolTrace:[],createdAt:new Date(Date.now()-5000).toISOString(),partialText:'**部分回复**',partialThinking:'思考**过程**'};
  const progress=(props:any={})=>renderToStaticMarkup(createElement(ConversationRunProgress,{
   job:runningJob,bots:[{id:'bot-1',name:'成员甲'}],roomKind:'direct',privateWaitCount:0,...props,
  }));
  const active=progress();
  assert.match(active,/class="run-progress"/);
  assert.match(active,/成员甲 正在回复…/);
  assert.match(active,/工作了 [456]s/);
  assert.match(active,/class="run-reasoning"/);
  assert.match(active,/<summary>推理<\/summary>/);
  assert.match(active,/<strong>过程<\/strong>/);
  assert.match(active,/class="run-answer"/);
  assert.match(active,/<strong>部分回复<\/strong>/);
  assert.doesNotMatch(active,/中断当前执行/);
  const stopping=progress({job:{...runningJob,state:'stopping'}});
  assert.match(stopping,/正在停止…/);
  assert.doesNotMatch(stopping,/中断当前执行/);
  const routing=progress({job:{...runningJob,state:'routing'},roomKind:'group',routingJobId:'running-job',routingLabel:'负责人 正在分派成员'});
  assert.match(routing,/负责人 正在分派成员/);
  assert.match(progress({privateWaitCount:1}),/等待你在私聊中确认…/);
  assert.match(progress({job:{...runningJob,activeBotId:undefined},roomKind:'assistant'}),/小K 正在回复…/);
  const composer=(props:any={})=>renderToStaticMarkup(createElement(Composer,{value:'',setValue(){},onSend(){},busy:false,...props}));
  assert.match(composer(),/class="send-button"[^>]*disabled=""[^>]*aria-label="发送消息"/);
  const interrupt={stopping:false,disabled:false,onInterrupt(){}};
  assert.match(composer({interrupt}),/class="send-button stop-button" aria-label="中断当前执行"/);
  assert.doesNotMatch(composer({interrupt}),/class="send-button" aria-label="发送消息"/);
  assert.match(composer({interrupt:{...interrupt,stopping:true}}),/aria-label="正在停止"/);
  assert.match(composer({interrupt:{...interrupt,stopping:true}}),/disabled=""/);
  assert.match(composer({interrupt:{...interrupt,disabled:true}}),/disabled=""/);

 }finally{
  rmSync(directory,{recursive:true,force:true});
  if(previous===undefined)delete (globalThis as any).window;else (globalThis as any).window=previous;
 }
});

test('an original message is checked across real rooms at preview and send, preserving idempotency',async()=>{
 const fixture=await realUpstreams();
 const root=join(fixture.root,'host');mkdirSync(root,{mode:0o700});
 const store=new TeamStore(root);
 try{
  const coordinator=new TeamCoordinator(fixture.upstream,store,1,{
   catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'}),
  });
  const user={requestSource:'user'};
  const member=await coordinator.createMember({name:'Synthetic member',modelId:'fixture',requestId:'member'},user);
  const group=(title:string)=>coordinator.createGroup({title,goal:'Synthetic verification',memberAgentIds:[member.bot.id],requestId:title.toLowerCase().replace(' ','-')},user);
  const source=(await group('Source room')).room.roomId,target=(await group('Target room')).room.roomId;
  const collaboration=new CollaborationService(fixture.upstream);
  const envelope=(roomId:string,letter:string,body:string)=>({
   aimp:'1.0',id:'msg_'+letter.repeat(32),room_id:roomId,thread_id:'thread-'+roomId,from:LOCAL_HUMAN,to:[],mentions:[],
   ts:new Date().toISOString(),act:'chat',source_level:'principal',classification:'internal',body,
  });
  const sent=await collaboration.send(envelope(source,'a','Original evidence'));
  const input={roomId:target,sourceRoomId:source,messageId:sent.messageId};
  const {reference}=await previewMessageReference(fixture.upstream,input);
  assert.equal(reference.text,'Original evidence');
  await assert.rejects(previewMessageReference(fixture.upstream,{...input,sourceRoomId:target}));
  await assert.rejects(collaboration.send(envelope(target,'b',reference.quote.replace('Original','Changed'))),/message_reference_changed/);
  const encoded=encodeAttachmentMessage(reference.quote.replace('Original','Changed'),[{fileId:'1'.repeat(64),sha256:'2'.repeat(64),name:'proof.txt',hostId:'fixture',extension:'txt',bytes:3}]);
  await assert.rejects(collaboration.send(envelope(target,'d',encoded)),/message_reference_changed/);
  const prepared=envelope(target,'c','Review this result\n\n'+reference.quote);
  const result=await collaboration.send(prepared);
  assert.equal((await collaboration.send(prepared)).messageId,result.messageId);
  const actual=(await fixture.upstream.conversationMessage(target,result.messageId)).message as any;
  assert.equal(actual.text,prepared.body);
 }finally{store.close();await fixture.close();}
});
