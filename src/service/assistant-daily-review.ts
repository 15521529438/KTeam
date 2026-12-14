import {createHash} from 'node:crypto';
import {KTeamError} from '../errors.js';
import {dailySourceKey,type DailySource,type DailyItem,type DailyCoverage} from '../protocol/assistant-daily.js';
import {isDailyCalendar,isDailyMessage} from '../protocol/assistant-daily-types.js';
import {type EvidenceLinker} from './assistant-evidence-links.js';
import {decideReminder,reminderKey,reminderMode,currentFact,type ReminderIdentity,type ReminderFact} from './assistant-reminder-policy.js';
import type {TeamStore} from './team-store.js';

const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const sameSource=(left:DailySource,right:DailySource)=>left.provider===right.provider&&dailySourceKey(left)===dailySourceKey(right)&&left.revision===right.revision;
export const sourceRef=(source:DailySource)=>hash([dailySourceKey(source),source.provider,source.revision]);
export type EvidenceScan={at:number;coverage:DailyCoverage;items:DailyItem[];context?:DailyItem[]};
export type FactMapping={instance:string;action:string;round:string;version:number;fact:ReminderFact;validUntil:number};
export type MappedItem=DailyItem&{reminderFact?:FactMapping};

export function identityFor(roomId:string,item:MappedItem,window?:string):ReminderIdentity{
 const {source,messageAttention:attention,originalMessage:original,reminderFact:fact}=item;
 const calendar=isDailyCalendar(source);
 const origin=calendar?[source.id,item.originalId??item.id,item.deadline]:
  [original?.groupId??item.replyTarget?.id??source.id,original?.messageId??item.originalId??item.id];
 return {
  audience:hash([roomId,source.provider??(source.kind.startsWith('yzj-')?'yzj':source.kind),source.account]),
  instance:fact?.instance??hash(origin),action:fact?.action??(calendar?'attend':attention?.kind??source.kind),
  round:fact?.round??String(attention?.response?.at??attention?.at??item.deadline??'current'),
  window:window??String(item.deadline??'current'),
 };
}

export function meetingKeys(roomId:string,item:DailyItem){
 const start=item.deadline!;
 const id='assistant-meeting-'+hash([roomId,dailySourceKey(item.source),item.originalId??item.id,start]);
 const titleKey=hash([roomId,item.title.normalize('NFKC').trim().toLowerCase(),start,item.calendarEnd]);
 return {id,titleKey,match:item.originalId?id:hash([dailySourceKey(item.source),titleKey])};
}

type ReviewOptions={
 store:TeamStore;roomId:string;timeZone:string;now:number;clock:()=>number;signal:AbortSignal;linker:EvidenceLinker;
 scans:EvidenceScan[];allowed:(source:DailySource)=>Promise<boolean>;
 assertCurrent:(sources:DailySource[])=>Promise<void>;snoozed:(item:DailyItem)=>boolean;handled:(item:DailyItem)=>boolean;
};
export type Review={items:DailyItem[];verify:()=>Promise<void>;dependencies:DailySource[]};
const auditKey='assistant-reminder-decisions';
export function recordDecision(store:TeamStore,key:string,at:number,decision:ReturnType<typeof decideReminder>,evidence:unknown,until:number){
 const rows=store.state<{key:string}[]>(auditKey)??[];
 store.setState(auditKey,[{key,at,...decision,evidence,until,mode:reminderMode()},...rows.filter(row=>row.key!==key)].slice(0,256));
}

// A source can map several channels to an explicit business reference. Only a revision
// of the exact same action and round may supersede it, regardless of arrival order.
function mappedFact(target:MappedItem,candidates:MappedItem[],key:string,roomId:string,now:number){
 const facts=[target,...candidates].filter(item=>item.reminderFact&&reminderKey(identityFor(roomId,item))===key);
 const latest=Math.max(...facts.map(item=>item.reminderFact!.version));
 const current=facts.filter(item=>item.reminderFact!.version===latest);
 const states=new Set(current.map(item=>currentFact(identityFor(roomId,target),{
  for:identityFor(roomId,item),revision:item.source.revision,checkedAt:item.observedAt,validUntil:item.reminderFact!.validUntil,
  scope:'instance',fact:item.reminderFact!.fact,
 },item.source.revision,now)));
 return {fact:states.size===1?[...states][0]!:'uncertain' as const,current};
}

