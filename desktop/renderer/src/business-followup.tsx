import React,{useCallback,useEffect,useRef,useState} from 'react';
import {ArrowLeft,Copy,Plus,RefreshCw,Sparkles} from 'lucide-react';
import {noteSources,obstacleLabels,type FollowupAction,type FollowupChange,type FollowupList,type FollowupView,type OutcomeView} from '../../../src/protocol/business-followup';
import {messagePreviewText} from '../../../src/protocol/message-attachments';
import {api,type Message} from './api';
import {Modal} from './components';
import {isFollowupSource} from './business-followup-command';
import {PlanForm,ChangeForm,changeLabels,choices,type ChangeKind} from './business-followup-forms';

const errors:Record<string,string>={
 followup_invalid:'请核对填写的内容、日期和目标是否重复。',
 followup_conflict:'此跟进已有变化，请刷新后核对最新记录。',
 followup_stopped:'跟进已停止，请刷新后再操作。',
 followup_limit:'已达到目标或记录数量上限。',
 followup_reconcile_required:'原操作仍需核对，先确认是否已生效。',
 followup_evidence_required:'还缺少依据，请先回填结果。',
 followup_already_taken:'此项已有人接手，请先核对进展。',
 followup_already_accepted:'此项已验收，若有变化请更正。',
 followup_original_locked:'原目标已经确认，请另加目标。',
 followup_source_unavailable:'原消息暂不可用，请稍后刷新。',
 followup_not_found:'此跟进已不存在。',
 followup_scope_denied:'当前无法访问原会话。'
};
const time=(value:number)=>new Date(value).toLocaleString('zh-CN',{year:'numeric',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
type Target={roomId:string;messageId?:string};
type Save=(action:FollowupAction)=>void;
type Selection={messageId:string;index:number};
// Use the same time boundaries as the service projection, including a shorter backup window.
export function nextReview(items:FollowupView[],from:number){
 let next=Infinity;
 for(const item of items){
  if(item.stopped)continue;
  for(const outcome of item.outcomes){
   if(outcome.closed||outcome.accepted)continue;
   const decision=outcome.decideAt===from&&outcome.plan.leadMinutes>0?from+1:outcome.decideAt;
   for(const at of [decision,outcome.plan.windowAt,outcome.plan.dueAt]){
    if(at!==undefined&&at>from&&at<next)next=at;
   }
  }
 }
 return next;
}
const firstOpen=(item:FollowupView)=>{
 const due=item.outcomes.findIndex(o=>o.due);
 return due>=0?due:Math.max(0,item.outcomes.findIndex(o=>!o.accepted&&!o.closed));
};

export function FollowupListView({list,select}:{list:FollowupList;select:(row:Selection)=>void}){
 return <div className="bf-list">
  {!list.items.length&&<p>{list.limited?'部分来源暂时无法核实。':'从会话消息的「…」菜单选择「跟进这件事」，即可记录目标和下一步。'}</p>}
  {list.items.map(item=>{
   const index=firstOpen(item),row=item.outcomes[index];
   return <button key={item.id} onClick={()=>select({messageId:item.messageId,index})}>
    <strong>{row.plan.title}</strong><span>{row.status} · {item.outcomes.length} 项目标{!item.stopped&&!row.accepted&&!row.closed&&' · 最迟决定 '+time(row.decideAt)}</span>
   </button>;
  })}
 </div>;
}

function Draft({text,label}:{text:string;label:string}){
 const [receipt,setReceipt]=useState('');
 const copy=async()=>{
  try{await navigator.clipboard.writeText(text);setReceipt('已复制，未发送');}
  catch{setReceipt('未能复制，请选中文字手动复制');}
 };
 return <div className="bf-draft">
  <div className="bf-actions"><strong>{label}</strong>
   <button className="text-button" type="button" onClick={copy}><Copy size={14}/>复制{label}</button>
   <span role="status">{receipt}</span>
  </div>
  <div>{text}</div>
 </div>;
}

function Advice({item,index}:{item:FollowupView;index:number}){
 const [advice,setAdvice]=useState<Awaited<ReturnType<typeof api.businessFollowupAdvice>>['advice']>();
 const [pending,setPending]=useState(false),[failed,setFailed]=useState(false);
 const generation=useRef(0);
 useEffect(()=>()=>{generation.current++;},[]);
 const request=async()=>{
  if(pending)return;
  const token=++generation.current;
  setPending(true);setFailed(false);
  try{
   const result=await api.businessFollowupAdvice({roomId:item.roomId,messageId:item.messageId,index,expectedRevision:item.revision});
   if(generation.current===token)setAdvice(result.advice);
  }catch{if(generation.current===token)setFailed(true);}
  finally{if(generation.current===token)setPending(false);}
 };
 return <div className="bf-ai">
  {advice?<><strong>AI 建议 · 请核实后使用</strong>
   <div>{advice.suggestion}</div><div>{advice.tradeoff}</div>
   <Draft text={advice.draft} label="建议草稿"/>
  </>:<>
   <p>仅将当前目标、安排和最近 4 条备注交给小 K 绑定的模型。不含原消息和其他目标。</p>
   <button className="text-button" type="button" onClick={request} disabled={pending}><Sparkles size={15}/>{pending?'正在拟建议…':'请 AI 拟建议'}</button>
   {failed&&<p role="status">AI 建议暂不可用，可继续使用上方建议，或刷新后再试。</p>}
  </>}
 </div>;
}

function describe(change:FollowupChange){
 switch(change.kind){
  case 'note':return [change.source&&noteSources[change.source],change.impact&&obstacleLabels[change.impact],change.text].filter(Boolean).join(' · ');
  case 'plan':return obstacleLabels[change.plan.obstacle]+' · 截止 '+time(change.plan.dueAt);
  case 'decide':return [choices[change.choice],change.text].filter(Boolean).join(' · ');
  case 'take':return change.person+' · '+change.text;
  case 'close':return (change.result==='missed'?'已确认未达':'未核实')+' · '+change.text;
  case 'accept':return [change.by,time(change.occurredAt),change.text].join(' · ');
  case 'correct':return obstacleLabels[change.obstacle]+' · '+change.text;
  case 'reconcile':return (change.result==='done'?'已生效':'未执行，无在途影响')+' · '+change.text;
  default:return change.text;
 }
}
function History({item,index}:{item:FollowupView;index:number}){
 const changes=item.events.flatMap(({action,at})=>action.kind==='update'&&action.index===index?[{at,change:action.change}]:[]).reverse();
 const plan=item.outcomes[index].original;
 return <details><summary>原目标与跟进记录（{changes.length}）</summary>
  <ol className="bf-history">
   {changes.map(({at,change},i)=><li key={i}><small>{time(at)} · {changeLabels[change.kind]}</small><div>{describe(change)}</div></li>)}
   <li><small>原定 {time(plan.dueAt)} 截止 · {obstacleLabels[plan.obstacle]}</small><div>{plan.title}</div></li>
  </ol>
 </details>;
}

export function Guidance({item,index}:{item:FollowupView;index:number}){
 const o=item.outcomes[index],p=o.plan;
 const latest=[...item.events].reverse().find(({action})=>action.kind==='update'&&action.index===index&&action.change.kind==='note')?.action;
 const handoff=!item.stopped&&!o.hold&&!o.accepted&&!o.due&&(o.obstacle==='manual'||o.obstacle==='owner');
 const draft=handoff?[o.question,'目标截止时间 '+time(p.dueAt)+'。请只确认能接手的范围、预计完成时间和回报方式。'].join('\n'):o.question;
 return <>
  <section className="bf-guidance">
   <div className="bf-heading"><strong>{o.status}</strong>
    {!item.stopped&&!o.accepted&&!o.closed&&<span className={o.due?'bf-due':''}>{o.due?'已到核对时间 · ':''}最迟决定 {time(o.decideAt)}</span>}
   </div>
   <p>截止 {time(p.dueAt)}{p.windowAt&&' · 备选截止 '+time(p.windowAt)}{p.leadMinutes>0&&' · 预留 '+p.leadMinutes+' 分钟'}</p>
   {latest?.kind==='update'&&<div className="bf-evidence">最近补充 · {describe(latest.change)}</div>}
   {o.owner&&<div>已接手 · {o.owner}</div>}
   {o.report&&<div>回报 · {o.report}</div>}
   {o.closed&&<div>到期结论 · {o.closed.result==='missed'?'已确认未达':'未核实'} · {o.closed.text}</div>}
   {o.accepted&&<div>个人验收记录 · {o.accepted.by} · {time(o.accepted.occurredAt)}<br/>{o.accepted.text}</div>}
   <dl>
    <dt>建议</dt><dd>{o.recommendation}</dd>
    {o.alternative&&<><dt>备选</dt><dd>{o.alternative}</dd></>}
    {o.consequence&&<><dt>代价</dt><dd>{o.consequence}</dd></>}
    {o.preparation&&<><dt>先准备</dt><dd>{o.preparation}</dd></>}
    <dt>何时继续</dt><dd>{o.resumeWhen}</dd>
   </dl>
   {draft&&<Draft label={handoff?'交接草稿':'核实问题'} text={draft}/>}
  </section>
  {!item.stopped&&!o.hold&&!o.needsCheck&&!o.accepted&&!o.closed&&<Advice key={JSON.stringify([item.roomId,item.messageId,item.revision,index,item.signal,o.due,o.recommendation,o.consequence])} item={item} index={index}/>}
 </>;
}
const actions:ChangeKind[]=['reconcile','accept','note','decide','take','report','plan','close','correct'];
export function OutcomeActions({row,choose,busy}:{row:OutcomeView;choose:(kind:ChangeKind)=>void;busy:boolean}){
 return <div className="bf-actions">{actions.filter(kind=>row.allowed.includes(kind)).map(kind=>
  <button type="button" className={kind==='accept'||kind==='reconcile'?'primary':'secondary'} key={kind} disabled={busy} onClick={()=>choose(kind)}>{changeLabels[kind]}</button>)}
 </div>;
}

function Detail({item,index,select,busy,save}:{item:FollowupView;index:number;select:(index:number)=>void;busy:boolean;save:Save}){
 const [edit,setEdit]=useState<ChangeKind|'add'>();
 const row=item.outcomes[index];
 const form={save,busy,cancel:()=>setEdit(undefined)};
 return <>
  <div className="bf-list" aria-label="逐项目标">
   {item.outcomes.map((outcome,i)=><button type="button" key={i} disabled={busy||!!edit} aria-pressed={index===i} onClick={()=>select(i)}>
    <strong>{i+1}. {outcome.plan.title}</strong><span>{outcome.status}</span>
   </button>)}
  </div>
  {edit==='add'||edit==='plan'?<PlanForm {...form} existing={item.outcomes} index={edit==='plan'?index:undefined}/>:
   edit?<ChangeForm {...form} index={index} kind={edit} allowImpact={row.allowed.includes('plan')}/>:<>
    {!item.stopped&&<OutcomeActions row={row} choose={setEdit} busy={busy}/>}
    <Guidance item={item} index={index}/>
    <History item={item} index={index}/>
    <div className="bf-heading">
     {!item.stopped&&item.outcomes.length<6&&<button className="text-button" type="button" disabled={busy} onClick={()=>setEdit('add')}><Plus size={15}/>添加目标</button>}
     <button className="text-button" type="button" disabled={busy} onClick={()=>save({kind:item.stopped?'resume':'stop'})}>{item.stopped?'恢复个人跟进':'停止整条个人跟进'}</button>
    </div>
   </>}
 </>;
}

type Snapshot={list:FollowupList;source?:string;checkedAt:number};
export async function readSnapshot({roomId,messageId}:Target,allowCreate:boolean):Promise<Snapshot>{
 const checkedAt=Date.now();
 const list=await api.businessFollowups({roomId});
 if(list.items.some(item=>item.roomId!==roomId))throw Error('followup_scope_denied');
 if(!messageId)return {list,checkedAt};
 const item=list.items.find(entry=>entry.messageId===messageId);
 if(!item&&!allowCreate)throw Error('followup_source_unavailable');
 const source:Message=(await api.conversationMessage({roomId,messageId})).message;
 if(!source||source.roomId!==roomId||source.messageId!==messageId||!isFollowupSource(source))throw Error('followup_source_unavailable');
 return {list,checkedAt,source:messagePreviewText(source).slice(0,600)};
}

export type FollowupDraft={initialTitle?:string;onConsumed?:()=>void};
export function BusinessFollowupDialog({roomId,messageId,onClose,allowCreate=false,initialTitle,onConsumed}:Target&FollowupDraft&{onClose:()=>void;allowCreate?:boolean}){
 const [selected,setSelected]=useState(messageId),[index,setIndex]=useState<number>();
 const [data,setData]=useState<Snapshot>(),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const generation=useRef(0),writing=useRef(false),canCreate=useRef(Boolean(messageId&&allowCreate));
 const item=data?.list.items.find(i=>i.messageId===selected);
 // Consume only a resolved request. Cancelling a new plan or losing access keeps the original draft.
 const [consumed,setConsumed]=useState(false);
 useEffect(()=>{
  if(!consumed&&item&&item.messageId===messageId&&!initialTitle&&onConsumed){setConsumed(true);onConsumed();}
 },[consumed,item,messageId,initialTitle,onConsumed]);
 const load=useCallback(async()=>{
  if(writing.current)return;
  const token=++generation.current;
  try{
   const result=await readSnapshot({roomId,messageId:selected},canCreate.current);
   if(generation.current!==token)return;
   const selectedItem=result.list.items.find(i=>i.messageId===selected);
   if(selectedItem){
    canCreate.current=false;
    // Keep the current target stable while a time boundary changes another target's urgency.
    setIndex(previous=>previous??firstOpen(selectedItem));
   }
   setError('');setData(result);
  }catch(e){
   if(generation.current===token){
    setData(undefined);setError(errors[(e as Error).message]??'未能读取跟进，请刷新后重试。');
   }
  }
 },[roomId,selected]);
 useEffect(()=>{
  void load();
  const refresh=()=>void load();
  window.addEventListener('focus',refresh);
  return ()=>{generation.current++;window.removeEventListener('focus',refresh);};
 },[load]);
 useEffect(()=>{
  if(!data||busy)return;
  const next=nextReview(item?[item]:data.list.items,data.checkedAt);
  if(!Number.isFinite(next))return;
  const timer=window.setTimeout(load,Math.max(10,Math.min(2_000_000_000,next-Date.now()+10)));
  return ()=>window.clearTimeout(timer);
 },[data,busy,item,load]);
 const navigate=(target?:Selection)=>{
  if(writing.current)return;
  generation.current++;setData(undefined);setError('');setIndex(target?.index);setSelected(target?.messageId);canCreate.current=false;
 };
 const save=async(action:FollowupAction)=>{
  if(!selected||!data||writing.current)return;
  writing.current=true;setBusy(true);setError('');
  const token=++generation.current;
  try{
   const checkedAt=Date.now();
   const result=await api.changeBusinessFollowup({roomId,messageId:selected,expectedRevision:item?.revision??0,action});
   window.dispatchEvent(new Event('business-followups-changed'));
   if(token!==generation.current)return;
   const updated=result.item;
   if(updated.roomId!==roomId||updated.messageId!==selected)throw Error('followup_scope_denied');
   canCreate.current=false;
   setData({...data,checkedAt,list:{...data.list,items:[updated,...data.list.items.filter(i=>i.messageId!==selected)]}});
   if(action.kind==='create'){
    setIndex(firstOpen(updated));
    if(selected===messageId&&onConsumed){setConsumed(true);onConsumed();}
   }
   if(action.kind==='add')setIndex(updated.outcomes.length-1);
   if(action.kind==='update')setIndex(action.index);
  }catch(e){
   if(token!==generation.current)return;
   const code=(e as Error).message;
   if(code!=='followup_invalid'&&code!=='followup_limit'){canCreate.current=false;setData(undefined);}
   setError(errors[code]??'未能确认保存结果，请先刷新核对。');
  }finally{
   writing.current=false;
   if(token===generation.current)setBusy(false);
  }
 };
 const current=item&&index!==undefined&&item.outcomes[index]?index:item?firstOpen(item):0;
 return <Modal className="business-followup" title={selected?'跟进这件事':'我的跟进'} onClose={onClose}>
  <div className="bf-grid">
   <div className="bf-heading">
    {selected&&<button type="button" className="text-button" disabled={busy} onClick={()=>navigate()}><ArrowLeft size={15}/>我的跟进</button>}
    <p>仅自己可见，不会自动发消息或改变原工作。</p>
    <button type="button" className="icon-button" aria-label="刷新跟进" disabled={busy} onClick={load}><RefreshCw size={16}/></button>
   </div>
   {error&&<p role="alert" className="flow-error">{error}</p>}
   {!data&&!error&&<p role="status">正在核对原消息和跟进记录…</p>}
   {data?.list.limited&&data.list.items.length>0&&<p role="status">有些来源暂时无法核实，仅显示可读取的跟进。</p>}
   {data?.source&&<details className="bf-source"><summary>原消息 · {data.source.slice(0,50)}</summary><div>{data.source}</div></details>}
   {item&&initialTitle&&!consumed&&selected===messageId&&<p role="status">原消息已有跟进。新内容已留在输入框，现有目标未修改。</p>}
   {data&&(!selected?<FollowupListView list={data.list} select={navigate}/>:item?
    <Detail key={JSON.stringify([item.id,item.revision,item.signal,current])} item={item} index={current} select={setIndex} busy={busy} save={save}/>:
    <PlanForm save={save} busy={busy} initialTitle={initialTitle} cancel={onClose}/>)}
  </div>
 </Modal>;
}
