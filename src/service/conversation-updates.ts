import {textPrefix} from '../protocol/text.js';
import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {KTeamError,record,fields,text} from '../errors.js';
import type {Upstreams} from '../adapters/upstream.js';
import type {TeamStore} from './team-store.js';
import type {TeamAutomation} from './automation.js';
import type {TeamCoordinator} from './coordination.js';
import type {ToolApprovals} from './tool-approvals.js';
import type {AgentLinks} from './agent-links.js';
import type {WorkRecovery} from './work-recovery.js';
import type {TeamRoles} from './team-roles.js';
import {ConversationService} from './conversation.js';
import {cachedDailyCardUpdates} from './assistant-daily-card-receipts.js';
import {conversationPage} from './conversation-pages.js';
import {sharedRuntime} from '../runtime/native.js';
import {generatedFilePath} from '../runtime/generated-files.js';
import {projectGroupPlan,stageReviewId,projectWork,projectWorkEvent} from './work-projection.js';
import {executionDiagnostic} from '../protocol/execution-failure.js';

const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function sequence(value:unknown):number {
 if(!Number.isSafeInteger(value)||Number(value)<0)throw new KTeamError('conversation_cursor_invalid');
 return Number(value);
}
type Cursor={v:1;room:string;epoch:string;seq:number;work:number;shared:string;settings:string;global:number;tasksAt:number};
const CACHE_MS=4000;
const scopeKey=({room,members}:{room?:unknown;members?:unknown})=>digest({room,members});
type ReadContext={now:number;force:boolean;key:string};

/** Only identical in-flight owner reads can be joined. A new read supersedes the
 * old one even on the same clock tick. Rejections never populate the cache. */
class Section<T> {
 private current?:{at:number;value:T};
 private pending?:{at:number;key:string;task:Promise<T>};
 read({now,force,key}:ReadContext,refresh:boolean,load:()=>Promise<T>):Promise<T>{
  if(!force){
   if(this.pending?.key===key&&now>=this.pending.at&&now-this.pending.at<CACHE_MS)return this.pending.task;
   if(!refresh&&this.current&&now>=this.current.at&&now-this.current.at<CACHE_MS)return Promise.resolve(this.current.value);
  }
  this.current=undefined;
  const task=load().then(value=>{
   if(this.pending?.task===task)this.current={at:now,value};
   return value;
  }).finally(()=>{if(this.pending?.task===task)this.pending=undefined;});
  this.pending={at:now,key,task};
  return task;
 }
}

async function loadWork(upstream:Upstreams,store:TeamStore,roomId:string,stamp:number){
 const snapshot=await upstream.aimp(roomId,'tasks');
 const page=store.workPage(roomId),active=store.workPage(roomId,undefined,true);
 const jobs=[...new Map([...active.jobs,...page.jobs].map(job=>[job.id,job])).values()]
  .sort((a,b)=>String(b.createdAt??'').localeCompare(String(a.createdAt??''))).map(job=>store.withModelBudgetEvidence(job));
 const wanted=new Set(jobs.map(job=>job.task?.taskRef));
 const allTasks=(snapshot.tasks??[]) as any[];
 const tasks=allTasks.filter(task=>wanted.has(task.taskRef)||!['accepted','halted','cancelled'].includes(task.state)).slice(-50).map(task=>({taskRef:task.taskRef,threadId:task.threadId,state:task.state,revision:task.revision,headId:task.headId,headHash:task.headHash,terms:{description:String(task.terms?.description??'').slice(0,1024)}}));
 return {stamp,allTasks,jobs,tasks,recordCursor:page.nextBefore,activeLimited:active.nextBefore!==undefined};
}

