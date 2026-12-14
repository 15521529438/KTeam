import {KTeamError} from '../errors.js';
import {isDailyCalendar,isDailyDirectChats,isDailyMessage,type DailyItem} from '../protocol/assistant-daily-types.js';
import {systemOneChoice} from '../runtime/decision.js';
import {sharedRuntime} from '../runtime/native.js';
import {calendarChangeParts,calendarStartTime,messageCalendarDate} from './assistant-calendar-context.js';
import {transcriptExcerpt} from './assistant-message-attention.js';
import type {TeamStore} from './team-store.js';

/** The caller supplies only evidence readable by this recipient and rechecks that scope in guard.
 * Even an explicitly linked message is a lead for verification, never a business state transition. */
export type EvidenceLink={
 item:DailyItem;
 relation:'change'|'cancel'|'restore'|'progress'|'related';
 via:'reference'|'context'|'model';
};
type Input={target:DailyItem;candidates:readonly DailyItem[];timeZone:string;guard:()=>Promise<void>;signal:AbortSignal};
export type EvidenceLinker=(input:Input)=>Promise<EvidenceLink|undefined>;
type Identity=()=>{botId:string;roomId:string}|undefined;

const stamp=(item:DailyItem)=>item.messageAttention?.at??item.observedAt;
const direct=(item:DailyItem)=>isDailyDirectChats(item.source)||item.replyTarget?.kind==='direct';
const group=(item:DailyItem)=>direct(item)?'':item.messageAttention?.group??'';
const subject=(item:DailyItem)=>item.messageAttention?.text??item.title;
const compact=(text:string)=>text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const topic=(item:DailyItem)=>compact(item.title.replace(/\d{1,2}[:：]\d{2}/g,''));
const generic=/每周|周例会|例会|周会|会议|例行|部门|业务|通知|安排|今天|明天|上午|下午|请确认|确认|请查收|收到|草稿|定稿|需要|已发|提交|完成|进展|跟进|材料|更新|回复/g;
const tentative=/[?？]|建议|是否|要不|能否|可以|可否|拟|考虑|提议|如果|可能|暂定|待定|待确认|商量|计划将|打算|希望|申请(?:改|取消|调整)|方便吗|行不行|行吗|好[吗么]|吧[。！!]?($|[，,])|(?:不|无需|未|没|别|请|并非)(?:再|有|要|能|会)?(?:取消|改|推迟|调整|延期|延后|提前|恢复)|取消(?:改期|延期)|suggest|maybe|propos/i;
const progress=/(?:已(?:经)?|刚刚|刚才).{0,10}(?:发|收|提交|交付|上传|更新|处理|完成|支付|付款)|请查收|进展|正在|received|submitted/i;
const restored=/恢复(?:原|为|到)|仍按原|照常/;
const maskContacts=(text:string)=>text.replace(/[\w.+-]+@[\w.-]+|@[\p{L}\p{N}._-]+|(?:\+?\d[- ]?){7,}|[a-z0-9_-]{24,}/giu,'…');

/** Only bounded, non-actionable context for a conversation already selected by the source adapter. */
export function evidenceExcerpt(content:unknown,redact:(value:string)=>string,schedule:boolean){
 const raw=transcriptExcerpt(content,redact,181);
 if(!raw||raw.length>180||tentative.test(raw))return;
 const text=maskContacts(raw);
 if(schedule||restored.test(text))return {text,schedule:true};
 if(progress.test(text))return {text,schedule:false};
}

function sameScope(a:DailyItem,b:DailyItem){
 const left=a.source,right=b.source;
 return !!left.account&&left.account===right.account&&left.provider===right.provider&&
  left.kind.startsWith('enterprise-')===right.kind.startsWith('enterprise-')&&
  (left.kind!==right.kind||left.id!==right.id||left.revision===right.revision)&&
  left.kind!=='news'&&right.kind!=='news';
}

function sharedTerm(a:string,b:string,min:number){
 const terms=compact(a.replace(generic,' ')),context=compact(b.replace(generic,' '));
 for(let i=0;i<=terms.length-min;i++){
  const term=terms.slice(i,i+min);
  if(/\p{L}/u.test(term)&&context.includes(term))return true;
 }
 return false;
}

