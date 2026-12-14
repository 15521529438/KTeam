import {messageDisplayText} from '../../../src/protocol/message-attachments';
import {useEffect,useState} from 'react';
import {LoaderCircle} from 'lucide-react';
import {api,explain,type Bot,type Message,type Room} from './api';
import {Avatar} from './avatar';
import {Markdown} from './Markdown';
import {activeWorkLabels,conversationWork} from '../../../src/protocol/conversation-work';
import type {MessageReference} from '../../../src/protocol/message-reference';
import {WorkControlSymbol,workControlSymbols} from './work-control-symbol';
import {confirmedManualWorkStop} from '../../../src/protocol/work-recovery-view';

const stopLabels={manual:'手动暂停',fleet:'全队暂停',timeout:'执行超时',budget:'调用额度耗尽'};
type StoppedWork={id:string;stopNotice?:{confirmed:boolean;cause:keyof typeof stopLabels;lastProgressAt?:string}};

export function ConversationWorkControls({roomId,jobs,attention,bots,disabled,recoveryJob,onOpen,onAttention,onAppend,onStop,onContinue,onFiles}:{
 roomId:string;jobs:any[];attention:any[];bots:Bot[];disabled:boolean;
 recoveryJob?:StoppedWork;
 onContinue?:()=>void;onFiles?:()=>void;
 onOpen:(id:string)=>void;onAttention:(roomId:string,id:string)=>void;onAppend:(id:string,independent?:boolean)=>void;onStop:(id:string)=>void;
}){
 const rows=conversationWork(roomId,jobs,attention);
 if(!rows.length){
  if(!recoveryJob?.stopNotice)return null;
  const {id,stopNotice:stop}=recoveryJob;
  const manual=confirmedManualWorkStop(recoveryJob);
  return <div className="conversation-work-controls conversation-work-stopped">
   <span role="status">{manual?<WorkControlSymbol action="stop" label="工作已手动停止"/>:(stop.confirmed?'工作已停止':'停止结果待核对')+' · '+stopLabels[stop.cause]}
    {stop.lastProgressAt&&' · 最后进展 '+new Date(stop.lastProgressAt).toLocaleTimeString()}</span>
   <div className="conversation-work-actions">
    {manual&&onFiles?<button type="button" className="secondary" onClick={onFiles}>查看已生成的文件</button>:null}
    <button type="button" className="secondary" onClick={()=>onOpen(id)}>查看工作</button>
    {manual&&onContinue?<button type="button" className="secondary" aria-label="继续这项工作" title="继续这项工作" disabled={disabled} onClick={onContinue}>{workControlSymbols.continue}</button>:null}
   </div>
  </div>;
 }
 const count=rows.filter(row=>row.attention).length;
 const activeText=(count?count+' 项等待你处理':rows.length+' 项工作进行中')+(rows[0]?.progress?' · '+rows[0].progress:'');
 return <div className="conversation-work-controls" aria-label="会话工作状态">
 {rows.length>0&&<details className="conversation-work-disclosure">
  <summary title={activeText}><span>{activeText}</span></summary>
  <ul>{rows.map(({job,attention,progress})=><li key={job.id}>
   <span>{bots.find(bot=>bot.id===job.activeBotId)?.name??'会话工作'} · {attention?'等待你处理':activeWorkLabels[job.state]}{progress?' · '+progress:''}</span>
   <div className="conversation-work-actions">
    {attention&&<button type="button" onClick={()=>onAttention(attention.roomId,attention.id)}>去处理</button>}
    <button type="button" onClick={()=>onOpen(job.id)}>查看记录</button>
    {job.state!=='stopping'&&<><button type="button" disabled={disabled} onClick={()=>onAppend(job.id)}>补充要求</button>
    <button type="button" disabled={disabled} onClick={()=>onAppend(job.id,true)}>另提问题</button>
    <button type="button" disabled={disabled} onClick={()=>onStop(job.id)}>停止</button></>}
   </div>
  </li>)}</ul>
 </details>}
 </div>;
}

