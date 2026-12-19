import {fields,KTeamError,record,text} from '../errors.js';
import type {TeamStore} from './team-store.js';

type ApprovalStatus='pending'|'allowed'|'denied'|'expired'|'cancelled';
type AuthorizationStatus='active'|'expired'|'revoked'|'withdrawn';
type Event<S>={at:number|null;from:S|null;to:S;reason:string;actor:string};
type Scope={roomId:string|null;jobId:string|null;originId:string|null;botId:string|null;displayRoomId?:string};
export type Grant={id:string;botId:string;createdAt:string;revokedAt?:string};
type Authorization=Scope&{
 id:string;kind:'authorization';createdAt:number;expiresAt:number|null;
 relatedAuthorizationId?:never;execution?:never;
 history:Event<AuthorizationStatus>[];relatedApprovalIds:string[];
};
const grantKey=(id:string)=>'tool-authorization:'+id;
const timestamp=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)?value:null;
function source(store:TeamStore,row:any):Scope{
 const job=row.jobId&&store.job(row.jobId);
 return {roomId:row.roomId??null,displayRoomId:row.displayRoomId,botId:row.botId??null,
  jobId:row.jobId??null,originId:job?.roomId===row.roomId?job?.originId??null:null};
}
function actor(row:any){
 if(row.decision?.startsWith('policy_')||row.automaticGrant||row.directoryDecisionFrom)return 'policy';
 return row.approvalDevice?'user.local/mobile':'user.local';
}
function approvalEvents(row:any,history:Event<ApprovalStatus>[],now:number|null){
 // Old receipts can lack timestamps. Never invent a decision time from the lookup time.
 if(!history.length)history.push({at:timestamp(row.createdAt),from:null,to:'pending',reason:'requested',actor:'host'});
 if(history.at(-1)!.to==='pending'){
  const denied=['deny','policy_replan','policy_invalid_input'].includes(row.decision);
  const decided=denied||row.decision||['allowed','denied','executing','completed'].includes(row.status);
  if(decided)history.push({at:timestamp(row.decidedAt)??timestamp(Date.parse(row.policyReconciledAt))??now,
   from:'pending',to:denied||row.status==='denied'?'denied':'allowed',reason:row.decision??row.status,actor:actor(row)});
 }
 const from=history.at(-1)!.to;
 if(from==='expired'||from==='cancelled')return history;
 const end=timestamp(row.cancelledAt)??now,expires=timestamp(row.expiresAt);
 if(from==='pending'&&expires!==null&&end!==null&&end>=expires)
  history.push({from,to:'expired',at:expires,reason:'expired',actor:'host'});
 else if(row.status==='cancelled')
  history.push({from,to:'cancelled',at:end,reason:row.reason??'cancelled',actor:'host'});
 return history;
}

/** The receipt CAS writes these facts with the original decision, including
 * cancellations performed outside ToolApprovals. Never trust caller-supplied history. */
export function captureApproval(store:TeamStore,row:any,previous:any){
 const history:Event<ApprovalStatus>[]=previous?.approvalHistory??
  (previous?approvalEvents(previous,[],null):[]);
 const scope=previous?.approvalScope??source(store,previous??row);
 return {...row,approvalScope:scope,approvalHistory:approvalEvents(row,history,Date.now())};
}

function authorization(grant:Grant):Authorization{
 const at=Date.parse(grant.createdAt);
 return {id:grant.id,kind:'authorization',botId:grant.botId,jobId:null,originId:null,roomId:null,createdAt:at,expiresAt:null,
  history:[{at,from:null,to:'active',reason:'granted',actor:'user.local'}],relatedApprovalIds:[]};
}

/** The projection never participates in permission decisions. A replacement
 * retires its old ID before the scope key is reused, in the same transaction. */
export function savePermission<T extends Grant>(store:TeamStore,key:string,grant:T){
 store.transaction(()=>{
  const old=store.state<Grant>(key);
  if(old&&!old.revokedAt&&(old.id!==grant.id||grant.revokedAt)){
   const prior=store.state<Authorization>(grantKey(old.id))??authorization(old);
   const revoked=old.id===grant.id;
   prior.history.push({at:Date.parse(grant.revokedAt??grant.createdAt),from:'active',
    to:revoked?'revoked':'withdrawn',reason:revoked?'revoked':'superseded',actor:revoked?'user.local':'host'});
   store.setState(grantKey(old.id),prior);
  }
  if(!grant.revokedAt)store.setState(grantKey(grant.id),authorization(grant));
  store.setState(key,grant);
 });
}

export function linkApproval(store:TeamStore,row:any,grants:Grant[],expiresAt:number|null=null){
 const ids=new Set<string>();
 for(const grant of grants){
  const entry=store.state<Authorization>(grantKey(grant.id))??authorization(grant);
  if(!entry.relatedApprovalIds.length){
   Object.assign(entry,row.approvalScope??source(store,row),{botId:grant.botId,expiresAt});
  }
  if(!entry.relatedApprovalIds.includes(row.id)){
   entry.relatedApprovalIds.push(row.id);
   store.setState(grantKey(entry.id),entry);
  }
  ids.add(grant.id);
 }
 const owner=grants.find(grant=>grant.botId===row.botId);
 if(!owner)return [...ids];
 ids.delete(owner.id);
 return [owner.id,...ids];
}

/** Only legacy grants with an explicit stored ID can be joined. Never guess
 * an association using the path, time of creation or matching chat text. */
