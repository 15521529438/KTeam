import {randomUUID,verify} from 'node:crypto';
import {fields,KTeamError,record,text} from '../errors.js';
import {artifactReviewExtension} from '../runtime/generated-file-policy.js';
import {generatedFileBytes} from '../runtime/generated-files.js';
import {destinationDigest,publishCandidate} from './shared-artifact-candidate.js';
import {SharedInspectionProject} from './shared-inspection-project.js';
import type {Upstreams} from '../adapters/upstream.js';
import type {ConversationService} from './conversation.js';
import type {SharedDevices,SharedSession} from './shared-devices.js';
import type {TeamStore} from './team-store.js';
import {auditText,blockBytes,candidateSummary,normalizeMode,normalizeText,capability,checkAttempt,checkDigest,receiptStatement,sha256,stamp,type Audit,type Manifest} from './shared-artifact-contract.js';

const prefix='shared-artifact-transfer:';
const probeKey=(deviceId:string)=>'shared-artifact-probe:'+deviceId;
type Source={roomId:string;toolCallId:string;expectedSha256:string};
interface Probe{
 deviceId:string;boot:string;deviceGeneration:number;coordinatorGeneration:number;at:number;
 programDigest:string;pathDigest:string;available:boolean;
}
type Receipt={signature:string;at:number};
type Project={projectId:string;taskId:string;runId:string};
interface Transfer extends Source{
 id:string;revision:number;requestDigest:string;manifest:Manifest;authority:string;project:Project|null;
 sourceScope?:string;projectSubmitted?:boolean;projectConfirmed?:boolean;
 destination?:string;returned?:number;publication?:ReturnType<typeof publishCandidate>['result'];
 sent?:number;claimedAt?:number;stored?:Receipt;verified?:Receipt;report?:Audit;retired?:string;cleaned?:Receipt;
}
function requireCurrent(value:unknown,code='shared_artifact_stale'):asserts value{
 if(!value)throw new KTeamError(code,409);
}
function received(publicKey:string,kind:'stored'|'verified'|'cleaned',row:Transfer,signature:unknown,now:number,report?:Audit){
 if(typeof signature!=='string'||signature.length!==86||!verify(null,receiptStatement(kind,stamp(row.manifest),report),publicKey,Buffer.from(signature,'base64url')))
  throw new KTeamError('shared_artifact_receipt_invalid',403);
 return {signature,at:now};
}
function bindingStamp(probe:Probe){
 return stamp([probe.deviceId,probe.boot,probe.deviceGeneration,probe.coordinatorGeneration,probe.programDigest,capability]);
}
const sourceFields=['roomId','toolCallId','expectedSha256','project'];
const pendingCleanup=(row:Transfer)=>!!row.claimedAt&&!row.cleaned;
const active=(row:Transfer)=>!row.retired&&!row.verified&&!row.cleaned;
const pendingRevision=(row:Transfer)=>!!row.report?.candidate&&!row.retired&&!row.publication;
function view(row:Transfer){
 return {attempt:row.manifest.attempt,revision:row.revision,deviceId:row.manifest.target,
  expiresAt:row.manifest.expiresAt,claimedAt:row.claimedAt,storedAt:row.stored?.at,verifiedAt:row.verified?.at,
  cleanedAt:row.cleaned?.at,cleanupPending:pendingCleanup(row),retired:row.retired,active:active(row),
  projectId:row.sourceScope?row.project?.projectId:undefined,projectSubmitted:row.projectSubmitted,projectConfirmed:row.projectConfirmed,
  output:row.manifest.output,candidateDigest:row.report?.candidate?.digest,publication:row.publication,
  inputDigest:row.expectedSha256,resultDigest:row.report?stamp(row.report):undefined};
}
function sourceInput(input:Record<string,unknown>):Source{
 return {roomId:text(input.roomId,'room_id'),toolCallId:text(input.toolCallId,'tool_call_id'),expectedSha256:checkDigest(input.expectedSha256)};
}
function projectInput(value:unknown){
 if(value==null)return null;
 const input=record(value);fields(input,['projectId','taskId','runId']);
 return {projectId:text(input.projectId,'project_id'),taskId:text(input.taskId,'task_id'),runId:text(input.runId,'run_id')};
}

