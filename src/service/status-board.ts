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
 private async directHandoffs(roomId:string,children:any[]){
  if(!children.length)return [];
  // PeerExchanges checks membership of both rooms and the original dispatch receipt.
  const ids=[...new Set(children.map(job=>job.rootOriginId))];
  const {exchanges}=await this.deps.peerExchanges.list(roomId,{originIds:ids});
  const contacts=this.deps.store.peerContacts(roomId,ids);
  return children.filter(job=>{
   const request=contacts.find(op=>op.jobId===job.id&&op.roomId===job.roomId&&op.messageId===job.originId&&op.rootJobId===job.rootJobId);
   if(!request?.handoffId||request.status!=='sent')return false;
   const exchange=exchanges.find(item=>item.id===peerExchangeId(job.rootJobId,job.roomId));
   return exchange?.handoffs?.some(line=>line.kind==='request'&&line.messageId===job.originId&&line.from===job.fromBotId&&line.to===job.toBotId);
  });
 }
 private async scopeWork(source:StatusBoardSource,listed:Map<string,string|undefined>){
  const {jobs,run:{failures}}=source;
  const handoffs=new Map<string,{roomId:string;sourceRoomId:string;botId:string}>();
  const origins:NonNullable<StatusBoardSnapshot['origins']>=[];
  const relevant=new Set<string>();
  for(const item of [...jobs,...source.approvals,...source.questions,...source.proposals,...source.creations]){
   for(const id of [item.roomId,item.sourceRoomId])if(listed.has(id))relevant.add(id);
  }
  const allowed=new Map<string,Set<string>>();
  const failure=(error:unknown)=>{
   if(!failures.some(item=>item.source==='teams'))failures.push({source:'teams',code:error instanceof KTeamError?error.code:'group_scope_failed'});
  };
  // The directory is not proof of current membership. Check each relevant room once.
  const rooms=[...relevant];
  for(let i=0;i<rooms.length;i+=6){
   await Promise.all(rooms.slice(i,i+6).map(async roomId=>{
    try{
     const scope=await this.deps.scope(roomId);
     const members=(scope.members as any[]).filter(m=>m.status==='active'&&m.subject?.kind==='agent');
     allowed.set(roomId,new Set(members.map(m=>m.subject.logicalAgentId)));
    }catch(error){failure(error);}
   }));
  }
  const groups=new Map<string,{ids:Set<string>;children:any[]}>();
  const add=(roomId:string,id:string,child?:any)=>{
   if(listed.get(roomId)!=='group'||!allowed.has(roomId)||typeof id!=='string'||!id.trim()||id.length>160)return;
   const group=groups.get(roomId)??{ids:new Set<string>(),children:[]};
   group.ids.add(id);
   if(child)group.children.push(child);
   groups.set(roomId,group);
  };
  for(const job of jobs){
   add(job.roomId,job.originId);
   if(!job.sourceRoomId||job.rootRoomId!==job.sourceRoomId||job.rootJobId!==job.sourceJobId||!allowed.has(job.roomId))continue;
   if(job.activeBotId&&job.activeBotId!==job.toBotId)continue;
   const members=allowed.get(job.sourceRoomId);
   if(members?.has(job.fromBotId)&&members.has(job.toBotId))add(job.sourceRoomId,job.rootOriginId,job);
  }
  const entries=[...groups];
  for(let i=0;i<entries.length;i+=6){
   const batch=entries.slice(i,i+6);
   const checks=await Promise.allSettled(batch.map(async([roomId,{children}])=>{
    const confirmed=[];
    for(let offset=0;offset<children.length;offset+=100){
     confirmed.push(...await this.directHandoffs(roomId,children.slice(offset,offset+100)));
    }
    return confirmed;
   }));
   batch.forEach(([roomId,{ids}],index)=>{
    const check=checks[index]!;
    if(check.status==='rejected'){allowed.delete(roomId);failure(check.reason);}
    else if(!this.deps.store.state('deleted-conversation:'+roomId)){
     // Each route lookup accepts up to 100 origins, even across status buckets.
     origins.push({roomId,originIds:[...ids].slice(0,100)});
     if(ids.size>100)source.jobsLimited=true;
     for(const job of check.value)handoffs.set(job.id,{roomId:job.roomId,sourceRoomId:roomId,botId:job.toBotId});
    }
   });
  }
  for(const id of allowed.keys())if(this.deps.store.state('deleted-conversation:'+id))allowed.delete(id);
  const visible=(item:any)=>(!item.roomId||allowed.has(item.roomId))&&(!item.sourceRoomId||allowed.has(item.sourceRoomId));
  source.approvals=source.approvals.filter(visible);
  source.questions=source.questions.filter(visible);
  source.proposals=source.proposals.filter(visible);
  source.creations=source.creations.filter(visible);
  source.jobs=jobs.flatMap(job=>{
   if(!visible(job))return [];
   if(listed.get(job.roomId)!=='peer'||handoffs.has(job.id))return [job];
   // An unmatched private receipt signals a current issue, never a public
   // delivery, a named handoff, or permission to display its contents.
   const {id,roomId,state,prerequisiteBlocked,needsReview,stopResultUnknown,createdAt,finishedAt}=job;
   if(['queued','routing','running','stopping','waiting','blocked','unknown'].includes(state)
    ||state==='delivered'&&needsReview||state==='stopped'&&stopResultUnknown){
    return [{id,roomId,state,prerequisiteBlocked,needsReview,stopResultUnknown,createdAt,finishedAt}];
   }
   return [];
  });
  if(failures.some(item=>item.source==='teams')){
   source.teams=null;
   const visibleBots=new Set(source.jobs.map(job=>job.activeBotId));
   source.workingBotIds=source.workingBotIds.filter(id=>visibleBots.has(id));
  }
  return {origins:origins.filter(item=>allowed.has(item.roomId)),handoffs};
 }
 private async runUpdate():Promise<{ok:true}&StatusBoardSnapshot>{
  const at=new Date(this.deps.now()).toISOString(),failures:StatusBoardRunFailure[]=[];
  let rooms:Record<string,string|undefined>={},teams:number|null=null;
  const directory=new Map<string,string|undefined>();
  try{
   const listed=(await this.deps.rooms()).map(room=>({...room,kind:this.deps.store.settings(room.roomId)?.kind}));
   for(const room of listed)directory.set(room.roomId,room.kind);
   teams=listed.filter(room=>room.kind==='group').length;
   rooms=Object.fromEntries(listed.filter(room=>room.kind!=='peer').map(room=>[String(room.roomId),typeof room.title==='string'?room.title:undefined]));
  }
  catch(error){failures.push({source:'teams',code:error instanceof KTeamError?error.code:'team_read_failed'});}
  let bots:Record<string,string|undefined>={};
  try{bots=Object.fromEntries(((await this.deps.bots()) as any[]).map((bot:any)=>[String(bot.id),typeof bot.name==='string'?bot.name.replace(/ · KTeam .+$/,''):undefined]));}
  catch(error){failures.push({source:'bots',code:error instanceof KTeamError?error.code:'bot_read_failed'});}
  const source:StatusBoardSource={
   ...this.deps.store.statusBoardJobs(teams===null?undefined:[...directory.keys()]),
   approvals:this.deps.approvals(),
   questions:this.deps.questions(),
   proposals:this.deps.proposals(),
   creations:this.deps.creations(),
   workingBotIds:this.deps.workingBotIds(),
   teams,rooms,bots,
   run:{at,failures},
  };
  const {origins,handoffs}=teams===null?{origins:[],handoffs:undefined}:await this.scopeWork(source,directory);
  const snapshot={...statusBoardSnapshot({...source,handoffs}),origins};
  // Local counts remain available during a directory outage. No individual
  // record is disclosed without an authorization check on its room.
  if(teams===null)snapshot.blocks={inProgress:[],blocked:[],completed:[],inactive:[],needsYou:[]};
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