function calendarLink(target:DailyItem,item:DailyItem,others:DailyItem[],format:Intl.DateTimeFormat):EvidenceLink|undefined{
 const notice=item.messageAttention;
 if(!isDailyMessage(item.source)||!notice||!Number.isFinite(target.deadline)||notice.at>target.deadline!||tentative.test(notice.text))return;
 const text=notice.text.split(/[，,；;。]\s*(?:下次|下周.{0,5}继续|另行通知)/,1)[0]!;
 const {original,replacement}=calendarChangeParts(text);
 const relation=restored.test(text)?'restore':/取消|不再召开|不开了|cancel(?:led|ed)/i.test(text)?'cancel':replacement!==undefined?'change':undefined;
 if(!relation)return;
 const zone=format.resolvedOptions().timeZone;
 const day=messageCalendarDate(original,notice.at,zone);
 const start=calendarStartTime(original);
 const occurrence=(entry:DailyItem)=>Number.isFinite(entry.deadline)&&format.format(entry.deadline!).startsWith(day+' '+(start??''));
 if(!day||!occurrence(target))return;
 if(relation==='change'&&replacement&&compact(replacement)){
  const next=messageCalendarDate(text,notice.at,zone),time=calendarStartTime(replacement);
  // A notice about a new slot must not turn that slot into another conflict.
  if(!next||next===day&&(!time||format.format(target.deadline!).endsWith(time)))return;
 }
 const key=topic(target),context=group(item)+' '+text;
 if(key.replace(generic,'').length<2)return;
 const named=compact(text).includes(key);
 // A group named after a series may also discuss another event.
 const clause=original.split(/[，,。；;]/).reverse().find(value=>/例会|周会|会议/.test(value))??'';
 const title=clause.match(/([\p{L}\p{N}]+?)(?:周例会|例会|周会|会议)/u)?.[1];
 if(!named&&title&&compact(group(item)).includes(key)&&
  compact(title.replace(/我们|咱们|今天|明天|原定|本次|这次|本周|下周|上午|下午|临时|的/g,'')).length>=2)return;
 const exact=named||compact(group(item)).includes(key);
 if(!exact&&!sharedTerm(key,context,2))return;
 if(others.some(entry=>occurrence(entry)&&(topic(entry)===key||topic(entry).length>=4&&compact(context).includes(topic(entry)))))return;
 return {item,relation,via:exact?'context':'model'};
}

function messageLink(target:DailyItem,item:DailyItem):EvidenceLink|undefined{
 if(stamp(item)<stamp(target)||stamp(item)-stamp(target)>7*86400000)return;
 const original=target.originalId??target.originalMessage?.messageId;
 const conversation=target.originalMessage?.groupId??target.replyTarget?.id;
 const response=item.messageAttention?.response;
 if(original&&conversation&&target.source.kind===item.source.kind&&original===(item.originalId??item.originalMessage?.messageId)&&
  conversation===(item.originalMessage?.groupId??item.replyTarget?.id)&&stamp(target)===stamp(item)){
  if(subject(target)===subject(item)&&response&&!response.inferred&&response.at>stamp(target))return {item,relation:'progress',via:'reference'};
  return;
 }
 const text=subject(item);
 if(!progress.test(text)||tentative.test(text))return;
 const request=subject(target);
 const samePeer=target.replyTarget?.peerId&&target.replyTarget.peerId===item.replyTarget?.peerId;
 if(!sharedTerm(request,text,2)&&!samePeer)return;
 return {item,relation:'progress',via:sharedTerm(request,text,4)?'context':'model'};
}

