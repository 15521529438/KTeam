import React,{useEffect,useRef,useState} from 'react';
import {RefreshCw,X} from 'lucide-react';
import type {StatusBoardSnapshot} from '../../../src/protocol/status-board';
import {api} from './api';
import './status-board.css';

type BoardItem = StatusBoardSnapshot['blocks'][keyof StatusBoardSnapshot['blocks']][number];

function BoardList({title,items}:{title:string;items:BoardItem[]}) {
 return <section className="status-board-card">
  <h2>{title}</h2>
  {items.length===0?<p className="form-note">暂无记录</p>:<ul>{items.map((item,index)=>
   <li key={'jobId' in item?item.jobId:index}>
    <strong>{item.label}</strong>
    {(item.roomTitle||item.memberName)&&<small>{[item.roomTitle,item.memberName].filter(Boolean).join(' · ')}</small>}
    {'title' in item&&item.title&&<small>{item.title}</small>}
   </li>)}</ul>}
 </section>;
}

export function StatusBoardResults({snapshot,error}:{snapshot?:StatusBoardSnapshot;error?:string}) {
 return <>
  {error&&<p className="error-banner" role="alert">{error}{snapshot&&'，仍显示上次保存的结果。'}</p>}
  {snapshot&&<>
   <p className="form-note">上次刷新 <time dateTime={snapshot.ranAt}>{new Date(snapshot.ranAt).toLocaleString('zh-CN')}</time></p>
   {!snapshot.run.ok&&<p className="error-banner" role="alert">刷新未完成：{snapshot.run.failures.map(failure=>failure.source==='teams'?'团队':'成员').join('、')}读取失败。以下为本次可用结果。</p>}
   {snapshot.limited&&<p className="form-note">工作记录读取有上限，每组最多展示 50 条。</p>}
   <div className="status-board-grid">
    <BoardList title="进行中" items={snapshot.blocks.inProgress}/>
    <BoardList title="受阻" items={snapshot.blocks.blocked}/>
    <BoardList title="等你批准" items={snapshot.blocks.needsYou}/>
    <section className="status-board-card">
     <h2>关键数字</h2>
     <dl>{([
      ['进行中',snapshot.numbers.inProgress],['受阻',snapshot.numbers.blocked],['等你批准',snapshot.numbers.needsYou],
      ['正在工作的成员',snapshot.numbers.workingMembers],['团队',snapshot.numbers.teams??'—'],
     ] as const).map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    </section>
   </div>
  </>}
 </>;
}

export function StatusBoardPage({onClose}:{onClose:()=>void}) {
 const [snapshot,setSnapshot]=useState<StatusBoardSnapshot>();
 const [loading,setLoading]=useState(true),[refreshing,setRefreshing]=useState(false),[error,setError]=useState('');
 const refreshPending=useRef(false);
 useEffect(()=>{
  let active=true;
  void (async()=>{
   try {
    const view=await api.statusBoard();
    if(active&&'ranAt' in view)setSnapshot(view);
   } catch {
    if(active)setError('读取状态板失败');
   } finally {
    if(active)setLoading(false);
   }
  })();
  return ()=>{active=false;};
 },[]);
 const refresh=async()=>{
  if(loading||refreshPending.current)return;
  refreshPending.current=true;
  setRefreshing(true);
  setError('');
  try {
   setSnapshot(await api.refreshStatusBoard());
  } catch {
   setError('刷新状态板失败');
  } finally {
   refreshPending.current=false;
   setRefreshing(false);
  }
 };
 return <section className="status-board-page" aria-label="团队状态板">
  <header>
   <h1>团队状态板</h1>
   <div className="status-board-actions">
    <button type="button" className="secondary" disabled={loading||refreshing} onClick={()=>void refresh()}><RefreshCw size={15}/>{refreshing?'正在刷新…':'手动刷新'}</button>
    <button type="button" className="icon-button" aria-label="关闭状态板" onClick={onClose}><X size={19}/></button>
   </div>
  </header>
  {loading?<p role="status">正在读取上次结果…</p>:!snapshot&&!error&&<p role="status">{refreshing?'正在生成快照…':'点击“手动刷新”生成第一份快照。'}</p>}
  <StatusBoardResults snapshot={snapshot} error={error}/>
 </section>;
}
