import {dailyFollowUpStatus,type DailyItem,type DailyMessageAttention,type DailySource} from '../protocol/assistant-daily-types.js';

const decision=/请.{0,18}(决定|确认|审核|审批|拍板|签字|核对|处理|回复|反馈)|需要.{0,12}(决定|确认|审批|签字|拍板|处理)|待(审批|确认|决策|签字)|等你(确认|决定|回复)/i;
const deadline=/截止|到期|最迟|(?:下班|下周[一二三四五六日]|今天|明天|本周五|\d{1,2}点)前.{0,16}(提交|报送|完成|回复|确认)|due by|deadline/i;
const schedule=/(?=.*(?:会议|周会|例会|日程|行程|预约|meeting))(?=.*(?:取消|改期|延后|推迟|改到|改为|调整至|提前到|rescheduled|cancelled))/i;
const invitation=/(?=.*(?:会议|周会|例会|评审会|meeting))(?=.*(?:邀请|预通知|参加|参会|出席))(?=.*[0-9]{1,2}[:：][0-9]{2})/i;
const suggestMeeting=/(?:是不是可以|是否(?:可以|方便)|可不可以|能不能|要不(?:要|然)?|方不方便|方便的话|能否|可否|不如)/u;
const meetingAction=/(?:开(?:个|次|场|一次|一场)?(?:短会|会(?!议室|员))|碰个头|(?:远程|视频|线上|电话)会议(?!室)|(?:线上|视频|电话)(?:聊聊|聊一下|沟通))/u;

export function isMeetingProposal(text:string){
 return text.split(/[。！？!?；;]/u).some(clause=>{
  const request=suggestMeeting.exec(clause);
  if(request&&meetingAction.test(clause.slice(request.index+request[0].length)))return true;
  const action=meetingAction.exec(clause);
  return !!action&&/^[^，,]{0,8}(?:方便吗|可以吗|行吗|好吗)/u.test(clause.slice(action.index+action[0].length));
 });
}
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
 const attention=kind??(pending&&input.direct&&isMeetingProposal(body)?'reply':undefined);
 if(!attention)return;
 return {kind:attention,group:redact(messageText(input.group)).slice(0,70)||'原会话',text,at:input.stamp};
}

export type DirectMessage={id:string;stamp:number;own:boolean;author:string;content:unknown;replyTo?:string};
type DirectAttention={id:string;attention:DailyMessageAttention};
export const directTriageVersion=12;

const acknowledgement=/^(?:嗯+|好[的啊呀]?|行|可以|明白了?|知道了?|了解了?|收到[了啦]?|没问题|谢谢[你您]?|ok(?:ay)?|thanks?|got it)(?:[,， ]?(?:收到|谢谢[你您]?|知道了))?[。！!.\s]*$/iu;
const deferred=/[?？]|再|回头|等下|稍后|晚点|稍等|等我|一会|还在|正在|可能|不确定|没定|待定|看情况|到时|还没|尚未|如果|的话|有空就|之后|稍晚|另外|对了|顺便|先等等|看看|问问|[吗呢吧][。！!]*$/u;
const polarity=/^我?(?:可以的?|行|不行|能|不能|有空|没空|有时间|没时间|方便|不方便|没问题|参加|不参加|去不了|来不了|不用了|不需要|是的|不是|yes|no)[。！!.]*$/iu;
const timeQuestion=/有(?:没有)?(?:空|时间)|时间.{0,6}方便|几点|什么时候|哪[天日]|时间.*[吗？?]|能(?:否|不能).{0,8}(?:来|去|参加|出席)/u;
const timeAnswer=/^我?(?:[今明后]天?|周[一二三四五六日天])?(?:一早|早上|上午|中午|下午|晚上|[零一二三四五六七八九十两\d]{1,3}点|\d{1,2}[:：]\d{2})(?:[。！!.]?$|我?(?:要|得|已经|就)?(?:去|到|在|有|出|飞|赶|没空|不在|不行|可以|方便))/u;
const dayPart=(text:string)=>text.replace(/一早|早上|早晨/g,'上午').match(/上午|中午|下午|晚上/u)?.[0];
const dayRef=(text:string)=>text.match(/[今明后]天|周[一二三四五六日天]/u)?.[0];

