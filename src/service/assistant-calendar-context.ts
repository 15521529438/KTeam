import {calendarWindow} from '../runtime/calendar.js';
import type {DailyItem,DailyMessageAttention} from '../protocol/assistant-daily-types.js';

const dayMs=86400000;
const weekday=(name:string)=>'日一二三四五六'.indexOf(name==='天'?'日':name);

// Keep references to the old occurrence separate from the advertised replacement.
export function calendarChangeParts(text:string){
 const change=/(?:改期|改到|改至|改为|改成|调整[到为至]|推迟|延后|延期|提前到|挪到|移至|顺延|rescheduled)(?:到|至|为)?/i.exec(text);
 return change?{original:text.slice(0,change.index),replacement:text.slice(change.index+change[0].length)}:{original:text};
}

export function messageCalendarDate(text:string,stamp:number,timeZone:string,kind:'schedule'|'invitation'='schedule'):string|undefined {
 if(!Number.isFinite(stamp))return;
 if(kind==='schedule'){
  const {original,replacement}=calendarChangeParts(text);
  if(replacement!==undefined)text=/(?:\d\s*[月日号]|今天|明天|后天|[今明][早晚]|周|星期|礼拜)/.test(replacement)?replacement:original;
 }
 const {today,weekStart}=calendarWindow(new Date(stamp),timeZone);
 const todayAt=Date.parse(today),currentYear=Number(today.slice(0,4));
 const weekDays=[...text.matchAll(/(上|本|这|下)?(?:周|星期|礼拜)([日天一二三四五六])/g)];
 const weekDate=(match:RegExpMatchArray)=>Date.parse(weekStart)+((weekday(match[2]!)+6)%7+(match[1]==='下'?7:match[1]==='上'?-7:0))*dayMs;
 const offsets=new Set([...text.matchAll(/今天|今早|今晚|明天|明早|明晚|后天/g)].map(([word])=>word==='后天'?2:word.startsWith('明')?1:0));
 const days=[...text.matchAll(/(?<!\d)(\d{1,2})\s*(?:日|号)/g)];
 if(offsets.size>1||/(?:上上|下下)(?:周|星期|礼拜)|大后天/.test(text))return;
 const agrees=(date:Date)=>weekDays.every(match=>weekday(match[2]!)===date.getUTCDay()&&(!match[1]||weekDate(match)===date.getTime()))&&
  days.every(match=>Number(match[1])===date.getUTCDate())&&[...offsets].every(offset=>todayAt+offset*dayMs===date.getTime());
 const explicit=[...text.matchAll(/(?:(?:(\d{4})\s*年|(去年|今年|明年|后年))\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*(?:日|号)/g)];
 if(explicit.length){
  const [, , , month,day]=explicit[0]!;
  if(explicit.some(match=>Number(match[3])!==Number(month)||Number(match[4])!==Number(day)))return;
  const years=new Set(explicit.flatMap(([,year,relative])=>year?[Number(year)]:relative?[currentYear+['去年','今年','明年','后年'].indexOf(relative)-1]:[]));
  if(years.size>1)return;
  const dateIn=(year:number)=>String(year).padStart(4,'0')+'-'+month!.padStart(2,'0')+'-'+day!.padStart(2,'0');
  let date=dateIn(years.values().next().value??currentYear);
  if(!years.size){
   // If the closest occurrence has already passed, the notice may be old.
   // Do not move it into another year just to obtain a future date.
   const sameYear=Date.parse(date);
   if(!Number.isFinite(sameYear))return;
   const other=dateIn(currentYear+(sameYear<todayAt?1:-1));
   const currentDistance=Math.abs(sameYear-todayAt),otherDistance=Math.abs(Date.parse(other)-todayAt);
   if(currentDistance===otherDistance)return;
   if(otherDistance<currentDistance)date=other;
   if(kind==='invitation'&&Date.parse(date)<todayAt)return;
  }
  const parsed=new Date(date);
  if(!Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==date)return;
  if(!agrees(parsed))return;
  return date;
 }
 const week=weekDays[0];
 let at=todayAt;
 if(offsets.size)at+=offsets.values().next().value!*dayMs;
 else if(week){
  if(kind==='invitation'&&!days.length&&!week[1])return;
  at=weekDate(week);
  // A bare weekday paired with a day of month can straddle a week/month boundary.
  if(!week[1]&&days.length&&at<todayAt)at+=7*dayMs;
 }else if(kind==='invitation'||days.length||/本周|下周|下月|下个?星期|礼拜|\d+月/.test(text))return;
 const date=new Date(at);
 if(!agrees(date)||kind==='invitation'&&at<todayAt)return;
 return date.toISOString().slice(0,10);
}

export type CalendarContext={date?:string;observation:string;choices?:string[]};
export const invitationCalendarPending='日历暂未核实，参会待确认。';
export const invitationDateQuestion='请确认会议日期（含年份），再核对日历。';
export function invitationCalendar(attention:DailyMessageAttention,timeZone:string):CalendarContext{
 const date=messageCalendarDate(attention.text,attention.at,timeZone,'invitation');
 return date?{date,observation:invitationCalendarPending}:{observation:invitationDateQuestion};
}

const normalizeTitle=(text:string)=>text.toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');

export function invitationTitle(text:string,group:string):string {
 return text.match(/(?:^|[：:。！\s])([^：:。！？、，,\s]{2,48}(?:会议|例会))\s*(?:计划|拟定|拟于|定于|将于)/)?.[1]??group;
}

function sameTitleWithPrefix(a:string,b:string):boolean {
 const [short,long]=a.length<=b.length?[a,b]:[b,a];
 return short.length>=8&&long.endsWith(short)&&/^\p{Script=Han}{1,2}$/u.test(long.slice(0,-short.length));
}

const clock=String.raw`(?:(上午|下午|中午|晚上|凌晨)\s*)?(?<![\d:：])([01]?\d|2[0-3])(?:[:：]([0-5]\d)|点(?:(半|[0-5]?\d)分?)?)(?!\d)`;
const time=(period:string|undefined,hour:number,minute:string|undefined)=>{
 if(period==='中午'&&hour<11||period==='上午'&&hour>12||period==='凌晨'&&hour>=12)return;
 const value=hour+((period==='下午'||period==='晚上')&&hour<12?12:0);
 return String(value).padStart(2,'0')+':'+(minute==='半'?'30':minute??'0').padStart(2,'0');
};

export function calendarStartTime(text:string):string|undefined{
 const match=new RegExp(clock).exec(text);
 return match?time(match[1],Number(match[2]),match[3]??match[4]):undefined;
}

export function invitationTimeRange(text:string):{start:string;end:string}|undefined{
 const ranges=new Map<string,{start:string;end:string}>();
 for(const match of text.matchAll(new RegExp(clock+String.raw`\s*(?:[–—~～-]|至|到)\s*`+clock,'g'))){
  const [,p1,h1,m1,z1,p2,h2,m2,z2]=match;
  const start=time(p1,Number(h1),m1??z1),end=time(p2??(Number(h2)>12?undefined:p1),Number(h2),m2??z2);
  if(!start||!end||end<=start)return;
  ranges.set(start+'-'+end,{start,end});
 }
 return ranges.size===1?ranges.values().next().value:undefined;
}

export function invitationContext(attention:DailyMessageAttention,date:string,entries:DailyItem[],partial:boolean,timeZone:string):CalendarContext {
 const range=invitationTimeRange(attention.text);
 if(!range)return {date,observation:'会议时间范围还需在原消息中确认。',choices:['收到议程','请发会议时间和材料']};
 const start=date+' '+range.start,end=date+' '+range.end;
 const format=new Intl.DateTimeFormat('sv-SE',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
 const context=normalizeTitle(attention.text+' '+attention.group);
 const title=normalizeTitle(invitationTitle(attention.text,attention.group));
 const possible=entries.filter(entry=>Number.isFinite(entry.deadline)&&Number.isFinite(entry.calendarEnd)&&
  format.format(entry.deadline!)<end&&format.format(entry.calendarEnd!)>start);
 const overlap=possible.filter(entry=>entry.calendarBusy===true&&!entry.calendarUncertain);
 const sameTime=overlap.filter(entry=>format.format(entry.deadline!)===start&&format.format(entry.calendarEnd!)===end);
 const exact=sameTime.filter(entry=>normalizeTitle(entry.title).length>=3&&context.includes(normalizeTitle(entry.title)));
 const matches=exact.length?exact:sameTime.filter(entry=>sameTitleWithPrefix(normalizeTitle(entry.title),title));
 const sameMeeting=matches.length===1?matches[0]:undefined;
 const conflicts=overlap.filter(entry=>entry!==sameMeeting);
 if(conflicts.length)return {
  date,
  observation:'已核对 '+date+' 日历，与「'+conflicts.map(entry=>entry.title).slice(0,2).join('、')+'」时间冲突。',
  choices:['收到议程','请先把会议材料发我','时间有冲突，协调后再确认'],
 };
 if(possible.some(entry=>entry.calendarUncertain))return {date,observation:'已查看 '+date+' 日历，重叠时段的日程状态尚未核实，参会待确认。',
  choices:['收到议程','请先把会议材料发我','我核对安排后再确认']};
 if(sameMeeting)return {date,observation:'已核对 '+date+' 日历，这场会议已在日程中。',choices:['收到议程','请先把会议材料发我']};
 return {date,observation:partial?'已查看 '+date+' 日历的可见记录，日历覆盖不完整，参会待确认。':'已核对 '+date+' 日历，未找到可确认是同一场的日程，参会待确认。',
  choices:['收到议程','请先把会议材料发我','我核对安排后再确认']};
}
