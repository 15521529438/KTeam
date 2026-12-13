import type {TeamRolesState} from '../../../src/service/team-roles.js';

/** The owner omits unchanged sections when a signed cursor is valid.
 * Keep them in the same bounded cache as the messages, never on disk. */
export interface RoomProjection {
 roomId:string;
 revision?:number;
 instanceId?:string;
 kind?:string;
 work?:Record<string,any>;
 shared?:Record<string,any>;
 roles?:(TeamRolesState&{stale?:boolean})|null;
 proposals?:any[];
}
type RoomIdentity={roomId:string;revision?:number;kind?:string};
type Delta=Partial<Pick<RoomProjection,'work'|'shared'|'roles'|'proposals'>>&{roomId:string;reset?:boolean};

export function sameRoomView(view:RoomProjection|undefined,room:RoomIdentity|undefined,instanceId:string|undefined){
 return !!view&&!!room&&!!instanceId&&view.roomId===room.roomId&&view.instanceId===instanceId&&view.revision===room.revision&&view.kind===room.kind;
}

export function mergeRoomProjection(previous:RoomProjection|undefined,delta:Delta,room:RoomIdentity|undefined,instanceId:string|undefined):RoomProjection {
 const prior=!delta.reset&&room?.roomId===delta.roomId&&sameRoomView(previous,room,instanceId)?previous:undefined;
 return {
  roomId:delta.roomId,revision:room?.revision,kind:room?.kind,instanceId,
  work:delta.work??prior?.work,
  shared:delta.shared??prior?.shared,
  roles:prior?.roles&&delta.roles&&prior.roles.revision>delta.roles.revision?prior.roles:
   delta.roles!==undefined?delta.roles:prior?.roles,
  proposals:delta.proposals??prior?.proposals,
 };
}

/** Do not skip reconciliation for unresolved sends or interrupted work. */
export function canResumeRoom(view:RoomProjection,group:boolean){
 if(!view.shared||!view.work)return false;
 if(view.work.pendingSubmissions?.length||view.work.recovery||view.work.jobs?.some((job:{state:string})=>['unknown','blocked','stopped'].includes(job.state)))return false;
 if(group&&(!view.roles||view.roles.stale||!view.roles.judged))return false;
 return true;
}

export type RefreshOutcome='read'|'error'|'offline'|'revoked'|'busy';
export type RefreshRequest={
 latest?:boolean;force?:boolean;enter?:boolean;
 onResult?:(result:RefreshOutcome,resumed?:boolean)=>void;
};

/** Always verify the room scope with an owner read. Only a confirmed resume
 * can skip the additional opening checks. Never replay a submission. */
export async function enterConversation(options:{
 current:()=>boolean;ready:boolean;group:boolean;
 refresh:(request:RefreshRequest)=>Promise<void>;
 connect:()=>Promise<boolean>;
 reconcile:()=>Promise<unknown>;
 ensureRoles:()=>Promise<unknown>;
}){
 if(!options.current())return;
 let resumed=false,outcome:RefreshOutcome|undefined;
 await options.refresh({enter:true,onResult:(value,warm)=>{outcome=value;resumed=!!warm;}});
 if(!options.current()||!outcome||outcome==='revoked'||outcome==='busy'||resumed)return;
 if(!options.ready||outcome==='offline'){
  const ready=await options.connect();
  if(!options.current()||!ready)return;
 }
 await options.reconcile();
 if(!options.current())return;
 if(options.group)await options.ensureRoles();
 if(options.current())await options.refresh({force:outcome!=='read'});
}

type SidebarRow={unread?:boolean;manualUnread?:boolean;lastMessage?:{roomSequence:number}|null};
export function needsSidebarRead(target:SidebarRow,through:number){
 return !!target.manualUnread||target.unread!==false||through>(target.lastMessage?.roomSequence??0);
}

/** Update just the acknowledged row. A delayed read receipt must not clear
 * a newer manual unread flag or a message outside the confirmed range. */
export function applySidebarRead<T extends SidebarRow&{roomId:string;sidebarRevision?:number}>(
 rows:T[],roomId:string,receipt:{sidebarRevision:number;readThrough:number;manualUnread:boolean},
):T[]{
 const index=rows.findIndex(row=>row.roomId===roomId);
 const row=rows[index];
 if(!row||!Number.isSafeInteger(receipt?.sidebarRevision)||!Number.isSafeInteger(receipt.readThrough)
  ||receipt.manualUnread!==false||receipt.sidebarRevision<=(row.sidebarRevision??0))return rows;
 const next=rows.slice();
 next[index]={...row,sidebarRevision:receipt.sidebarRevision,manualUnread:false,
  unread:(row.lastMessage?.roomSequence??0)>receipt.readThrough?row.unread:false};
 return next;
}
