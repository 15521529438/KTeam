import {prepareChat,reconcileChats,ReminderRejected,type PublishBrief} from './assistant-reminder-receipts.js';
import {randomUUID,createHash} from 'node:crypto';
import type {Upstreams} from '../adapters/upstream.js';
import {KTeamError} from '../errors.js';
import {dailySlotLabels,dailyCoverageState,dailyEnterpriseLabels,dailyFollowUpStatus,isDailyCalendar,isDailyDirectChats,isDailyMessage,yzjCalendarCoverageGap,type DailyMessageAttention,type DailyItem,type DailyCoverage,type DailySlot} from '../protocol/assistant-daily-types.js';
import type {AssistantDailyCard,DailyBriefSurface} from '../protocol/assistant-daily-card.js';
import type {RenderUISection} from '../../runtime-core/src/a2ui/protocol.js';
import {agentAddress,LOCAL_HUMAN} from './collaboration.js';
import type {TeamCoordinator} from './coordination.js';
import {invitationCalendar,invitationCalendarPending,invitationDateQuestion,type CalendarContext} from './assistant-calendar-context.js';
import {transcriptExcerpt} from './assistant-message-attention.js';
import {findOwnerMessage} from './room-reads.js';
import type {TeamStore} from './team-store.js';
import {isDailyReplyHint} from '../protocol/assistant-daily-card.js';
import {dailyQuickReply} from './assistant-daily-replies.js';
import {dailyAttentionId,messageOrigin,rememberAssistantDailyCard,type PublishedBriefCard,type MessageOrigin} from './assistant-daily-card-receipts.js';
import {compileDailyCardSurface} from './assistant-daily-card-layout.js';
import {invitationCardContent} from './assistant-invitation-card.js';

const hash=(text:string)=>createHash('sha256').update(text).digest('hex');

