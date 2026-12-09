import {dailyFollowUpStatus,type DailyItem,type DailyMessageAttention,type DailySource} from '../protocol/assistant-daily-types.js';

const decision=/请.{0,18}(决定|确认|审核|审批|拍板|签字|核对|处理|回复|反馈)|需要.{0,12}(决定|确认|审批|签字|拍板|处理)|待(审批|确认|决策|签字)|等你(确认|决定|回复)/i;
const deadline=/截止|到期|最迟|(?:下班|下周[一二三四五六日]|今天|明天|本周五|\d{1,2}点)前.{0,16}(提交|报送|完成|回复|确认)|due by|deadline/i;
const schedule=/(?=.*(?:会议|周会|例会|日程|行程|预约|meeting))(?=.*(?:取消|改期|延后|推迟|改到|改为|调整至|提前到|rescheduled|cancelled))/i;
const invitation=/(?=.*(?:会议|周会|例会|评审会|meeting))(?=.*(?:邀请|预通知|参加|参会|出席))(?=.*[0-9]{1,2}[:：][0-9]{2})/i;
const resolved=/(?:已(?:经)?(?:回复|处理|解决|完成|提交|确认)|无需(?:回复|处理|确认)|不用(?:回复|处理|确认))/;
const broadcast=/@(?:all\b|所有人|全体成员)/i;
const privateCredential=/(api.?key|access.?token|app.?secret|私钥|口令|验证码|密码|密钥|证件号码|身份证号|银行卡号)/i;
const followUp=/催一下|再跟进一下|进展(?:怎么样|如何|到哪)|(?:现在|目前)?到哪一步|什么时候.{0,12}(?:完成|交付|给我|发我|回复|反馈|提交)|(?:请|麻烦|能否|可否).{0,20}(?:发我|发一下|发给我|给我|跟进|补充|更新|安排|同步|提交|提供|交付|推进|帮我看)|(?:any update|following up|when can you)/i;
const progress=/目前|正在|准备|预计|排期|计划|待(?:验证|联调|确认)|(?:已(?:经)?|还没|尚未|未能).{0,8}(?:开始|确认|完成|交付|上线|提交|发|对接|处理)/;
const genericTopic=/请问|可以|能否|麻烦|一下|帮忙|我的|你的|那边|这个|事情|进展|跟进|更新|同步|确认|完成|提交|反馈|回复|推进|目前|现在|时候|怎么样|需要|问题|安排|处理|计划|通过|今天|明天|什么时候/g;

export function messageText(input:unknown):string {
 if(typeof input==='string'){
  if(input.trim().startsWith('{')){
   try{const decoded=JSON.parse(input);return messageText(decoded.text??decoded.content??'');}catch{return '';}
  }
  return input.replace(/<[^>]{1,200}>/g,' ').replace(/https?:\/\/[^\s，。；！）]+/gi,'[链接]').
   replace(/[\p{Cc}\p{Cf}\s]+/gu,' ').trim().slice(0,300);
 }
 if(input&&typeof input==='object'){
  const record=input as Record<string,unknown>;
  return messageText(record.content??record.text);
 }
 return '';
}
/** Bounded text suitable for the assistant's transcript, with sensitive fields suppressed. */
export function transcriptExcerpt(input:unknown,redact:(text:string)=>string,limit:number):string|undefined {
 const body=messageText(input);
 if(!body||privateCredential.test(body)||redact(body)!==body)return;
 return body.slice(0,limit);
}

export function messageAttention(input:{content:unknown;group:string;stamp:number;addressed?:boolean;direct?:boolean;mentionPresent?:boolean},
 redact:(text:string)=>string):DailyMessageAttention|undefined {
 const body=messageText(input.content);
 if(body.length<5)return;
 const text=transcriptExcerpt(body,redact,180);
 if(!text)return;
 const general=broadcast.test(body);
 const targetsSomeone=input.mentionPresent||/@[\p{L}\p{N}]/u.test(body);
 if(!input.addressed&&!input.direct&&targetsSomeone&&!general)return;
 const relevant=input.addressed||input.direct||general;
 const resolvedAt=resolved.exec(body);
 const pending=!resolvedAt||decision.test(body.slice(resolvedAt.index+resolvedAt[0].length));
 const kind=schedule.test(body)?'schedule':pending&&relevant&&invitation.test(body)?'invitation':pending&&relevant&&deadline.test(body.replace(/截止(?:目前|现在|当前)/g,''))?'deadline':
   pending&&relevant&&decision.test(body)?'decision':pending&&(input.addressed||input.direct)&&/[?？]|请|麻烦|能否|可否|帮忙/.test(body)?'reply':undefined;
 if(!kind)return;
 return {kind,group:redact(messageText(input.group)).slice(0,70)||'原会话',text,at:input.stamp};
}

