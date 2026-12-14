import {findOwnerMessage,originalMessage,ownerPage} from './room-reads.js';
import {createHash,timingSafeEqual} from 'node:crypto';
import {isAbsolute} from 'node:path';
import {KTeamError,record,fields,text} from '../errors.js';
import {Upstreams} from '../adapters/upstream.js';
import {TeamStore} from './team-store.js';
import {TeamCoordinator} from './coordination.js';
import {modelIdentity} from '../runtime/native.js';
import {CollaborationService} from './collaboration.js';
import {SESSION_AGENT_SOURCES} from '../session-agent-sources.js';
import {plainMentionTargets} from '../protocol/mentions.js';
/** The pinned KSwarm now detects Windows CLIs via PATH/PATHEXT. Installation,
 * external-message capability and explicit candidate approval are still checked below. */
export const AGENT_DRIVERS=['xiaok','codex','kimi','zcode',...SESSION_AGENT_SOURCES.map(source=>source.id)] as const;
export const agentLinkSupported=(driver:string,_platform:NodeJS.Platform=process.platform)=>(AGENT_DRIVERS as readonly string[]).includes(driver);
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const MAX_PEER_MENTION_HOPS=2;
type PeerMentions={rootId:string;depth:number;targets:string[]};
function activeBotIds(membership:any):Set<string>{
 return new Set(membership.members.filter((m:any)=>m.status==='active'&&m.subject.kind==='agent')
  .map((m:any)=>m.subject.logicalAgentId));
}
function peerRequest(message:any,botId:string,activeBots:Set<string>):PeerMentions|undefined{
 // Route only a mention resolved by the host when the reply was published.
 const sender=message.sender,source=message.sourceRef,route=source?.peerMentions;
 if(sender?.kind==='agent'&&sender.logicalAgentId!==botId&&activeBots.has(sender.logicalAgentId)&&
  source?.kind==='external_agent_reply'&&typeof route?.rootId==='string'&&
  Number.isInteger(route.depth)&&route.depth>=1&&route.depth<=MAX_PEER_MENTION_HOPS&&
  Array.isArray(route.targets)&&route.targets.includes(botId))return route;
}
const same=(a:string,b:string)=>a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
export interface AgentCredential{id:string;token:string}
/** Original-session message bridge. It never launches a model, shell or native harness. */
export class AgentLinks{
 private pending=new Map<string,Promise<any>>();private active=new Map<string,Set<Promise<unknown>>>();private closing=false;private sourceLocks=new Map<string,Promise<unknown>>();
 constructor(private upstream:Upstreams,private store:TeamStore,private coordinator:TeamCoordinator,private now=Date.now,private identity:(id:string)=>Promise<{model:string;fingerprint:string}>=modelIdentity){}
 private row(id:string){const row=this.store.operation('agent-link:'+id);if(!row)throw new KTeamError('agent_link_not_found',404);return row;}
 private save(row:any){return this.store.saveOperation(row,row.revision);}
 private single<T>(key:string,fn:()=>Promise<T>):Promise<T>{const prior=this.pending.get(key);if(prior)return prior;const promise=fn().finally(()=>{if(this.pending.get(key)===promise)this.pending.delete(key);});this.pending.set(key,promise);return promise;}
 private async sourceLock<T>(botId:string,fn:()=>Promise<T>):Promise<T>{const prior=this.sourceLocks.get(botId);let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});this.sourceLocks.set(botId,gate);try{await prior?.catch(()=>{});return await fn();}finally{release();if(this.sourceLocks.get(botId)===gate)this.sourceLocks.delete(botId);}}
 private approval(row:any){return hash({id:row.linkId,name:row.name,driver:row.driver,expiresAt:row.expiresAt,existingBotId:row.existingBotId??null,candidate:row.candidate??null});}
 private current(row:any){const current=this.row(row.linkId);if(this.closing)throw new KTeamError('host_closing',503);if(!['issued','candidate','confirming','connected'].includes(current.status))throw new KTeamError('agent_link_revoked',403);if(current.status!=='connected'&&current.expiresAt<=this.now())throw new KTeamError('agent_invite_expired',409);if(row.candidate&&(!current.candidate||current.candidate.clientId!==row.candidate.clientId||current.candidate.tokenHash!==row.candidate.tokenHash))throw new KTeamError('agent_candidate_changed',409);return current;}
 private auth(credential:AgentCredential,connected=true){const row=this.row(credential.id);if(!row.candidate||!same(row.candidate.tokenHash,hash(credential.token)))throw new KTeamError('agent_authentication_required',401);this.current(row);if(connected&&row.status!=='connected')throw new KTeamError('agent_approval_required',403);return row;}
 private track<T>(id:string,fn:()=>Promise<T>){const promise=Promise.resolve().then(fn),set=this.active.get(id)??new Set();set.add(promise);this.active.set(id,set);void promise.finally(()=>{set.delete(promise);if(!set.size)this.active.delete(id);}).catch(()=>{});return promise;}
 view(id:string){const row=this.row(id),seen=this.store.state<any>('agent-heartbeat:'+id);return {id:row.linkId,name:row.name,driver:row.driver,status:row.status!=='connected'&&row.expiresAt<=this.now()&&['issued','candidate'].includes(row.status)?'expired':row.status,expiresAt:row.expiresAt,revision:row.revision,...(row.candidate?{candidate:{clientId:row.candidate.clientId,workspace:row.candidate.workspace,confirmationCode:hash([row.candidate.clientId,row.candidate.tokenHash]).slice(0,6).toUpperCase()},approvalHash:this.approval(row)}:{}),...(row.result??{}),receiving:row.status==='connected'&&!!seen&&seen.at>this.now()-15000};}
 forBot(botId:string){const ref=this.store.state<any>('external-bot:'+botId);return ref?this.view(ref.linkId):null;}
 groupPickups(roomId:string,ids:Set<string>){
  if(this.store.settings(roomId)?.kind!=='group')return [];
  return this.store.agentPickups(roomId,ids).map(({originId,botId})=>{
   const reply=this.store.agentReply(this.replyId(botId,roomId,originId));
   return {originId,botId,state:reply?.state??'picked'};
  });
 }
 forRoom(roomId:string){
  const ref=this.store.state<{botId:string}>('external-room:'+roomId);
  const connection=ref&&this.forBot(ref.botId);
  if(!ref||!connection||connection.status!=='connected')return connection??null;
  const last=this.store.latestSubmittedMessage(roomId);
  const pendingOriginId=last&&this.store.agentReply(this.replyId(ref.botId,roomId,last))?.state!=='sent'?last:null;
  const pendingPickedUp=!!pendingOriginId&&this.store.state('agent-pickup:'+connection.id)===pendingOriginId;
  return {...connection,connectedAt:this.row(connection.id).connectedAt,pendingOriginId,pendingPickedUp};
 }
 list(){return this.store.operationsWithPrefix('agent-link:').map(row=>this.view(row.linkId));}
 async invite(value:unknown){const input=record(value);fields(input,['name','driver','requestId','botId']);const name=text(input.name,'name',60).trim(),driver=text(input.driver,'driver'),requestId=text(input.requestId,'request_id');if(!(AGENT_DRIVERS as readonly string[]).includes(driver))throw new KTeamError('agent_driver_invalid');if(input.botId===undefined&&!agentLinkSupported(driver))throw new KTeamError('agent_link_windows_unsupported',501);const status=await this.upstream.probe();if(!status.ready||!status.broker.externalAgentMessages)throw new KTeamError('agent_service_upgrade_required',503);
  if(input.botId!==undefined){const botId=text(input.botId,'bot_id');if(!this.store.binding(botId)&&!this.store.state('external-bot:'+botId))throw new KTeamError('bot_not_managed',403);const bot=((await this.upstream.listBots()).agents as any[]).find(a=>a.id===botId&&!a.archivedAt);if(!bot)throw new KTeamError('agent_not_found',404);}
  const id='invite-'+hash(requestId).slice(0,32),prior=this.store.operation('agent-link:'+id),intent=hash({name,driver,botId:input.botId??null});if(prior){if(prior.intent!==intent)throw new KTeamError('agent_invite_conflict',409);return this.view(id);}if(this.list().filter(v=>['issued','candidate','confirming'].includes(v.status)).length>=20)throw new KTeamError('agent_invite_limit',409);
  this.store.saveOperation({id:'agent-link:'+id,linkId:id,name,driver,intent,status:'issued',expiresAt:this.now()+15*60000,...(input.botId?{existingBotId:input.botId}:{})},0);return this.view(id);
 }
 claim(id:string,value:unknown){const input=record(value);fields(input,['clientId','token','workspace']);const clientId=text(input.clientId,'client_id',100),token=text(input.token,'token',128),workspace=text(input.workspace,'workspace',4096);if(!/^[a-zA-Z0-9_-]{16,100}$/.test(clientId)||!/^[a-f0-9]{64}$/.test(token)||!isAbsolute(workspace)||workspace.includes('\0'))throw new KTeamError('agent_claim_invalid');let row=this.current(this.row(id));const candidate={clientId,tokenHash:hash(token),workspace};if(row.candidate){if(hash(candidate)!==hash(row.candidate))throw new KTeamError('agent_invite_claimed',409);}else{row=this.save({...row,status:'candidate',candidate});}return this.view(id);}
 approve(value:unknown){const input=record(value);fields(input,['id','expectedHash']);const id=text(input.id,'invite_id'),expectedHash=text(input.expectedHash,'approval_hash');const candidate=this.row(id);return this.single('approve:'+id,()=>this.sourceLock(candidate.existingBotId??id,async()=>{let row=this.current(this.row(id));if(!row.candidate||this.approval(row)!==expectedHash)throw new KTeamError('agent_candidate_changed',409);if(row.status==='connected')return this.view(id);if(row.existingBotId){const old=this.forBot(row.existingBotId);if(old&&old.id!==id&&old.status!=='revoked'){const revoked=await this.revoke(old.id);if(revoked.status!=='revoked')throw new KTeamError('agent_revocation_pending',409);}}row=this.save({...row,status:'confirming'});const frozen=row;
   const validate=async()=>{const current=this.current(frozen);if(this.approval(current)!==expectedHash)throw new KTeamError('agent_candidate_changed',409);};
   const result=await this.coordinator.createExternalMember({name:row.name,driver:row.driver,requestId:id,existingBotId:row.existingBotId},validate);await validate();const current=this.row(id);this.store.transaction(()=>{this.store.switchSource(result.botId,null,row.driver);this.store.setState('external-bot:'+result.botId,{linkId:id,driver:row.driver});this.store.setState('external-room:'+result.roomId,{botId:result.botId});this.save({...current,status:'connected',result,connectedAt:this.now()});});return this.view(id);
  }));}
 session(credential:AgentCredential){const row=this.auth(credential,false);return this.view(row.linkId);}
 private async scope(row:any,roomId:string){this.current(row);if(this.store.state('source-changing:'+row.result.botId))throw new KTeamError('source_change_pending',409);if(this.store.state<any>('external-bot:'+row.result.botId)?.linkId!==row.linkId||this.store.binding(row.result.botId))throw new KTeamError('agent_link_revoked',403);const settings=this.store.settings(roomId);if(!settings)throw new KTeamError('agent_room_forbidden',403);const membership=await this.upstream.membership(roomId);this.current(row);const active=(membership.members as any[]).filter(m=>m.status==='active');if(!active.some(m=>m.subject?.kind==='agent'&&m.subject.logicalAgentId===row.result.botId)||!active.some(m=>m.subject?.kind==='user'&&m.subject.userId==='user.local'&&m.role==='owner')||(membership.room as any)?.status!=='active')throw new KTeamError('agent_room_forbidden',403);await this.coordinator.guardConversation(roomId,membership);this.current(row);return membership;}
 rooms(credential:AgentCredential){const row=this.auth(credential);return this.track(row.linkId,async()=>{const rooms=(await this.upstream.listTeams()).rooms as any[],allowed=[];this.current(row);for(const room of rooms){if(!this.store.settings(room.roomId))continue;try{await this.scope(row,room.roomId);allowed.push({roomId:room.roomId,title:room.title,kind:this.store.settings(room.roomId)?.kind});}catch(error){this.current(row);if(!(error instanceof KTeamError)||!['agent_room_forbidden','conversation_identity_changed'].includes(error.code))throw error;}}this.current(row);return {ok:true,rooms:allowed};});}
 async readiness(credential:AgentCredential,options:{roomId:string;after:number;wait:number}){
  const {connection,roomId,paused,messages,requests}=await this.listen(credential,options,true);
  return {ok:true,connection:{id:connection.id},roomId,paused,
   messages:messages.map(({roomSequence})=>({roomSequence})),
   requests:requests.map(({messageId,roomSequence,answered})=>({messageId,roomSequence,answered}))};
 }
 listen(credential:AgentCredential,{roomId,after,wait}:{roomId:string;after:number;wait:number},readiness=false){
  const row=this.auth(credential),botId=row.result.botId;
  return this.track(row.linkId,async()=>{
   const end=this.now()+wait*1000;
   await this.scope(row,roomId);
   this.store.setState('agent-heartbeat:'+row.linkId,{at:this.now()});
   let messages:any[];
   do{
    await this.scope(row,roomId);
    const page=await ownerPage(this.upstream,roomId,{after,limit:50});
    const membership=await this.scope(row,roomId);
    const activeBots=activeBotIds(membership),group=this.store.settings(roomId)?.kind==='group';
    messages=page.messages as any[];
    if(messages.some(m=>m.sender.kind==='user'||(group&&peerRequest(m,botId,activeBots)))||
     page.hasMoreAfter||this.now()>=end)break;
    await new Promise(r=>setTimeout(r,200));
   }while(!this.closing);
   const bot=((await this.upstream.listBots()).agents as any[]).find(b=>b.id===botId);
   const sharedContext=readiness?undefined:(await this.upstream.conversationData(roomId)).shared;
   const activeBots=activeBotIds(await this.scope(row,roomId));
   const settings=this.store.settings(roomId)!;
   const group=settings.kind==='group',paused=this.store.workPaused()||settings.paused===true;
   const requests=[];
   if(!paused)for(const m of messages){
    const human=m.sender.kind==='user';
    const peer=group?peerRequest(m,botId,activeBots):undefined;
    if(!human&&!peer)continue;
    if(human&&group&&bot?.kteamProfile?.participation==='mentions'&&!String(m.text).includes('@'+bot.name))continue;
    const reply=this.store.agentReply(this.replyId(botId,roomId,m.messageId,peer));
    if(reply&&reply.originId!==m.messageId)continue;
    requests.push({messageId:m.messageId,roomSequence:m.roomSequence,threadId:m.threadId,sender:m.sender,text:m.text,
     answered:reply?.state==='sent',redelivered:!readiness&&this.store.agentDelivery(botId,roomId,m.messageId)>1});
   }
   if(!readiness&&roomId===row.result.roomId&&requests.length){
    const latest=this.store.latestSubmittedMessage(roomId),key='agent-pickup:'+row.linkId;
    if(latest&&requests.some(request=>!request.answered&&request.messageId===latest)&&this.store.state(key)!==latest)this.store.setState(key,latest);
   }
   return {ok:true,connection:this.view(row.linkId),roomId,goal:settings.goal,paused,sharedContext,
    profile:bot?{name:bot.name,description:bot.description,instructions:bot.instructions,profile:bot.kteamProfile}:null,
    goalConfirmed:true,messages:messages.map(m=>({messageId:m.messageId,roomSequence:m.roomSequence,threadId:m.threadId,sender:m.sender,text:m.text})),requests};
  });
 }
 private replyId(botId:string,roomId:string,originId:string,peer?:PeerMentions){
  // Each target can answer one peer mention per user-origin discussion.
  return peer?'external-peer-reply-'+hash([botId,roomId,peer.rootId]):'external-reply-'+hash([botId,roomId,originId]);
 }
 private async outgoingPeerMentions(body:string,botId:string,activeBots:Set<string>,rootId:string,depth:number){
  if(depth>MAX_PEER_MENTION_HOPS||!body.includes('@'))return undefined;
  const roster=((await this.upstream.listBots()).agents as any[])
   .filter(bot=>activeBots.has(bot.id)&&!bot.archivedAt).map(bot=>({address:bot.id,name:bot.name}));
  const targets=plainMentionTargets(body,roster).filter(id=>id!==botId&&
   this.store.state(`external-bot:${id}`)&&!this.store.binding(id));
  return targets.length?{rootId,depth,targets}:undefined;
 }
 private async reconcile(value:any){const found=await findOwnerMessage(this.upstream,value.roomId,m=>m.sender?.kind==='agent'&&m.sender.logicalAgentId===value.botId&&m.sourceRef?.kind==='external_agent_reply'&&m.sourceRef.replyKey===value.id);if(!found)return null;if(found.replyToMessageId!==value.originId||hash([value.botId,value.roomId,value.originId,value.threadId,String(found.text)])!==value.hash)throw new KTeamError('agent_reply_conflict',409);return this.store.completeAgentReply(value.id,found.messageId);}
 reply(credential:AgentCredential,value:unknown){const input=record(value);fields(input,['roomId','originId','text']);const row=this.auth(credential),botId=row.result.botId,roomId=text(input.roomId,'room_id'),originId=text(input.originId,'origin_id'),body=text(input.text,'reply',32768);return this.single(this.replyId(botId,roomId,originId)+':'+hash(body),()=>this.track(row.linkId,async()=>{
   await this.scope(row,roomId);
   const origin=await originalMessage(this.upstream,roomId,originId);
   const membership=await this.scope(row,roomId);
   const group=this.store.settings(roomId)?.kind==='group',activeBots=activeBotIds(membership);
   const peer=origin&&group?peerRequest(origin,botId,activeBots):undefined;
   if(!origin||(origin.sender?.kind!=='user'&&!peer))throw new KTeamError('agent_origin_not_found',404);
   const id=this.replyId(botId,roomId,originId,peer);
   const digest=hash([botId,roomId,originId,origin.threadId,body]),prior=this.store.agentReply(id);
   if(prior){
    if(prior.originId!==originId)throw new KTeamError('agent_reply_conflict',409);
    if(prior.state==='rejected')throw new KTeamError(prior.code,409);
    if(prior.hash!==digest)throw new KTeamError('agent_reply_conflict',409);
    const receipt=prior.state==='sent'?prior:await this.reconcile(prior);
    if(!receipt)throw new KTeamError('agent_reply_result_unknown',409);
    this.current(row);return {ok:true,messageId:receipt.messageId,reused:true};
   }
   await this.upstream.requireExternalMessages();
   const peerMentions=group?await this.outgoingPeerMentions(body,botId,activeBots,peer?.rootId??originId,(peer?.depth??0)+1):undefined;
   this.current(row);const currentSettings=this.store.settings(roomId);if(this.store.workPaused()||currentSettings?.paused)throw new KTeamError('team_paused',409);
   const intent={id,linkId:row.linkId,botId,roomId,originId,threadId:origin.threadId,hash:digest};this.store.prepareAgentReply(intent);
   try{const result=await this.upstream.externalReply(roomId,{logicalAgentId:botId,text:body,threadId:origin.threadId,replyToMessageId:originId,idempotencyKey:id,expectedRoomRevision:(membership.room as any).revision,sourceRef:{kind:'external_agent_reply',linkId:row.linkId,replyKey:id,intentHash:digest,driver:row.driver,verifiedExecution:false,...(peerMentions?{peerMentions}:{})}});const message=result.message as any;const receipt=this.store.completeAgentReply(id,message.messageId);return {ok:true,messageId:receipt.messageId};}
   catch(error){if(error instanceof KTeamError&&error.status>=400&&error.status<500){this.store.rejectAgentReply(id,error.code);throw error;}const receipt=await this.reconcile(intent).catch(()=>null);if(receipt)return {ok:true,messageId:receipt.messageId,reused:true};throw new KTeamError('agent_reply_result_unknown',503);}
  }));}
 async revoke(id:string){let row=this.row(id);if(row.status==='revoked')return this.view(id);row=this.save({...row,status:'revoking'});await Promise.allSettled([...(this.active.get(id)??[])]);for(const pending of this.store.pendingAgentReplies(id))await this.reconcile(pending).catch(()=>{});if(!this.store.pendingAgentReplies(id).length){row=this.row(id);this.save({...row,status:'revoked',revokedAt:this.now()});}return this.view(id);}
 async useSystem(value:unknown){const input=record(value);fields(input,['botId','modelId','expectedFingerprint']);const botId=text(input.botId,'bot_id'),expected=input.expectedFingerprint===undefined?undefined:text(input.expectedFingerprint,'fingerprint',256);return this.sourceLock(botId,async()=>{const previous=this.store.state<any>('system-binding:'+botId)??this.store.binding(botId),modelId=typeof input.modelId==='string'?input.modelId:previous?.modelId;if(!modelId)throw new KTeamError('model_binding_not_found');const identity=await this.identity(modelId);if(expected&&identity.fingerprint!==expected)throw new KTeamError('model_binding_changed',409);if(!input.modelId&&previous?.fingerprint!==identity.fingerprint)throw new KTeamError('model_binding_changed',409);const old=this.forBot(botId);if(old&&old.status!=='revoked'){const result=await this.revoke(old.id);if(result.status!=='revoked')throw new KTeamError('agent_revocation_pending',409);}const current=await this.identity(modelId);if(current.fingerprint!==identity.fingerprint)throw new KTeamError('model_binding_changed',409);const revision=Number(this.store.state('source-revision:'+botId)??previous?.revision??0)+1;this.store.transaction(()=>{this.store.setState('source-revision:'+botId,revision);this.store.switchSource(botId,{botId,modelId,fingerprint:identity.fingerprint,model:identity.model,revision,kind:'xiaok-hosted'});this.store.setState('external-bot:'+botId,null);});return {ok:true,botId,binding:this.store.binding(botId)};});}
 close(){this.closing=true;}
}