const attentionLabels:Record<DailyMessageAttention['kind'],{label:string;priority:number}>={
 schedule:{label:'日程变更',priority:0},
 invitation:{label:'参会待确认',priority:1},
 deadline:{label:'截止或到期',priority:1},
 decision:{label:'需要确认',priority:2},
 reply:{label:'待回复',priority:3},
 'follow-up':{label:'我催办',priority:4},
};
const plain=(text:string)=>text.replace(/[<&>]/g,value=>({'<':'＜','>':'＞','&':'＆'})[value]!).replace(/[\x5c`*_{}\[\]()#!|~]/g,value=>'\\'+value);
function attentionLabel(item:DailyItem){
 const attention=item.messageAttention!;
 if(attention.kind==='follow-up')return '我催办 · '+dailyFollowUpStatus(attention);
 const label=attentionLabels[attention.kind].label;
 return isDailyDirectChats(item.source)?'对方找我 · '+label:label;
}
function sortMessageAttention(a:DailyItem,b:DailyItem){
 return Number(isDailyDirectChats(b.source))-Number(isDailyDirectChats(a.source))||
  attentionLabels[a.messageAttention!.kind].priority-attentionLabels[b.messageAttention!.kind].priority||
  (b.messageAttention!.response?.at??b.messageAttention!.at)-(a.messageAttention!.response?.at??a.messageAttention!.at);
}
function messageCalendarContext(item:DailyItem,timeZone:string,evidence?:string|CalendarContext){
 return item.messageAttention?.kind==='invitation'&&typeof evidence!=='object'
  ? invitationCalendar(item.messageAttention,timeZone):evidence;
}
function describeAttention(item:DailyItem,time:Intl.DateTimeFormat,evidence?:string|CalendarContext,escape=plain){
 const attention=item.messageAttention!;
 const provider=item.source.provider?dailyEnterpriseLabels[item.source.provider]:'云之家';
 const source=provider+(isDailyDirectChats(item.source)?'单聊':'')+' · '+time.format(attention.at);
 const label=attentionLabel(item);
 const context=label+' · '+escape(attention.group);
 const ask=attention.text.match(/(?:(?<!申)请(?:你|您)?|麻烦(?:你|您)?|等你)([^。！？\n]{2,100})/)?.[1]?.trim();
 const ack=/请(?:你|您|大家)?(?:在群里)?回复[「“”'"]?收到|请确认收到/.test(attention.text);
 const meeting=typeof evidence==='object'?evidence:undefined;
 const followUp=attention.kind==='follow-up'
  ? attention.response?.text?[(attention.response.inferred?'同一单聊后续':'对方回复')+' '+time.format(attention.response.at)+'「'+attention.response.text+'」']:[]
  : attention.kind==='schedule'
  ? [typeof evidence==='string'?evidence:'请核对原会话通知中的新安排。']
  : attention.kind==='invitation'
   ? [meeting?.observation??invitationDateQuestion,...(meeting?.date
     ? ['可选回复  '+(meeting.choices??['收到议程','我核对安排后再确认']).join(' / ')]:[])]
  : attention.kind==='decision'||attention.kind==='reply'
   ? [...(ask?['对方请你'+ask.replace(/[，、；：;]+$/,'')+'。']:[]),
     ack?'回复草稿「收到，谢谢通知。」':attention.kind==='decision'
      ?'可选回复  我核对后再确认 / 请先把相关材料发我'
      :'可引用这条提醒，补上你的回复口径。']
   : [];
 if(item.verificationHint)followUp.unshift(item.verificationHint);
 return {context,label,source,text:escape(attention.text),followUp:followUp.map(escape)};
}
const dateAndTime=(timeZone:string)=>new Intl.DateTimeFormat('zh-CN',{timeZone,month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const itemLabels={mail:'待阅邮件','yzj-doc':'知识库更新',news:'公开资讯'};
function coverageLabel(source:DailyCoverage['source']){
 const provider=source.provider?dailyEnterpriseLabels[source.provider]:'云之家';
 if(isDailyCalendar(source))return provider+'日历';
 if(isDailyMessage(source))return provider+(isDailyDirectChats(source)?'单聊':'群消息');
 return itemLabels[source.kind as keyof typeof itemLabels];
}

export function dailyMessageNoticeItems(items:DailyItem[]){
 return items.filter(item=>item.messageAttention&&(item.messageAttention.kind!=='follow-up'||
  item.messageAttention.response&&!item.messageAttention.response.inferred)).sort(sortMessageAttention);
}

export function dailyMessageNotice(items:DailyItem[],timeZone:string,calendarEvidence:ReadonlyMap<string,string|CalendarContext>=new Map()){
 const actionable=dailyMessageNoticeItems(items);
 if(!actionable.length)return undefined;
 const time=dateAndTime(timeZone);
 const entries=actionable.slice(0,3).map(item=>{
  const {context,source,text,followUp}=describeAttention(item,time,messageCalendarContext(item,timeZone,calendarEvidence.get(item.id)));
  return ['**'+context+'**',source,'消息要点「'+text+'」',...followUp].join('\n\n');
 });
 return ['**消息里需要关注的事项**',...entries,
  ...(actionable.length>entries.length?['更多事项可从顶部「简报」查看。']:[])].join('\n\n');
}

export function dailyBriefItems(items:DailyItem[],at:number,redact:(text:string)=>string){
 const actionable=items.filter(item=>isDailyMessage(item.source)&&item.messageAttention&&
  transcriptExcerpt(item.messageAttention.text,redact,180)).sort(sortMessageAttention);
 const others=items.filter(item=>!isDailyMessage(item.source)&&(!isDailyCalendar(item.source)||(item.deadline??0)>=at)&&
  item.title!=='无主题'&&transcriptExcerpt(item.title,redact,90));
 const firstFollowUp=actionable.findIndex(item=>item.messageAttention?.kind==='follow-up');
 if(firstFollowUp>1){
  const [followUp]=actionable.splice(firstFollowUp,1);
  actionable.splice(1,0,followUp!);
 }
 return [...actionable,...others];
}

function redactedAttention(attention:DailyMessageAttention,redact:(text:string)=>string):DailyMessageAttention|undefined {
 const text=transcriptExcerpt(attention.text,redact,180);
 if(!text)return undefined;
 const group=transcriptExcerpt(attention.group,redact,70)??'原会话';
 const response=attention.response?{...attention.response,text:transcriptExcerpt(attention.response.text,redact,120)}:undefined;
 return {...attention,text,group,response};
}

/** Only include bounded excerpts from sources confirmed for the assistant's private chat. */
export function dailyBriefMessage(day:string,slot:DailySlot,items:DailyItem[],timeZone:string,redact:(text:string)=>string,calendarEvidence:ReadonlyMap<string,string|CalendarContext>=new Map()){
 if(!items.length)return undefined;
 const times=dateAndTime(timeZone);
 const entries=items.map(item=>{
  if(item.messageAttention){
   const attention=redactedAttention(item.messageAttention,redact);
   if(!attention)return;
   const safe={...item,messageAttention:attention};
   const {context,source,text,followUp}=describeAttention(safe,times,messageCalendarContext(safe,timeZone,calendarEvidence.get(item.id)));
   const next=followUp.filter(value=>/^(?:发现相关|同一单聊后续|对方回复|回复草稿|已核对|已查看|日历暂未|会议时间|会议的|可选回复|请确认会议日期)/.test(value));
   return '- **'+context+'**（'+source+'）'+text+(next.length?' '+next.join(' '):'');
  }
  const title=transcriptExcerpt(item.title,redact,90);
  if(!title)return;
  if(isDailyCalendar(item.source)){
   const detail=transcriptExcerpt(item.detail,redact,120);
   if(item.verificationHint||item.calendarUncertain)return '- **会议待核实** '+times.format(item.deadline!)+' · '+plain(title)+' · '+plain(item.verificationHint??'会邀状态无法确认');
   return '- **'+(item.urgent?'日程冲突':'日程')+'** '+times.format(item.deadline!)+' · '+plain(title)+(detail?.includes('冲突')?' · '+plain(detail.slice(detail.indexOf('冲突'))):'');
  }
  const label=item.source.kind in itemLabels?itemLabels[item.source.kind as keyof typeof itemLabels]:undefined;
  return label?'- **'+label+'** '+plain(title):undefined;
 }).filter(Boolean);
 return entries.length?['**'+day+' '+dailySlotLabels[slot]+'**','',...entries].join('\n'):undefined;
}

export function dailyBriefCard(input:{
 id:string;roomId?:string;title:string;items:DailyItem[];timeZone:string;redact:(text:string)=>string;
 evidence:ReadonlyMap<string,string|CalendarContext>;coverage:DailyCoverage[];
}):PublishedBriefCard|undefined{
 const originals:Record<string,MessageOrigin>={};
 const {id,title,items,timeZone,redact,evidence,coverage}=input;
 const times=dateAndTime(timeZone),sections:RenderUISection[]=[{kind:'heading',text:title,level:2}];
 const brief:DailyBriefSurface={title,agenda:[],attention:[],notes:[],coverage:[]};
 const singleKind=items.length===1?items[0]?.messageAttention?.kind:undefined;
 const scheduleGroups=new Set<string>();
 const invitationDrafts=new Set<string>();
 let hasInvitation=false;
 let confirmMeetingDate=false;
 const calendarRows=items.filter(item=>isDailyCalendar(item.source)&&Number.isFinite(item.deadline))
  .sort((a,b)=>a.deadline!-b.deadline!).flatMap(item=>{
   const title=transcriptExcerpt(item.title,redact,90);
   if(!title)return [];
   const hint=item.verificationHint??(item.calendarUncertain?'会邀状态无法确认，请核实':undefined);
   const detail=hint??transcriptExcerpt(item.detail,redact,120);
   const reply=hint?undefined:dailyQuickReply(item,redact,timeZone);
   brief.agenda.push({id:item.id,...(reply?{reply}:{}),start:times.format(item.deadline!),
    ...(Number.isFinite(item.calendarEnd)?{end:times.format(item.calendarEnd!)}:{}),
    title:hint?'待核实 · '+title:title,...(detail?{detail}:{}),conflict:detail?.includes('冲突')===true});
   return [[times.format(item.deadline!),title+(hint?' · 待核实 · '+hint:detail?.includes('冲突')?' · '+detail.slice(detail.indexOf('冲突')):'')]];
  });
 if(calendarRows.length)sections.push({kind:'heading',text:'日程安排',level:3},{kind:'table',columns:['时间','事项'],rows:calendarRows});
 for(const item of items.filter(item=>!isDailyCalendar(item.source))){
  if(item.messageAttention){
   const redacted=redactedAttention(item.messageAttention,redact);
   if(!redacted)continue;
   const {text:snippet,group}=redacted;
   const safeGroup=group!=='原会话';
   const safe={...item,messageAttention:redacted};
   const attention=describeAttention(safe,times,evidence.get(item.id),value=>value);
   const reply=dailyQuickReply(item,redact,timeZone);
   const rowId=dailyAttentionId(item,input.roomId),origin=messageOrigin(item);
   if(origin)originals[rowId]=origin;
   brief.attention.push({id:rowId,expandable:!!origin,...(reply?{reply}:{}),label:attention.label,title:group,
    detail:attention.source+' · '+snippet,next:attention.followUp.filter(value=>!reply||!isDailyReplyHint(value)).map(value=>redact(value).slice(0,240)),
    urgent:item.urgent,state:{handled:false,revision:0}});
   if(item.messageAttention.kind==='schedule'){
    const {at}=item.messageAttention;
    const date=new Intl.DateTimeFormat('zh-CN',{timeZone,month:'long',day:'numeric'}).format(at);
    const time=new Intl.DateTimeFormat('zh-CN',{timeZone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(at);
    const cancelled=/已(?:经)?取消(?:行程|安排|会议|走访)/.test(snippet)&&!/(?:如果|若|是否|未|尚未|没有|不能|[?？])/.test(snippet);
    const status=cancelled?'已通知取消':'有变更通知';
    const provider=item.source.provider?dailyEnterpriseLabels[item.source.provider]:'云之家';
    const source=provider+(isDailyDirectChats(item.source)?'单聊':'群消息');
    const observation=evidence.get(item.id);
    const calendar=typeof observation==='string'?transcriptExcerpt(observation,redact,180):undefined;
    if(singleKind==='schedule')sections[0]={kind:'heading',text:group,level:2};
    else sections.push({kind:'heading',text:'日程变更 · '+group,level:3});
    sections.push({kind:'metric',label:'通知时间',value:date,change:time},
     {kind:'metric',label:isDailyDirectChats(item.source)?'单聊消息状态':'群消息状态',value:status,change:calendar?'已有核对记录':'日历尚未核对'},
     {kind:'text',content:source+'「'+snippet+'」'});
    if(calendar)sections.push({kind:'text',content:calendar});
    if(safeGroup)scheduleGroups.add(group);
    continue;
   }
   const calendar=messageCalendarContext(safe,timeZone,evidence.get(item.id));
   const row=describeAttention(safe,times,calendar,text=>text);
   if(item.messageAttention.kind==='invitation'&&typeof calendar==='object'){    const invitation=invitationCardContent({group,text:snippet,source:singleKind==='invitation'?row.source:undefined,
     calendar:{date:calendar.date,observation:transcriptExcerpt(calendar.observation,redact,180)??(calendar.date?invitationCalendarPending:invitationDateQuestion)}});
    if(singleKind==='invitation'&&!calendar.date)confirmMeetingDate=true;
    if(singleKind==='invitation')sections[0]={kind:'heading',text:invitation.title,level:2};
    else sections.push({kind:'heading',text:'会议邀请 · '+invitation.title,level:3});
    sections.push(...invitation.sections);
    if(singleKind==='invitation'&&reply)sections.push({kind:'text',content:'原消息 · '+snippet});
    if(safeGroup)invitationDrafts.add(invitation.draft);
    hasInvitation=true;
    continue;
   }
   sections.push({kind:'heading',text:row.context,level:3},{kind:'text',content:row.source+' · '+row.text});
   if(row.followUp.length)sections.push({kind:'list',items:row.followUp.map(text=>redact(text).slice(0,240))});
  }else{
   const title=transcriptExcerpt(item.title,redact,90);
   const label=item.source.kind in itemLabels?itemLabels[item.source.kind as keyof typeof itemLabels]:undefined;
   if(title&&label){
    brief.notes.push({label,title});
    sections.push({kind:'text',content:label+' · '+title});
   }
  }
 }
 if(sections.length===1)return;
 const gaps=coverage.flatMap(row=>{
  const label=coverageLabel(row.source),state=dailyCoverageState(row);
  if(state==='ok'||!label)return [];
  if(state==='unavailable')return [label+'暂不可用'];
  return [label+'未查全'+(row.source.kind==='yzj-calendar'?'（'+yzjCalendarCoverageGap+'）':'')];
 });
 brief.coverage=[...new Set(gaps)].slice(0,4);
 if(brief.coverage.length)sections.push({kind:'divider'},{kind:'text',content:brief.coverage.join(' · ')});
 try {
  const card=compileDailyCardSurface(id,title,sections);
  const kind=singleKind==='schedule'?'schedule-change':singleKind==='invitation'?'meeting-invitation':undefined;
  const subjects=[...scheduleGroups].map(group=>'「'+group+'」').join('、');
  const calendarCheckDraft=[...invitationDrafts,...(subjects?['请核对日历里是否仍有 '+subjects+' 对应的安排。如仍保留，请列出时间范围和来源供我确认。']:[])].join('\n');
  return {...card,brief,...(Object.keys(originals).length?{originals}:{}),...(kind?{kind}:{}),...(hasInvitation?{showOriginal:true}:{}),
   ...(calendarCheckDraft?{calendarCheckDraft,...(confirmMeetingDate?{confirmMeetingDate:true}:{})}:{})};
 }catch{
  // The original Markdown remains available even if the card fails validation.
  return undefined;
 }
}

export function dailyMeetingReminder(item:DailyItem,start:number,end:number,timeZone:string,redact:(text:string)=>string){
 const title=transcriptExcerpt(item.title,redact,90);
 if(!title)return;
 const times=new Intl.DateTimeFormat('zh-CN',{timeZone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
 if(item.verificationHint||item.calendarUncertain)return '**会议安排待核实**\n\n'+times.formatRange(start,end)+' · '+plain(title)+'\n\n'+plain(item.verificationHint??'日历中的会邀状态无法确认，请核实本次安排。');
 return '**会议即将开始**\n\n'+times.formatRange(start,end)+' · '+plain(title);
}

export type BriefDelivery={prepare?:()=>void;beforeChat?:()=>Promise<void>;kind?:'message-notice'|'connector-notice'|'meeting-reminder'|'watch-notice';id:string;roomId:string;body:string;card?:AssistantDailyCard;deadline:number;guard:()=>Promise<void>};

/** Publish with the same host-owned admission as other assistant chat replies. */
export function dailyBriefPublisher(upstream:Upstreams,store:TeamStore,coordinator:TeamCoordinator,assistant:()=>{roomId:string;botId:string}|undefined,hostFence:number){
 const publish:PublishBrief=async ({kind,id,roomId,body,card,deadline,guard,prepare,beforeChat})=>{
  const identity=assistant(),binding=identity&&store.binding(identity.botId);
  if(!identity||identity.roomId!==roomId||!binding)throw new KTeamError('assistant_scope_required',403);
  const botId=identity.botId,settingsRevision=store.settings(roomId)?.revision;
  let roomRevision:number|undefined;
  const current=async()=>{
   const expectedRoomRevision=await coordinator.guardConversation(roomId);
   await guard();
   const target=assistant();
   roomRevision??=expectedRoomRevision;
   if(target?.roomId!==roomId||target.botId!==botId||store.binding(botId)?.revision!==binding.revision||expectedRoomRevision===undefined||
    roomRevision!==expectedRoomRevision||store.settings(roomId)?.revision!==settingsRevision||Date.now()>=deadline)
    throw new KTeamError('daily_brief_scope_changed',409);
   return expectedRoomRevision;
  };
  await coordinator.ensureConversationContract(roomId);
  await current();
  const attempt=prepare?id+':'+randomUUID():id;
  const eventId=(kind:string)=>'msg_'+hash(attempt+':'+kind).slice(0,32);
  const threadId='assistant-daily-'+hash(attempt).slice(0,24);
  const topic=kind==='watch-notice'?'跟进提醒':kind==='connector-notice'?'连接提醒':kind==='message-notice'?'新消息提醒':kind==='meeting-reminder'?'会前提醒':'简报';
  const description='在小 K 私聊中投递'+topic;
  const expires=new Date(Math.min(deadline,Date.now()+300000)).toISOString();
  let task=(await upstream.aimp(roomId,'event',{id:eventId('request'),roomId,threadId,act:'request',body:description,
   payload:{kind:'task.request@1',must_understand:true,description,deadline:new Date(deadline).toISOString(),expires,budget:'none',
    acceptance:{predicates:['artifact_hash'],subjective:topic+'来自已确认来源的运行结果。',trust_root:LOCAL_HUMAN},assignee:agentAddress(botId),reviewer:LOCAL_HUMAN},
  })).task as any;
  const stop=async()=>{
   const reason='提醒条件已变化，未发送';
   await upstream.aimp(roomId,'event',{id:eventId('stop'),roomId,threadId,taskRef:task.taskRef,
    targetEvent:{id:task.headId,hash:task.headHash},act:'stop',body:reason,payload:{kind:'task.stop@1',must_understand:true,reason}}).catch(()=>{});
  };
  const recheck=async(final=false)=>{
   try{
    if(final)await beforeChat?.();
    return await current();
   }catch(error){await stop();throw error;}
  };
  await recheck();
  task=(await upstream.aimp(roomId,'agent-event',{logicalAgentId:botId,id:eventId('accept'),roomId,threadId,taskRef:task.taskRef,act:'accept',body:'准备投递'+topic+'。',
   targetEvent:{id:task.headId,hash:task.headHash},payload:{kind:'task.accept@1',must_understand:true,terms_hash:task.termsHash,caveats:[]},
  })).task as any;
  await recheck();
  task=(await upstream.aimp(roomId,'begin-execution',{logicalAgentId:botId,taskRef:task.taskRef,requestId:hash(attempt),expectedRevision:task.revision,bindingRevision:binding.revision,hostFence})).task as any;
  const admission={logicalAgentId:botId,roomId,taskRef:task.taskRef,epoch:task.epoch,bindingRevision:binding.revision,hostFence};
  const expectedRoomRevision=await recheck(true);
  const matches=(message:any)=>message?.roomId===roomId&&message.sender?.logicalAgentId===botId&&message.sourceRef?.kind==='aimp_reply'&&message.sourceRef.taskRef===task.taskRef&&message.text===body;
  prepareChat(store,{id,roomId,botId,taskRef:task.taskRef,binding:binding.revision},body,prepare);
  let message:any;
  try{message=(await upstream.aimp(roomId,'chat',{...admission,expectedRoomRevision,text:body})).message;}
  catch(error){
   if(error instanceof KTeamError&&error.code!=='upstream_operation_unknown'&&[400,401,403,404,409,422].includes(error.status)){
    await stop();
    throw new ReminderRejected(error.message);
   }
   if(!(error instanceof KTeamError)||error.code!=='upstream_operation_unknown')throw error;
   message=await findOwnerMessage(upstream,roomId,matches);
   if(!message)throw error;
  }
  if(!matches(message)||!message.messageId)throw new KTeamError('daily_brief_receipt_invalid',502);
  // Rendering metadata is optional once the original message has been accepted.
  if(card)try{rememberAssistantDailyCard(store,String(message.messageId),roomId,botId,task.taskRef,body,card);}catch{/* The confirmed message can still be read as Markdown. */}
  const artifacts=[{ref:'message://'+roomId+'/'+message.messageId,version:1,sha256:hash(body),media_type:'text/markdown'}];
  // The chat receipt is definitive even if closing the protocol record fails.
  await upstream.aimp(roomId,'agent-event',{...admission,id:eventId('deliver'),threadId,act:'deliver',body:topic+'已投递。',
   targetEvent:{id:task.headId,hash:task.headHash},artifacts,payload:{kind:'task.deliver@1',must_understand:true,draft:false,caveats:[]},
  }).then(()=>upstream.aimp(roomId,'verify-delivery',{taskRef:task.taskRef})).catch(()=>{});
  return String(message.messageId);
 };
 publish.reconcile=(roomId,confirm)=>reconcileChats(store,upstream,assistant,roomId,confirm);
 return publish;
}
