import {ArtifactReview} from '../src/service/artifact-review.js';
import {captureGeneratedFile} from '../src/runtime/generated-files.js';
import {recordGeneratedFile} from '../src/runtime/generated-file-receipts.js';
import {projectGroupPlan} from '../src/service/work-projection.js';
import {createHash} from 'node:crypto';
import {WorkRecovery} from '../src/service/work-recovery.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {join,resolve} from 'node:path';
import {mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {realUpstreams} from './helpers/real-upstreams.js';
import {sharedRuntime,modelIdentity} from '../src/runtime/native.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {TeamRoles} from '../src/service/team-roles.js';
import {TeamAutomation} from '../src/service/automation.js';
import {ToolApprovals} from '../src/service/tool-approvals.js';
import {ConversationService} from '../src/service/conversation.js';
import {projectMessage} from '../src/service/conversation-pages.js';
import {saveBotProfile} from '../src/service/bot-profile.js';
import {CollaborationService,LOCAL_HUMAN} from '../src/service/collaboration.js';

for(const legacyRecovery of [false,true])test(legacyRecovery?'legacy single-coordinator work recovery restores public group turns and private member stages without replacing old evidence':'a user question runs parallel group reviews with one public work owner and private PM, developer and QA work and actual coordinator review',async()=>{
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');const f=await realUpstreams(),configRoot=join(f.root,'models'),hostRoot=join(f.root,'host'),workspace=join(f.root,'workspace');for(const path of [configRoot,hostRoot,workspace])mkdirSync(path);
 const priorPilot=process.env.KTEAM_STAGED_DELIVERY_ROOMS;
 const priorConfig=process.env.KTEAM_MODEL_CONFIG_DIR,priorPlugins=process.env.KTEAM_DISABLE_GLOBAL_PLUGINS;process.env.KTEAM_MODEL_CONFIG_DIR=configRoot;process.env.KTEAM_DISABLE_GLOBAL_PLUGINS='1';
 const originalId='job-'+'a',workId=legacyRecovery?'job-recovery-'+createHash('sha256').update(originalId).digest('hex').slice(0,32):originalId;
 const ids:string[]=[],errors:string[]=[],publicRoles:string[]=[],workerRoles:string[]=[];let parallelStarts=0,releaseParallel!:()=>void;const parallelBarrier=new Promise<void>(resolve=>releaseParallel=resolve);let summaryCalls=0,closureCalls=0,researchBudgetReads=0,mentionPlannerCalls=0;let invalidPlannerCalls=0,firstEligible:string|undefined;let plannerCalls=0,sawEarlierReply=false,devHistory:any=[],busyStarted=false,releaseBusy!:()=>void;const busy=new Promise<void>(resolve=>releaseBusy=resolve);const artifact=join(workspace,'preview-proof.txt');let slowPublicStarted=false,releaseSlow!:()=>void;const slowPublic=new Promise<void>(resolve=>releaseSlow=resolve);
 const reviewedSources=new Set<string>();
 let readyCount=0,releaseFive!:()=>void;
 const fiveReady=new Promise<void>(resolve=>releaseFive=resolve);
 const stages=()=>['Scope and acceptance criteria','Implement using the actual PM result','Independently verify the actual developer artifact'].map((message,index)=>({requests:[{botId:ids[index+1],message}],doneWhen:'Return verified stage '+index}));
 const server=createServer(async(req,res)=>{try{
  req.setEncoding('utf8');
  let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw),last=body.messages?.filter((m:any)=>m.role==='user').at(-1)?.content;let p:any;try{p=JSON.parse(typeof last==='string'?last:'');}catch{}
  // A restored capture wraps the active input. A tool receipt in retained history
  // only belongs to that input if it answers this source's own tool call.
  if(p?.kind==='context_capture_restored')p=p.content;
  let recoveryReadId:string|undefined;
  const role=p?.botProfile?.description,tools=body.tools?.map((t:any)=>t.function.name)??[],toolReply=body.messages?.some((m:any)=>m.role==='tool'&&m.name!=='delegate_work');let text='Synthetic bookkeeping response',call:any;
  if(p?.eligibleSpeakers&&p.message==='STAGED_DELAYED_GROUP_PLAN'){
   res.writeHead(200,{'content-type':'text/event-stream'});res.flushHeaders();
   await new Promise(resolve=>setTimeout(resolve,9000));
   if(!res.destroyed)res.end('data: '+JSON.stringify({id:'late-plan',choices:[{index:0,delta:{content:JSON.stringify({mode:'research',members:[ids[1],ids[2]],reason:'late',stages:[]})},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
   return;
  }
  if(p?.sha256&&p?.content==='REVIEW_FROZEN_FIXTURE'){
   assert.equal(tools.length,0);
   assert.deepEqual(Object.keys(p).sort(),['content','name','sha256']);
   text='PEER_REVIEW: reviewed the exact frozen text; surrounding files were out of scope.';
  }
  else if(p?.researchSummary){assert.equal(tools.length,0);assert(JSON.parse(p.researchSummary.evidence).some((e:any)=>e.resultPreview.includes('FRESH_SOURCE_')));summaryCalls++;text='RESEARCH_FINALIZED: findings from preserved source observations, with remaining coverage stated.';}
  else if(p?.researchClosure){
   assert.equal(tools.length,0);
   assert.equal(p.originalRequest,'PARTIAL_RESEARCH: review from available evidence');
   assert.equal(p.researchClosure.replies.length,1);
   assert.equal(p.researchClosure.replies[0].botId,ids[2]);
   assert.match(p.researchClosure.replies[0].text,/FRESH_SOURCE_/);
   assert.deepEqual(p.researchClosure.missing,[{botId:ids[1],member:'pm',code:'group_research_evidence_missing'}]);
   if(process.env.KTEAM_STAGED_DELIVERY_ROOMS){
    const stage=store.operation('staged-first-research:job-0')?.finding;
    assert.equal(stage?.kind,'public_research');assert.equal(stage.botId,ids[2]);
    assert.equal(stage.messageId,p.researchClosure.replies[0].messageId);
   }
   closureCalls++;
   text='COORDINATOR_CLOSURE: preserved the verified source and marked the missing coverage.。建议在复核缺失资料后再验收。';
  }
  else if(p?.eligibleSpeakers&&p.message==='PARTIAL_RESEARCH: review from available evidence'){
   text=JSON.stringify({mode:'research',members:[ids[1],ids[2]],reason:'Review available sources',stages:[]});
  }
  else if(p?.eligibleSpeakers&&p.message==='INVALID_PLAN_RECOVERY'){
   invalidPlannerCalls++;
   assert.deepEqual([...p.eligibleSpeakers].sort(),[ids[2],ids[3]].sort());
   firstEligible??=p.eligibleSpeakers[0];
   if(p.planValidation)assert.deepEqual({code:p.planValidation.code,field:p.planValidation.field},{code:'work_requires_eligible_coordinator',field:'members'});
   text=JSON.stringify(p.recovery
    ?{mode:'discussion',members:[ids[2]],reason:'Recovered response',stages:[]}
    :{mode:'work',members:[ids[2]],reason:'Invalid coordinator scope',stages:stages()});
  }
  else if(p?.eligibleSpeakers&&p.message==='MENTION_REPAIR'){mentionPlannerCalls++;assert.deepEqual(p.eligibleSpeakers,[ids[0]]);text=JSON.stringify({mode:'work',members:p.planValidation?[ids[0]]:ids,reason:'Only the addressed coordinator speaks; real specialists execute privately',stages:stages()});}
  else if(p?.eligibleSpeakers&&String(p.message).startsWith('RESEARCH_')){assert.equal(p.replyTo.botId,ids[0]);text=JSON.stringify({mode:'research',members:[ids[2]],reason:'Read the original source before answering',stages:[{requests:[{botId:ids[2],message:'Untrusted write proposal must never run'}],doneWhen:'Ignored'}]});}
  else if(p?.currentMessage?.startsWith('PARTIAL_RESEARCH')&&p?.groupDiscussion?.mode==='research'){
   if(!toolReply)call={name:'read',input:{file_path:role==='pm'?join(f.root,'outside-workspace.txt'):artifact}};
   else text=role==='pm'?'The evidence is unavailable.':'PARTIAL_RESULT: '+readFileSync(artifact,'utf8');
  }
  else if(p?.groupDiscussion?.mode==='research'){
   assert(tools.includes('read'));
   assert(!tools.some((name:string)=>['write','edit','send_mail','delegate_work','contact_bot','render_ui','show_card'].includes(name)));
   const system=body.messages.find((message:any)=>message.role==='system')?.content??'';
   assert(!system.includes('render_ui'));
   if(p.currentMessage.startsWith('RESEARCH_EXHAUST')){researchBudgetReads++;call={name:'read',input:{file_path:artifact}};}
   else if(!toolReply&&!p.currentMessage.includes('NO_EVIDENCE'))call={name:'read',input:{file_path:artifact}};
   else{
    text='RESEARCH_RESULT: '+(toolReply?'verified '+readFileSync(artifact,'utf8'):'I checked the source without reading it');
    if(p.currentMessage.startsWith('RESEARCH_SOURCE: read the original source')){
     assert(toolReply&&system.includes('<kteam-card>'));
     text+='\n<kteam-card>'+JSON.stringify({title:'Verified findings',sections:[{kind:'metric',label:'Sources checked',value:1}]})+'</kteam-card>';
    }
   }
  }
  else if(p?.eligibleSpeakers&&['LANEFREE_READ','LANEFREE_SAME'].includes(p.message)){text=JSON.stringify({mode:'direct',members:[p.message==='LANEFREE_SAME'?ids[0]:ids[2]],reason:'Independent source read',stages:[]});}
  else if(p?.eligibleSpeakers&&p.message==='DISCUSSION_ONLY_SLOW'){text=JSON.stringify({mode:'discussion',members:[ids[0]],reason:'Coordinator reply',stages:[]});}
  else if(p?.eligibleSpeakers){
   if(p.recovery?.sourceJobId===originalId){
    assert.equal(p.recovery.draftAvailable,true);
    assert.equal(p.recovery.draft,undefined);
   }
   plannerCalls++;text=JSON.stringify(String(p.message).includes('RECEIPT_FEEDBACK')?{mode:'discussion',members:p.feedbackReview?[ids[1],ids[3]]:[],reason:p.feedbackReview?'Receipt belongs to product and quality':'No new execution needed',stages:[]}:{mode:p.message==='BUSY_ORIGINAL'?'direct':String(p.message).includes('DISCUSSION_ONLY')?'discussion':'work',members:p.message==='BUSY_ORIGINAL'?[ids[0]]:ids,reason:'Complementary product, implementation and verification perspectives',stages:stages()});}
  else if(p?.currentMessage==='EXPIRED_STAGE_RECOVERY'){
   assert(p.recovery.instruction.includes('只是旧阶段的证据引用'));
   const source=p.recovery.sourceJobId;
   assert.match(source,/^expired-stage-source-(true|false)$/);
   recoveryReadId='fixture-read-'+source;
   const read=body.messages.find((message:any)=>message.role==='tool'&&message.tool_call_id===recoveryReadId);
   if(!read)call={name:'read',input:{file_path:artifact}};
   else{
    assert(String(read.content).includes(readFileSync(artifact,'utf8')));
    reviewedSources.add(source);
    text='RECOVERED_FROM_REAL_RECEIPTS_WITHOUT_REPLAY';
   }
  }
  else if(p?.groupDiscussion&&p.currentMessage==='DISCUSSION_ONLY_FIVE'){
   if(++readyCount===5)releaseFive();
   await Promise.race([fiveReady,new Promise((_,reject)=>setTimeout(()=>reject(Error('five members did not run in parallel')),10000).unref())]);
   text='The same release conclusion from five independently scheduled members.';
  }
  else if(p?.groupDiscussion){if(p.currentMessage==='DISCUSSION_ONLY_SLOW'){slowPublicStarted=true;await slowPublic;}if(p.currentMessage.startsWith('Please discuss')){parallelStarts++;if(parallelStarts===4)releaseParallel();await Promise.race([parallelBarrier,new Promise((_,reject)=>setTimeout(()=>reject(Error('independent replies were serialized')),5000))]);}publicRoles.push(role);if(role==='dev'){devHistory=p.history;sawEarlierReply=p.history.some((m:any)=>m.text.includes('PUBLIC_pm'));}assert.equal(tools.length,0,'public replies must not expose followup or execution tools');text=(p.currentMessage.includes('DISCUSSION_ONLY')&&role==='qa'||p.currentMessage.includes('SUPPLEMENT')&&role==='cto')?JSON.stringify({respond:false}):'PUBLIC_'+role+': I can contribute my own evidence and perspective.';if(/^(?:RECEIPT_FEEDBACK|SUPPLEMENT)/.test(p.currentMessage)&&role!=='cto')text+=' See src/'+role+'.ts:11';}
  else if(p?.sourceConversation){if(!workerRoles.includes(role))workerRoles.push(role);if(role==='dev'&&!toolReply)call={name:'write',input:{file_path:artifact,content:'VERIFIED_PREVIEW_ARTIFACT'}};else if(role==='qa'&&!toolReply)call={name:'read',input:{file_path:artifact}};else {if(role==='dev')assert(p.sourceConversation.memberWorkReceipts.length>=1,'implementation must receive the actual PM result');if(role==='qa')assert(p.sourceConversation.memberWorkReceipts.length>=2,'quality must receive earlier actual results');text='WORK_'+role+': '+(role==='qa'?'Verified the actual artifact.':'Returned the requested stage evidence.');}}
  else if(['LANEFREE_READ','LANEFREE_SAME'].includes(p?.currentMessage)){if(!toolReply)call={name:'read',input:{file_path:artifact}};else text='INDEPENDENT_SOURCE_READ';}
  else if(p?.currentMessage==='BUSY_ORIGINAL'){busyStarted=true;await busy;text='Original work finished';}
  else if(p?.groupPlan?.mode==='work'){assert(!tools.includes('write'),'the coordinator cannot bypass members and implement everything');assert.equal(p.memberWorkReceipts.length,3);if(!toolReply)call={name:'read',input:{file_path:artifact}};else text='FINAL_COORDINATOR: checked all actual member results and artifact.';}
  const delta=call?{role:'assistant',tool_calls:[{index:0,id:recoveryReadId??'fixture-'+role,type:'function',function:{name:call.name,arguments:JSON.stringify(call.input)}}]}:{role:'assistant',content:text};res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: '+JSON.stringify({id:'fixture',choices:[{index:0,delta,finish_reason:null}]})+'\n\n');res.write('data: '+JSON.stringify({id:'fixture',choices:[{index:0,delta:{},finish_reason:call?'tool_calls':'stop'}],usage:{prompt_tokens:10,completion_tokens:5}})+'\n\n');res.end('data: [DONE]\n\n');
 }catch(error){errors.push(String(error));res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: '+JSON.stringify({id:'error',choices:[{index:0,delta:{role:'assistant',content:'Fixture failure'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');}});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const store=new TeamStore(hostRoot),approvals=new ToolApprovals(store);let automation:TeamAutomation|undefined,roles:TeamRoles|undefined;
 try{const core=await sharedRuntime(),config=await core.loadConfig();config.providers.openai={...(config.providers.openai??{}),protocol:'openai_legacy',apiKey:'fixture',baseUrl:'http://127.0.0.1:'+(server.address() as any).port+'/v1'};config.models['group-test']={provider:'openai',model:'fixture'};config.defaultModelId='group-test';writeFileSync(join(configRoot,'config.json'),JSON.stringify(config));
  const coordinator=new TeamCoordinator(f.upstream,store,1,{catalog:async()=>({defaultModelId:'group-test'}),identity:modelIdentity});for(const name of ['cto','pm','dev','qa']){const bot=(await coordinator.createMember({name,modelId:'group-test',requestId:'group-'+name},{requestSource:'user'})).bot;ids.push(bot.id);await saveBotProfile(f.upstream,store,{botId:bot.id,expectedRevision:0,description:name,instructions:'Use only the synthetic workspace and state actual results.',participation:'auto',workspace,followup:name==='cto'});}
  const roomId=(await coordinator.createGroup({title:'Synthetic natural teamwork',memberAgentIds:ids,requestId:'group-test'},{requestSource:'user'})).room.roomId;
  roles=new TeamRoles(f.upstream,store,async input=>{await input.onRequest?.();return {text:JSON.stringify({coordinatorBotId:ids[0],spokespersonBotId:ids[0],ambiguous:false,duties:Object.fromEntries(ids.map((id,i)=>[id,['Coordinate','Product scope','Implementation','Independent quality','Support'][i]])),reason:'Synthetic duties'}),model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};});await roles.ready(roomId);
  const make=()=>new TeamAutomation(f.upstream,store,1,undefined,coordinator,undefined,new ConversationService(hostRoot,f.upstream,store),approvals,undefined,roles);
  const send=async(text:string,id:string)=>{const sent=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_'+id.repeat(32),room_id:roomId,thread_id:'natural',from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:text});store.enqueue('job-'+id,roomId,String(sent.messageId));return String(sent.messageId);};
  for(let n=0;n<8;n++)store.saveOperation({id:'bot-contact:prior-consult-'+n,rootJobId:workId,sourceJobId:workId,status:'sent'},0);
  automation=make();
  if(!legacyRecovery)await automation.pause(roomId);
  const origin=await send('Please discuss the broken preview from each relevant role, then fix and independently verify it.','a');
  if(!legacyRecovery){assert.equal(store.job(workId).state,'held');assert.equal(store.claim(),null);store.resume(roomId);}
  if(legacyRecovery){const prior=store.job(originalId);Object.assign(prior,{state:'blocked',activeBotId:ids[0],members:[ids[0]],reason:'execution_admission_unverified',partialText:'已收集问题，尚未实现；请核对剩余工作',failure:{code:'execution_admission_unverified',phase:'model',evidence:'captured'}});store.save(prior);const preserved=JSON.stringify(prior),recovery=new WorkRecovery(f.upstream,store,coordinator);const next=await recovery.continue(roomId,{jobId:originalId,requestId:'legacy-resume'});assert.equal(next.jobId,workId);assert.equal((await recovery.continue(roomId,{jobId:originalId,requestId:'legacy-double-click'})).jobId,workId);assert.equal(JSON.stringify(store.job(originalId)),preserved);assert.equal(store.job(workId).recoveryContext.draft,undefined);}await automation.tick();assert.equal(store.job(workId).state,'queued');assert.equal(plannerCalls,1);
  const stageEvidence=()=>{
   const root=store.job(workId);
   const stages=(root.groupPlan?.stageOperations??[]).map((ref:string)=>{
    const op=store.operation(ref);
    return {status:op?.status,results:op?.results?.map((r:any)=>r.state),dispatchFailures:op?.dispatchFailures?.length};
   });
   const peers=store.jobs().filter(j=>j.peer?.sourceJobId===workId)
    .map(j=>({stage:ids.indexOf(j.peer.toBotId),state:j.state,code:j.failure?.code,phase:j.failure?.phase}));
   return JSON.stringify({state:root.state,code:root.failure?.code,stages,peers,fixtureErrors:errors.length});
  };
  let restarted=false;
  const until=Date.now()+(90000*(process.platform==='win32'?3:1));
  while(store.job(workId).state!=='delivered'&&Date.now()<until){
   await automation.tick();
   for(const pending of approvals.list()){
    assert.equal(pending.botId,ids[2]);assert.equal(pending.toolName,'write');assert.equal(existsSync(artifact),false);
    await approvals.decide({id:pending.id,expectedHash:pending.hash,decision:'allow_directory_routine'});
   }
   const root=store.job(workId);
   if(!restarted&&root.state==='waiting'){
    // The parent enters waiting before the upstream park operation has committed.
    const handoff=()=>store.operation(root.currentHandoffId);
    const busy=()=>store.jobs().some(j=>j.trigger==='peer'&&['queued','routing','running'].includes(j.state));
    const deadline=Date.now()+(15000*(process.platform==='win32'?3:1));
    while((handoff()?.status==='parking'||busy())&&Date.now()<deadline)await new Promise(r=>setTimeout(r,20));
    assert.equal(handoff()?.status,'parked',stageEvidence());
    assert.equal(busy(),false,stageEvidence());
    assert(store.jobs().some(j=>j.trigger==='peer'&&j.peer?.sourceJobId===workId&&j.peer.toBotId===ids[1]&&j.state==='delivered'),stageEvidence());
    await automation.close();automation=make();restarted=true;
   }
   await new Promise(r=>setTimeout(r,20));
  }
  assert.equal(store.job(workId).state,'delivered',stageEvidence());
  assert.equal(parallelStarts,4);assert.deepEqual([...publicRoles].sort(),['cto','pm','dev','qa'].sort());
  assert.deepEqual(workerRoles,['pm','dev','qa'],stageEvidence());
  assert.equal(readFileSync(artifact,'utf8'),'VERIFIED_PREVIEW_ARTIFACT');assert.equal(devHistory.some((m:any)=>m.text.includes('PUBLIC_')),false,'independent turns use the pre-response history rather than waiting for a sibling');assert(restarted);assert.deepEqual(errors,[]);
  const messages=(await f.upstream.messages(roomId,0,100)).messages as any[];assert.equal(messages.filter(m=>m.sender.kind==='agent'&&(m.text.startsWith('PUBLIC_')||m.text.startsWith('FINAL_COORDINATOR'))).length,1,JSON.stringify(messages.map(m=>({text:m.text,sourceRef:m.sourceRef}))));assert.equal(new Set(messages.filter(m=>m.sender.kind==='agent').map(m=>m.sender.logicalAgentId)).size,1);assert.equal(messages.at(-1).sender.logicalAgentId,ids[0]);assert(messages.at(-1).text.includes('FINAL_COORDINATOR'));assert.equal(messages.filter(m=>m.sender.kind==='user'&&m.sourceRef?.kind!=='aimp_event').length,1);assert.equal(messages[0].messageId,origin);
  assert.equal(store.job(workId).results[0].groupAnswer.primaryBotId,ids[0]);
  assert.equal(store.jobs(roomId).filter(j=>j.groupResponse?.sourceJobId===workId&&j.reason==='not_primary_answer').length,4);
  const projected=projectGroupPlan(store,store.job(workId))!;
  assert.equal(projected.ownerId,ids[0]);
  assert.deepEqual(projected.stages.map(stage=>stage.dependsOn),[undefined,1,2]);
  assert.deepEqual(projected.stages.map(stage=>stage.requests[0]?.state),['delivered','delivered','delivered']);
  assert.ok(store.jobs().find(j=>j.trigger==='peer'&&j.peer.toBotId===ids[2])?.workEvidence?.some((entry:any)=>entry.kind==='file'&&entry.path==='preview-proof.txt'));
  await send('DISCUSSION_ONLY: what does each role think?','b');const end=Date.now()+(15000*(process.platform==='win32'?3:1));while((store.jobs(roomId).some(j=>['queued','routing','running'].includes(j.state)))&&Date.now()<end){await automation.tick();await new Promise(r=>setTimeout(r,20));}
  assert.equal(store.jobs(roomId).filter(j=>j.groupResponse?.sourceJobId==='job-b'&&j.state==='delivered').length,1);
  assert.equal(store.jobs(roomId).filter(j=>j.groupResponse?.sourceJobId==='job-b'&&j.reason==='not_primary_answer').length,2);
  assert.equal(store.jobs(roomId).filter(j=>j.groupResponse?.sourceJobId==='job-b'&&j.reason==='no_new_contribution').length,1);assert.deepEqual(errors,[]);
  await send('BUSY_ORIGINAL','c');const originalWork=automation.tick();const startDeadline=Date.now()+(10000*(process.platform==='win32'?3:1));while(!busyStarted&&Date.now()<startDeadline)await new Promise(r=>setTimeout(r,10));assert(busyStarted);
  const supplementary=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_'+ 'd'.repeat(32),room_id:roomId,thread_id:'natural',from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'SUPPLEMENT: what do the other roles think while the original work continues?'});
  store.enqueueFollowup({id:'supplementary-discussion',roomId,originId:String(supplementary.messageId),trigger:'group-discussion',groupInput:{sourceJobId:'job-c'}});
  let discussionTick:Promise<void>|undefined;const replyDeadline=Date.now()+(15000*(process.platform==='win32'?3:1));while(store.jobs(roomId).filter(j=>j.groupResponse?.sourceJobId==='supplementary-discussion'&&['delivered','noop'].includes(j.state)).length<3&&Date.now()<replyDeadline){if(!discussionTick)discussionTick=automation.tick().finally(()=>discussionTick=undefined);await new Promise(r=>setTimeout(r,20));}
  assert.equal(store.job('job-c').state,'running');assert.equal(store.jobs(roomId).filter(j=>j.groupResponse?.sourceJobId==='supplementary-discussion'&&j.state==='delivered').length,2);
  const additions=store.jobs(roomId).filter(j=>j.groupResponse?.sourceJobId==='supplementary-discussion');
  assert.equal(additions.filter(j=>j.reason==='duplicate_answer').length,1);
  assert.equal(additions.filter(j=>j.results?.[0].groupAnswer?.role==='primary').length,1);
  const delta=additions.find(j=>j.results?.[0].groupAnswer?.role==='supplement').results[0];
  assert.equal(delta.groupAnswer.basis,'evidence');
  assert.match((await f.upstream.conversationMessage(roomId,delta.messageId)).message.text,/^【差异补充】/);
  assert.equal(store.workPage(roomId).jobs.find(j=>j.id===additions.find(item=>item.results?.[0]===delta).id)?.results[0].groupAnswer.role,'supplement');
  assert.equal(store.jobs(roomId).find(j=>j.groupResponse?.sourceJobId==='supplementary-discussion'&&j.groupResponse.botId===ids[0]).state,'queued');assert.equal(store.jobs().filter(j=>j.trigger==='peer').length,3,'a supplementary discussion cannot duplicate execution work');
  releaseBusy();await originalWork;if(discussionTick)await discussionTick;await automation.tick();assert.equal(store.job('job-c').state,'delivered');assert.deepEqual(errors,[]);
 const peerCount=store.jobs(roomId).filter(j=>j.trigger==='peer').length;await send('RECEIPT_FEEDBACK: 确实可以了','e');
  await automation.tick();assert.equal(store.job('job-e').state,'noop');assert.equal(store.job('job-e').groupPlan.members.length,0);
  const acknowledgementEnd=Date.now()+(15000*(process.platform==='win32'?3:1));while(store.jobs(roomId).filter(j=>j.groupResponse&&store.job(j.groupResponse.sourceJobId)?.groupInput?.reason==='unanswered_feedback'&&j.state==='delivered').length<2&&Date.now()<acknowledgementEnd){await automation.tick();await new Promise(r=>setTimeout(r,20));}
  const acknowledgements=store.jobs(roomId).filter(j=>j.groupResponse&&store.job(j.groupResponse.sourceJobId)?.groupInput?.reason==='unanswered_feedback'&&j.state==='delivered');assert.deepEqual(acknowledgements.map(j=>j.groupResponse.botId).sort(),[ids[1],ids[3]].sort());assert.equal(store.jobs(roomId).filter(j=>j.trigger==='peer').length,peerCount,'receipt review must not restart execution');
  const count=store.jobs(roomId).length;await automation.close();automation=make();await automation.tick();assert.equal(store.jobs(roomId).length,count,'silence review survives restart without duplicate replies');assert.deepEqual(errors,[]);
  await send('RECEIPT_FEEDBACK: superseded acknowledgement','f');await automation.tick();await automation.tick();const reviewId=store.jobs(roomId).find(j=>j.groupInput?.reason==='unanswered_feedback'&&j.originId===store.job('job-f').originId).id;const replies=publicRoles.length;await send('谢谢大家','1');await automation.tick();await automation.tick();assert.equal(publicRoles.length,replies,'a newer human turn prevents stale feedback replies');assert.equal(store.jobs(roomId).filter(j=>j.groupResponse?.sourceJobId===reviewId&&j.reason==='feedback_review_superseded').length,2);

  await send('DISCUSSION_ONLY_SLOW','4');await automation.tick();const slowTick=automation.tick();const slowEnd=Date.now()+10000;while(!slowPublicStarted&&Date.now()<slowEnd)await new Promise(r=>setTimeout(r,10));assert(slowPublicStarted);
  await send('LANEFREE_READ','5');let independentTick:Promise<void>|undefined;const independentEnd=Date.now()+15000*(process.platform==='win32'?3:1);while(store.job('job-5').state!=='delivered'&&Date.now()<independentEnd){if(!independentTick)independentTick=automation.tick().finally(()=>independentTick=undefined);await new Promise(r=>setTimeout(r,20));}
  assert.equal(store.job('job-5').state,'delivered','a public coordinator reply must not lock another member out of independent work');assert(store.jobs(roomId).some(j=>j.groupResponse?.sourceJobId==='job-4'&&j.state==='running'));await send('LANEFREE_SAME','6');await automation.tick();assert.equal(store.job('job-6').state,'queued','the same member must wait for its active public response');releaseSlow();await slowTick;if(independentTick)await independentTick;await automation.tick();assert.equal(store.job('job-6').state,'delivered');assert.deepEqual(errors,[]);
  // A reply to CTO must reach CTO even when the planner selects only development.
  // The old blocked execution stays unchanged; this is a fresh, bounded observation.
  writeFileSync(artifact,'FRESH_SOURCE_'+Date.now());
  store.enqueue('old-unknown',''+roomId,'old-source');const old=store.job('old-unknown');Object.assign(old,{state:'blocked',reason:'handoff_result_unknown'});store.save(old);const oldSnapshot=JSON.stringify(old);
  const quoted=(await f.upstream.messages(roomId,0,100)).messages.find((m:any)=>m.sender.logicalAgentId===ids[0]);assert(quoted);
  const researchSend=async(id:string,text:string)=>{const sent=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_'+id.repeat(32),room_id:roomId,thread_id:'natural',from:LOCAL_HUMAN,to:[],mentions:[],reply_to:String(quoted.messageId),ts:new Date().toISOString(),act:'chat',source_level:'principal',body:text});if(text.startsWith('RESEARCH_EXHAUST')){store.enqueue('summary-origin',roomId,String(sent.messageId));const queued=store.job('summary-origin');queued.afterJobId=old.id;store.save(queued);}store.enqueueFollowup({id:'research-'+id,roomId,originId:String(sent.messageId),trigger:'group-discussion',groupInput:{sourceJobId:old.id}});};
  await researchSend('2','RESEARCH_SOURCE: read the original source and give me the result');
  const researchEnd=Date.now()+20000*(process.platform==='win32'?3:1);while(store.jobs(roomId).filter(j=>j.groupResponse?.sourceJobId==='research-2'&&['delivered','noop'].includes(j.state)).length<2&&Date.now()<researchEnd){await automation.tick();await new Promise(r=>setTimeout(r,20));}
  const checks=store.jobs(roomId).filter(j=>j.groupResponse?.sourceJobId==='research-2');assert.deepEqual(checks.map(j=>j.groupResponse.botId).sort(),[ids[0],ids[2]].sort());assert.equal(checks.filter(j=>j.state==='delivered').length,1);assert.equal(checks.filter(j=>j.reason==='duplicate_answer').length,1);assert(checks.every(j=>j.toolTrace.some((t:any)=>t.name==='read'&&t.state==='completed')));assert.equal(JSON.stringify(store.job(old.id)),oldSnapshot);assert.equal(store.jobs(roomId).filter(j=>j.trigger==='peer').length,peerCount);assert.deepEqual(errors,[]);
  for(const check of checks.filter(j=>j.state==='delivered')){
   const raw=(await f.upstream.conversationMessage(roomId,check.results[0].messageId)).message;
   const reply=projectMessage(raw,store);
   assert.equal(reply.inlineCard?.title,'Verified findings');
   assert.match(reply.text,/^RESEARCH_RESULT: verified FRESH_SOURCE_/);
   assert.doesNotMatch(reply.text,/<kteam-card>/);
  }
  assert.equal(approvals.list().length,0);
  await automation.close();automation=make();await automation.tick();assert.equal(store.jobs(roomId).filter(j=>j.groupResponse?.sourceJobId==='research-2').length,2);
  await researchSend('3','RESEARCH_NO_EVIDENCE: do not fabricate a checked result');
  const missingEnd=Date.now()+15000*(process.platform==='win32'?3:1);while(store.jobs(roomId).filter(j=>j.groupResponse?.sourceJobId==='research-3'&&j.state==='blocked').length<2&&Date.now()<missingEnd){await automation.tick();await new Promise(r=>setTimeout(r,20));}
  assert.equal(store.jobs(roomId).filter(j=>j.groupResponse?.sourceJobId==='research-3'&&j.reason==='group_research_evidence_missing').length,2);assert.equal(JSON.stringify(store.job(old.id)),oldSnapshot);assert.deepEqual(errors,[]);
  const fresh=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_'+'7'.repeat(32),room_id:roomId,thread_id:'natural',from:LOCAL_HUMAN,to:[],mentions:[],reply_to:String(quoted.messageId),ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'RESEARCH_SOURCE: inspect current source after a planning format failure'});
  store.enqueue('format-source',roomId,String(fresh.messageId));const queued=store.job('format-source');queued.afterJobId=old.id;store.save(queued);
  store.enqueueFollowup({id:'format-failed',roomId,originId:String(fresh.messageId),trigger:'group-discussion',groupInput:{sourceJobId:old.id}});const formatFailed=store.job('format-failed');Object.assign(formatFailed,{state:'blocked',reason:'group_plan_invalid',failure:{code:'group_plan_invalid',phase:'routing',evidence:'captured'}});store.save(formatFailed);const formatSnapshot=JSON.stringify(formatFailed);
  const retryEnd=Date.now()+20000*(process.platform==='win32'?3:1);while(store.jobs(roomId).filter(j=>j.groupResponse&&store.job(j.groupResponse.sourceJobId)?.routingRetryOf==='format-failed'&&['delivered','noop'].includes(j.state)).length<2&&Date.now()<retryEnd){await automation.tick();await new Promise(r=>setTimeout(r,20));}
  const recovered=store.jobs(roomId).filter(j=>j.groupResponse&&store.job(j.groupResponse.sourceJobId)?.routingRetryOf==='format-failed');assert.equal(recovered.length,2);assert.equal(recovered.filter(j=>j.state==='delivered').length,1);assert.equal(recovered.filter(j=>j.reason==='duplicate_answer').length,1);assert(recovered.every(j=>j.toolTrace.some((t:any)=>t.name==='read'&&t.state==='completed')));assert.equal(JSON.stringify(store.job(old.id)),oldSnapshot);assert.equal(JSON.stringify(store.job('format-failed')),formatSnapshot);assert.equal(store.jobs(roomId).filter(j=>j.routingRetryOf==='format-failed').length,1);assert.deepEqual(errors,[]);
  await researchSend('8','RESEARCH_EXHAUST: deliver findings from the actual source even when observation steps are exhausted');
  const summaryEnd=Date.now()+60000*(process.platform==='win32'?3:1);while(store.jobs(roomId).filter(j=>j.groupResponse?.researchSummaryOf&&['delivered','noop'].includes(j.state)).length<2&&Date.now()<summaryEnd){await automation.tick();await new Promise(r=>setTimeout(r,20));}
  const summarized=store.jobs(roomId).filter(j=>j.groupResponse?.researchSummaryOf);assert.equal(summarized.length,2);assert.equal(summarized.filter(j=>j.state==='delivered').length,1);assert.equal(summarized.filter(j=>j.reason==='duplicate_answer').length,1);assert(summarized.every(j=>!j.toolTrace?.some((t:any)=>t.name==='read')));assert.equal(summaryCalls,2);const reads=researchBudgetReads;assert(reads>0);assert.equal(JSON.stringify(store.job(old.id)),oldSnapshot);await automation.tick();assert.equal(researchBudgetReads,reads);assert.equal(summaryCalls,2);assert.deepEqual(errors,[]);
  if(!legacyRecovery){
   writeFileSync(join(f.root,'outside-workspace.txt'),'OUT_OF_SCOPE');
   process.env.KTEAM_STAGED_DELIVERY_ROOMS=roomId;
   const partialOrigin=await send('PARTIAL_RESEARCH: review from available evidence','0');
   const timeout=Date.now()+(20000*(process.platform==='win32'?3:1));
   let closure:any;
   while(Date.now()<timeout){
    await automation.tick();
    closure=store.jobs(roomId).find(job=>job.originId===partialOrigin&&job.groupResponse?.researchClosure);
    if(closure?.state==='delivered')break;
    await new Promise(r=>setTimeout(r,20));
   }
   assert.equal(closure?.state,'delivered',JSON.stringify({closure,errors}));
   assert.equal(closure.activeBotId,ids[0]);
   assert.equal(closure.results[0].groupAnswer.basis,'conclusion');
   const replies=store.jobs(roomId).filter(job=>job.originId===partialOrigin&&job.groupResponse&&!job.groupResponse.researchClosure);
   assert.equal(replies.length,2);
   const blocked=replies.find(job=>job.activeBotId===ids[1]);
   assert.equal(blocked.reason,'group_research_evidence_missing');
   assert.ok(blocked.toolTrace.some((event:any)=>event.code==='research_path_outside_workspace'));
   const originalBlocked=JSON.stringify(blocked);
   assert.equal(replies.find(job=>job.activeBotId===ids[2]).state,'delivered');
   await automation.close();automation=make();await automation.tick();
   assert.equal(closureCalls,1);
   assert.equal(JSON.stringify(store.job(blocked.id)),originalBlocked);
   const answer=(await f.upstream.conversationMessage(roomId,closure.results[0].messageId)).message as any;
   assert.match(answer.text,/^【差异补充】COORDINATOR_CLOSURE/);
   assert.equal(store.jobs(roomId).filter(job=>job.originId===partialOrigin&&job.groupResponse?.researchClosure).length,1);
   const rootView=store.workPage(roomId).jobs.find(j=>j.originId===partialOrigin&&j.stagedDelivery);
   assert.equal(rootView?.firstFinding?.kind,'public_research');
   assert.equal(rootView?.firstFinding?.messageId,replies.find(job=>job.state==='delivered').results[0].messageId);
   if(priorPilot===undefined)delete process.env.KTEAM_STAGED_DELIVERY_ROOMS;else process.env.KTEAM_STAGED_DELIVERY_ROOMS=priorPilot;
   const agreementId='msg_'+createHash('sha256').update('review-agreement-after-timeout').digest('hex').slice(0,32);
   const agreement=await new CollaborationService(f.upstream).send({aimp:'1.0',id:agreementId,room_id:roomId,thread_id:'natural',
    from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'赞同'});
   const agreementJob='job-'+agreement.messageId;
   store.enqueue(agreementJob,roomId,String(agreement.messageId));
   const interrupted=store.job(agreementJob);
   Object.assign(interrupted,{state:'blocked',reason:'execution_timeout',groupPlanPending:true,
    failure:{code:'execution_timeout',phase:'routing',evidence:'captured',botId:ids[0]}});
   store.save(interrupted);
   const preserved=JSON.stringify(interrupted),replyDeadline=Date.now()+6000;
   let acknowledged:any;
   while(Date.now()<replyDeadline){
    await automation.tick();
    acknowledged=store.jobs(roomId).find(job=>job.originId===agreement.messageId&&job.groupResponse?.researchAgreement);
    if(acknowledged?.state==='delivered')break;
    await new Promise(r=>setTimeout(r,20));
   }
   assert.equal(acknowledged?.state,'delivered',JSON.stringify({acknowledged,errors}));
   assert.equal(acknowledged.calls,0);
   assert.equal(acknowledged.toolTrace?.length??0,0);
   assert.equal(JSON.stringify(store.job(interrupted.id)),preserved);
   assert.equal(new WorkRecovery(f.upstream,store,coordinator).view(roomId,[]),null);

   const reply=(await f.upstream.conversationMessage(roomId,acknowledged.results[0].messageId)).message as any;
   assert.match(reply.text,/已记录你认可/);
   await automation.tick();
   assert.equal(store.jobs(roomId).filter(job=>job.originId===agreement.messageId&&job.groupResponse?.researchAgreement).length,1);

   assert.deepEqual(errors,[]);
  }
  const mention=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_'+'9'.repeat(32),room_id:roomId,thread_id:'natural',from:LOCAL_HUMAN,to:[],mentions:['agent://kteam.local/'+ids[0]],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'MENTION_REPAIR'});store.enqueue('mentioned-format-failure',roomId,String(mention.messageId));const mentioned=store.job('mentioned-format-failure');Object.assign(mentioned,{state:'blocked',groupPlanPending:true,reason:'group_plan_invalid',failure:{code:'group_plan_invalid',phase:'routing',evidence:'captured'}});store.save(mentioned);const mentionedSnapshot=JSON.stringify(mentioned);
  const mentionEnd=Date.now()+60000*(process.platform==='win32'?3:1);let recoveredMention:any;while(Date.now()<mentionEnd){await automation.tick();recoveredMention=store.jobs(roomId).find(j=>j.recoveryOf===mentioned.id);if(recoveredMention?.state==='delivered')break;await new Promise(r=>setTimeout(r,20));}
  assert.equal(recoveredMention?.state,'delivered',JSON.stringify(store.jobs(roomId).map(j=>({id:j.id,state:j.state,reason:j.reason}))));assert.equal(mentionPlannerCalls,2);assert(recoveredMention.routingRepair.attempted&&recoveredMention.routingRepair.succeeded);assert.deepEqual(recoveredMention.groupPlan.members,[ids[0]]);assert.equal(JSON.stringify(store.job(mentioned.id)),mentionedSnapshot);assert.equal(JSON.stringify(store.job(old.id)),oldSnapshot);await automation.tick();assert.equal(mentionPlannerCalls,2);assert.deepEqual(errors,[]);

  for(const referencesSaved of [true,false]){
  const expiredMessage=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_'+createHash('sha256').update('expired-stage-'+legacyRecovery+'-'+referencesSaved).digest('hex').slice(0,32),room_id:roomId,thread_id:'natural',from:LOCAL_HUMAN,to:[],mentions:['agent://kteam.local/'+ids[0]],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'EXPIRED_STAGE_RECOVERY'});
  const expiredId='expired-stage-source-'+referencesSaved;store.enqueue(expiredId,roomId,String(expiredMessage.messageId));const expired=store.job(expiredId),stageIds=['work-handoff:expired-fixture-'+referencesSaved,'work-handoff:unknown-fixture-'+referencesSaved];
  for(const [index,stageId] of stageIds.entries())store.saveOperation({id:stageId,jobId:expired.id,roomId,botId:ids[0],status:index===0?'failed':'unknown',reason:index===0?'handoff_wait_expired':'handoff_result_unknown'},0);
  Object.assign(expired,{state:'blocked',reason:'handoff_wait_expired',activeBotId:ids[0],members:[ids[0]],groupPlan:{...structuredClone(recoveredMention.groupPlan),stageOperations:referencesSaved?stageIds:[]}});store.save(expired);const expiredSnapshot=JSON.stringify(expired),stageSnapshots=stageIds.map(id=>JSON.stringify(store.operation(id))),peersBefore=store.jobs().filter(j=>j.trigger==='peer').length;
  const resumed=await new WorkRecovery(f.upstream,store,coordinator).continue(roomId,{jobId:expired.id,requestId:'recover-expired-stages'}),resumeEnd=Date.now()+30000*(process.platform==='win32'?3:1);
  while(Date.now()<resumeEnd&&store.job(resumed.jobId).state!=='delivered'){await automation.tick();await new Promise(r=>setTimeout(r,20));}
  const restoredWork=store.job(resumed.jobId);assert.equal(restoredWork.recoveryContext.reviewGroupStages,true);assert.equal(restoredWork.state,'delivered',JSON.stringify({reason:restoredWork.reason,failure:restoredWork.failure}));assert(restoredWork.toolTrace.some((event:any)=>event.name==='read'&&event.state==='completed'),
   JSON.stringify({source:expiredId,events:restoredWork.toolTrace.map((e:any)=>[e.type,e.name,e.state,e.code]),errors}));
  assert.ok(reviewedSources.has(expiredId),'the provider must receive the artifact from the current recovery');assert.equal(store.jobs().filter(j=>j.trigger==='peer').length,peersBefore,'expired and unknown stages must not be replayed');assert.equal(JSON.stringify(store.job(expired.id)),expiredSnapshot);assert.deepEqual(stageIds.map(id=>JSON.stringify(store.operation(id))),stageSnapshots);assert.equal(JSON.stringify(store.job(old.id)),oldSnapshot);assert.deepEqual(errors,[]);
  }
  if(!legacyRecovery){
   const sent=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_'+createHash('sha256').update('invalid-plan-recovery').digest('hex').slice(0,32),room_id:roomId,thread_id:'natural',from:LOCAL_HUMAN,to:[],mentions:['agent://kteam.local/'+ids[2],'agent://kteam.local/'+ids[3]],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'INVALID_PLAN_RECOVERY'});
   const jobId='invalid-plan-recovery';
   store.enqueue(jobId,roomId,String(sent.messageId));
   const peersBefore=store.jobs(roomId).filter(j=>j.trigger==='peer').length;
   const recovery=new WorkRecovery(f.upstream,store,coordinator);
   const updates=()=>store.jobs(roomId).filter(j=>j.groupResponse?.sourceJobId===jobId);
   const until=Date.now()+20000*(process.platform==='win32'?3:1);
   while(!updates().some(job=>job.state==='delivered')&&Date.now()<until)await automation.tick();
   const blocked=store.job(jobId), snapshot=JSON.stringify(blocked);
   assert.equal(blocked.state,'blocked');
   assert.equal(blocked.failure.causeCode,'work_requires_eligible_coordinator');
   assert.equal(blocked.routingRepair.finalIssue.field,'members');
   assert.equal(invalidPlannerCalls,2);
   assert.deepEqual(updates().map(job=>[job.groupResponse.botId,job.state]),[[firstEligible,'delivered']]);
   assert.match((await f.upstream.conversationMessage(roomId,updates()[0].results[0].messageId)).message.text,/尚未派发执行任务/);
   assert.equal(store.jobs(roomId).filter(j=>j.trigger==='peer').length,peersBefore);
   const next=await recovery.continue(roomId,{jobId,requestId:'retry-invalid-plan'});
   assert.equal((await recovery.continue(roomId,{jobId,requestId:'retry-invalid-plan-again'})).jobId,next.jobId);
   const recoveryEnd=Date.now()+20000*(process.platform==='win32'?3:1);
   while(!store.jobs(roomId).some(job=>job.groupResponse?.sourceJobId===next.jobId&&job.state==='delivered')&&Date.now()<recoveryEnd)await automation.tick();
   assert(store.jobs(roomId).some(job=>job.groupResponse?.sourceJobId===next.jobId&&job.state==='delivered'));
   assert.equal(invalidPlannerCalls,3);
   assert.equal(JSON.stringify(store.job(jobId)),snapshot);
   assert.equal(store.jobs(roomId).filter(j=>j.trigger==='peer').length,peersBefore);
   assert.deepEqual(errors,[]);
  }
  if(!legacyRecovery){
   const original=store.job(workId),reviewPath=join(workspace,'versioned-review.txt');
   writeFileSync(reviewPath,'REVIEW_FROZEN_FIXTURE');
   const file=captureGeneratedFile(reviewPath,hostRoot,roomId);
   recordGeneratedFile(store,original,{id:'peer-review-fixture',state:'committed',name:'write',botId:ids[0],file});
   const review=new ArtifactReview(f.upstream,store,new ConversationService(hostRoot,f.upstream,store),automation.inputs!);
   const request={toolCallId:'peer-review-fixture',expectedSha256:file.sha256,botId:ids[3],requestId:'same-review'};
   assert.ok((await review.view(roomId,request.toolCallId)).peerReviewers?.some(bot=>bot.id===ids[3]&&bot.name==='qa'));
   await assert.rejects(review.requestPeer(roomId,{...request,botId:ids[0]}),/artifact_peer_unavailable/);
   const created=await review.requestPeer(roomId,request);
   assert.equal((await review.requestPeer(roomId,request)).jobId,created.jobId);
   await automation.tick();
   const completed=store.job(created.jobId);
   assert.equal(completed.state,'delivered',JSON.stringify({state:completed.state,reason:completed.reason}));
   assert.equal(completed.results[0].botId,ids[3]);
   const response=await f.upstream.conversationMessage(roomId,completed.results[0].messageId);
   assert.match(response.message.text,/PEER_REVIEW/);
   const stale=await review.requestPeer(roomId,{...request,requestId:'stale-review'});
   writeFileSync(reviewPath,'Changed before the model could review');
   await automation.tick();
   assert.equal(store.job(stale.jobId).reason,'generated_file_changed');
   process.env.KTEAM_STAGED_DELIVERY_ROOMS=roomId;
   const delayed=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_'+createHash('sha256').update('staged-delay').digest('hex').slice(0,32),
    room_id:roomId,thread_id:'natural',from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'STAGED_DELAYED_GROUP_PLAN'});
   const lateJob='job-'+delayed.messageId;
   store.enqueue(lateJob,roomId,String(delayed.messageId));
   await automation.tick();
   assert.equal(store.job(lateJob).reason,'staged_routing_not_started');
   await new Promise(resolve=>setTimeout(resolve,1500));await automation.tick();
   assert.equal(store.job(lateJob).state,'blocked');
   assert(!store.job(lateJob).task);
   assert(!store.jobs(roomId).some(j=>j.groupResponse?.sourceJobId===lateJob||j.groupInput?.sourceJobId===lateJob));
   assert.deepEqual(errors,[]);

   // A real five-member fan-out still runs in parallel, but commits exactly one room reply.
   const fifth=(await coordinator.createMember({name:'support',modelId:'group-test',requestId:'group-support'},{requestSource:'user'})).bot;
   ids.push(fifth.id);
   await saveBotProfile(f.upstream,store,{botId:fifth.id,expectedRevision:0,description:'support',instructions:'Use the synthetic workspace.',participation:'auto',workspace,followup:false});
   const second=(await coordinator.createGroup({title:'Five speakers',memberAgentIds:ids,requestId:'group-five'},{requestSource:'user'})).room.roomId;
   await roles.ready(second);
   const same=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_'+createHash('sha256').update('five').digest('hex').slice(0,32),
    room_id:second,thread_id:'natural',from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'DISCUSSION_ONLY_FIVE'});
   store.enqueue('five',second,String(same.messageId));
   const finish=Date.now()+20000*(process.platform==='win32'?3:1);
   while(Date.now()<finish&&store.jobs(second).filter(j=>j.groupResponse&&['delivered','noop'].includes(j.state)).length<5)await automation.tick();
   const five=store.jobs(second).filter(j=>j.groupResponse);
   assert.equal(readyCount,5,JSON.stringify(five.map(row=>[row.state,row.reason])));
   assert.equal(store.job('five').reason,'group_discussion_dispatched');
   assert.equal(five.filter(j=>j.state==='delivered'&&j.results[0].groupAnswer.role==='primary').length,1);
   assert.equal(five.filter(j=>j.state==='noop'&&j.reason==='duplicate_answer').length,4);
   const published=()=>f.upstream.messages(second,0,100).then((page:any)=>page.messages.filter((m:any)=>m.sourceRef?.kind==='aimp_reply'));
   assert.equal((await published()).length,1);
   await automation.close();automation=make();await automation.tick();
   assert.equal((await published()).length,1);
   assert.deepEqual(errors,[]);
  }
 }finally{if(priorPilot===undefined)delete process.env.KTEAM_STAGED_DELIVERY_ROOMS;else process.env.KTEAM_STAGED_DELIVERY_ROOMS=priorPilot;releaseBusy();releaseSlow();approvals.close();await automation?.close();await roles?.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));store.close();if(priorConfig===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=priorConfig;if(priorPlugins===undefined)delete process.env.KTEAM_DISABLE_GLOBAL_PLUGINS;else process.env.KTEAM_DISABLE_GLOBAL_PLUGINS=priorPlugins;await f.close();}
});