type DirectMessage={id:string;stamp:number;own:boolean;content:unknown;replyTo?:string};
type DirectAttention={id:string;attention:DailyMessageAttention};

function nearbyProgress(newestFirst:DirectMessage[],request:DirectMessage,text:string,redact:(text:string)=>string) {
 const subject=text.replace(genericTopic,' ');
 const terms=Array.from(subject.matchAll(/(?=([\p{Script=Han}]{2}))/gu),match=>match[1]!);
 terms.push(...(subject.toLowerCase().match(/[a-z][a-z0-9-]{2,}/g)??[]));
 const until=request.stamp+45*60000;
 let response:DailyMessageAttention['response'];
 for(const message of [...newestFirst].reverse()){
  if(message.stamp<=request.stamp)continue;
  if(message.stamp>until||message.own)break;
  if(message.replyTo)continue;
  const excerpt=transcriptExcerpt(message.content,redact,120);
  if(excerpt&&progress.test(excerpt)&&terms.some(term=>excerpt.toLowerCase().includes(term))){
   response={at:message.stamp,text:excerpt,inferred:true};
  }
 }
 return response;
}

/** Keep explicitly linked responses and tentative progress from the same conversation distinct. */
function directMessageAttention(messages:DirectMessage[],group:string,redact:(text:string)=>string) {
 const sorted=[...messages].sort((a,b)=>b.stamp-a.stamp);
 const replies=new Map<string,DirectMessage>();
 const byId=new Map(sorted.map(message=>[message.id,message]));
 for(const message of sorted){
  if(!message.replyTo||replies.has(message.replyTo))continue;
  const request=byId.get(message.replyTo);
  if(request&&request.own!==message.own&&message.stamp>request.stamp)replies.set(request.id,message);
 }
 const items:DirectAttention[]=[];
 for(const message of sorted){
  if(message.own||replies.has(message.id))continue;
  const attention=messageAttention({content:message.content,group,stamp:message.stamp,direct:true},redact);
  if(!attention)continue;
  items.push({id:message.id,attention});
  break;
 }
 const who=transcriptExcerpt(group,redact,70)??'原会话';
 for(const message of sorted){
  if(!message.own)continue;
  const body=messageText(message.content);
  if(!followUp.test(body)&&!decision.test(body)&&!deadline.test(body))continue;
  const text=transcriptExcerpt(body,redact,180);
  if(!text||resolved.test(body)&&!decision.test(body)&&!followUp.test(body))continue;
  const reply=replies.get(message.id);
  const attention:DailyMessageAttention={kind:'follow-up',group:who,text,at:message.stamp};
  attention.response=reply?{at:reply.stamp,text:transcriptExcerpt(reply.content,redact,120)}
   :nearbyProgress(sorted,message,text,redact);
  items.push({id:message.id,attention});
  break;
 }
 return items;
}

export function directMessageItems(messages:DirectMessage[],group:string,source:DailySource,idFor:(id:string)=>string,redact:(text:string)=>string):DailyItem[] {
 return directMessageAttention(messages,group,redact).map(({id,attention})=>{
  if(attention.kind==='follow-up'){
   const {response}=attention;
   const detail=[attention.text,dailyFollowUpStatus(attention),response?.text].filter(Boolean).join(' · ');
   return {id:idFor(id),source,title:'我催办 · '+attention.group,detail,observedAt:response?.at??attention.at,messageAttention:attention,urgent:false};
  }
  return {id:idFor(id),source,title:'对方找我 · '+attention.group,detail:attention.text,observedAt:attention.at,messageAttention:attention,urgent:true,
   ...(source.kind==='yzj-message'?{originalId:id}:{})};
 });
}
