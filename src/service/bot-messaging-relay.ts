import {reserveContact,finishContactWait} from './contact-waits.js';
import {isDirectoryMember} from './member-directory.js';
import {createHash} from 'node:crypto';
import {KTeamError,record,fields,text} from '../errors.js';
import {findOwnerMessage} from './room-reads.js';
import type {BotContactScope} from './private-conversations.js';
import type {Upstreams} from '../adapters/upstream.js';
import type {TeamStore} from './team-store.js';
import type {TeamCoordinator} from './coordination.js';
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
/** Relay an explicit message under the sender's live execution admission. */
export class BotMessagingRelay {
 constructor(private upstream:Upstreams,private store:TeamStore,private coordinator:TeamCoordinator,private dispatch:()=>void,private validateParent?:(job:any)=>Promise<void>){}
 isMaster(botId:string){return this.store.operation('assistant:'+this.store.installationId())?.receipt?.botId===botId;}
 private async source(scope:BotContactScope){
  await scope.assertCurrent();const job=this.store.job(scope.jobId);
  if(this.store.settings(scope.roomId)?.paused||!this.store.binding(scope.botId)||!job||(job.masterRelay&&!job.peer)||job.roomId!==scope.roomId||job.activeBotId!==scope.botId||['blocked','unknown','stopped','stopping','cancelled','held'].includes(job.state))throw new KTeamError('assistant_scope_required',403);
  await this.coordinator.guardConversation(scope.roomId);const snapshot=await this.upstream.membership(scope.roomId);
  if((snapshot.room as any).status!=='active'||!(snapshot.members as any[]).some(member=>member.status==='active'&&member.role==='owner'&&member.subject?.userId==='user.local')||!(snapshot.members as any[]).some(member=>member.status==='active'&&member.subject?.logicalAgentId===scope.botId))throw new KTeamError('assistant_scope_required',403);
 }
 private async target(roomId:string,botId?:string,senderId?:string){
  if(this.store.settings(roomId)?.paused)throw new KTeamError('bot_private_target_paused',409);
  await this.coordinator.guardConversation(roomId);const snapshot=await this.upstream.membership(roomId);
  if((snapshot.room as any).status!=='active'||!(snapshot.members as any[]).some(member=>member.status==='active'&&member.role==='owner'&&member.subject?.userId==='user.local')||botId&&!(snapshot.members as any[]).some(member=>member.status==='active'&&member.subject?.logicalAgentId===botId))throw new KTeamError('assistant_team_forbidden',403);
  if(senderId&&!(snapshot.members as any[]).some(member=>member.status==='active'&&member.subject?.logicalAgentId===senderId))throw new KTeamError('bot_not_group_member',403);
  return snapshot;
 }
 async validate(job:any){
  const relay=job.masterRelay??(job.peer?.masterRelay?job.peer:undefined);if(!relay)return;
  const parent=this.store.job(relay.sourceJobId);if(!parent)throw new KTeamError('assistant_scope_required',403);
  await this.validateParent?.(parent);
  const scope={roomId:relay.sourceRoomId,botId:relay.fromBotId,jobId:parent.id,originId:parent.originId,admission:{},signal:new AbortController().signal,assertCurrent:async()=>{}};
  await this.source(scope);await this.target(job.roomId,relay.toBotId,relay.toBotId&&this.isMaster(relay.fromBotId)?undefined:relay.fromBotId);
 }
 async resolveBot(scope:BotContactScope,reference:string){
  await this.source(scope);
  const bots=((await this.upstream.listBots()).agents as any[]).filter(bot=>isDirectoryMember(this.store,bot)&&this.store.binding(bot.id));
  const byId=bots.find(bot=>bot.id===reference);
  if(byId)return byId.id as string;
  const matches=bots.filter(bot=>bot.name===reference||bot.name.replace(/ · KTeam .+$/u,'')===reference);
  if(matches.length!==1)throw new KTeamError(matches.length?'bot_name_ambiguous':'agent_not_found',matches.length?409:404);
  return matches[0].id as string;
 }
 async contact(scope:BotContactScope,value:unknown){
  const input=record(value);fields(input,['botId','message','wait']);const botId=text(input.botId,'bot_id');
  await this.source(scope);if(botId===scope.botId||(scope.path??[]).includes(botId))throw new KTeamError('bot_contact_cycle_denied',409);
  const bot=((await this.upstream.listBots()).agents as any[]).find(bot=>bot.id===botId&&!bot.archivedAt);
  if(!bot||!this.store.binding(botId))throw new KTeamError('agent_not_found',404);
  const direct=this.isMaster(scope.botId)
   ?await this.coordinator.direct(botId,{requestSource:'user'})
   :await this.coordinator.privatePair(scope.botId,botId,scope.roomId,()=>this.source(scope));
  return this.send(scope,direct.roomId,text(input.message,'message',6000),botId,input.wait!==false);
 }
 async group(scope:BotContactScope,value:unknown){
  const input=record(value);fields(input,['roomId','message','wait']);const reference=text(input.roomId,'room_id');
  await this.source(scope);
  const rooms=((await this.upstream.listTeams()).rooms as any[]).filter(room=>room.status==='active'&&(!this.store.settings(room.roomId)?.kind||this.store.settings(room.roomId)?.kind==='group'));
  let roomId=rooms.find(room=>room.roomId===reference)?.roomId;
  if(!roomId){
   const candidates=rooms.filter(room=>room.title===reference);
   const joined=[];
   for(const room of candidates){
    const snapshot=await this.upstream.membership(room.roomId);
    if((snapshot.members as any[]).some(member=>member.status==='active'&&member.subject?.logicalAgentId===scope.botId))joined.push(room.roomId);
   }
   if(joined.length!==1)throw new KTeamError(joined.length?'group_name_ambiguous':'bot_not_group_member',joined.length?409:403);
   roomId=joined[0];
  }
  return this.send(scope,roomId,text(input.message,'message',6000),undefined,input.wait===true);
 }
 private async send(scope:BotContactScope,roomId:string,body:string,botId:string|undefined,wait:boolean){
  if(botId&&((scope.path??[]).includes(botId)||(scope.path?.length??0)>=3))throw new KTeamError('bot_contact_cycle_denied',409);
  const senderId=botId&&this.isMaster(scope.botId)?undefined:scope.botId;
  await this.source(scope);const target=await this.target(roomId,botId,senderId);
  const protocol=await this.upstream.masterMessagingProtocol();
  if(!(protocol.capabilities as string[]??[]).includes('owner-agent-relay'))throw new KTeamError('assistant_relay_service_upgrade_required',503);
  const id='master-relay:'+hash([scope.jobId,scope.botId,roomId,botId??null,body]);let op=this.store.operation(id);
  if(op?.status==='failed')throw new KTeamError('bot_contact_result_unknown',409);
  if(!op){
   const candidates=botId?[botId]:(target.members as any[]).filter(member=>member.status==='active')
    .map(member=>member.subject?.logicalAgentId).filter(id=>id&&id!==scope.botId);
   if(wait&&!candidates.length)throw new KTeamError('bot_contact_result_missing',409);
   op=reserveContact(this.store,scope,{id,status:'preparing',rootJobId:scope.rootJobId??scope.jobId,sourceJobId:scope.jobId,
    sourceRoomId:scope.roomId,roomId,fromBotId:scope.botId,toBotId:botId,bodyHash:hash(body),
    path:[...(scope.path??[scope.botId]),...(botId?[botId]:[])]},wait?candidates:[]);
  }
  let message:any;
  if(['sending','unknown','sent'].includes(op.status)){
   message=await findOwnerMessage(this.upstream,roomId,message=>message.sourceRef?.kind==='assistant_relay'&&message.sourceRef.relayId===id&&message.sender?.logicalAgentId===scope.botId&&hash(message.text)===op.bodyHash);
   if(!message)throw new KTeamError('bot_contact_result_unknown',409);
  }else{
   await this.source(scope);await this.target(roomId,botId,senderId);op=this.store.saveOperation({...op,status:'sending'},op.revision);
   try{message=(await this.upstream.sendOwnerAgentRelay(roomId,{logicalAgentId:scope.botId,sourceRoomId:scope.roomId,admission:scope.admission,text:body,idempotencyKey:id,expectedRoomRevision:(target.room as any).revision,originMessageId:scope.originId,...(botId?{recipientLogicalAgentId:botId}:{})})).message;}
   catch(error){const current=this.store.operation(id);this.store.saveOperation({...current,status:error instanceof KTeamError&&error.code==='upstream_operation_unknown'?'unknown':'failed'},current.revision);throw error;}
  }
  await this.source(scope);await this.target(roomId,botId,senderId);if(!message?.messageId)throw new KTeamError('upstream_response_invalid',502);
  const jobId='job-'+id,relay={consultation:!!op.wait,sourceRoomId:scope.roomId,sourceJobId:scope.jobId,rootJobId:scope.rootJobId??scope.jobId,fromBotId:scope.botId,toBotId:botId,path:[...(scope.path??[scope.botId]),...(botId?[botId]:[])],masterRelay:true};
  this.store.transaction(()=>{const current=this.store.operation(id);if(current.status==='sent')return;this.store.saveOperation({...current,status:'sent',messageId:message.messageId,jobId},current.revision);if(this.store.settings(roomId))this.store.enqueueFollowup({id:jobId,roomId,originId:message.messageId,trigger:botId?'peer':'assistant-relay',masterRelay:relay,...(botId?{peer:relay}:{})});});this.dispatch();
  if(!this.store.settings(roomId)){
   finishContactWait(this.store,id);
   return JSON.stringify({sent:true,completed:false,roomId,messageId:message.messageId,reason:'target_runtime_unmanaged'});
  }
  if(!wait)return JSON.stringify({sent:true,completed:false,roomId,messageId:message.messageId,jobId});
  try{
   for(;;){
    scope.signal.throwIfAborted();
    if(!op.wait||op.wait.deadline<=Date.now())throw new KTeamError('handoff_wait_expired',409);
    if(op.wait.closedAt&&this.store.job(jobId)?.state!=='delivered')throw new KTeamError('bot_contact_result_unknown',409);
    await this.source(scope);
    const job=this.store.job(jobId);await this.validate(job);
    if(job?.state==='delivered'){
     const receipt=botId?job.results?.find((result:any)=>result.botId===botId):job.results?.at(-1);
     if(!receipt?.taskRef||job.roomId!==roomId||job.originId!==message.messageId)throw new KTeamError('bot_contact_result_missing');
     const reply=(await this.upstream.conversationMessage(roomId,receipt.messageId)).message as any;
     await this.validate(job);scope.signal.throwIfAborted();
     if(reply?.messageId!==receipt.messageId||reply.roomId!==roomId||reply.sender?.logicalAgentId!==receipt.botId||
      reply.sourceRef?.kind!=='aimp_reply'||reply.sourceRef?.taskRef!==receipt.taskRef)throw new KTeamError('bot_contact_result_missing');
     return JSON.stringify({sent:true,completed:true,roomId,messageId:reply.messageId,fromBotId:receipt.botId,text:reply.text});
    }
    if(job&&['blocked','unknown','stopped','noop','paused','cancelled'].includes(job.state))
     return JSON.stringify({sent:true,completed:false,roomId,jobId,state:job.state,reason:job.reason});
    await new Promise(resolve=>setTimeout(resolve,200));
   }
  }finally{finishContactWait(this.store,id);}
 }
}
