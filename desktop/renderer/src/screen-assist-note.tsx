import {useEffect,useRef,useState} from 'react';
import type {AssistWriteResult} from '../../../src/protocol/assist-write';
import type {FollowupView} from '../../../src/protocol/business-followup';
import {api} from './api';

type Props={roomId:string;assistId:string;draft:string;disabled:boolean;onBusy:(value:boolean)=>void};
type Review=Extract<AssistWriteResult,{status:'review'}>;
type Target={messageId:string;index:number;title:string;expectedRevision:number};
export function assistNoteTargets(items:FollowupView[],roomId:string):Target[]{
 return items.flatMap(item=>item.roomId===roomId&&!item.stopped?item.outcomes.flatMap((row,index)=>
  !row.accepted&&!row.closed&&row.allowed.includes('note')?[{
   messageId:item.messageId,index,title:row.plan.title,expectedRevision:item.revision
  }]:[]):[]);
}

function cancel(assistId:string,ticket:string){
 void api.assistWrite({action:'cancel',assistId,ticket}).catch(()=>{});
}
const saved='已核对个人跟进记录。未发消息，业务结果仍需确认。';
const unknown='保存结果待核对，请先查看原跟进，勿重复添加。';

export function AssistNote(props:Props){
 return props.disabled?null:<NoteEditor key={JSON.stringify([props.roomId,props.assistId])} {...props}/>;
}

function NoteEditor({roomId,assistId,draft,onBusy}:Props){
 const [targets,setTargets]=useState<Target[]>([]),[selected,setSelected]=useState('');
 const [review,setReview]=useState<Review>(),[checkTicket,setCheckTicket]=useState('');
 const [status,setStatus]=useState(''),[pending,setPending]=useState(false);
 const live=useRef(true),ticket=useRef(''),lock=useRef(false);
 const target=selected?targets[Number(selected)]:undefined;
 const busy=pending||!!review;
 useEffect(()=>{
  live.current=true;
  return ()=>{live.current=false;if(ticket.current)cancel(assistId,ticket.current);};
 },[assistId]);
 useEffect(()=>{onBusy(busy);return ()=>onBusy(false);},[busy,onBusy]);
 useEffect(()=>{
  if(!review)return;
  const timeout=setTimeout(()=>{
   if(ticket.current!==review.ticket||lock.current)return;
   cancel(assistId,ticket.current);ticket.current='';setReview(undefined);
   setStatus('确认已过期，请再次核对。');
  },Math.max(0,review.expiresAt-Date.now()));
  return ()=>clearTimeout(timeout);
 },[review,assistId]);

 async function run(action:'list'|'prepare'|'confirm'|'recent'|'check'){
  if(lock.current)return;
  lock.current=true;setPending(true);setStatus('');
  try{
   if(action==='list'){
    const list=await api.businessFollowups({roomId});
    if(!live.current)return;
    const rows=assistNoteTargets(list.items,roomId);
    setTargets(rows);setSelected('');setCheckTicket('');
    if(!rows.length)setStatus('没有可追加的目标。可在原消息上新建个人跟进。');
    return;
   }
   if(!target)return;
   const {messageId,index,expectedRevision}=target;
   if(action==='prepare'){
    const response=await api.assistWrite({action,assistId,roomId,messageId,index,expectedRevision,text:draft.trim()});
    if(response.status!=='review')throw Error('assist_write_changed');
    if(!live.current){cancel(assistId,response.ticket);return;}
    ticket.current=response.ticket;setReview(response);
    return;
   }
   if(action==='recent'){
    const response=await api.assistWrite({action,roomId,messageId,index});
    if(live.current)setStatus(response.status==='recent'
     ?'最近一次已核对的保存（'+new Date(response.savedAt).toLocaleString('zh-CN')+'）\n'+response.text
     :'近 7 天未找到可核对的保存记录，请查看原跟进。');
    return;
   }
   if(action==='confirm'){
    if(!review)return;
    setCheckTicket(review.ticket);
   }
   const result=action==='confirm'
    ?await api.assistWrite({action,assistId,ticket:ticket.current})
    :await api.assistWrite({action,roomId,messageId,index,expectedRevision,ticket:checkTicket});
   if(!live.current)return;
   if(result.status==='saved'){
    setStatus(saved);setCheckTicket('');setTargets([]);setSelected('');
   }else setStatus(unknown);
  }catch(error){
   if(!live.current)return;
   const code=String(error);
   if(action==='check')setStatus(unknown);
   else if(code.includes('assist_note_duplicate'))setStatus('最近一条记录已包含这段内容，未重复添加。');
   else if(action==='confirm'&&!/assist_write_changed|followup_conflict|followup_stopped/.test(code))setStatus(unknown);
   else {
    setStatus('跟进或协作状态已变化，请重新选择。');
    setCheckTicket('');setTargets([]);setSelected('');
   }
  }finally{
   if(live.current){
    if(action==='confirm'){ticket.current='';setReview(undefined);}
    lock.current=false;setPending(false);
   }
  }
 }

 return <>
  {!targets.length&&<button className="secondary" type="button" disabled={busy} onClick={()=>void run('list')}>追加到已有跟进</button>}
  {!!targets.length&&<label>本会话中的个人跟进
   <select value={selected} disabled={busy||!!checkTicket} onChange={e=>{setSelected(e.target.value);setStatus('');}}>
    <option value="">请选择目标</option>
    {targets.map((row,i)=><option value={String(i)} key={i}>{row.title} · 原消息 {row.messageId.slice(-8)}</option>)}
   </select>
  </label>}
  {target&&!review&&!checkTicket&&<>
   <small>仅本人可见。请先在上方草稿中移除敏感内容和不应保留的资料。</small>
   {draft.trim().length>1000&&<small>请将草稿缩短至 1000 字以内。</small>}
   <div className="assist-preview-actions">
    <button type="button" className="secondary" disabled={busy||!draft.trim()||draft.trim().length>1000} onClick={()=>void run('prepare')}>预览记录</button>
    <button type="button" className="text-button" disabled={busy} onClick={()=>void run('recent')}>核对近期保存</button>
   </div>
  </>}
  {review&&<>
   <strong>{review.title}</strong>
   <div style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{review.text}</div>
   <small>只追加到本人跟进，不发送消息或修改业务系统。请在 30 秒内确认。</small>
   <div className="assist-preview-actions">
    <button type="button" className="primary" disabled={pending} onClick={()=>void run('confirm')}>确认追加</button>
    <button type="button" className="secondary" disabled={pending} onClick={()=>{
     cancel(assistId,review.ticket);ticket.current='';setReview(undefined);
    }}>取消</button>
   </div>
  </>}
  {!review&&checkTicket&&<button type="button" className="secondary" disabled={busy} onClick={()=>void run('check')}>核对本次保存</button>}
  {status&&<div role="status" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{status}</div>}
 </>;
}
