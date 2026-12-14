import {createHash} from 'node:crypto';
import {KTeamError} from '../errors.js';
import {sharedRuntime} from '../runtime/native.js';
import {calendarWindow} from '../runtime/calendar.js';
import {dailySource,dailySourceKey,type DailyItem,type DailySource} from '../protocol/assistant-daily.js';
import {readIntegrations, runtimeIntegrationRevision} from './integration-settings.js';
import {isYzjRecentGroups,isDailyDirectChats,recentDirectChatsId,yzjRecentGroupsId,recentGroupsLimit} from '../protocol/assistant-daily-types.js';
import type {EnterpriseConnectors} from './enterprise-connectors.js';
import type {MailConnectors} from './mail-connectors.js';
import {invitationTimeRange,messageCalendarDate} from './assistant-calendar-context.js';
import type {DailyReplyAddress} from '../protocol/assistant-daily-card.js';
import {peerKey,suggestedContactAddress} from './assistant-contact-address.js';
import type {MessageOrigin} from './assistant-daily-card-receipts.js';
import {replyIdValid} from './assistant-daily-replies.js';
import {directMessageItems,directReplies,directTriageVersion,messageAttention,messageText,transcriptExcerpt,type DirectMessage} from './assistant-message-attention.js';
import {evidenceExcerpt} from './assistant-evidence-links.js';
import {AssistantDailyEnterprise} from './assistant-daily-enterprise.js';
import {calendarOverlap,yzjCalendarEntries,yzjTimestamp as when} from './assistant-calendar-source.js';

const digest = (value:unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function object(value:unknown):Record<string,unknown> {
 return value && typeof value==='object' && !Array.isArray(value) ? value as Record<string,unknown> : {};
}
function field(row:Record<string,unknown>, ...names:string[]) {
 for(const name of names) {
  const value=row[name];
  if(typeof value==='string' && value.trim())return value.trim().slice(0,256);
 }
 return '';
}
function rows(value:unknown,...keys:string[]) {
 if(Array.isArray(value))return value.map(object);
 const record=object(value);
 for(const key of keys) {
  const list=record[key];
  if(Array.isArray(list))return list.map(object);
 }
 throw new KTeamError('daily_source_response_unknown',502);
}
function urlFor(value:string,domains?:string[]) {
 try {
  const u=new URL(value);
  if(u.protocol==='https:'&&!u.username&&!u.password&&(!domains||domains.some(name=>u.hostname===name||u.hostname.endsWith('.'+name))))return u.href;
 }catch{/* No verified source URL. */}
}
const yzjDomains=['yunzhijia.com','yunzhijia.cn','kdweibo.com','kdweibo.cn'];

type RecentCursor={lastId:string;itemId?:string;itemIds?:string[];contextIds?:string[];triageVersion?:number};
export type RecentGroupCursors=Record<string,RecentCursor>;
type RecentSnapshot={items:DailyItem[];context?:DailyItem[];cursors:RecentGroupCursors};
export type DailySourceScan={items:DailyItem[];context?:DailyItem[];partial:boolean;cancelled?:{id:string;start:number}[];recentCursors?:RecentGroupCursors;addresses?:{peerId:string;nickname:string}[]};
const messageRows=(value:unknown)=>rows(value,'list','messages','items').map(row=>row.message&&typeof row.message==='object'?object(row.message):row);
const recentGroupFields='{success:.success,data:{more:.data.more,list:[.data.list[]|{groupId,groupType,groupName,name,lastMsgId,lastMsgSendTime}]}}';
const recentMessageFields='{success:.success,data:{group:(.data | if type=="object" then (.group//. | {groupId,groupName,name,groupType}) else {} end),list:[(.data | if type=="array" then . else (.list//.messages//.items) end)[]|(.message//.)|{msgId,messageId,id,replyMsgId,fromOpenId,senderOpenId,openId,sendTime,createTime,timestamp,atOpenIds,mentionOpenIds,notifyToOpenIds,content:((.content//.text) | if type=="string" then .[:300] elif type=="object" then (.content//.text) | if type=="string" then .[:300] else null end else null end)}]}}';

function originalFor(groupId:string,id:string,content:unknown){
 const length=messageText(content).length;
 return length>=180?{originalMessage:{groupId,messageId:id,truncated:length>180}}:{};
}

const mentionsUser=(entry:Record<string,unknown>,user:string)=>[entry.atOpenIds,entry.mentionOpenIds,entry.notifyToOpenIds]
 .some(value=>Array.isArray(value)&&value.includes(user));
const mentionsSomeone=(entry:Record<string,unknown>)=>[entry.atOpenIds,entry.mentionOpenIds,entry.notifyToOpenIds]
 .some(value=>Array.isArray(value)&&value.length>0);
const messageAuthor=(entry:Record<string,unknown>)=>field(entry,'senderOpenId','fromOpenId','openId');
function directContact(messages:Record<string,unknown>[],user:string,name:string){
 const peers=new Set(messages.map(messageAuthor).filter(id=>id&&id!==user));
 if(peers.size!==1)return;
 const [peerId]=peers;
 if(!peerId)return;
 const peerMessages=new Set(messages.filter(row=>messageAuthor(row)===peerId).map(row=>field(row,'msgId','messageId','id')).filter(Boolean));
 const outgoing=messages.filter(row=>messageAuthor(row)===user)
  .map(row=>({id:field(row,'msgId','messageId','id'),text:row.content??row.text,toPeer:peerMessages.has(field(row,'replyMsgId'))}));
 return {peerId,suggestedAddress:suggestedContactAddress(outgoing,name)};
}
function yzjMessageTime(value:unknown){
 // The CLI serializes local IM timestamps without an offset. The same response
 // pairs forwarded local times with epoch timestamps at UTC+08:00.
 if(typeof value==='string'&&/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{3})?$/.test(value))
  return Date.parse(value.replace(' ','T')+'+08:00');
 return when(value);
}
const messageTime=(entry:Record<string,unknown>)=>yzjMessageTime(entry.sendTime??entry.createTime??entry.timestamp);