export function ConversationRunProgress({job,bots,roomKind,privateWaitCount,routingJobId,routingLabel,routingWait,activity}:{
 job:any;bots:Bot[];roomKind?:string;privateWaitCount:number;
 routingJobId?:string;routingLabel?:string;routingWait?:boolean;activity?:string;
}){
 const bot=job.activeBotId?bots.find(candidate=>candidate.id===job.activeBotId):undefined;
 const [now,setNow]=useState(()=>Date.now()),[reasoningOpen,setReasoningOpen]=useState(true);
 useEffect(()=>{setNow(Date.now());setReasoningOpen(true);const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[job.id]);
 const start=Date.parse(String(job.claimedAt??job.createdAt??''));
 const elapsed=Number.isFinite(start)?Math.max(0,Math.floor((now-start)/1000)):undefined;
 const status=privateWaitCount?'等待你在私聊中确认…':job.state==='routing'?(routingJobId===job.id?(routingLabel??'正在分派成员')+(routingWait?' · 已等待一会儿，尚未派发':'…'):'正在选择相关成员…'):job.state==='stopping'?'正在停止…':`${roomKind==='assistant'?'小K':bot?.name??'成员'} 正在回复…`;
 return <div className="run-progress">
  {job.activeBotId&&<Avatar {...(bot??{})} name={bot?.name??'成员'} id={job.activeBotId} working/>}
  <LoaderCircle size={14} className="spinner"/>
  {status}
  {elapsed!==undefined&&<span className="run-elapsed"> · 工作了 {elapsed}s</span>}
  {!privateWaitCount&&activity&&<p className="tool-running">{activity}</p>}
  {job.partialThinking&&<details className="run-reasoning" open={reasoningOpen} onToggle={event=>setReasoningOpen(event.currentTarget.open)}>
   <summary>推理</summary>
   <div className="run-reasoning-text"><Markdown text={job.partialThinking}/></div>
  </details>}
  {!job.stagedDelivery&&!job.stagedDraftPrivate&&job.partialText&&<div className="run-answer"><Markdown text={job.partialText}/></div>}
 </div>;
}

export function ReferencePicker({room,rooms,onInsert}:{room:Room;rooms:Room[];onInsert:(reference:MessageReference)=>void}){
 const [source,setSource]=useState(''),[messages,setMessages]=useState<Message[]>([]);
 const [preview,setPreview]=useState<MessageReference>(),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 useEffect(()=>{
  if(!source)return;let current=true;
  void api.conversationHistory({roomId:source,tail:true}).then(value=>{
   if(current)setMessages(value.messages.filter((message:Message)=>messageDisplayText(message).trim()).reverse());
  }).catch(error=>{if(current)setError(explain(error));});
  return()=>{current=false;};
 },[source]);
 async function choose(message:Message){
  setError('');setBusy(true);
  try{setPreview((await api.messageReference({roomId:room.roomId,sourceRoomId:source,messageId:message.messageId})).reference);}
  catch(error){setError(explain(error));}finally{setBusy(false);}
 }
 return <div className="reference-picker">
  <label>来源会话 <select value={source} disabled={busy} onChange={event=>{setSource(event.target.value);setMessages([]);setPreview(undefined);setError('');}}>
   <option value="">选择会话</option>{rooms.filter(row=>row.roomId!==room.roomId).map(row=><option value={row.roomId} key={row.roomId}>{row.title}</option>)}
  </select></label>
  {error&&<p className="flow-error" role="alert">{error}</p>}
  {preview?<><p>将随消息发到「{room.title}」</p><blockquote>{preview.text}</blockquote>
   <button type="button" className="primary" onClick={()=>onInsert(preview)}>插入引用</button>
   <button type="button" onClick={()=>setPreview(undefined)}>重选消息</button></>:source&&<ul>{messages.map(message=><li key={message.messageId}>
    <button disabled={busy} type="button" onClick={()=>void choose(message)}>{messageDisplayText(message).slice(0,140)}</button>
   </li>)}</ul>}
 </div>;
}
