import {useEffect,useRef,useState} from 'react';
import {ArrowLeft,CalendarClock,Plus,RefreshCw} from 'lucide-react';
import {api,explain,type Bot} from './api';
import {nextRoutineAt,routineSchedule,routineTimeZone,type RoutineSchedule} from '../../../src/protocol/routine-schedule';
import {activityStateLabels} from '../../../src/protocol/activity-records';
import {routineExecutionMode,routineTrialStatus,routineTrialAction,routineContinuationLabel} from '../../../src/protocol/routine-execution';
import {routineScheduleLabel} from '../../../src/protocol/routine-calendar';
import type {DailyRoutineSummary} from '../../../src/protocol/assistant-daily-types';
const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
const localInput=(at:number)=>{const date=new Date(at),pad=(n:number)=>String(n).padStart(2,'0');return `${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;};
const when=(at:number,timeZone=zone)=>new Intl.DateTimeFormat('zh-CN',{timeZone,dateStyle:'short',timeStyle:'short'}).format(at);
export type RoutineRow={
 id:string;botId:string;revision:number;name:string;prompt:string;schedule:RoutineSchedule;
 conversationReview?:boolean;timeZone:string;maxRuns:number;endAt?:number;enabled:boolean;nextAt:number|null;needsReview:boolean;runCount:number;
};
export function setRoutineEnabled(roomId:string,row:RoutineRow,enabled:boolean,requestId:string){
 if(!enabled)return api.pauseRoutine({roomId,id:row.id,expectedRevision:row.revision});
 return api.saveRoutine({roomId,id:row.id,botId:row.botId,expectedRevision:row.revision,name:row.name,
  prompt:row.prompt,schedule:row.schedule,timeZone:row.timeZone,maxRuns:row.maxRuns,endAt:row.endAt??null,
  enabled,conversationReview:row.conversationReview??false,overlap:'skip',requestId});
}
type Props={roomId:string;allowConversationReview:boolean;bots:Bot[];onBack:()=>void;onLocate:(id:string)=>void;onToday?:()=>void};
export function RoomRoutines({roomId,allowConversationReview,bots,onBack,onLocate,onToday}:Props){
 const [data,setData]=useState<any>(),[loading,setLoading]=useState(true),[error,setError]=useState(''),[loadError,setLoadError]=useState(''),[busy,setBusy]=useState(false),[draft,setDraft]=useState<any>();
 const generation=useRef(0),readGeneration=useRef(0),intent=useRef<{body:string;id:string}|undefined>(undefined);
 const trials=useRef(new Map<string,string>());
 const [trialStatus,setTrialStatus]=useState<{id:string;jobId:string;waiting:boolean}>();
 const [confirmStop,setConfirmStop]=useState<string>();
 const candidates=bots.filter(bot=>routineExecutionMode(bot.binding));
 const daily:DailyRoutineSummary|undefined=data?.assistantDaily;
 async function load(quiet=false){const current=generation.current,reading=++readGeneration.current;if(!quiet)setLoading(true);try{const value=await api.routines(roomId);if(generation.current===current&&reading===readGeneration.current){setData(value);setLoadError('');}}catch(error){if(generation.current===current&&reading===readGeneration.current)setLoadError(explain(error));}finally{if(generation.current===current&&reading===readGeneration.current)setLoading(false);}}
 useEffect(()=>{generation.current++;setData(undefined);setDraft(undefined);setTrialStatus(undefined);setConfirmStop(undefined);setBusy(false);setError('');trials.current.clear();void load();const timer=setInterval(()=>void load(true),5000);return()=>{generation.current++;clearInterval(timer);};},[roomId]);
 function edit(row?:any){setConfirmStop(undefined);intent.current=undefined;setError('');setDraft({id:row?.id,expectedRevision:row?.revision??0,name:row?.name??'',prompt:row?.prompt??'',botId:row?.botId??candidates[0]?.id??'',kind:row?.schedule.kind??'daily',at:localInput(row?.schedule.at??row?.schedule.startAt??Date.now()+3600000),minutes:row?.schedule.minutes??60,time:row?.schedule.time??'09:00',weekdays:row?.schedule.weekdays??[1,2,3,4,5],timeZone:row?.timeZone??zone,maxRuns:row?.maxRuns??30,endAt:row?.endAt?localInput(row.endAt):'',conversationReview:row?.conversationReview??false,enabled:row?.enabled??true});}
 async function run(action:()=>Promise<void>){if(busy)return;const current=generation.current;setBusy(true);setError('');try{await action();if(generation.current===current)await load(true);}catch(error){if(generation.current===current)setError(explain(error));}finally{if(generation.current===current)setBusy(false);}}

 async function trial(row:{id:string;revision:number;activeJobId?:string|null},action?:'read-only'|'cancel'){
  const intent=routineTrialAction(row.activeJobId,action);
  const key=JSON.stringify([row.id,row.revision,intent]),current=generation.current;
  const requestId=trials.current.get(key)??crypto.randomUUID();
  trials.current.set(key,requestId);
  setConfirmStop(undefined);
  try{
   const result=await api.trialRoutine({roomId,id:row.id,expectedRevision:row.revision,requestId,...intent});
   trials.current.delete(key);
   if(generation.current===current)setTrialStatus({id:row.id,jobId:result.jobId,waiting:!!result.waiting});
  }catch(error){
   if(generation.current===current)await load(true);
   throw error;
  }
 }
 function scheduleDraft(){
  return draft.kind==='daily'?{kind:'daily',time:draft.time,weekdays:draft.weekdays}:draft.kind==='once'?{kind:'once',at:new Date(draft.at).getTime()}:{kind:'interval',startAt:new Date(draft.at).getTime(),minutes:Number(draft.minutes)};
 }
 const selectedMember=draft?candidates.find(bot=>bot.id===draft.botId):undefined;
 const publicSearch=routineExecutionMode(selectedMember?.binding)==='public-search';
 let preview:string|undefined;
 if(draft){
  try{
   const timeZone=routineTimeZone(draft.kind==='daily'?draft.timeZone:zone);
   const schedule=routineSchedule(scheduleDraft()),endAt=draft.endAt?new Date(draft.endAt).getTime():undefined;
   const at=nextRoutineAt(schedule,timeZone,Date.now(),endAt);
   preview=at?when(at,timeZone):undefined;
  }catch{/* Incomplete draft; save performs authoritative validation. */}
 }
 async function save(){if(!draft)return;const current=generation.current,value={roomId,...(draft.id?{id:draft.id}:{}),botId:draft.botId,expectedRevision:draft.expectedRevision,name:draft.name,prompt:draft.prompt,schedule:scheduleDraft(),timeZone:draft.kind==='daily'?draft.timeZone:zone,maxRuns:draft.kind==='once'?1:Number(draft.maxRuns),endAt:draft.endAt?new Date(draft.endAt).getTime():null,enabled:draft.enabled,conversationReview:!publicSearch&&draft.conversationReview,overlap:'skip'};const body=JSON.stringify(value);if(intent.current?.body!==body)intent.current={body,id:crypto.randomUUID()};await api.saveRoutine({...value,requestId:intent.current.id});if(current===generation.current){setDraft(undefined);intent.current=undefined;}}
 return <section className="room-routines" aria-label="会话例行任务"><button className="activity-back" onClick={onBack}><ArrowLeft size={15}/>返回详情</button><header className="activity-heading"><CalendarClock size={20}/><h3>例行任务</h3><button className="icon-button" aria-label="刷新例行任务" disabled={busy||loading} onClick={()=>void load()}><RefreshCw size={16}/></button></header><p className="muted">按约定周期交给指定成员，结果回到这个会话。{allowConversationReview?'也可在任一内置 Bot 私聊发送 /复盘，立即检查近 24 小时的会话。':''}</p><details className="routine-policy"><summary>执行与恢复规则</summary><p className="muted">错过超过 5 分钟不补跑；上次尚未结束时跳过本次；结果不明或失败会停止后续触发，等你核对。保存修改、暂停或移除会停止旧配置的工作。</p></details>
 {(error||loadError)&&<p className="flow-error" role="alert">{error||loadError}<button className="text-button" onClick={()=>void load()}>重新读取</button></p>}
 {!draft&&daily&&onToday&&(daily.slots.length>0||daily.pendingConfirmation)&&<section className="routine-entry" aria-label="小K 每日计划">
  <h4>小K 每日计划</h4>
  {daily.slots.map(slot=><p key={slot.id}>{slot.label} · {routineScheduleLabel({kind:'daily',weekdays:slot.weekdays,time:slot.time},slot.timeZone)}{slot.paused?' · 已暂停':''}</p>)}
  {daily.pendingConfirmation&&<p>有一项每日计划变更待确认。</p>}
  <button type="button" className="text-button" onClick={onToday}>{daily.pendingConfirmation?'查看计划草案':'管理每日计划'}</button>
 </section>}
 {draft?<form className="routine-form" onSubmit={event=>{event.preventDefault();void run(save);}}><label>任务名称<input required maxLength={80} value={draft.name} onChange={event=>setDraft({...draft,name:event.target.value})}/></label><label>交给谁<select aria-label="例行任务成员" value={draft.botId} onChange={event=>setDraft({...draft,botId:event.target.value})}>{candidates.map(bot=><option key={bot.id} value={bot.id}>{bot.name}</option>)}</select></label><label>每次要做什么<textarea required rows={5} maxLength={8192} value={draft.prompt} onChange={event=>setDraft({...draft,prompt:event.target.value})} placeholder="例如：核对本群新增材料，生成项目周报并交付到这里。"/></label>{allowConversationReview&&!publicSearch&&<label className="routine-enabled"><input type="checkbox" checked={draft.conversationReview} onChange={event=>setDraft({...draft,conversationReview:event.target.checked})}/>复盘我可访问的 KTeam 私聊和群聊（近 24 小时，结果仅回到本私聊）</label>}{publicSearch?<p className="muted">本机 Grok 可检索公开资料，结果回到当前会话。</p>:<details className="routine-policy"><summary>本任务可以做什么</summary><p>工作目录 · {selectedMember?.profile?.workspace||"该成员的默认工作区"}</p><p>网络 · {selectedMember?.profile?.toolScope?.network==='off'?'已关闭':'沿用成员与连接器的访问范围'}</p><p>交付 · 当前会话。常规读写会直接执行；删除目录或对外发送前会确认。影响无法核对的步骤会留下说明，已完成部分可以先交付。</p></details>}<label>周期<select aria-label="例行任务周期" value={draft.kind} onChange={event=>setDraft({...draft,kind:event.target.value})}><option value="once">只执行一次</option><option value="daily">每周指定日</option><option value="interval">固定间隔</option></select></label>
 {draft.kind==='daily'?<><label>时区<input required aria-label="例行任务时区" value={draft.timeZone} onChange={event=>setDraft({...draft,timeZone:event.target.value})}/></label><label>每天的时间<input required type="time" value={draft.time} onChange={event=>setDraft({...draft,time:event.target.value})}/></label><fieldset><legend>哪几天</legend><div className="routine-weekdays">{['一','二','三','四','五','六','日'].map((name,index)=><label key={name}><input type="checkbox" checked={draft.weekdays.includes(index+1)} onChange={event=>setDraft({...draft,weekdays:event.target.checked?[...draft.weekdays,index+1]:draft.weekdays.filter((day:number)=>day!==index+1)})}/>周{name}</label>)}</div></fieldset><p className="muted">夏令时跳过不存在的时刻；重复时刻只运行第一次。</p></>:<label>{draft.kind==='once'?'执行时间':'首次执行时间'}（{zone}）<input required type="datetime-local" value={draft.at} onChange={event=>setDraft({...draft,at:event.target.value})}/></label>}
 {draft.kind==='interval'&&<label>间隔分钟<input required type="number" min={15} max={10080} value={draft.minutes} onChange={event=>setDraft({...draft,minutes:event.target.value})}/></label>}
 {draft.kind!=='once'&&<label>累计最多触发几次<input required type="number" min={1} max={365} value={draft.maxRuns} onChange={event=>setDraft({...draft,maxRuns:event.target.value})}/></label>}<label>结束时间（可选，{zone}）<input type="datetime-local" value={draft.endAt} onChange={event=>setDraft({...draft,endAt:event.target.value})}/></label><label className="routine-enabled"><input type="checkbox" checked={draft.enabled} onChange={event=>setDraft({...draft,enabled:event.target.checked})}/>保存后启用</label>{preview&&<p className="muted">启用后下一期：{preview}</p>}<div className="workspace-inline"><button className="secondary" type="button" disabled={busy} onClick={()=>setDraft(undefined)}>取消编辑</button><button className="primary" disabled={busy||!draft.botId}>{busy?'正在保存…':draft.enabled?'保存并启用':'保存为暂停'}</button></div></form>:<><button className="secondary routine-add" disabled={busy||!candidates.length} onClick={()=>edit()}><Plus size={16}/>添加例行任务</button>{!candidates.length&&<p className="muted">本会话没有可执行例行任务的成员。可选择 KTeam 内置 Agent 或本机 Grok。</p>}{loading?<p role="status">正在读取例行任务…</p>:!data?.items.length?<p className="activity-empty">{daily?.slots.length||daily?.pendingConfirmation?'还没有手动添加的例行任务。':'还没有例行任务。可以先完成一次工作，再把成熟的做法安排为周期任务。'}</p>:data.items.map((row:any)=><article className="routine-entry" key={row.id}><h4>{row.name}</h4>
 {routineContinuationLabel(row)&&<small>{routineContinuationLabel(row)}</small>}
 {trialStatus&&trialStatus.id===row.id&&<p role="status">{routineTrialStatus(trialStatus,row)}</p>}<p>{bots.find(bot=>bot.id===row.botId)?.name??'原成员'} · {row.schedule.kind==='once'?'单次':row.schedule.kind==='interval'?`每 ${row.schedule.minutes} 分钟`:`每周${row.schedule.weekdays.map((day:number)=>'一二三四五六日'[day-1]).join('、')} · ${row.schedule.time}`} · {row.timeZone}</p><p>{row.needsReview?'上次结果需要核对':row.enabled?row.nextAt?'下次：'+when(row.nextAt,row.timeZone):'后续触发已结束':'已暂停'} · 已触发 {row.runCount}/{row.maxRuns} 次</p>{row.reason&&<small>{explain(row.reason)}</small>}{row.lastError&&<p className="flow-error">{explain(row.lastError)}</p>}<div className="workspace-inline">
 {row.activeJobId&&row.canReplace&&confirmStop===row.activeJobId
  ?<><p role="alert">停止当前运行后再试一次？已执行的操作不会撤销。如果结果不明，新任务不会启动。</p>
   <button type="button" disabled={busy} onClick={()=>setConfirmStop(undefined)}>保留当前运行</button>
   <button type="button" className="secondary" disabled={busy||row.needsReview} onClick={()=>void run(()=>trial(row,'cancel'))}>确认停止并重新运行</button></>
  :<><button className="secondary" disabled={busy||row.needsReview} onClick={()=>void run(()=>trial(row))}>{row.activeJobId?'等待当前结果':'立即运行'}</button>
   {row.activeJobId
    ?row.canReplace&&<button type="button" className="text-button" disabled={busy||row.needsReview} onClick={()=>setConfirmStop(row.activeJobId)}>停止后重新运行…</button>
    :<button type="button" disabled={busy||row.needsReview} onClick={()=>void run(()=>trial(row,'read-only'))}>只读试运行（汇总本会话状态）</button>}</>}
 <button className="secondary" disabled={busy} onClick={()=>edit(row.schedule.kind==='once'&&row.runCount>0?{...row,id:undefined,revision:0,enabled:true,schedule:{kind:'once',at:Date.now()+3600000}}:row)}>{row.schedule.kind==='once'&&row.runCount>0?'再次安排':'编辑'}</button>{(row.nextAt||!row.enabled||row.needsReview)&&!(row.schedule.kind==='once'&&row.runCount>0)&&<button className="secondary" disabled={busy} onClick={()=>void run(async()=>{await setRoutineEnabled(roomId,row,!row.enabled||row.needsReview,crypto.randomUUID());})}>{row.needsReview?'核对后启用':row.enabled?'暂停后续触发':'重新启用'}</button>}<button className="text-button" disabled={busy} onClick={()=>void run(async()=>{await api.removeRoutine({roomId,id:row.id,expectedRevision:row.revision});})}>移除</button></div>{row.needsReview&&<p className="muted">请先在原工作里核对已有结果。重新启用只安排未来周期，不重跑旧工作。</p>}<details><summary>运行历史 · 最近 {row.runs.length} 次</summary>{row.runs.length?row.runs.map((entry:any)=><div className="routine-history" key={entry.id}><p>{entry.trial?'试运行 · ':''}{when(entry.scheduledAt,row.timeZone)} · {activityStateLabels[entry.state]??({enqueued:'等待执行',missed:'错过，未补跑',overlap:'上次未结束，已跳过'} as Record<string,string>)[entry.state]??entry.state}</p>{entry.state==='missed'&&entry.observedAt&&<small>恢复检查于 {when(entry.observedAt,row.timeZone)}</small>}{entry.reason&&<small>{explain(entry.reason)}</small>}{entry.resultMessageIds.map((id:string,index:number)=><button className="text-button" key={id} onClick={()=>onLocate(id)}>查看答复 {index+1}</button>)}</div>):<p className="muted">还没有到执行时间。</p>}</details></article>)}</>}
 </section>;
}