export function indexLegacyPermissions(store:TeamStore,receipts:any[]){
 if(store.state('tool-lifecycle-index-v1'))return;
 store.transaction(()=>{
  const grants=new Map<string,Grant>();
  for(const prefix of ['tool-permission:','tool-directory-permission:','tool-command-permission:','tool-application-permission:','tool-file-permission:']){
   for(const {value:grant} of store.stateEntries(prefix)){
    if(!grant?.id||!grant.botId||!Number.isFinite(Date.parse(grant.createdAt))||store.state(grantKey(grant.id)))continue;
    grants.set(grant.id,grant);
    const entry=authorization(grant);
    if(grant.revokedAt)entry.history.push({at:timestamp(Date.parse(grant.revokedAt)),from:'active',to:'revoked',reason:'revoked',actor:'user.local'});
    store.setState(grantKey(entry.id),entry);
   }
  }
  for(const row of [...receipts].reverse()){
   const grant=grants.get(row.applicationGrantId??row.fileGrantId);
   if(grant&&grant.botId===row.botId)linkApproval(store,row,[grant]);
  }
  store.setState('tool-lifecycle-index-v1',true);
 });
}

function approval(store:TeamStore,row:any,now:number){
 const scope:Scope=row.approvalScope??source(store,row);
 const history:Event<ApprovalStatus>[]=row.approvalHistory??approvalEvents(row,[],null);
 const last=approvalEvents(row,history,now).at(-1)!;
 const decision=history.find(e=>e.to==='allowed'||e.to==='denied');
 const job=row.jobId&&store.job(row.jobId);
 const execution=last.to!=='allowed'?undefined:row.status==='completed'?row.executionResult??'recorded':
  row.status==='executing'?(job&&['running','waiting'].includes(job.state)?'executing':'unknown'):'allowed';
 const ids:string[]=row.relatedAuthorizationIds??[row.applicationGrantId,row.fileGrantId].filter(Boolean);
 return {id:row.id,kind:'approval' as const,...scope,history,status:last.to,execution,reason:last.reason,
  createdAt:history[0]!.at,updatedAt:timestamp(row.finishedAt)??last.at,expiresAt:timestamp(row.expiresAt),
  decidedAt:decision?.at??null,cancelledAt:last.to==='cancelled'?last.at:null,
  relatedAuthorizationId:ids[0]??null,relatedAuthorizationIds:ids};
}
function permission(store:TeamStore,entry:Authorization,now:number){
 if(entry.history.at(-1)!.to==='active'&&entry.expiresAt!==null){
  // Window grants are leases on the approval. A shortened deadline applies
  // immediately without mutating the original execution or its revision.
  const receipt=store.operation(entry.relatedApprovalIds[0]!);
  entry.expiresAt=Math.min(entry.expiresAt,timestamp(receipt?.expiresAt)??entry.expiresAt);
  const cancelled=receipt?.approvalHistory?.at(-1);
  if(cancelled?.to==='cancelled'&&cancelled.at<entry.expiresAt)
   entry.history.push({from:'active',to:'withdrawn',at:cancelled.at,reason:cancelled.reason,actor:'host'});
  else if(entry.expiresAt<=now)
   entry.history.push({from:'active',to:'expired',at:entry.expiresAt,reason:'expired',actor:'host'});
  if(entry.history.at(-1)!.to!=='active')store.setState(grantKey(entry.id),entry);
 }
 const last=entry.history.at(-1)!;
 return {...entry,status:last.to,reason:last.reason,updatedAt:last.at,decidedAt:entry.createdAt,
  cancelledAt:last.to==='withdrawn'||last.to==='revoked'?last.at:null};
}

/** A recorded lease end can only veto an existing decision. It cannot grant access. */
export function windowGrantEnded(store:TeamStore,receipt:any,now:number){
 const id=receipt.relatedAuthorizationIds?.[0];
 const entry=id&&store.state<Authorization>(grantKey(id));
 if(!entry)return receipt.expiresAt<=now;
 return permission(store,entry,now).status!=='active'||receipt.expiresAt<=now;
}

/** Main-client only. The optional Room filter narrows the authenticated owner's
 * lookup. Missing and out-of-scope IDs return the same response. */
export function toolLifecycle(store:TeamStore,value:unknown){
 const input=record(value);fields(input,['id','roomId']);
 const id=text(input.id,'id'),room=input.roomId===undefined?undefined:text(input.roomId,'room_id');
 const now=Date.now(),isApproval=id.startsWith('tool-approval:');
 let raw=isApproval?store.operation(id):store.state<Authorization>(grantKey(id));
 if(!raw||room&&room!==raw.roomId&&room!==raw.displayRoomId)throw new KTeamError('room_actor_forbidden',403);
 // Freeze an observed deadline before returning it. The same revision fence
 // as a human decision prevents a late or concurrent approval after expiry.
 if(isApproval&&raw.status==='pending'&&timestamp(raw.expiresAt)!==null&&raw.expiresAt<=now)
  raw=store.saveOperation({...raw,status:'cancelled',reason:'expired',cancelledAt:raw.expiresAt},raw.revision);
 const item=isApproval?approval(store,raw,now):permission(store,raw,now);
 if(room&&item.kind==='authorization'){
  item.relatedApprovalIds=item.relatedApprovalIds.filter((related:string)=>{
   const row=store.operation(related);
   return row?.roomId===room||row?.displayRoomId===room;
  });
 }
 return {ok:true,record:item};
}