// Only a communication turn can be answered this way. Do not persist the owner's text,
// use it across conversations, or turn an acknowledgement into a business receipt.
function answersQuestion(question:string,answer:string){
 if(deferred.test(answer)||followUp.test(answer)||decision.test(answer)||deadline.test(answer))return false;
 if(followUp.test(question)||/审批|批准|签字|签署|付款|报销/.test(question))return false;
 if(polarity.test(answer))return /吗|能否|可否|是否|行不行|方不方便|可不可以/.test(question);
 if(timeQuestion.test(question)&&timeAnswer.test(answer)){
  const when=dayPart(question),day=dayRef(question);
  return (!when||when===dayPart(answer))&&(!day||!dayRef(answer)||day===dayRef(answer));
 }
 // Match the requested action as well as the subject. A receipt is not a dispatch.
 const core=question.replace(/^(?:请问|麻烦问一下)/,'').replace(/(?:了[吗么]?|没有|吗|了没有)?[？?。]+$/,'').trim();
 const statement=answer.replace(/已经?|刚刚|刚才/g,'');
 return core.length>=4&&/(?:已经?|刚刚|刚才)/.test(answer)&&statement.includes(core);
}

function acknowledgedAnswer(request:DirectMessage,answer:DirectMessage,ack:DirectMessage,redact:(text:string)=>string){
 if(request.own||!answer.own||ack.own||answer.replyTo||ack.replyTo&&ack.replyTo!==answer.id)return false;
 if(!(request.stamp<answer.stamp&&answer.stamp<ack.stamp)||answer.stamp-request.stamp>3600000||ack.stamp-answer.stamp>2*3600000)return false;
 const receipt=transcriptExcerpt(ack.content,redact,300),body=transcriptExcerpt(answer.content,redact,300);
 if(!receipt||!acknowledgement.test(receipt)||!body||body.length>160)return false;
 const attention=messageAttention({content:request.content,group:'',stamp:request.stamp,direct:true},redact);
 return attention?.kind==='reply'&&answersQuestion(attention.text,body);
}

export function directReplies(messages:DirectMessage[],redact:(text:string)=>string,sequenceIntact:boolean){
 const sorted=[...messages].sort((a,b)=>b.stamp-a.stamp);
 const replies=new Map<string,DirectMessage>();
 const byId=new Map(sorted.map(message=>[message.id,message]));
 for(const message of sorted){
  if(!message.replyTo||replies.has(message.replyTo))continue;
  const request=byId.get(message.replyTo);
  if(request&&request.own!==message.own&&message.stamp>request.stamp)replies.set(request.id,message);
 }
 const answered=new Set(replies.keys());
 const authors=new Set(sorted.map(row=>row.author));
 const owner=sorted.find(row=>row.own)?.author;
 if(!sequenceIntact||!owner||authors.size!==2||byId.size!==sorted.length||
  sorted.some(row=>!row.author||!row.id||row.own!==(row.author===owner)))return {sorted,replies,answered};
 for(let i=2;i<sorted.length;i++){
  const request=sorted[i]!,answer=sorted[i-1]!,ack=sorted[i-2]!;
  if(answered.has(request.id)||sorted[i+1]?.stamp===request.stamp||sorted[i-3]?.stamp===ack.stamp)continue;
  if(acknowledgedAnswer(request,answer,ack,redact))answered.add(request.id);
 }
 return {sorted,replies,answered};
}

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
function directMessageAttention(messages:DirectMessage[],group:string,redact:(text:string)=>string,sequenceIntact:boolean) {
 const {sorted,replies,answered}=directReplies(messages,redact,sequenceIntact);
 const items:DirectAttention[]=[];
 for(const message of sorted){
  if(message.own||answered.has(message.id))continue;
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

export function directMessageItems(messages:DirectMessage[],group:string,source:DailySource,idFor:(id:string)=>string,redact:(text:string)=>string,sequenceIntact:boolean):DailyItem[] {
 return directMessageAttention(messages,group,redact,sequenceIntact).map(({id,attention})=>{
  if(attention.kind==='follow-up'){
   const {response}=attention;
   const detail=[attention.text,dailyFollowUpStatus(attention),response?.text].filter(Boolean).join(' · ');
   return {id:idFor(id),source,title:'我催办 · '+attention.group,detail,observedAt:response?.at??attention.at,messageAttention:attention,urgent:false};
  }
  return {id:idFor(id),source,title:'对方找我 · '+attention.group,detail:attention.text,observedAt:attention.at,messageAttention:attention,urgent:true,
   ...(source.kind==='yzj-message'?{originalId:id}:{})};
 });
}