export async function reviewDaily(inputs:MappedItem[],options:ReviewOptions):Promise<Review>{
 const {store,roomId,now,timeZone,signal,linker,scans,allowed,assertCurrent,snoozed,handled}=options;
 const items:DailyItem[]=[],used=new Map<string,DailySource>(),keys=new Set<string>();
 const mode=reminderMode();
 let until=Infinity;
 const verify=async()=>{await assertCurrent([...used.values()]);if(options.clock()>=until)throw new KTeamError('daily_source_changed',409);};
 for(const target of inputs){
  const identity=identityFor(roomId,target),key=reminderKey(identity);
  if(keys.has(key)||!await allowed(target.source))continue;
  const calendar=isDailyCalendar(target.source);
  const peers:MappedItem[]=[];
  if(mode!=='legacy'&&(calendar||target.messageAttention||target.reminderFact)){
   for(const scan of scans){
    const source=scan.coverage.source;
    if(source.account!==target.source.account||source.provider!==target.source.provider||scan.coverage.state==='unavailable'||
     !await allowed(source))continue;
    peers.push(...[...scan.items,...scan.context??[]].filter(item=>sameSource(item.source,source)&&item.observedAt<=now));
   }
  }
  const related=peers.filter(item=>!isDailyCalendar(item.source)&&item.id!==target.id&&
   (!calendar||isDailyMessage(item.source)));
  const mapped=mode!=='legacy'&&target.reminderFact?mappedFact(target,peers,key,roomId,now):undefined;
  const link=related.length&&!mapped?await linker({target,candidates:peers,timeZone,signal,
   guard:()=>assertCurrent([target.source,...new Set(peers.map(row=>row.source))])}).catch(error=>{
    if(mode!=='shadow'||signal.aborted)throw error;
    return undefined;
   }):undefined;
  const problem=calendar&&(link?.relation==='cancel'||link?.relation==='change');
  const atRisk=calendar||target.urgent||target.deadline!==undefined&&target.deadline>now&&target.deadline-now<=3600000;
  const base={origin:'automatic' as const,allowed:true,due:true,snoozed:snoozed(target),handled:handled(target),atRisk,
   fact:target.calendarUncertain?'uncertain' as const:'active' as const};
  const decision=decideReminder({...base,fact:mapped?.fact??base.fact,conflict:problem});
  const refs:MappedItem[]=[...new Set([target,...(mapped?.current??[]),...(link?[link.item]:[])])];
  const expires=Math.min(target.deadline&&target.deadline>now?target.deadline:Infinity,now+15*60000);
  const validUntil=Math.min(expires,...refs.map(item=>{
   const end=item.reminderFact?.validUntil;
   return end&&end>now?end:expires;
  }));
  recordDecision(store,key,now,decision,refs.map(row=>{
   const scan=scans.find(s=>sameSource(s.coverage.source,row.source));
   return {ref:hash([sourceRef(row.source),row.id]),revision:hash(row),checked:scan?.at??now,coverage:scan?.coverage.state??'instance',
    ...(link?.item===row?{via:link.via,relation:link.relation}:{})};
  }),validUntil);
  const effective=mode==='enabled'?decision:decideReminder(base);
  for(const row of mode==='enabled'?refs:[target])used.set(sourceRef(row.source),row.source);
  until=Math.min(until,mode==='enabled'?validUntil:expires);
  if(effective.action==='skip')continue;
  keys.add(key);
  const verificationHint=effective.action==='verify'?target.calendarUncertain?'会邀状态无法确认，请核实本次安排。':
   calendar?'日历仍列出原时间，另有疑似相关的'+(link?.relation==='cancel'?'取消':'改期')+'通知，请核实本次安排。':'发现相关记录，当前状态仍需核实。':
   mode==='enabled'&&link?.relation==='progress'?'发现相关进展，请核实剩余要求。':undefined;
  items.push(verificationHint?{...target,verificationHint,replyTarget:undefined}:target);
 }
 return {items,verify,dependencies:[...used.values()]};
}
