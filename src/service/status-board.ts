import {KTeamError} from '../errors.js';
import type {TeamStore} from './team-store.js';
import type {ConversationService} from './conversation.js';
import {peerExchangeId,type PeerExchanges} from './peer-exchanges.js';
import {statusBoardSnapshot,statusBoardSharePage,type StatusBoardRunFailure,type StatusBoardSnapshot,type StatusBoardSource} from '../protocol/status-board.js';

/**
 * Read projection over existing work, approval and inbox records; the board never owns task state.
 * An update run only re-reads the current data sources on the explicit user refresh — no timers,
 * no scheduled tasks and no shell execution live here.
 */
export class StatusBoard {
 private stateKey='status-board:v1';
 private refreshRun?:Promise<{ok:true}&StatusBoardSnapshot>;
 constructor(private deps:{
  store:TeamStore;
  scope:ConversationService['scope'];
  peerExchanges:PeerExchanges;
  approvals:()=>any[];
  questions:()=>any[];
  proposals:()=>any[];
  creations:()=>any[];
  workingBotIds:()=>string[];
  rooms:()=>Promise<any[]>;
  bots:()=>Promise<any[]>;
  now:()=>number;
 }){}
 /** Last recorded result. Reading it never re-runs the update. */
 view(){const saved=this.deps.store.state<StatusBoardSnapshot>(this.stateKey);return saved?{ok:true,...saved}:{ok:true,neverRan:true};}
 /** Manual refresh: read the existing sources and save the latest snapshot. */
 refresh(){return this.refreshRun??=this.runUpdate().finally(()=>{this.refreshRun=undefined;});}
 private async directHandoffs(roomId:string,originIds:Set<string>,jobs:Map<string,any>){
  const scope=await this.deps.scope(roomId);
  const members=new Set((scope.members as any[]).filter(m=>m.status==='active'&&m.subject?.kind==='agent').map(m=>m.subject.logicalAgentId));
  const children=[...jobs.values()].filter(job=>{
   const peer=job.peer;
   if(!peer||peer.sourceRoomId!==roomId||peer.rootJobId!==peer.sourceJobId||job.state==='delivered'&&!job.needsReview)return false;
   const root=jobs.get(peer.rootJobId);
   return root?.roomId===roomId&&originIds.has(root.originId)&&members.has(peer.fromBotId)&&members.has(peer.toBotId);
  });
  if(!children.length)return [];
  // PeerExchanges checks membership of both rooms and the original dispatch receipt.
  const ids=[...new Set(children.map(job=>jobs.get(job.peer.rootJobId).originId))];
  const {exchanges}=await this.deps.peerExchanges.list(roomId,{originIds:ids});
  const contacts=this.deps.store.peerContacts(roomId,ids);
  return children.filter(job=>{
   const peer=job.peer;
   const request=contacts.find(op=>op.jobId===job.id&&op.roomId===job.roomId&&op.messageId===job.originId&&op.rootJobId===peer.rootJobId);
   if(!request?.handoffId||request.status!=='sent')return false;
   const exchange=exchanges.find(item=>item.id===peerExchangeId(peer.rootJobId,job.roomId));
   return exchange?.handoffs?.some(line=>line.kind==='request'&&line.messageId===job.originId&&line.from===peer.fromBotId&&line.to===peer.toBotId);
  });
 }
 private async groupOrigins({jobs,rooms,run:{failures}}:StatusBoardSource){
  const byJob=new Map(jobs.map(job=>[job.id,job]));
  const handoffs=new Map<string,{roomId:string;sourceRoomId:string;botId:string}>();
  const groups=new Map<string,Set<string>>();
  for(const {roomId,originId} of jobs){
   if(!Object.hasOwn(rooms,roomId)||typeof originId!=='string'||!originId.trim()||originId.length>160)continue;
   if(this.deps.store.settings(roomId)?.kind!=='group')continue;
   const ids=groups.get(roomId)??new Set<string>();
   ids.add(originId);
   groups.set(roomId,ids);
  }
  const entries=[...groups],origins:NonNullable<StatusBoardSnapshot['origins']>=[];
  // The team directory is not proof of current membership.
  for(let i=0;i<entries.length;i+=6){
   const batch=entries.slice(i,i+6);
   const checks=await Promise.allSettled(batch.map(([roomId,ids])=>this.directHandoffs(roomId,ids,byJob)));
   batch.forEach(([roomId,ids],index)=>{
    const check=checks[index]!;
    if(check.status==='rejected'){
     if(!failures.some(failure=>failure.source==='teams'))failures.push({source:'teams',code:check.reason instanceof KTeamError?check.reason.code:'group_scope_failed'});
    }else if(!this.deps.store.state('deleted-conversation:'+roomId)){
     origins.push({roomId,originIds:[...ids]});
     for(const job of check.value)handoffs.set(job.id,{roomId:job.roomId,sourceRoomId:roomId,botId:job.peer.toBotId});
    }
   });
  }
  return {origins,handoffs};
 }
 private async runUpdate():Promise<{ok:true}&StatusBoardSnapshot>{
  const at=new Date(this.deps.now()).toISOString(),failures:StatusBoardRunFailure[]=[];
  let rooms:Record<string,string|undefined>={},teams:number|null=null;
  try{
   const listed=(await this.deps.rooms()).map(room=>({...room,kind:this.deps.store.settings(room.roomId)?.kind}));
   teams=listed.filter(room=>room.kind==='group').length;
   rooms=Object.fromEntries(listed.filter(room=>room.kind!=='peer').map(room=>[String(room.roomId),typeof room.title==='string'?room.title:undefined]));
  }
  catch(error){failures.push({source:'teams',code:error instanceof KTeamError?error.code:'team_read_failed'});}
  let bots:Record<string,string|undefined>={};
  try{bots=Object.fromEntries(((await this.deps.bots()) as any[]).map((bot:any)=>[String(bot.id),typeof bot.name==='string'?bot.name.replace(/ · KTeam .+$/,''):undefined]));}
  catch(error){failures.push({source:'bots',code:error instanceof KTeamError?error.code:'bot_read_failed'});}
  const source={
   jobs:this.deps.store.jobs().filter(job=>!this.deps.store.state('deleted-conversation:'+job.roomId)),
   approvals:this.deps.approvals(),
   questions:this.deps.questions(),
   proposals:this.deps.proposals(),
   creations:this.deps.creations(),
   workingBotIds:this.deps.workingBotIds(),
   teams,rooms,bots,
   run:{at,failures},
  };
  const {origins,handoffs}=await this.groupOrigins(source);
  const snapshot={...statusBoardSnapshot({...source,handoffs}),origins};
  this.deps.store.setState(this.stateKey,snapshot);
  return {ok:true,...snapshot};
 }
 /** Static shareable page from the last recorded snapshot; it contains status text and numbers only. */
 share(){
  const saved=this.deps.store.state<StatusBoardSnapshot>(this.stateKey);
  if(!saved)throw new KTeamError('status_board_not_refreshed',409);
  return {ok:true,html:statusBoardSharePage(saved)};
 }
}
