import {replyIdValid} from './assistant-daily-replies.js';

type Row=Record<string,unknown>;
type ReadDetail=(id:string,signal:AbortSignal)=>Promise<Row>;
type EventState='active'|'cancelled'|'declined'|'uncertain';
type Occurrence={id:string;start:number;end?:number};
type Meeting={
 id:string;start:number;end:number;title:string;entry:Row;busy:boolean;state:EventState;organizers:unknown;
};

export function yzjTimestamp(value:unknown):number{
 if(typeof value==='number'&&Number.isFinite(value))return value<1e11?value*1000:value;
 if(typeof value==='string'&&/^(?:\d{10}|\d{13})$/.test(value))return yzjTimestamp(Number(value));
 if(typeof value==='string'&&/(?:Z|[+-]\d{2}:?\d{2})$/.test(value))return Date.parse(value);
 return NaN;
}
const text=(value:unknown)=>typeof value==='string'?value.trim():'';
const eventId=(row:Row)=>text(row.id)||text(row.eventId);
const startAt=(row:Row)=>yzjTimestamp(row.startTime??row.startDate??row.start);
const endAt=(row:Row)=>yzjTimestamp(row.endTime??row.endDate??row.end);
const eventTitle=(row:Row)=>(text(row.title)||text(row.summary)).slice(0,256);
const instanceKey=(id:string,start:number)=>JSON.stringify([id,start]);
const status=(value:unknown)=>typeof value==='number'?String(value):text(value).toLowerCase();
const activeStatus=(value:string)=>['0','active','confirmed'].includes(value);
const validTime=(value:number)=>Number.isFinite(new Date(value).getTime());

function eventState(row:Row,detail=false):EventState{
 const states=[status(row.meetingStatus),status(row.status)];
 const response=status(row.responseStatus);
 if(states.includes('declined')||response==='declined')return 'declined';
 const active=states.some(activeStatus);
 const times=[row.cancelDate,row.cancelTime];
 const cancelled=row.cancelled===true||times.some(value=>yzjTimestamp(value)>0)||
  [...states,response].some(value=>value==='cancelled'||value==='canceled');
 if(cancelled)return active?'uncertain':'cancelled';
 // Lists can supply a code and reason without cancelDate. Only the occurrence's
 // explicit cancellation or matching detail (status plus cancelTime) can prove withdrawal.
 if(states.some(value=>value&&!activeStatus(value))||
  times.some(value=>value!=null&&value!==''&&value!==0&&value!=='0')||
  text(row.cancelReason)&&!detail)return 'uncertain';
 if(active)return 'active';
 // Older normalized feeds do not expose any of the provider's status fields.
 return detail||'meetingStatus' in row||'cancelReason' in row||'cancelTime' in row?'uncertain':'active';
}

function meeting(entry:Row,id:string,start:number,end:number,title:string,state:EventState):Meeting{
 const busy=entry.allDay!==true&&entry.isAllDay!==true&&entry.transparency!=='transparent';
 return {entry,start,end,id,title,busy,state,organizers:entry.meetOrganizers};
}

export function calendarOverlap(a:Meeting,b:Meeting){
 return a!==b&&a.busy&&b.busy&&a.state==='active'&&b.state==='active'&&a.start<b.end&&a.end>b.start;
}

const detailLimit=8;
const detailWindow=6000;
function occurrenceReader(signal:AbortSignal,read:ReadDetail){
 const lookups=new Map<string,Row|undefined>();
 const budget=AbortSignal.any([signal,AbortSignal.timeout(detailWindow)]);
 return async({id,start,end}:Occurrence)=>{
  signal.throwIfAborted();
  if(!replyIdValid(id))return;
  if(!lookups.has(id)){
   if(budget.aborted||lookups.size>=detailLimit)return;
   let result:Row|undefined;
   try{result=await read(id,budget);}catch{signal.throwIfAborted();}
   signal.throwIfAborted();
   lookups.set(id,budget.aborted?undefined:result);
  }
  const detail=lookups.get(id);
  // A series ID can point to the master or a different occurrence.
  if(!detail||eventId(detail)!==id||startAt(detail)!==start)return;
  const actualEnd=endAt(detail);
  if(!validTime(actualEnd)||actualEnd<=start||end!==undefined&&actualEnd!==end)return;
  return detail;
 };
}

export async function yzjCalendarEntries(entries:Row[],now:number,signal:AbortSignal,read:ReadDetail,prior:Occurrence[]){
 signal.throwIfAborted();
 const instances=new Map<string,Meeting>();
 for(const entry of entries){
  const id=eventId(entry),start=startAt(entry),end=endAt(entry),title=eventTitle(entry);
  if(!id||id.length>256||!title||!validTime(start)||!validTime(end)||end<=start||end<now)continue;
  const key=instanceKey(id,start);
  const state=eventState(entry),previous=instances.get(key);
  if(previous){
   if(previous.end!==end||previous.state!==state)previous.state='uncertain';
   continue;
  }
  instances.set(key,meeting(entry,id,start,end,title,state));
 }
 const lookup=occurrenceReader(signal,read);
 // A missing list row can be a page boundary. Never copy a previous title, URL or reply recipient.
 for(const ref of prior){
  const {id,start,end}=ref,key=instanceKey(id,start);
  if(instances.has(key))continue;
  const detail=await lookup(ref);
  if(detail){
   const state=eventState(detail,true),title=eventTitle(detail);
   if(state!=='uncertain'&&(title||state!=='active')){
    instances.set(key,meeting(detail,id,start,endAt(detail),title,state));
    continue;
   }
  }
  // A previously cancelled occurrence needs fresh evidence before it becomes actionable again.
  if(end!==undefined&&validTime(end)&&end>start)instances.set(key,meeting({},id,start,end,'日历安排','uncertain'));
 }
 const ordered=[...instances.values()].sort((a,b)=>a.start-b.start);
 const inspect=async(event:Meeting)=>{
  const detail=await lookup(event);
  if(!detail)return;
  const state=eventState(detail,true);
  if(state==='active'&&status(event.entry.meetingStatus)==='1')return;
  event.state=state;
  event.organizers??=detail.meetOrganizers;
 };
 // Reserve the bounded reads for status checks before optional organizer lookups.
 for(const event of ordered)if(event.state==='uncertain'&&eventId(event.entry))await inspect(event);
 for(const event of ordered){
  if(event.state==='active'&&event.start>now&&event.busy&&event.organizers===undefined&&
   ordered.some(other=>calendarOverlap(event,other)))await inspect(event);
 }
 const meetings=ordered.filter(event=>event.state==='active'||event.state==='uncertain');
 const cancelled=ordered.filter(event=>event.state==='cancelled').map(({id,start})=>({id,start}));
 return {meetings,cancelled};
}