function directRows(page:Record<string,unknown>[],user:string,cut:number,now:number){
 const messages:DirectMessage[]=[];
 let sequenceIntact=true;
 for(const row of page){
  const id=field(row,'msgId','messageId','id'),author=messageAuthor(row),stamp=messageTime(row);
  if(!id||!author||!Number.isFinite(stamp)){sequenceIntact=false;continue;}
  if(stamp<cut||stamp>now)continue;
  messages.push({id,stamp,author,own:author===user,content:row.content??row.text,replyTo:field(row,'replyMsgId')});
 }
 return {messages,sequenceIntact};
}

export class AssistantDailySources {
 private readonly otherEnterprise:AssistantDailyEnterprise;
 constructor(private mail:MailConnectors,private enterprise:EnterpriseConnectors){this.otherEnterprise=new AssistantDailyEnterprise(enterprise);}
 private async yzjIdentity(signal?:AbortSignal) {
  const account=object(await this.enterprise.dailyYzj(['whoami'],signal));
  const org=field(account,'orgId'),user=field(account,'openId');
  if(account.tokenStatus==='expired')throw new KTeamError('yzj_login_required',403);
  if(!org||!user)throw new KTeamError('daily_source_unavailable',503);
  const connectedAt=this.enterprise.dailyYzjConnectedAt(org,user);
  return {account:digest([org,user]),revision:digest([org,user,connectedAt??null]),legacyRevision:digest([org,user,null]),connectedAt,user};
 }
 async checkYzjSources(sources:DailySource[],authorizedAt:number,signal:AbortSignal) {
  let identity:Awaited<ReturnType<AssistantDailySources['yzjIdentity']>>;
  try{identity=await this.yzjIdentity(signal);}
  catch(error){return {sources,login:error instanceof KTeamError&&error.code==='yzj_login_required'?'required' as const:'unknown' as const};}
  // Older plans could record the null timestamp before the UI checked the CLI.
  // Repair only an exact legacy fingerprint for an account connected before consent.
  const canRestore=identity.connectedAt&&Date.parse(identity.connectedAt)<=authorizedAt;
  const restored=sources.map(source=>canRestore&&source.kind.startsWith('yzj-')&&source.account===identity.account&&source.revision===identity.legacyRevision
   ? {...source,revision:identity.revision}:source);
  const authorized=restored.filter(source=>source.kind.startsWith('yzj-')).every(source=>
   source.account===identity.account&&source.revision===identity.revision);
  return {sources:restored,login:authorized?'valid' as const:'unknown' as const};
 }
 async connectorSetup(){
  const [enterprise,mail]=await Promise.allSettled([this.enterprise.hasSavedConnection(),this.mail.dailyAccounts()]);
  return {enterprise:enterprise.status==='fulfilled'&&enterprise.value!==undefined?!enterprise.value:undefined,
   mail:mail.status==='fulfilled'?mail.value.length===0:undefined};
 }
 async catalog(includeEnterprise=false, signal?:AbortSignal):Promise<{sources:DailySource[];yzjAvailable:boolean}> {
  const mail=await this.mail.dailyAccounts();
  const sources=mail.map(account=>dailySource.parse({kind:'mail',id:account.id,label:account.email,account:account.id,revision:String(account.revision)}));
  if(!includeEnterprise)return {sources,yzjAvailable:false};
  const additional=this.otherEnterprise.catalog(signal);
  const yzjAvailable=await this.addYzjSources(sources,signal);
  return {sources:[...sources,...await additional],yzjAvailable};
 }
 private async addYzjSources(sources:DailySource[],signal?:AbortSignal){
  try {
   const {account,revision}=await this.yzjIdentity(signal);
   sources.push({kind:'yzj-message',id:yzjRecentGroupsId,label:'最近 30 个群 · 每 15 分钟',account,revision});
   sources.push({kind:'yzj-message',id:recentDirectChatsId,label:'最近 30 个单聊 · 每 15 分钟',account,revision});
   sources.push({kind:'yzj-calendar',id:'calendar',label:'云之家日程和会议',account,revision});
   const result=await Promise.allSettled([
    this.enterprise.dailyYzj(['im','group','recent','--limit','20','--page','1'],signal),
    this.enterprise.dailyYzj(['doc','workspace','list'],signal),
   ]);
   for (const [index, response] of result.entries()) {
    if(response.status!=='fulfilled')continue;
    try {
     for(const entry of rows(response.value,'list','groups','workspaces','items').slice(0,20)) {
      const id=field(entry,index===0?'groupId':'id','id','workspaceId');
      const label=field(entry,'name','groupName','title');
      if(id&&label){
       const parsed=dailySource.safeParse({kind:index===0?'yzj-message':'yzj-doc',id,label,account,revision});
       if(parsed.success)sources.push(parsed.data);
      }
     }
    }catch{/* Unsupported discovery is never reported as a scanned source. */}
   }
   return true;
  }catch{return false;}
 }
 async current(source:DailySource,signal?:AbortSignal):Promise<boolean> {
  if(source.kind==='mail')return (await this.mail.dailyAccounts()).some(account=>account.id===source.id&&source.revision===String(account.revision));
  if(source.kind==='news')return source.revision===await runtimeIntegrationRevision();
  if(source.provider)return this.otherEnterprise.current(source,signal);
  const identity=await this.yzjIdentity(signal);
  return identity.account===source.account&&identity.revision===source.revision;
 }
 async newsSource(topic:string):Promise<DailySource> {
  return dailySource.parse({kind:'news',id:topic,label:topic,account:'public',revision:await runtimeIntegrationRevision()});
 }
 async scan(source:DailySource,from:number,now:number,timeZone:string,signal:AbortSignal,recent?:RecentSnapshot,calendarDate?:string,
  priorCalendar?:DailyItem[],priorCancelled?:DailySourceScan['cancelled']):Promise<DailySourceScan> {
  const item=(id:string,title:string,detail:string,observedAt:number,more:Partial<DailyItem>={}):DailyItem=>({
   id:digest([source.kind,source.account,source.id,id]),source,title,detail,observedAt,urgent:false,...more,
  });
  if(source.kind==='mail') {
   const first=await this.mail.dailySearch(source.id,new Date(from).toISOString());
   signal.throwIfAborted();
   const second=first.hasMore&&first.cursor?await this.mail.dailySearch(source.id,new Date(from).toISOString(),first.cursor):undefined;
   const messages=[...first.messages,...second?.messages??[]];
   return {items:messages.filter(row=>row.unread).map(row=>item(row.id,row.subject||'无主题',row.from,Date.parse(row.receivedAt)||now,{originalId:row.id})),partial:first.coverage==='partial'||(second?.hasMore??first.hasMore)||second?.coverage==='partial'};
  }
  if(source.kind==='news') {
   const core=await sharedRuntime();
   const integrations=await readIntegrations();
   const result=await new core.ConnectorRegistry(integrations.web).runSearch({query:source.id,count:8,signal});
   return {items:result.hits.flatMap((hit:{title:string;url:string;snippet:string})=>{
    const url=urlFor(hit.url);
    return url?[item(url,hit.title.slice(0,256),hit.snippet.slice(0,500),now,{url})]:[];
   }),partial:true};
  }
  if(source.provider)return this.otherEnterprise.scan(source,from,now,timeZone,signal,calendarDate);
  if(source.kind==='yzj-doc') {
   const value=await this.enterprise.dailyYzj(['doc','list','--workspace',source.id],signal);
   return {items:rows(value,'list','items','docs').flatMap(entry=>{
    const id=field(entry,'id','docId'), stamp=when(entry.updateTime??entry.modifiedTime),title=field(entry,'title','fileName','name');
    const url=urlFor(field(entry,'webUrl','url'),yzjDomains);
    return id&&title&&Number.isFinite(stamp)&&stamp>=from?[item(id,title,'知识库文档已更新',stamp,{originalId:id,url})]:[];
   }),partial:true};
  }
  if(source.kind==='yzj-message') {
   const identity=await this.yzjIdentity(signal);
   if(identity.account!==source.account||identity.revision!==source.revision)throw new KTeamError('daily_source_changed',409);
   if(isYzjRecentGroups(source)||isDailyDirectChats(source))return this.recentChats(source,identity.user,from,now,signal,recent);
   const value=await this.messagePage(source.id,signal);
   const core=await sharedRuntime();
   const conversation=object(object(value).group??value);
   if(field(conversation,'groupId')&&field(conversation,'groupId')!==source.id)throw new KTeamError('daily_source_changed',409);
   const messages=messageRows(value);
   const directConversation=Number(conversation.groupType)===1||source.id.startsWith(identity.user+'-')||source.id.endsWith('-'+identity.user)||
    messages.every(row=>row.groupType===1||row.groupType==='private'||row.chatType==='private');
   const name=field(conversation,'groupName','name')||source.label;
   const directPage=directConversation&&Number(conversation.groupType)!==2?directRows(messages,identity.user,from,now):undefined;
   const answered=directPage&&directReplies(directPage.messages,text=>core.redactSecrets(text).text,directPage.sequenceIntact).answered;
   let contact:ReturnType<typeof directContact>|null;
   return {items:messages.flatMap(entry=>{
    const id=field(entry,'msgId','messageId','id'),sender=messageAuthor(entry);
    const stamp=messageTime(entry);
    const direct=directConversation||entry.groupType===1||entry.groupType==='private'||entry.chatType==='private';
    const verifiedDirect=Number(conversation.groupType)!==2&&(Number(conversation.groupType)===1||entry.groupType===1||
     entry.groupType==='private'||entry.chatType==='private'||source.id===identity.user+'-'+sender||source.id===sender+'-'+identity.user);
    const addressed=mentionsUser(entry,identity.user);
    if(!id||!sender||sender===identity.user||!Number.isFinite(stamp)||stamp<from||!direct&&!addressed)return [];
    const attention=messageAttention({content:entry.content??entry.text,group:source.label,stamp,addressed,direct},text=>core.redactSecrets(text).text);
    if(verifiedDirect&&answered?.has(id)&&(attention?.kind==='reply'||attention?.kind==='invitation'))return [];
    if(verifiedDirect&&contact===undefined)contact=directContact(messages,identity.user,name)??null;
    const title=addressed?'有人在云之家 @了你':'收到云之家私聊消息';
    return [item(id,title,field(entry,'content','text')||'请在原会话核对内容',stamp,{...originalFor(source.id,id,entry.content??entry.text),originalId:id,url:urlFor(field(entry,'webUrl','url'),yzjDomains),
     replyTarget:{kind:direct?'direct':'group',id:source.id,name,...(verifiedDirect&&contact?.peerId===sender?contact:{})},
     messageAttention:attention})];
   }),partial:true};
  }
  const today=calendarDate??calendarWindow(new Date(now),timeZone).today;
  const value=await this.enterprise.dailyYzj(['calendar','event','list','--start',today,'--end',today],signal);
  const entries=rows(value,'list','events','items');
  const previous=(priorCalendar??[]).flatMap(item=>item.calendarBusy&&item.originalId&&item.deadline&&item.calendarEnd&&
   item.source.provider===source.provider&&item.source.revision===source.revision&&dailySourceKey(item.source)===dailySourceKey(source)
   ?[{id:item.originalId,start:item.deadline,end:item.calendarEnd}]:[]);
  const due=[...previous,...priorCancelled??[]].filter(ref=>ref.start>now&&ref.start<=now+15*60000&&
   calendarWindow(new Date(ref.start),timeZone).today===today);
  const {meetings,cancelled}=await yzjCalendarEntries(entries,now,signal,async(id,budget)=>
   object(await this.enterprise.dailyYzj(['calendar','event','get','--id',id],budget)),due);
  // A complete response from this CLI command only covers its visible event feed.
  const participants=new Map<string,Promise<string>>();
  let activeIdentity:ReturnType<AssistantDailySources['yzjIdentity']>|undefined;
  const formatter=new Intl.DateTimeFormat('zh-CN',{timeZone,month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
  const items:DailyItem[]=[];
  for(const meeting of meetings){
   const uncertain=meeting.state==='uncertain';
   const conflicts=meeting.busy&&!uncertain?meetings.filter(other=>calendarOverlap(meeting,other)):[];
   const range=formatter.formatRange(meeting.start,meeting.end);
   let replyTarget:DailyItem['replyTarget'];
   if(conflicts.length&&meeting.start>now){
    const organizer=await this.meetingOrganizer(meeting.organizers,participants,signal);
    if(organizer){
     activeIdentity??=this.yzjIdentity(signal);
     const identity=await activeIdentity.catch(()=>undefined);
     if(identity?.account===source.account&&identity.revision===source.revision&&identity.user!==organizer.id)replyTarget=organizer;
    }
   }
   const detail=uncertain?range+' · 会议状态待核实':conflicts.length?range+' · 冲突 '+conflicts.map(other=>other.title).join('、'):range;
   items.push(item(JSON.stringify([meeting.id,meeting.start]),meeting.title,detail,now,{
    ...(uncertain?{calendarUncertain:true}:{}),
    urgent:conflicts.length>0&&meeting.start<=now+2*3600000,
    ...(replyTarget?{replyTarget}:{}),deadline:meeting.start,calendarEnd:meeting.end,calendarBusy:meeting.busy, originalId:meeting.id, url:urlFor(field(meeting.entry,'webUrl','url'),yzjDomains),
   }));
  }
  return {items,partial:true,...(cancelled.length?{cancelled}:{})};
 }
 private async meetingOrganizer(hosts:unknown,contacts:Map<string,Promise<string>>,signal:AbortSignal):Promise<DailyItem['replyTarget']>{
  if(!Array.isArray(hosts)||hosts.length!==1)return;
  const host=object(hosts[0]),id=typeof hosts[0]==='string'?hosts[0]:field(host,'openid','openId');
  if(!replyIdValid(id))return;
  let name=field(host,'name','userName');
  if(!name){
   let lookup=contacts.get(id);
   if(!lookup){
    lookup=this.enterprise.dailyYzj(['contact','user','get','--open-id',id],signal).then(value=>{
     const matches=rows(value,'list').filter(contact=>field(contact,'openId','openid','oId')===id);
     return matches.length===1?field(matches[0]!,'name','userName'):'';
    }).catch(()=>'');
    contacts.set(id,lookup);
   }
   name=await lookup;
  }
  if(name)return {kind:'organizer',id,name};
 }
 private messagePage(groupId:string,signal:AbortSignal,bounded=false){
  return this.enterprise.dailyYzj(['im','message','list','--group-id',groupId,'--type','newest','--limit','20',...(bounded?['--jq',recentMessageFields]:[])],signal);
 }
 private async recentChats(source:DailySource,user:string,from:number,now:number,signal:AbortSignal,previous?:RecentSnapshot):Promise<DailySourceScan>{
  const core=await sharedRuntime();
  const direct=isDailyDirectChats(source);
  const triageVersion=direct?directTriageVersion:8;
  const groups=new Map<string,{lastId:string;lastAt:number;name:string}>();
  for(let page=1;page<=5&&groups.size<recentGroupsLimit;page++){
   signal.throwIfAborted();
   const response=object(await this.enterprise.dailyYzj(['im','group','recent','--limit','20','--page',String(page),'--jq',recentGroupFields],signal));
   for(const group of rows(response,'list')){
    const id=field(group,'groupId');
    if(group.groupType!==(direct?1:2)||!id||id===user+'-'+user||groups.has(id))continue;
    const last=object(group.lastMsg);
    groups.set(id,{name:field(group,'groupName','name'),lastId:field(group,'lastMsgId')||field(last,'msgId'),lastAt:yzjMessageTime(group.lastMsgSendTime??last.sendTime)});
    if(groups.size===recentGroupsLimit)break;
   }
   if(response.more!==true)break;
  }
  const cut=Math.max(from,now-86400000);
  const cursors:RecentGroupCursors={};
  const addresses:NonNullable<DailySourceScan['addresses']>=[];
  const items:DailyItem[]=[],context:DailyItem[]=[];
  const reusable=(item:DailyItem)=>{
   const stamp=item.messageAttention?.at??item.observedAt;
   return stamp>=cut&&stamp<=now&&item.source.provider===source.provider&&item.source.revision===source.revision&&dailySourceKey(item.source)===dailySourceKey(source);
  };
  const known=new Map(previous?.items.filter(reusable).map(item=>[item.id,item]));
  const priorContext=new Map(previous?.context?.filter(reusable).map(item=>[item.id,item]));
  const targets=[...groups];
  let checkedCount=0;
  for(let index=0;index<targets.length;index+=4){
   signal.throwIfAborted();
   const checked=await Promise.allSettled(targets.slice(index,index+4).map(async([groupId,{lastId,lastAt,name}])=>{
    const key=digest([source.account,groupId]);
    const cursor=previous?.cursors[key];
    if(Number.isFinite(lastAt)&&lastAt<cut)return {key,lastId,items:[]};
    if(lastId&&cursor?.lastId===lastId&&cursor.triageVersion===triageVersion){
     const ids=cursor.itemIds??(cursor.itemId?[cursor.itemId]:[]);
     const context=(cursor.contextIds??[]).slice(0,3).flatMap(id=>{
      const item=priorContext.get(id);
      return item?.originalId&&!item.replyTarget&&!item.urgent&&id===digest([key,'context',item.originalId])?[item]:[];
     });
     return {key,lastId,items:ids.flatMap(id=>known.get(id)??[]),context};
    }
    const response=await this.messagePage(groupId,signal,true);
    const group=object(object(response).group??response);
    if(field(group,'groupId')&&field(group,'groupId')!==groupId||group.groupType!=null&&Number(group.groupType)!==(direct?1:2))
     throw new KTeamError('daily_source_changed',409);
    const page=messageRows(response);
    // Keep evidence separate from the inbox, including a change that was already acknowledged.
    const contextFor=(visible:Set<string>)=>{
     const redact=(text:string)=>core.redactSecrets(text).text;
     const label=direct?'单聊':transcriptExcerpt(name,redact,70)??'群聊';
     const hints:DailyItem[]=[];
     for(const message of page){
      const id=field(message,'msgId','messageId','id'),author=messageAuthor(message),at=messageTime(message);
      if(!id||!author||author===user||visible.has(id)||!(at>=cut&&at<=now))continue;
      const content=message.content??message.text,addressed=mentionsUser(message,user);
      if(!addressed&&(mentionsSomeone(message)||/@(?!all\b|所有人|全体成员)[\p{L}\p{N}]/iu.test(messageText(content))))continue;
      const schedule=messageAttention({content,group:label,stamp:at,addressed,direct},redact)?.kind==='schedule';
      const hint=evidenceExcerpt(content,redact,schedule);
      if(!hint)continue;
      hints.push({id:digest([key,'context',id]),source,title:hint.schedule?label:hint.text,detail:'',observedAt:at,
       originalId:id,urgent:false,...(hint.schedule?{messageAttention:{group:label,kind:'schedule' as const,text:hint.text,at}}:{})});
     }
     hints.sort((a,b)=>b.observedAt-a.observedAt);
     return [...hints.filter(item=>item.messageAttention).slice(0,2),...hints.filter(item=>!item.messageAttention).slice(0,1)];
    };
    if(direct){
     const {messages,sequenceIntact}=directRows(page,user,cut,now);
     const items=directMessageItems(messages,name||'云之家单聊',source,id=>digest([key,id]),text=>core.redactSecrets(text).text,sequenceIntact);
     const contact=directContact(page,user,name);
     const address=contact?.suggestedAddress&&name?{peerId:contact.peerId,nickname:contact.suggestedAddress}:undefined;
     const byItem=new Map(messages.map(m=>[digest([key,m.id]),m]));
     const context=contextFor(new Set(items.flatMap(item=>item.originalId??[])));
     return {key,lastId,address,context,items:items.map(item=>{
      const m=byItem.get(item.id);
      return {...item,...(m?originalFor(groupId,m.id,m.content):{}),
       ...(name&&item.originalId?{replyTarget:{kind:'direct' as const,id:groupId,name,...contact}}:{})};
     })};
    }
    const replied=new Set(page.filter(message=>messageAuthor(message)===user&&messageTime(message)<=now)
     .map(message=>field(message,'replyMsgId')).filter(Boolean));
    const messages=page.filter(message=>{
     const author=messageAuthor(message),stamp=messageTime(message);
     return Boolean(author&&author!==user&&stamp>=cut&&stamp<=now);
    });
    const latest=messages.sort((a,b)=>messageTime(b)-messageTime(a))[0];
    const latestId=latest&&field(latest,'msgId','messageId','id');
    const candidates=messages.flatMap(message=>{
     const attention=messageAttention({
      content:message.content??message.text,group:name||'云之家群聊',
      stamp:messageTime(message),addressed:mentionsUser(message,user),mentionPresent:mentionsSomeone(message),
     },text=>core.redactSecrets(text).text);
     const id=field(message,'msgId','messageId','id');
     return attention&&id?[{attention,id,...originalFor(groupId,id,message.content??message.text)}]:[];
    });
    const actionable=candidates.find(candidate=>!replied.has(candidate.id));
    const context=contextFor(new Set(actionable?[actionable.id]:[]));
    const item:DailyItem|undefined=latestId?{
     id:digest([key,latestId]),source,title:actionable?.attention.group??'一个近期群有消息待查看',
     detail:actionable?.attention.text??'本次可见 '+messages.length+' 条其他成员的消息。',
     ...(actionable?.originalMessage?{originalMessage:actionable.originalMessage}:{}),
     ...(actionable&&name?{originalId:actionable.id,replyTarget:{kind:'group' as const,id:groupId,name}}:{}),
     observedAt:messageTime(latest),messageAttention:actionable?.attention,
     urgent:messages.some(message=>mentionsUser(message,user)),
    }:undefined;
    return {key,lastId,items:item?[item]:[],context};
   }));
   signal.throwIfAborted();
   for(const result of checked)if(result.status==='fulfilled'){
    checkedCount++;
    if(result.value.address)addresses.push(result.value.address);
    const {key,lastId,items:found,context:extra=[]}=result.value;
    if(lastId)cursors[key]={lastId,triageVersion,...(direct?{itemIds:found.map(item=>item.id)}:{itemId:found[0]?.id}),
     ...(extra.length?{contextIds:extra.map(item=>item.id)}:{})};
    items.push(...found);
    context.push(...extra);
   }
  }
  if(targets.length&&!checkedCount)throw new KTeamError('daily_source_unavailable',503);
  return {items,partial:true,recentCursors:cursors,...(context.length?{context}:{}),...(addresses.length?{addresses}:{})};
 }
 async legacyDirectPeer(address:DailyReplyAddress,signal:AbortSignal){
  const result=await this.enterprise.dailyYzj(['contact','user','search','--keyword',address.name],signal);
  const matches=new Set(rows(result,'list').map(row=>field(row,'openId','openid','oId')).filter(id=>replyIdValid(id)&&peerKey(address.account,id)===address.key));
  if(matches.size!==1)throw new KTeamError('daily_recipient_unavailable',409);
  return [...matches][0]!;
 }
 async verifyReply(item:DailyItem,now:number,timeZone:string,signal:AbortSignal){
  const stale=()=>new KTeamError('daily_reply_changed',409);
  const identity=await this.yzjIdentity(signal),target=item.replyTarget;
  if(!target||item.source.account!==identity.account||item.source.revision!==identity.revision)throw stale();
  if(target.kind==='direct')return;
  if(!item.originalId)throw stale();
  if(target.kind==='organizer'){
   if(target.id===identity.user||!item.deadline||now>=item.deadline)throw stale();
   const day=calendarWindow(new Date(item.deadline),timeZone).today;
   const scan=await this.scan(item.source,now,now,timeZone,signal,undefined,day);
   const legacy=digest([item.source.kind,item.source.account,item.source.id,item.originalId]);
   const current=scan.items.find(row=>(row.id===item.id||item.id===legacy)&&
    row.originalId===item.originalId&&row.deadline===item.deadline&&!row.calendarUncertain);
   if(current?.replyTarget?.id!==target.id||current.replyTarget.name!==target.name||
    current.title!==item.title||current.deadline!==item.deadline||current.calendarEnd!==item.calendarEnd||current.detail!==item.detail)throw stale();
   return;
  }
  const attention=item.messageAttention;
  if(!attention||now-attention.at>86400000)throw stale();
  if(attention.kind==='invitation'){
   const day=messageCalendarDate(attention.text,attention.at,timeZone,'invitation');
   const clock=new Intl.DateTimeFormat('sv-SE',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(now);
   const end=invitationTimeRange(attention.text)?.end??'23:59';
   if(day&&day+' '+end<clock)throw stale();
  }
  const page=await this.messagePage(target.id,signal,true);
  const group=object(object(page).group),name=field(group,'groupName','name');
  if((name&&name!==target.name)||(field(group,'groupId')&&field(group,'groupId')!==target.id))throw stale();
  const messages=messageRows(page);
  const original=messages.find(row=>field(row,'msgId','messageId','id')===item.originalId);
  if(!original)throw stale();
  const author=messageAuthor(original);
  if(group.groupType!=null&&Number(group.groupType)!==2)throw stale();
  if(!author||author===identity.user||messageTime(original)!==attention.at||
   messages.some(row=>messageAuthor(row)===identity.user&&field(row,'replyMsgId')===item.originalId))throw stale();
  const core=await sharedRuntime();
  const current=messageAttention({content:original.content??original.text,group:target.name,stamp:attention.at,
   addressed:mentionsUser(original,identity.user),mentionPresent:mentionsSomeone(original)},text=>core.redactSecrets(text).text);
  if(!current||current.text!==attention.text||current.kind!==attention.kind)throw stale();
 }
 async sendReply(target:{openId:string}|{groupId:string;replyTo?:string},text:string,signal:AbortSignal){
  await this.enterprise.sendYzjReply(target,text,signal);
 }
 async fullMessage(origin:MessageOrigin,signal:AbortSignal){
  const unavailable=()=>new KTeamError('daily_original_unavailable',404);
  if(!replyIdValid(origin.groupId)||!replyIdValid(origin.messageId))throw unavailable();
  // Keep unrelated bodies out of the process output, including while looking for an older message.
  const filter='{success:.success,data:{groupId:(.data | if type=="object" then (.group.groupId//null) else null end),list:[(.data | if type=="array" then . else (.list//.messages//.items) end)[]|(.message//.)|{id:(.msgId//.messageId//.id),sendTime:(.sendTime//.createTime//.timestamp),content:(if (.msgId//.messageId//.id)=='+JSON.stringify(origin.messageId)+' then (.content//.text) else null end)}]}}';
  const page=async(mode:'newest'|'old'|'new',limit:number,anchor?:string)=>{
   const data=object(await this.enterprise.dailyYzj(['im','message','list','--group-id',origin.groupId,'--type',mode,'--limit',String(limit),
    ...(anchor?['--msg-id',anchor]:[]),'--jq',filter],signal,1024*1024));
   if(data.groupId&&data.groupId!==origin.groupId)throw unavailable();
   return messageRows(data);
  };
  const match=(messages:Record<string,unknown>[])=>messages.find(m=>field(m,'msgId','messageId','id')===origin.messageId);
  const latest=await page('newest',20);
  let original=match(latest);
  // The CLI excludes its anchor. Step one message to the side, then read back across it.
  for(const direction of ['old','new'] as const){
   if(original)break;
   const adjacent=await page(direction,1,origin.messageId);
   original=match(adjacent);
   const anchor=adjacent[0]&&field(adjacent[0],'msgId','messageId','id');
   if(!original&&anchor&&replyIdValid(anchor))original=match(await page(direction==='old'?'new':'old',2,anchor));
  }
  if(!original||messageTime(original)!==origin.at||!messageText(original.content??original.text).startsWith(origin.excerpt))throw unavailable();
  let body:unknown=original.content??original.text;
  for(let i=0;i<4;i++){
   if(typeof body==='string'&&body.trimStart().startsWith('{')){
    try{const decoded=JSON.parse(body);if(decoded?.text===undefined&&decoded?.content===undefined)break;body=decoded;}catch{break;}
   }
   if(typeof body==='string')break;
   body=object(body).text??object(body).content;
  }
  if(typeof body!=='string'||!body.trim())throw unavailable();
  const core=await sharedRuntime();
  const {text,redacted}=core.redactSecrets(body.replace(/\r\n?/g,'\n'));
  return {text,redacted};
 }
 async original(item:DailyItem) {
  if(item.source.kind==='mail'&&item.originalId)return {mail:await this.mail.dailyRead(item.source.id,item.originalId)};
  return {url:item.url};
 }
}