function candidates({target,candidates,timeZone}:Input){
 const items=candidates.filter(item=>sameScope(target,item)&&
  (item.id!==target.id||item.source.kind!==target.source.kind||item.source.id!==target.source.id)&&
  !item.originalMessage?.truncated&&Number.isFinite(stamp(item)));
 const calendar=isDailyCalendar(target.source);
 const peers=calendar?items.filter(item=>isDailyCalendar(item.source)):[];
 const format=new Intl.DateTimeFormat('sv-SE',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
 const found=new Map<string,EvidenceLink>();
 for(const item of items){
  if(isDailyCalendar(item.source))continue;
  const link=calendar?calendarLink(target,item,peers,format):messageLink(target,item);
  if(!link)continue;
  const key=JSON.stringify([item.source.kind,item.replyTarget?.id??item.source.id,item.originalId??item.id,stamp(item)]);
  const duplicate=found.get(key);
  if(duplicate&&subject(duplicate.item)!==subject(item))return [];
  found.set(key,link);
 }
 return [...found.values()].sort((a,b)=>stamp(b.item)-stamp(a.item));
}

function explicit(links:EvidenceLink[]){
 const reference=links.find(link=>link.via==='reference');
 if(reference)return reference;
 const best=links.find(link=>link.via==='context');
 if(best&&!links.some(link=>link.via==='context'&&stamp(link.item)===stamp(best.item)&&link.relation!==best.relation))return best;
}

export const linkEvidence:EvidenceLinker=async input=>{
 input.signal.throwIfAborted();
 await input.guard();
 input.signal.throwIfAborted();
 return explicit(candidates(input));
};

/** Only the explicitly configured, tool-free decision model may inspect an ambiguous short list. */
export function createEvidenceLinker(store:TeamStore,identity:Identity,choose=systemOneChoice):EvidenceLinker{
 return async input=>{
  input.signal.throwIfAborted();
  await input.guard();
  input.signal.throwIfAborted();
  const links=candidates(input);
  if(!links.length||links.some(link=>link.via!=='model'))return explicit(links);
  if(links.length>3)return;
  const owner=identity();
  if(!owner)return;
  const team=store.settings(owner.roomId),binding=store.binding(owner.botId);
  if(team?.kind!=='assistant'||!binding)return;
  const signal=AbortSignal.any([input.signal,AbortSignal.timeout(4000)]);
  const guard=async()=>{
   await input.guard();
   signal.throwIfAborted();
   const current=identity(),settings=store.settings(owner.roomId);
   if(current?.roomId!==owner.roomId||current.botId!==owner.botId||settings?.kind!=='assistant'||settings.revision!==team.revision||
    settings.paused||settings.quiet||store.workPaused()||store.state('assistant-proactivity')?.enabled===false||
    store.state('source-changing:'+owner.botId)||store.binding(owner.botId)?.revision!==binding.revision)throw new KTeamError('assistant_scope_changed',409);
  };
  try{
   await guard();
   const core=await sharedRuntime();
   const project=(item:DailyItem)=>{
    const excerpt=transcriptExcerpt([group(item),subject(item)].filter(Boolean).join(' '),value=>core.redactSecrets(value).text,140);
    if(!excerpt)return;
    const text=maskContacts(excerpt);
    const at=isDailyCalendar(item.source)?item.deadline:stamp(item);
    return {text,at:new Intl.DateTimeFormat('sv-SE',{timeZone:input.timeZone,dateStyle:'short',timeStyle:'short'}).format(at)};
   };
   const target=project(input.target),options=links.map(({item})=>project(item));
   if(!target||options.some(item=>!item))return;
   await guard();
   const budget={calls:0,roomId:team.roomId};
   const choices=links.map((link,index)=>({id:'candidate_'+(index+1),description:'第'+(index+1)+'条与当次事项有关，关系为 '+link.relation+'，仅供核实'}));
   const picked=await choose({
    state:{task:'核对简称、时间与上下文。仅选择明确对应同一次事项的通知或进展。建议、疑问、不同轮次、歧义或无关一律选 none。',target,options},
    choices:[...choices,{id:'none',description:'没有唯一相关的证据'}],guard,signal,
    onRequest:async witness=>{await guard();store.reserveCall(budget,team,false,witness);},
   });
   await guard();
   return links[choices.findIndex(option=>option.id===picked?.chosen)];
  }catch{
   // A model failure leaves no link. A revoked source or cancelled scan must invalidate the caller too.
   input.signal.throwIfAborted();
   await input.guard();
   input.signal.throwIfAborted();
   return;
  }
 };
}
