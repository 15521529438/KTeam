import {InboxEntry,InboxToolbar,type ChangeInbox} from './inbox';
import {useEffect,useId,useRef,useState,type ReactNode} from 'react';
import {ArrowRight,RefreshCw,Eye,AlertCircle} from 'lucide-react';
import {api,explain} from './api';
const status:Record<string,string>={suggested:'建议关注',working:'正在处理',needs_input:'需要你回复',ready:'有结果待核对',failed:'出现问题',unknown:'结果待核对'};
export function AttentionInbox({children,onOpen,needsError,needsLoaded,onRetry}:{children:ReactNode;needsError:string;needsLoaded:boolean;onRetry:()=>void;onOpen:(value:any)=>void}){
 const [tab,setTab]=useState('needs'),id=useId();const tabs=['needs','attention'];
 return <div className="attention-inbox"><div className="workspace-tabs" role="tablist" aria-label="收件箱分类">{tabs.map((value,index)=><button key={value} role="tab" id={id+'-'+value} aria-controls={id+'-panel'} tabIndex={tab===value?0:-1} aria-selected={tab===value} onKeyDown={event=>{const next=event.key==='Home'?0:event.key==='End'?1:event.key==='ArrowRight'?(index+1)%2:event.key==='ArrowLeft'?(index+1)%2:undefined;if(next===undefined)return;event.preventDefault();setTab(tabs[next]);document.getElementById(id+'-'+tabs[next])?.focus();}} onClick={()=>setTab(value)}>{value==='needs'?'需要处理':'小K关注'}</button>)}</div><div role="tabpanel" id={id+'-panel'} aria-labelledby={id+'-'+tab}>{tab==='needs'?<>{needsError&&<p className="flow-error" role="alert">待办读取未完成：{needsError}。已有记录保留。<button className="text-button" onClick={onRetry}>重试读取</button></p>}{!needsLoaded&&!needsError?<p role="status">正在读取待办…</p>:children}</>:<AttentionWorkbench onOpen={onOpen}/>}</div></div>;
}
export function AttentionWorkbench({onOpen}:{onOpen:(value:any)=>void}){
 const [facts,setFacts]=useState<any>();
 const [data,setData]=useState<any>(),[error,setError]=useState(''),[loading,setLoading]=useState(false),[opening,setOpening]=useState<string>(),[filter,setFilter]=useState('all'),[page,setPage]=useState(0),generation=useRef(0),alive=useRef(true);
 const load=async()=>{const current=++generation.current;setLoading(true);setError('');setFacts(undefined);
 void api.workFacts?.().then(v=>{if(alive.current&&current===generation.current)setFacts(v);}).catch(()=>{if(alive.current&&current===generation.current)setFacts({incomplete:true,items:[]});});
 try{const value=await api.assistantWorkbench();if(alive.current&&current===generation.current){setData(value);setPage(0);}}catch(error){if(alive.current&&current===generation.current)setError(explain(error));}finally{if(alive.current&&current===generation.current)setLoading(false);}};
 useEffect(()=>{alive.current=true;void load();return()=>{alive.current=false;generation.current++;};},[]);
 const open=async(item:any)=>{const current=generation.current;setOpening(item.id);setError('');try{const value=await api.locateAttention({id:item.id,expectedRevision:item.revision,...(item.kind==='pending-send'?{expectedHash:item.intentHash}:{})});if(alive.current&&current===generation.current){if(item.inbox&&!item.inbox.read)await api.changeInbox({action:'read',collection:'attention',items:[item.inbox]});if(alive.current&&current===generation.current)onOpen(value);}}catch(error){if(alive.current&&current===generation.current)setError(explain(error));}finally{if(alive.current&&current===generation.current)setOpening(undefined);}};
 const change:ChangeInbox=async(action,items,collection='attention')=>{generation.current++;try{await api.changeInbox({action,items,collection});}finally{await load();}};
 const items=(data?.items??[]).filter((item:any)=>filter==='all'||item.priority===filter),failures=(data?.coverage??[]).filter((item:any)=>item.state!=='ok'),count=Math.max(1,Math.ceil(items.length/20));
 return <section className="attention-workbench" aria-label="小K关注工作台"><header><div><p>打开来源，核对关注项和下一步建议。</p></div><button className="icon-button" aria-label="刷新关注记录" disabled={loading||!!opening} onClick={()=>void load()}><RefreshCw size={17}/></button></header>
 {error&&<p className="flow-error" role="alert">读取未完成：{error}。已有记录保留，请重试。</p>}{!data&&loading&&<p role="status">正在读取关注记录…</p>}
 {facts?.incomplete&&<p role="status">部分工作暂时无法核实，恢复连接后请刷新。</p>}
 {!!facts?.items?.length&&<details open><summary>协作进展 · {facts.items.length} 项</summary>
 {facts.items.map((f:any)=><article className="attention-item" key={f.version}><strong>{f.title} · {f.status}</strong>
 <p>{f.next}{f.required?' · 已收 '+f.confirmed+'/'+f.required:''}</p>
 {f.limit!=null&&<small>请求 {f.calls}/{f.limit} · 终审保留 {f.held} · 待核实 {f.unknown}
 {f.nextCheckAt?' · 下次核对 '+new Date(f.nextCheckAt).toLocaleString():''}</small>}
 <button type="button" className="text-button" disabled={!!opening} onClick={async()=>{
  const n=generation.current;setOpening(f.id);try{const v=await api.locateWorkFact({id:f.id,version:f.version,roomId:f.roomId});
   if(alive.current&&n===generation.current)onOpen(v);
  }catch{await load();setError('工作或访问权限已变化，已重新核对。');}finally{if(alive.current)setOpening(undefined);}
 }}>{f.kind==='project'?'打开项目所在群':'回到原工作'}</button></article>)}</details>}
 {data&&<><div className="attention-health"><span>{!data.configured?'尚未创建小K助理':data.enabled?'主动关注已开启':'主动关注已暂停'}</span>{data.health?.at&&<time>最近检查 {new Date(data.health.at).toLocaleString('zh-CN')}</time>}</div>{(failures.length>0||data.health?.state==='unavailable')&&<p className="attention-warning" role="status"><AlertCircle size={15}/>部分来源暂未核实，不能据此认为没有待办。{data.hiddenSources>0?' 不再有权访问的来源已隐藏。':''}</p>}{data.limited&&<p className="form-note">关注记录最多 200 项，待核对发送最多 100 项；部分来源未能完整显示。</p>}
 <InboxToolbar items={data.items} onChange={change} collection="attention"/>{data.items.length>0&&<div className="attention-filters" role="group" aria-label="关注优先级">{[['all','全部'],['now','现在需要我'],['later','可稍后']].map(([value,label])=><button key={value} className="secondary" aria-pressed={filter===value} disabled={!!opening||loading} onClick={()=>{setFilter(value);setPage(0);}}>{label}</button>)}</div>}
 {items.slice(page*20,(page+1)*20).map((item:any)=><InboxEntry key={item.id} item={item} onChange={change} collection="attention"><article className="attention-item"><div><small>{item.priority==='now'?'现在需要我':'可稍后'} · {status[item.status]??'状态待核对'}</small><time>{item.observedAt?new Date(item.observedAt).toLocaleString('zh-CN'):'时间未上报'}</time></div><h4>{item.title}</h4><p>{item.reason}</p><p className="attention-next"><strong>下一步</strong>{item.nextStep||'先核对原始来源。'}</p>{item.sourceChanged&&<p className="form-note">来源已有变化，这是一条历史观察，请先核对当前事实。</p>}<footer><span>来源：{item.sourceTitle}</span><button className="text-button" disabled={!!opening||loading} onClick={()=>void open(item)}>{opening===item.id?'正在核对…':item.kind==='pending-send'?'查看发送状态':item.hasMessage?'查看来源消息':'查看来源会话'}<ArrowRight size={14}/></button></footer></article></InboxEntry>)}
 {!items.length&&<div className="attention-empty"><Eye size={26}/><h4>{filter==='all'?'暂无可显示的关注记录':'此分类没有关注记录'}</h4></div>}
 {count>1&&<nav className="attention-pages" aria-label="关注记录分页"><button className="secondary" disabled={!page||!!opening||loading} onClick={()=>setPage(page-1)}>上一页</button><small>{page+1} / {count}</small><button className="secondary" disabled={page>=count-1||!!opening||loading} onClick={()=>setPage(page+1)}>下一页</button></nav>}</>}
 </section>;
}