/** Host-owned transfer receipts. Room membership, task execution and final acceptance stay with their authorities. */
export class SharedArtifactWork{
 private inspection:SharedInspectionProject;
 private claiming=new Set<string>();
 constructor(private store:TeamStore,private devices:SharedDevices,private conversations:ConversationService,
             private upstream:Upstreams,private now=Date.now){this.inspection=new SharedInspectionProject(store,upstream);}
 private records(){return this.store.operationsWithPrefix(prefix) as Transfer[];}
 private get(attempt:string):Transfer{
  const row=this.store.operation(prefix+attempt);
  requireCurrent(row,'shared_artifact_not_found');
  return row;
 }
 private disconnect(row:Transfer,reason:string){
  if(!active(row)&&!pendingRevision(row))return row;
  return this.store.saveOperation({...row,retired:reason},row.revision) as Transfer;
 }
 private reconcile(){
  const devices=this.devices.view();
  return this.records().map(row=>{
   if(!active(row)&&!pendingRevision(row))return row;
   const m=row.manifest,target=devices.devices.find(d=>d.deviceId===m.target);
   const probe=this.store.state<Probe>(probeKey(m.target));
   if(!target||target.revoked||target.generation!==m.generation||m.source!==devices.coordinatorId||
      m.coordinatorGeneration!==devices.coordinatorGeneration)return this.disconnect(row,'revoked');
   if(!probe||bindingStamp(probe)!==row.authority)return this.disconnect(row,'restarted');
   if(m.expiresAt<=this.now())return this.disconnect(row,'expired');
   return row;
  });
 }
 // Validate the actual file receipt, delivered job and member binding. No client path or body is accepted.
 private local(source:Source,project:Project|null){
  const {roomId,toolCallId,expectedSha256}=source;
  const receipts=this.store.generatedFilesForTool(roomId,toolCallId);
  const r=receipts[0],job=r&&this.store.job(r.facts.jobId),settings=this.store.settings(roomId);
  const botId:string=r?.botId;
  const binding=botId&&this.store.binding(botId);
  const result=job?.results?.find((item:any)=>item.botId===botId&&(!r.taskRef||r.taskRef===item.taskRef));
  requireCurrent(receipts.length===1&&job?.roomId===roomId&&job.state==='delivered'&&!job.needsReview&&result?.messageId&&
   settings&&!settings.paused&&!this.store.workPaused()&&!this.store.state('deleted-conversation:'+roomId)&&
   binding&&!this.store.state('source-changing:'+botId)&&r.facts.file.sha256===expectedSha256&&
   artifactReviewExtension(r.facts.file.path),'shared_artifact_source_changed');
  const link=this.store.state('collaboration-link:'+roomId);
  const parent=project&&(this.inspection.child(project.projectId)?.parent??project.projectId);
  if(project)requireCurrent(link?.projectId===parent,'shared_artifact_project_required');
  const projectId=job.projectId??job.task?.projectId;
  requireCurrent(!projectId||projectId===parent,'shared_artifact_project_required');
  const {data}=generatedFileBytes(this.store,roomId,toolCallId);
  requireCurrent(sha256(data)===expectedSha256);
  auditText(data);
  const identity=stamp([roomId,toolCallId,expectedSha256,job.id,r.taskRef??null,result.messageId,settings.revision,
   botId,binding.revision,binding.fingerprint,sha256(r.facts.file.path),project,project?link?.revision??null:null]);
  return {identity,botId,bindingVersion:binding.revision,data};
 }
 private probeDigest(probe:Probe,agentId:string,source:Source){
  const receipt=this.store.generatedFilesForTool(source.roomId,source.toolCallId)[0];
  requireCurrent(receipt?.facts?.file?.sha256===source.expectedSha256,'shared_artifact_source_changed');
  return stamp(['artifact-probe-v1',bindingStamp(probe),source.roomId,source.expectedSha256,
   receipt.id,sha256(receipt.facts.file.path),agentId,this.store.binding(agentId)?.revision??null]);
 }
 async probeForClaim(source:Source,endpointId:string,agentId:string){
  const membership=await this.conversations.scope(source.roomId);
  const route=this.routes(undefined,this.reconcile()).find(r=>r.deviceId===endpointId);
  const probe=this.store.state<Probe>(probeKey(endpointId));
  const binding=this.store.binding(agentId);
  requireCurrent(probe&&route&&!route.reason&&binding&&!this.store.state('source-changing:'+agentId)&&
   (membership.members as any[]).some(m=>m.status==='active'&&m.subject?.kind==='agent'&&m.subject.logicalAgentId===agentId),
   'shared_artifact_route_changed');
  this.local(source,null);
  return {digest:this.probeDigest(probe,agentId,source),endpointId,agentId,bindingVersion:binding.revision,observedAt:probe.at};
 }
 private authorizedClaim(c:any,source:Source,membership:Record<string,unknown>){
  if(!c.active||c.inputDigest!==source.expectedSha256||c.leaseExpiresAt<=this.now()||
     !Number.isSafeInteger(c.epoch)||!Number.isSafeInteger(c.leaseExpiresAt)||typeof c.agentId!=='string')return false;
  const binding=this.store.binding(c.agentId);
  const probe=this.store.state<Probe>(probeKey(c.endpointId));
  if(!probe||!c.readOnly||c.readOnlyProbe?.digest!==this.probeDigest(probe,c.agentId,source))return false;
  return !!binding&&binding.revision===c.bindingVersion&&!this.store.state('source-changing:'+c.agentId)&&
   (membership.members as any[]).some(m=>m.status==='active'&&m.subject?.kind==='agent'&&m.subject.logicalAgentId===c.agentId);
 }
 private async projectChoices(source:Source){
  const projectId=this.store.state('collaboration-link:'+source.roomId)?.projectId;
  if(!projectId)return {claims:[]};
  await this.upstream.collaborationReady();
  const [membership,project]=await Promise.all([this.conversations.scope(source.roomId),this.upstream.projectCollaboration(projectId)]);
  const c=project.collaboration as any;
  requireCurrent(this.store.state('collaboration-link:'+source.roomId)?.projectId===projectId&&c?.schemaVersion===1);
  const claims=c.claims.filter((row:any)=>this.authorizedClaim(row,source,membership)).map((row:any)=>{
   const link={projectId,taskId:row.taskId,runId:row.runId};
   this.local(source,link);
   return {...link,endpointId:row.endpointId};
  });
  return {claims,parent:(await this.inspection.parent(source))?.stamp};
 }
 private async read(source:Source,project:Project|null){
  const checked=this.local(source,project);
  if(project){
   await this.upstream.collaborationReady();
   await this.inspection.assertParent(source,project.projectId);
  }
  const [membership,projectStatus]=await Promise.all([this.conversations.scope(source.roomId),
   project?this.upstream.projectCollaboration(project.projectId):Promise.resolve(null)]);
  const current=this.local(source,project);
  requireCurrent(checked.identity===current.identity);
  const room=membership.room as any;
  requireCurrent(Number.isSafeInteger(room?.revision)&&(membership.members as any[]).some(m=>
   m.status==='active'&&m.subject?.kind==='agent'&&m.subject.logicalAgentId===current.botId),'shared_artifact_membership_changed');
  const collaboration=(projectStatus as any)?.collaboration;
  const claim=project&&collaboration?.schemaVersion===1&&collaboration.claims?.find((c:any)=>
   c.taskId===project.taskId&&c.runId===project.runId&&this.authorizedClaim(c,source,membership));
  if(project)requireCurrent(claim&&!collaboration.stale&&!collaboration.stopped&&
   !collaboration.effects?.some((e:any)=>(!e.taskId||e.taskId===project.taskId)&&['pending','unknown'].includes(e.status)),
   'shared_artifact_project_lease_invalid');
  return {...current,scope:stamp([current.identity,room.revision,claim?[claim.epoch,claim.endpointId,collaboration.scopeDigest]:null]),
   endpoint:claim?.endpointId as string|undefined,expiresAt:claim?.leaseExpiresAt as number|undefined};
 }
 private routes(endpoint:string|undefined,rows:Transfer[]){
  const now=this.now();
  return this.devices.view().devices.map(device=>{
   const deviceId=device.deviceId,probe=this.store.state<Probe>(probeKey(deviceId));
   const reason=device.revoked?'revoked':endpoint&&deviceId!==endpoint?'project_endpoint':
    !probe||device.generation!==probe.deviceGeneration?'unregistered':
    rows.some(r=>r.manifest.target===deviceId&&pendingCleanup(r)&&!active(r))?'cleanup_pending':
    probe.programDigest!==sha256(auditText.toString())?'shared_artifact_incompatible':
    now-probe.at>=120_000||now<probe.at?'probe_required':
    !probe.available||rows.some(r=>r.manifest.target===deviceId&&active(r))?'busy':null;
   return {deviceId,reason,probeAt:probe?.at,authority:probe?bindingStamp(probe):null};
  }).sort((a,b)=>Number(!!a.reason)-Number(!!b.reason)||a.deviceId.localeCompare(b.deviceId));
 }
 private async attach(input:Record<string,unknown>){
  fields(input,['action','roomId','toolCallId','expectedSha256','requestId','deviceId','expectedAuthority','expectedScope','expectedParent']);
  const source=sourceInput(input),attempt=checkAttempt(input.requestId),deviceId=text(input.deviceId,'device_id');
  const expectedAuthority=checkDigest(input.expectedAuthority),expectedScope=checkDigest(input.expectedScope);
  const expectedParent=checkDigest(input.expectedParent);
  const intent=stamp(input),key='artifact-inspection-intent:'+attempt;
  requireCurrent(this.store.stateOnce(key,intent)===intent,'shared_artifact_request_conflict');
  const existing=this.store.operation(prefix+attempt) as Transfer|null;
  if(existing){requireCurrent(existing.sourceScope===expectedScope&&existing.manifest.target===deviceId);return view(existing);}
  const guard=stamp(source);
  requireCurrent(!this.claiming.has(guard),'shared_artifact_already_assigned');
  this.claiming.add(guard);
  try{
   const current=await this.read(source,null);
   requireCurrent(current.scope===expectedScope);
   const probe=await this.probeForClaim(source,deviceId,current.botId);
   const rows=this.reconcile(),route=this.routes(undefined,rows).find(r=>r.deviceId===deviceId);
   requireCurrent(route&&!route.reason&&route.authority===expectedAuthority&&!rows.some(r=>r.roomId===source.roomId&&
    r.toolCallId===source.toolCallId&&active(r)),'shared_artifact_route_changed');
   const project=await this.inspection.create(source,attempt,expectedScope,expectedParent,probe,stamp(auditText(current.data)));
   const assigned=await this.read(source,project);
   return this.admin({action:'artifact-assign',...source,project,requestId:attempt,deviceId,expectedAuthority,expectedScope:assigned.scope});
  }finally{this.claiming.delete(guard);}
 }
 private async settle(row:Transfer,confirm:boolean){
  requireCurrent(row.project&&row.report&&row.verified&&row.sourceScope&&!row.retired);
  const checked=await this.read(row,null);
  requireCurrent(checked.scope===row.sourceScope&&stamp(auditText(checked.data))===stamp(row.report));
  await this.inspection.submit(row,row.project,stamp(row.report),stamp([row.manifest,row.stored,row.verified]),confirm);
  const current=this.get(row.manifest.attempt);
  return this.store.saveOperation({...current,projectSubmitted:true,projectConfirmed:confirm||!!current.projectConfirmed},current.revision) as Transfer;
 }
 private async publish(input:Record<string,unknown>){
  fields(input,['action','attempt','expectedRevision','expectedResult','expectedCandidate']);
  const attempt=checkAttempt(input.attempt),row=this.get(attempt);
  requireCurrent(row.report?.candidate&&row.destination&&!row.project&&row.verified&&row.cleaned&&
   stamp(row.report)===input.expectedResult&&row.report.candidate.digest===input.expectedCandidate);
  if(row.publication)return view(row);
  requireCurrent(row.revision===input.expectedRevision&&pendingRevision(row));
  const current=await this.read(row,null);
  const latest=this.reconcile().find(r=>r.manifest.attempt===attempt)!;
  requireCurrent(latest.revision===row.revision&&pendingRevision(latest)&&current.scope===row.manifest.scope);
  const result=normalizeText(current.data);
  requireCurrent(stamp(candidateSummary(result))===stamp(row.report.candidate));
  const receipt=publishCandidate(this.store,row,current.scope,attempt,row.destination,result);
  return this.store.transaction(()=>{
   receipt.record();
   return view(this.store.saveOperation({...row,publication:receipt.result},row.revision));
  });
 }
 async admin(input:Record<string,unknown>):Promise<any>{
  if(input.action==='artifact-publish')return this.publish(input);
  if(input.action==='artifact-claim')return this.attach(input);
  if(input.action==='artifact-confirm'){
   fields(input,['action','attempt','expectedRevision','expectedResult']);
   const row=this.get(checkAttempt(input.attempt));
   requireCurrent(row.report&&input.expectedResult===stamp(row.report));
   if(row.projectConfirmed)return view(row);
   requireCurrent(row.revision===input.expectedRevision);
   return view(await this.settle(row,true));
  }
  if(input.action==='artifact-projects'){
   fields(input,['action','roomId','toolCallId','expectedSha256']);
   return this.projectChoices(sourceInput(input));
  }
  if(input.action==='artifact-transfers'){
   fields(input,['action']);
   const rows=this.reconcile();
   return {transfers:rows.filter(r=>active(r)||pendingCleanup(r)||pendingRevision(r)).map(view),recent:rows.slice(0,10).map(view)};
  }
  if(input.action==='artifact-revoke'){
   fields(input,['action','attempt','expectedRevision']);
   const row=this.get(checkAttempt(input.attempt));
   if(!row.retired)requireCurrent(row.revision===input.expectedRevision&&(active(row)||pendingRevision(row)));
   const result=this.disconnect(row,'cancelled');
   if(result.project&&result.sourceScope)await this.inspection.stop(result.project.projectId);
   return view(result);
  }
  const assign=input.action==='artifact-assign';
  if(!assign&&input.action!=='artifact-routes')throw new KTeamError('shared_admin_action_invalid');
  fields(input,['action',...sourceFields,...assign?['requestId','deviceId','expectedAuthority','expectedScope','output']:[]]);
  const source=sourceInput(input),project=projectInput(input.project);
  // Read-only project grants cannot be upgraded to a write. A separate owner-selected
  // revision is always a candidate and never changes a task, a repository or its input.
  requireCurrent(input.output===undefined||!project&&input.output===normalizeMode,'shared_artifact_mode_invalid');
  const current=await this.read(source,project);
  return this.store.transaction(()=>{
   const rows=this.reconcile(),routes=this.routes(current.endpoint,rows);
   const matches=rows.filter(r=>r.roomId===source.roomId&&r.toolCallId===source.toolCallId&&r.expectedSha256===source.expectedSha256);
   if(!assign)return {routes,scope:current.scope,capability,transfers:matches.map(row=>({...view(row),
    report:row.manifest.scope===current.scope||row.sourceScope===current.scope?row.report:undefined}))};
   const attempt=checkAttempt(input.requestId),requestDigest=stamp(input);
   const old=this.store.operation(prefix+attempt) as Transfer|null;
   if(old){requireCurrent(old.requestDigest===requestDigest,'shared_artifact_request_conflict');return view(old);}
   const route=routes.find(r=>r.deviceId===input.deviceId);
   requireCurrent(route&&!route.reason&&route.authority&&route.authority===input.expectedAuthority&&current.scope===input.expectedScope,
    'shared_artifact_route_changed');
   requireCurrent(!matches.some(active),'shared_artifact_already_assigned');
   const probe=this.store.state<Probe>(probeKey(route.deviceId))!;
   const data=current.data;
   const revision=input.output===normalizeMode;
   if(revision){
    requireCurrent(auditText(data).whitespace.length,'shared_artifact_no_changes');
    requireCurrent(!matches.some(r=>pendingRevision(r)||r.publication||pendingCleanup(r)),'shared_artifact_revision_conflict');
   }
   const manifest:Manifest={...revision?{output:normalizeMode}:{},attempt,scope:current.scope,source:this.devices.identity().coordinatorId,target:route.deviceId,
    generation:probe.deviceGeneration,coordinatorGeneration:probe.coordinatorGeneration,boot:probe.boot,
    inputDigest:source.expectedSha256,bytes:data.length,blocks:Array.from({length:Math.ceil(data.length/blockBytes)},
     (_,n)=>sha256(data.subarray(n*blockBytes,(n+1)*blockBytes))),expiresAt:Math.min(this.now()+600_000,current.expiresAt??Infinity),
    slot:'input.txt',mediaType:'text/plain'};
   const child=project&&this.inspection.child(project.projectId);
   if(child)requireCurrent(child.attempt===attempt);
   const row={...source,id:prefix+attempt,manifest,project,requestDigest,destination:revision?destinationDigest(this.store):undefined,authority:route.authority,sourceScope:child?.sourceScope};
   return view(this.store.saveOperation(row,0));
  });
 }
 // A retired device may prove cleanup of a previously issued grant. No data or other route is authorized here.
 cleaned(input:Record<string,unknown>){
  fields(input,['attempt','signature']);
  const row=this.get(checkAttempt(input.attempt));
  const target=this.devices.view().devices.find(d=>d.deviceId===row.manifest.target);
  requireCurrent(target&&row.claimedAt);
  const cleaned=received(target.publicKey,'cleaned',row,input.signature,this.now());
  if(!row.cleaned)this.store.saveOperation({...row,cleaned,...active(row)?{retired:'discarded'}:{}},row.revision);
  return {ok:true};
 }
 private probe(session:SharedSession,input:Record<string,unknown>){
  fields(input,['action','schema','boot','programDigest','pathDigest','available','capability']);
  requireCurrent(stamp(input.capability??null)===stamp(capability)&&typeof input.available==='boolean','shared_artifact_incompatible');
  requireCurrent(input.programDigest===sha256(auditText.toString()),'shared_artifact_incompatible');
  const probe:Probe={deviceId:session.deviceId,boot:checkAttempt(input.boot),deviceGeneration:session.deviceGeneration,
   coordinatorGeneration:session.coordinatorGeneration,at:this.now(),available:input.available,
   programDigest:checkDigest(input.programDigest),pathDigest:checkDigest(input.pathDigest)};
  return this.store.transaction(()=>{
   this.store.setState(probeKey(session.deviceId),probe);
   const rows=this.reconcile().filter(r=>r.manifest.target===session.deviceId);
   const offer=rows.find(active);
   return {schema:1,cleanup:rows.filter(r=>pendingCleanup(r)&&!active(r)).map(row=>({manifest:row.manifest,
     resultDigest:row.verified&&row.report?stamp(row.report):null})),
    offer:offer?{attempt:offer.manifest.attempt,output:offer.manifest.output,bytes:offer.manifest.bytes,expiresAt:offer.manifest.expiresAt,
     manifestHash:stamp(offer.manifest)}:null};
  });
 }
 async call(session:SharedSession,input:Record<string,unknown>){
  this.devices.assert(session);
  requireCurrent(input.schema===1,'shared_artifact_incompatible');
  if(input.action==='probe')return this.probe(session,input);
  const action=text(input.action,'artifact_action');
  if(!['claim','block','stored','output','verified'].includes(action))throw new KTeamError('shared_artifact_action_invalid');
  fields(input,['schema','action','attempt','manifestHash','boot',...action==='block'?['index']:
   action==='output'?['index','data']:action==='stored'?['signature']:action==='verified'?['report','signature']:[]]);
  const row=this.get(checkAttempt(input.attempt)),m=row.manifest;
  requireCurrent(m.target===session.deviceId&&m.generation===session.deviceGeneration&&m.boot===input.boot&&
    m.coordinatorGeneration===session.coordinatorGeneration&&m.source===session.coordinatorId&&stamp(m)===input.manifestHash);
  if(row.verified&&action==='verified'&&row.verified.signature===input.signature&&stamp(row.report)===stamp(input.report??null))return {confirmed:true};
  requireCurrent(active(row)&&m.expiresAt>this.now());
  const current=await this.read(row,row.project).catch(async error=>{
   if(error instanceof KTeamError&&['shared_artifact_project_changed','shared_artifact_project_required',
      'shared_artifact_project_lease_invalid','shared_artifact_membership_changed','shared_artifact_source_changed'].includes(error.code)){
    const latest=this.get(m.attempt);
    if(active(latest)){
     this.disconnect(latest,error.code);
     if(latest.sourceScope&&latest.project)await this.inspection.stop(latest.project.projectId).catch(()=>{});
    }
   }
   throw error;
  });
  this.devices.assert(session);
  const response=this.store.transaction(()=>{
   const profile=this.store.state<Probe>(probeKey(m.target));
   requireCurrent(this.get(m.attempt).revision===row.revision&&profile&&profile.available&&bindingStamp(profile)===row.authority&&
    profile.programDigest===sha256(auditText.toString())&&
    profile.at<=this.now()&&this.now()-profile.at<120_000&&m.expiresAt>this.now()&&m.scope===current.scope&&
    (!current.endpoint||current.endpoint===session.deviceId));
   const device=this.devices.view().devices.find(d=>d.deviceId===m.target)!;
   if(action==='claim'){
    requireCurrent(!this.records().some(r=>r.id!==row.id&&r.manifest.target===m.target&&(active(r)||pendingCleanup(r))),
     'shared_artifact_device_busy');
    if(!row.claimedAt)this.store.saveOperation({...row,claimedAt:this.now()},row.revision);
    return {manifest:m,key:this.devices.artifactKey(session,stamp(m))};
   }
   requireCurrent(row.claimedAt);
   if(action==='block'){
    const index=Number(input.index);
    requireCurrent(Number.isSafeInteger(input.index)&&index>=0&&index<m.blocks.length);
    const sent=row.sent??0;
    requireCurrent(index<=sent,'shared_artifact_cursor_gap');
    if(index===sent)this.store.saveOperation({...row,sent:sent+1},row.revision);
    return {index,manifestHash:stamp(m),data:current.data.subarray(index*blockBytes,(index+1)*blockBytes).toString('base64')};
   }
   if(action==='stored'){
    requireCurrent((row.sent??0)===m.blocks.length,'shared_artifact_cursor_gap');
    const stored=received(device.publicKey,'stored',row,input.signature,this.now());
    if(!row.stored)this.store.saveOperation({...row,stored},row.revision);
    return {stored:true,outputCursor:row.returned??0};
   }
   requireCurrent(row.stored);
   const report:Audit=auditText(current.data);
   if(m.output){
    const body=normalizeText(current.data);
    const summary=candidateSummary(body);
    const cursor=row.returned??0;
    if(action==='output'){
     const index=Number(input.index);
     requireCurrent(Number.isSafeInteger(input.index)&&index>=0&&index<summary.blocks.length&&index<=cursor,
      'shared_artifact_cursor_gap');
     const expected=body.subarray(index*blockBytes,(index+1)*blockBytes);
     requireCurrent(expected.toString('base64')===input.data,'shared_artifact_candidate_changed');
     // Every byte has been compared with the pinned input and deterministic transform.
     // Keep the cursor only. Reconstruct after confirmation rather than caching plaintext.
     if(index===cursor)this.store.saveOperation({...row,returned:cursor+1},row.revision);
     return {index,digest:summary.blocks[index]};
    }
    requireCurrent(cursor===summary.blocks.length,'shared_artifact_cursor_gap');
    report.candidate=summary;
   }
   requireCurrent(action==='verified','shared_artifact_mode_invalid');
   requireCurrent(stamp(report)===stamp(input.report??null),'shared_artifact_report_mismatch');
   const verified=received(device.publicKey,'verified',row,input.signature,this.now(),report);
   this.store.saveOperation({...row,verified,report},row.revision);
   return {confirmed:true};
  });
  if(action==='verified'&&row.sourceScope){
   // A failed submission stays visible as a verified local result with the project receipt outstanding.
   await this.settle(this.get(m.attempt),false).catch(()=>{});
  }
  return response;
 }
}
