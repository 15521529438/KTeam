import {KTeamError} from '../errors.js';
import type {TeamStore} from './team-store.js';
import {statusBoardSnapshot,statusBoardSharePage,type StatusBoardRunFailure,type StatusBoardSnapshot} from '../protocol/status-board.js';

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
 private async runUpdate():Promise<{ok:true}&StatusBoardSnapshot>{
  const at=new Date(this.deps.now()).toISOString(),failures:StatusBoardRunFailure[]=[];
  let rooms:Record<string,string|undefined>={},teams:number|null=null;
  try{const listed=await this.deps.rooms();teams=listed.length;rooms=Object.fromEntries(listed.map((room:any)=>[String(room.roomId),typeof room.title==='string'?room.title:undefined]));}
  catch(error){failures.push({source:'teams',code:error instanceof KTeamError?error.code:'team_read_failed'});}
  let bots:Record<string,string|undefined>={};
  try{bots=Object.fromEntries(((await this.deps.bots()) as any[]).map((bot:any)=>[String(bot.id),typeof bot.name==='string'?bot.name.replace(/ · KTeam .+$/,''):undefined]));}
  catch(error){failures.push({source:'bots',code:error instanceof KTeamError?error.code:'bot_read_failed'});}
  const snapshot=statusBoardSnapshot({
   jobs:this.deps.store.jobs().filter((job:any)=>!this.deps.store.state('deleted-conversation:'+job.roomId)),
   approvals:this.deps.approvals(),
   questions:this.deps.questions(),
   proposals:this.deps.proposals(),
   creations:this.deps.creations(),
   workingBotIds:this.deps.workingBotIds(),
   teams,rooms,bots,
   run:{at,failures},
  });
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