type Cached={scope:string;version:number;work:Section<Awaited<ReturnType<typeof loadWork>>>;data:Section<Record<string,any>>};
/** Signed read positions over the original owners. This is not an execution event log. */
export class ConversationUpdates {
 private key=randomBytes(32);
 private cache=new Map<string,Cached>();
 private lastStamp=0;
 constructor(
  private upstream:Upstreams,private store:TeamStore,private conversations:ConversationService,
  private automation:TeamAutomation,private coordinator:TeamCoordinator,private approvals:ToolApprovals,
  private links:AgentLinks,private recovery:WorkRecovery,private roles:TeamRoles,private epoch:string,
 ){}
 private cursor(value:unknown,roomId:string):Cursor|undefined {
  if(typeof value!=='string'||value.length>2048)return;
  try {
   const [encoded,signature,...rest]=value.split('.');
   if(!encoded||!signature||rest.length||!/^[a-f0-9]{64}$/.test(signature))return;
   const bytes=Buffer.from(encoded,'base64url'),expected=createHmac('sha256',this.key).update(bytes).digest();
   if(!timingSafeEqual(expected,Buffer.from(signature,'hex')))return;
   const result=JSON.parse(bytes.toString('utf8'));
   if(result.room!==roomId)throw new KTeamError('conversation_cursor_scope',403);
   if(result.v!==1||result.epoch!==this.epoch)return;
   for(const key of ['seq','work','global','tasksAt'])sequence(result[key]);
   if(typeof result.shared!=='string'||typeof result.settings!=='string')return;
   return result;
  }catch(error){if(error instanceof KTeamError&&error.code==='conversation_cursor_scope')throw error;return;}
 }
 private seal(value:Cursor){
  const bytes=Buffer.from(JSON.stringify(value));
  return bytes.toString('base64url')+'.'+createHmac('sha256',this.key).update(bytes).digest('hex');
 }
 private entry(roomId:string,scope:string,version:number):Cached {
  const found=this.cache.get(roomId);
  this.cache.delete(roomId);
  if(found?.scope===scope){
   if(found.version!==version){found.version=version;found.work=new Section();}
   this.cache.set(roomId,found);return found;
  }
  while(this.cache.size>=8)this.cache.delete(this.cache.keys().next().value!);
  const value:Cached={scope,version,work:new Section(),data:new Section()};this.cache.set(roomId,value);return value;
 }
 private shared(data:any,ids:Set<string>){
  const states=(data.messageState??[]).filter((state:any)=>ids.has(state.messageId)||state.pinned);
  return {shared:data.shared,library:data.library,messageState:states.slice(0,350),messageStateLimited:states.length>350,historyAvailable:!!data.history?.length};
 }
 private async sameScope(roomId:string,before:any){
  const after=await this.conversations.scope(roomId);
  if(scopeKey(after)!==scopeKey(before))throw new KTeamError('team_scope_changed',409);
  return after;
 }
 async read(value:unknown){
  const input=record(value);
  fields(input,['roomId','cursor','resumeAfter','tail','messageIds','sequences','force','dailyCardIds']);
  const roomId=text(input.roomId,'room_id'),scope=await this.conversations.scope(roomId);
  if(input.cursor!==undefined&&(typeof input.cursor!=='string'||input.cursor.length>2048)
   ||input.tail!==undefined&&typeof input.tail!=='boolean'||input.force!==undefined&&typeof input.force!=='boolean'
   ||input.messageIds!==undefined&&(!Array.isArray(input.messageIds)||input.messageIds.length>300||input.messageIds.some(id=>typeof id!=='string'||id.length>256))
   ||input.sequences!==undefined&&(!Array.isArray(input.sequences)||input.sequences.length>300||input.sequences.some(n=>!Number.isSafeInteger(n)||Number(n)<1)))throw new KTeamError('conversation_cursor_invalid');
  const ids=new Set<string>((input.messageIds as string[]|undefined)??[]),sequences=new Set<number>((input.sequences as number[]|undefined)??[]);
  const cardIds=input.dailyCardIds;
  if(cardIds!==undefined&&(!Array.isArray(cardIds)||cardIds.length>300||cardIds.some(id=>typeof id!=='string'||!ids.has(id))))throw new KTeamError('conversation_cursor_invalid');
  const prior=this.cursor(input.cursor,roomId),resume=input.resumeAfter===undefined?0:sequence(input.resumeAfter),reset=!prior;
  let after=input.tail===true?0:prior?.seq??resume;
  // An untrusted persisted offset past the real head cannot hide the original history.
  if(reset&&resume>0&&!input.tail){const head=await conversationPage(this.upstream,roomId,{tail:true,limit:1});if(resume>Number(head.toSequence??0))after=0;}
  const messages=await conversationPage(this.upstream,roomId,{after,tail:!!input.tail||reset&&after===0,limit:50},this.store);
  for(const message of messages.messages){ids.add(message.messageId);sequences.add(message.roomSequence);}
  const observed=Math.max(after,messages.toSequence??0),version=this.store.viewRevision(roomId),global=this.store.viewRevision(),cache=this.entry(roomId,scopeKey(scope),version),now=Date.now(),errors:{section:string;code:string}[]=[];
  let work:any,shared:any,settings:any,roles:any,proposals:any,workVersion=prior?.work??0,taskStamp=prior?.tasksAt??0;
  const context={now,force:input.force===true,key:JSON.stringify([version,global,observed,messages.totalMessages])};
  const changed=reset||messages.messages.length>0||observed!==prior?.seq;
  const [taskRead,sharedRead]=await Promise.allSettled([
   cache.work.read(context,changed,()=>{
    this.lastStamp=Math.max(now,this.lastStamp+1);
    return loadWork(this.upstream,this.store,roomId,this.lastStamp);
   }),
   cache.data.read(context,changed,()=>this.conversations.data(roomId)),
  ]);
  if(taskRead.status==='fulfilled'){
   // The caller may still have an old cursor even when another client refreshed this room.
   const {stamp,jobs,tasks,allTasks,recordCursor,activeLimited}=taskRead.value;
   if(stamp!==taskStamp){
    work={ok:true,jobs,tasks,answerReceipts:this.automation.privateChats?.answerReceipts?.(roomId,ids)??[],stagedInputReceipts:this.store.stagedInputReceipts(roomId,[...ids]),recordCursor,activeLimited,tasksLimited:allTasks.length>tasks.length,
     workingBotIds:this.store.workingBotIds(),questions:this.automation.privateChats?.questions(roomId)??[],approvals:this.approvals.list(roomId),connection:this.links.forRoom(roomId),groupPickups:this.links.groupPickups(roomId,ids),
     recovery:jobs.some(job=>['unknown','blocked','stopped'].includes(job.state))?this.recovery.view(roomId,allTasks):undefined,
     pendingSubmissions:this.store.pendingSubmissions(roomId),inputReceipts:[...this.automation.automatic?.receipts(roomId)??[],...this.automation.inputs?.receipts(roomId)??[]],
     inputCapabilities:jobs.filter(job=>['routing','running','waiting'].includes(job.state)).map(job=>this.automation.inputs?.capability(job))};
    workVersion=version;taskStamp=stamp;proposals=this.coordinator.proposals(roomId);
    if(this.store.settings(roomId)?.kind==='group'){
     try{roles=(await this.roles.view(roomId)).roles;}catch(error){errors.push({section:'roles',code:error instanceof KTeamError?error.code:'team_roles_unavailable'});}
    }
   }
  }else errors.push({section:'work',code:taskRead.reason instanceof KTeamError?taskRead.reason.code:'conversation_work_unavailable'});
  let sharedHash=prior?.shared??'';
  if(sharedRead.status==='fulfilled'){
   const projection=this.shared(sharedRead.value,ids);
   // The source of a shared note may have its own, independently revoked membership.
   if(projection.shared?.sourceRef){
    try{await this.conversations.scope(projection.shared.sourceRef.roomId);}
    catch{projection.shared={...projection.shared,sourceRef:undefined};}
   }
   const hash=digest(projection);
   if(reset||input.force||hash!==sharedHash){shared=projection;sharedHash=hash;}
  }else errors.push({section:'shared',code:sharedRead.reason instanceof KTeamError?sharedRead.reason.code:'conversation_shared_unavailable'});
  const current=await this.sameScope(roomId,scope);
  const view={settings:this.store.settings(roomId),seen:this.store.seenWithin(roomId,[...sequences]),members:current.members},settingsHash=digest(view);
  if(reset||input.force||settingsHash!==prior?.settings)settings=view;
  const cursor=this.seal({v:1,room:roomId,epoch:this.epoch,seq:observed,work:workVersion,shared:sharedHash,settings:settingsHash,global,tasksAt:taskStamp});
  const cardUpdates=cardIds?.length&&(reset||input.force||global!==prior?.global)?cachedDailyCardUpdates(this.store,roomId,cardIds):undefined;
  const response={ok:true,roomId,cursor,...cardUpdates,previousCursor:input.cursor??null,reset,messages,work,shared,settings,roles,proposals,errors,globalChanged:reset||global!==prior?.global};
  if(Buffer.byteLength(JSON.stringify(response))>1750*1024)throw new KTeamError('conversation_projection_too_large',413);
  return response;
 }
 async history(value:unknown){
  const input=record(value);fields(input,['roomId','after','before','tail']);
  if(input.tail!==undefined&&typeof input.tail!=='boolean')throw new KTeamError('conversation_cursor_invalid');
  const roomId=text(input.roomId,'room_id'),scope=await this.conversations.scope(roomId);
  const result=await conversationPage(this.upstream,roomId,{after:input.after===undefined?0:sequence(input.after),before:input.before===undefined?undefined:sequence(input.before),tail:input.tail===true,limit:50},this.store);
  await this.sameScope(roomId,scope);return result;
 }
 async records(value:unknown){
  const input=record(value);fields(input,['roomId','before']);
  const roomId=text(input.roomId,'room_id'),scope=await this.conversations.scope(roomId);
  const page=this.store.workPage(roomId,input.before===undefined?undefined:sequence(input.before));
  await this.sameScope(roomId,scope);return {ok:true,...page};
 }
 private async visibleGroupPlan(job:any){
  const plan=projectGroupPlan(this.store,job);
  if(!plan)return;
  const rooms=new Set(plan.stages.flatMap(stage=>stage.requests.flatMap(request=>request.evidence?[request.evidence.roomId]:[])));
  if(!rooms.size)return plan;
  const visible=new Set(await Promise.all([...rooms].map(async room=>{
   try{await this.conversations.owner(room);return room;}catch{return undefined;}
  })));
  return {...plan,stages:plan.stages.map(stage=>{
   if(!stage.requests.some(request=>request.evidence&&!visible.has(request.evidence.roomId)))return stage;
   return {...stage,witness:undefined,review:undefined,requests:stage.requests.map(request=>
    request.evidence&&!visible.has(request.evidence.roomId)?{...request,state:'unknown',evidence:undefined}:request)};
  })};
 }
 async reviewStage(value:unknown,assertCurrent=()=>{}){
  const input=record(value);fields(input,['roomId','jobId','index','witness','expectedRevision','decision','note']);
  const roomId=text(input.roomId,'room_id'),jobId=text(input.jobId,'job_id'),index=Number(input.index);
  if(!Number.isSafeInteger(index)||input.index!==index||index<0||!['pass','rework'].includes(String(input.decision)))throw new KTeamError('stage_review_invalid');
  const note=input.note===undefined?'':text(input.note,'stage_review_note',1200).trim();
  if(input.decision==='rework'&&!note)throw new KTeamError('stage_review_note_required');
  await this.conversations.owner(roomId);
  const scope=await this.conversations.scope(roomId);
  const original=this.store.job(jobId);
  const visible=original?.roomId===roomId?(await this.visibleGroupPlan(original))?.stages[index]:undefined;
  if(!visible?.witness||visible.witness!==input.witness)throw new KTeamError('stage_evidence_changed',409);
  await this.sameScope(roomId,scope);assertCurrent();
  return this.store.transaction(()=>{
   const job=this.store.job(jobId),stage=job?.roomId===roomId?projectGroupPlan(this.store,job)?.stages[index]:undefined;
   if(!stage?.witness||stage.witness!==input.witness)throw new KTeamError('stage_evidence_changed',409);
   const id=stageReviewId(jobId,index),prior=this.store.operation(id);
   if(prior?.witness===stage.witness&&prior.decision===input.decision&&prior.note===note)return {ok:true,reused:true};
   if((stage.review?.revision??0)!==input.expectedRevision)throw new KTeamError('stage_review_changed',409);
   this.store.saveOperation({id,roomId,jobId,index,witness:stage.witness,decision:input.decision,note,actor:'human://kteam.local/user.local',reviewedAt:new Date().toISOString()},prior?.revision??0);
   this.store.save(job);
   return {ok:true};
  });
 }
 async stageEvidence(value:unknown){
  const input=record(value);fields(input,['roomId','jobId','index','botId']);
  const roomId=text(input.roomId,'room_id'),jobId=text(input.jobId,'job_id'),botId=text(input.botId,'bot_id'),index=Number(input.index);
  if(!Number.isSafeInteger(index)||input.index!==index||index<0)throw new KTeamError('stage_review_invalid');
  const scope=await this.conversations.scope(roomId);
  const evidence=()=>{
   const job=this.store.job(jobId);
   return job?.roomId===roomId?projectGroupPlan(this.store,job)?.stages[index]?.requests.find(item=>item.botId===botId)?.evidence:undefined;
  };
  const expected=evidence();
  if(!expected)throw new KTeamError('stage_evidence_unavailable',404);
  await this.conversations.owner(expected.roomId);
  const {message}=await this.upstream.conversationMessage(expected.roomId,expected.messageId);
  const actual=message as any;
  await this.conversations.owner(expected.roomId);
  await this.sameScope(roomId,scope);
  const current=evidence();
  if(current?.messageId!==expected.messageId||current?.roomId!==expected.roomId||actual?.sender?.logicalAgentId!==botId||actual?.sourceRef?.kind!=='aimp_reply')throw new KTeamError('stage_evidence_changed',409);
  return {ok:true,text:String(actual.text??'').slice(0,16000)};
 }
 async detail(value:unknown){
  const input=record(value);fields(input,['roomId','jobId','messageId','eventId','part']);if(input.part!==undefined&&!['summary','draft','cards'].includes(String(input.part)))throw new KTeamError('conversation_cursor_invalid');
  const roomId=text(input.roomId,'room_id'),scope=await this.conversations.scope(roomId);
  const original=input.jobId===undefined?this.store.jobForMessage(roomId,text(input.messageId,'message_id')):this.store.job(text(input.jobId,'job_id'));
  if(!original||original.roomId!==roomId)throw new KTeamError('work_record_not_found',404);
  const job=this.store.withModelBudgetEvidence(original);
  const version=this.store.workRecordVersion(job.id);
  const core=await sharedRuntime(),event=input.eventId===undefined?undefined:(job.toolTrace??[]).find((event:any)=>event.id===text(input.eventId,'event_id'));
  if(input.eventId!==undefined&&!event)throw new KTeamError('work_event_not_recorded',404);
  let budget=512*1024,truncated=false;
  const bounded=(value:any,depth=0):any=>{
   if(budget<=0||depth>10){truncated=true;return '[记录预览已截断]';}
   if(typeof value==='string'){
    const safe=core.redactSecrets(value).text,max=input.part==='cards'?512*1024:input.part==='draft'?32768:16384;
    let result=textPrefix(safe,max);if(result.length<safe.length)truncated=true;
    if(Buffer.byteLength(result)>budget){result=Buffer.from(result).subarray(0,Math.max(0,budget-3)).toString('utf8');truncated=true;}
    budget-=Buffer.byteLength(result);return result;
   }
   budget-=8;
   if(Array.isArray(value)){if(value.length>100)truncated=true;return value.slice(0,100).map(item=>bounded(item,depth+1));}
   if(value&&typeof value==='object'){const entries=Object.entries(value);if(entries.length>100)truncated=true;return Object.fromEntries(entries.slice(0,100).map(([key,value])=>{budget-=Buffer.byteLength(key)+4;return [key,bounded(value,depth+1)];}));}
   return value;
  };
  // Select display fields before redaction; never send the entire internal job or harness configuration.
  let peerReviewStale=false;
  if(job.artifactPeerReview){
   try{generatedFilePath(this.store,roomId,job.artifactPeerReview.toolCallId);}
   catch{peerReviewStale=true;}
  }
  const summary={peerReviewStale,...projectWork(job,version),diagnostic:executionDiagnostic(job),groupPlan:await this.visibleGroupPlan(job),workEvidence:job.workEvidence??[],workEvidenceLimited:job.workEvidenceLimited===true,generatedFiles:this.store.generatedFilesForJob(roomId,job.id),toolTrace:(job.toolTrace??[]).map(projectWorkEvent),toolTraceLimited:(job.toolTrace??[]).length>=100};
  const selected=input.part==='summary'?summary:input.part==='draft'?{id:job.id,state:job.state,answerDraft:job.answerDraft??job.partialText}:input.part==='cards'?{id:job.id,cards:job.cards??[]}:{...summary,toolTrace:(job.toolTrace??[]).map((event:any)=>({...event,output:undefined,outputAvailable:event.type==='tool_output_saved'&&!!event.output})),answerDraft:job.answerDraft,cards:job.cards??[],harness:job.harness?{toolNames:job.harness.toolNames,memoryBackend:job.harness.memoryBackend}:undefined};
  const result=bounded(event?{...event,output:undefined,outputAvailable:event.type==='tool_output_saved'&&!!event.output}:selected);
  if(Buffer.byteLength(JSON.stringify(result))>1750*1024)throw new KTeamError('conversation_projection_too_large',413);
  await this.sameScope(roomId,scope);
  if(this.store.workRecordVersion(job.id)!==version)throw new KTeamError('work_record_changed',409);
  return {ok:true,jobId:job.id,viewRevision:version,...(event?{event:result}:{job:result}),previewTruncated:truncated};
 }
}
