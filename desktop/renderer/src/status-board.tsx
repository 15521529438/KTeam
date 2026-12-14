import {useEffect,useMemo,useRef,useState} from 'react';
import {Activity,ArrowRight,ArrowUpRight,ChevronDown,ChevronLeft,ChevronRight,CircleCheck,CirclePause,CircleAlert,Expand,Inbox,Layers,Orbit,Waypoints,Minimize2,Network,Pause,Play,Radar,RefreshCw,UsersRound,X} from 'lucide-react';
import type {StatusBoardSnapshot} from '../../../src/protocol/status-board';
import {commandKinds,commandRooms,orderedWork,entryTime,stationsFor,type CommandKind,type CommandRoute,type CommandEntry} from '../../../src/protocol/command-map';
import {api,type Bot,type Room} from './api';
import {Avatar} from './avatar';
import {CommandChart,category,type Sector} from './command-chart';
import {useRoutes} from './use-command-routes';
import './status-board.css';

interface Context {
 rooms:Room[];
 bots:Bot[];
 initialRoom?:string;
 revision?:number;
 onOpenRoom:(roomId:string)=>void;
 onInbox:()=>void;
}
const metricIcons = {inProgress:Activity,completed:CircleCheck,blocked:CircleAlert,needsYou:Inbox,inactive:CirclePause};
const timeFormat=new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
function workDate(entry:CommandEntry) {
 const value=entryTime(entry);
 if(!value||!Number.isFinite(Date.parse(value)))return null;
 const date=new Date(value);
 return <time dateTime={value} title={date.toLocaleString('zh-CN')}>{timeFormat.format(date)}</time>;
}

function sectorsFor(snapshot:StatusBoardSnapshot|undefined, rooms:Room[], filter?:CommandKind):Sector[] {
 const visible = new Map(rooms.filter(room=>room.kind!=='peer').map(room=>[room.roomId,room]));
 const groups:Sector[] = (snapshot ? commandRooms(snapshot,filter) : []).map(record=>{
  const room=visible.get(record.roomId);
  return {...record,room,title:room?.title||record.title};
 });
 if (!filter) {
  const existing=new Set(groups.map(group=>group.roomId));
  for (const room of visible.values()) {
   if(room.kind==='group'&&!existing.has(room.roomId))groups.push({room,roomId:room.roomId,title:room.title,key:'room:'+room.roomId,entries:[]});
  }
 }
 return groups;
}

function Metrics({snapshot,filter,choose}:{snapshot?:StatusBoardSnapshot;filter?:CommandKind;choose:(kind?:CommandKind)=>void}) {
 const counts=snapshot?.numbers;
 const total=commandKinds.reduce((sum,key)=>sum+(counts?.[key]??0),0);
 return <div className="cr-metrics" role="group" aria-label="关键数字">
  <button aria-pressed={!filter} onClick={()=>choose()}><span><Layers size={15}/>全部工作</span><strong>{counts?total:'—'}</strong></button>
  {commandKinds.map(kind=>{
   const Icon=metricIcons[kind],count=counts?.[kind];
   return <button key={kind} disabled={count===undefined} data-tone={kind} aria-pressed={filter===kind}
     onClick={()=>choose(filter===kind?undefined:kind)}>
     <span><Icon size={15}/>{category[kind]}</span><strong>{count??'—'}</strong>
     {total>0&&<i style={{width:((count??0)/total)*100+'%'}}/>}
   </button>;
  })}
 </div>;
}

function Queue({sectors,selected,choose,filter,onReset,onPreview,limited,unavailable}:{
 limited?:boolean;unavailable?:boolean;
 onPreview:(sector?:Sector,entry?:CommandEntry)=>void;sectors:Sector[];selected?:string;choose:(entry:CommandEntry,sector:Sector)=>void;filter?:CommandKind;onReset:()=>void}) {
 const entries=useMemo(()=>orderedWork(sectors),[sectors]);
 return <section className="cr-queue">
  <header><h2>{filter?category[filter]:'近期工作'} <small>{entries.length}</small></h2>
   {limited&&<small className="cr-limit">按近期记录统计，每类最多展示 50 条</small>}
   {filter&&<button onClick={onReset}>清除筛选 <X size={13}/></button>}
  </header>
  <div className="cr-scroll" key={filter??"all"}>
   {!entries.length?<p className="cr-note">{unavailable?'部分来源无法核对，请刷新后查看工作明细。':filter?'快照中没有'+category[filter]+'的工作。':'快照中暂无工作。'}</p>:
    entries.map(({entry,sector})=><button className="cr-row" key={entry.key} data-tone={entry.kind} aria-pressed={selected===entry.key}
      onPointerEnter={()=>onPreview(sector,entry)} onPointerLeave={()=>onPreview()} onClick={()=>choose(entry,sector)}>
     <span><i/>{category[entry.kind]}</span>
     <strong>{entry.item.memberName||'未关联成员'}</strong>
     <span>{sector.title}</span>
     <span>{entry.item.activity&&entry.item.activity+' · '}{entry.item.label}{'title' in entry.item&&entry.item.title?' · '+entry.item.title:''}</span>
     {workDate(entry)??<ArrowUpRight size={14}/>}
    </button>)}
  </div>
 </section>;
}

export function StatusBoardResults({snapshot,error,rooms,bots,initialRoom,revision,onOpenRoom,onInbox}: Context & {snapshot?:StatusBoardSnapshot;error?:string}) {
 const [filter,setFilter]=useState<CommandKind>();
 const [target,setTarget]=useState<{sector:string;station?:string;entry?:string;at?:string}>();
 const chosen=target?.at===snapshot?.ranAt?target?.entry:undefined;
 const sectors=useMemo(()=>sectorsFor(snapshot,rooms,filter),[snapshot,rooms,filter]);
 const botMap=useMemo(()=>new Map(bots.map(bot=>[bot.id,bot])),[bots]);
 const sector=sectors.find(group=>group.key===target?.sector)
  ??sectors.find(group=>group.roomId===initialRoom&&group.room?.kind==='group'&&group.entries.length)
  ??sectors.find(group=>group.room?.kind==='group'&&group.entries.some(e=>e.kind==='inProgress'))
  ??sectors.find(group=>group.room?.kind==='group'&&group.entries.length)
  ??sectors.find(group=>group.room?.kind==='group'&&snapshot?.origins?.some(item=>item.roomId===group.roomId))
  ??sectors.find(group=>group.entries.length)??sectors.find(group=>group.roomId===initialRoom)??sectors[0];
 const {routes:allRoutes,newRoutes,jobBots,loading,failed}=useRoutes(sector,snapshot,revision);
 const [sky,setSky]=useState(false);
 const [preview,setPreview]=useState<string>();
 const stationKey=(entry:CommandEntry)=>{
  const bot=entry.item.botId??('jobId' in entry.item?jobBots?.get(entry.item.jobId):undefined);
  return bot?'bot:'+bot:entry.key;
 };
 const stations=useMemo(()=>{
  if(!sector)return [];
  const entries=sector.entries.map(entry=>{
   const item=entry.item;
   const botId=!item.botId&&'jobId' in item?jobBots?.get(item.jobId):undefined;
   return botId?{...entry,item:{...item,botId}}:entry;
  });
  let nodes=stationsFor({...sector,entries},botMap);
  // A historical item without an identity is work, not another copy of a member.
  if(sector.room?.memberAgentIds?.length||sector.room?.botId){
   const detached=nodes.filter(n=>!n.botId);
   if(detached.length>0){
    nodes=nodes.filter(n=>n.botId);
    nodes.push({key:'unassigned',name:'未关联成员',entries:detached.flatMap(n=>n.entries)});
   }
  }
  // Keep the same actors in place as a handoff moves from waiting to review.
  if(nodes.length<=6&&sector.room?.memberAgentIds){
   const senders=new Set(allRoutes.filter(r=>r.kind==='request').map(r=>r.from));
   const order=new Map(sector.room.memberAgentIds.map((id,index)=>[id,index]));
   const rank=(id?:string)=>id?(senders.has(id)?-1:(order.get(id)??Infinity)):Infinity;
   nodes.sort((a,b)=>rank(a.botId)-rank(b.botId));
  }
  return nodes;
 },[sector,botMap,allRoutes,jobBots]);
 const focused=sector?.key===target?.sector?stations.find(node=>
  (node.key===target?.station&&(!!node.botId||target?.at===snapshot?.ranAt))||(target?.station!==undefined&&node.entries.some(e=>e.key===chosen))):undefined;
 const rollup=focused?.entries??sector?.entries??[];
 const current=rollup.find(entry=>entry.key===chosen)??rollup.find(entry=>entry.kind==='inProgress')??rollup[0];
 const routes=useMemo(()=>focused ? allRoutes.filter(r=>r.from===focused.botId||r.to===focused.botId) : allRoutes,[allRoutes,focused?.key]);
 // Store message IDs, never list offsets. A new receipt can arrive during replay.
 const [playback,setPlayback]=useState<{ids:string[];index:number;mode:'play'|'pause'|'inspect';serial:number}>();
 const [peek,setPeek]=useState<CommandRoute>();
 const serial=useRef(0);
 const selected=playback?routes.find(r=>r.messageId===playback.ids[playback.index]):undefined;
 const live=newRoutes?.find(r=>routes.includes(r));
 useEffect(()=>{
  if(live)setPlayback(current=>current?.mode==='inspect'?undefined:current);
 },[live]);
 const route=selected??live??routes.find(r=>r===peek);
 const playing=!!selected&&playback?.mode==='play';
 const history=useRef<HTMLDivElement>(null);
 const stop=()=>{setPlayback(undefined);setPeek(undefined);setPreview(undefined);};
 const inspect=(index:number)=>{
  if(!routes[index])return;
  setPeek(undefined);
  setPlayback({ids:[routes[index].messageId],index:0,mode:'inspect',serial:++serial.current});
 };
 const play=()=>{
  setPeek(undefined);
  if(selected&&playback&&playback.mode!=='inspect'){
   setPlayback({...playback,mode:playing?'pause':'play'});
  }else if(routes.length){
   setPlayback({ids:routes.map(r=>r.messageId).reverse(),index:0,mode:'play',serial:++serial.current});
  }
 };
 const finish=()=>{
  setPlayback(value=>{
   if(value!==playback||!value||value.mode!=='play')return value;
   const next=value.index+1;
   return next<value.ids.length?{...value,index:next}:{...value,mode:'inspect'};
  });
 };
 useEffect(()=>{if(playback&&!selected)setPlayback(undefined);},[playback,selected]);
 useEffect(()=>{
  const list=history.current;
  const marked=list?.querySelector<HTMLElement>('[aria-pressed=true]');
  if(!list||!marked||(!selected&&!live))return;
  const top=marked.offsetTop-list.scrollTop;
  if(top<0)list.scrollTop+=top;
  else if(top+marked.offsetHeight>list.clientHeight)list.scrollTop+=top+marked.offsetHeight-list.clientHeight;
 },[selected?.messageId,live?.messageId]);
 const name=(id:string)=>botMap.get(id)?.name.replace(/ · KTeam .+$/,'')||'成员';
 const changeFilter=(kind?:CommandKind)=>{setFilter(kind);setTarget(undefined);stop();};
 const select=(key:string,station?:string,entry?:string)=>{stop();setTarget({sector:key,station,entry,at:snapshot?.ranAt});};
 const open=sector?.room?()=>onOpenRoom(sector.roomId):undefined;
 const inbox=rollup.some(({item})=>'kind' in item&&['approval','question'].includes(item.kind));
 const position=rollup.findIndex(entry=>entry.key===current?.key);
 const browse=(direction:number)=>{
  const entry=rollup[position+direction];
  if(sector&&entry)select(sector.key,focused?.key,entry.key);
 };
 return <>
  {error&&<p className="cr-warning" role="alert">{error}{snapshot&&'，仍显示上次保存的结果。'}</p>}
  {snapshot&&!snapshot.run.ok&&<p className="cr-warning" role="alert">刷新未完成，{snapshot.run.failures.map(failure=>failure.source==='teams'?'团队':'成员').join('、')}读取失败。以下为本次可用结果。</p>}
  {snapshot&&commandKinds.some(kind=>!snapshot.blocks[kind]||snapshot.numbers[kind]==null)&&<p className="cr-warning" role="status">这是旧版快照，手动刷新后可查看正常交付和其他状态。</p>}
  <Metrics snapshot={snapshot} filter={filter} choose={changeFilter}/>
  <div className="cr-layout">
   <section className="cr-map">
    <header>
     <h2><Network size={16}/>协作地图</h2>
     <div className="cr-modes">
      <button aria-pressed={!sky} onClick={()=>setSky(false)}><Waypoints size={13}/>流转</button>
      <button aria-pressed={sky} onClick={()=>setSky(true)}><Orbit size={13}/>星图</button>
     </div>
     {sector&&<label className="cr-select">
      <select aria-label="切换地图会话" value={sector.key} onChange={event=>select(event.target.value)}>
       {sectors.map(group=><option key={group.key} value={group.key}>{group.title}{group.entries.length?' · '+group.entries.length:''}</option>)}
      </select><ChevronDown size={14}/>
     </label>}
    </header>
    {sector&&stations.length?<CommandChart key={sector.key} sector={sector} stations={stations} bots={botMap}
      selectedEntry={current?.key} sky={sky} playing={playing} paused={playback?.mode==='pause'} replayId={playback?.serial??0} live={!!live&&!selected} newRoutes={newRoutes}
      onFinish={finish} onPlay={play} onSeek={inspect} preview={preview}
      routes={routes} route={route} focus={focused?.key} onFocus={station=>select(sector.key,station)} onOpen={open}/>:
     <div className="cr-empty"><Radar size={44} strokeWidth={1.1}/>
      {filter?<button onClick={()=>changeFilter()}>此分类暂无节点，查看全部工作</button>:<span>{snapshot?'暂无可展示的协作节点':'手动刷新后查看团队工作与交接'}</span>}</div>}
   </section>
   <aside className="cr-details" aria-label="协作详情">
    <header key={focused?.key??sector?.key}>
     {focused?.botId?<Avatar {...botMap.get(focused.botId)} id={focused.botId} name={focused.name} front/>:<UsersRound size={22}/>}
     <div><h2>{focused?.name??sector?.title??'协作详情'}</h2>
      <p>{focused?sector?.title:(stations.length+' 个节点 · '+rollup.length+' 项工作')}</p>
     </div>
     {focused&&sector&&<button aria-label="取消聚焦" onClick={()=>select(sector.key)}><X size={16}/></button>}
    </header>
    {rollup.length>1&&<div className="cr-breakdown" aria-label="工作分布">
     {commandKinds.map(kind=>{
      const items=rollup.filter(row=>row.kind===kind);
      return items.length&&sector?<button key={kind} data-tone={kind} aria-pressed={current?.kind===kind}
       onClick={()=>select(sector.key,focused?.key,items[0]!.key)}>{category[kind]} {items.length}</button>:null;
     })}
    </div>}
    {current?<section className="cr-card" data-tone={current.kind}>
     <div className="cr-card-head">
      <strong>{current.item.label}</strong>
      {rollup.length>1&&<div className="cr-stepper">
       <button aria-label="上一项工作" disabled={position<=0} onClick={()=>browse(-1)}><ChevronLeft size={14}/></button>
       <small>{position+1} / {rollup.length}</small>
       <button aria-label="下一项工作" disabled={position>=rollup.length-1} onClick={()=>browse(1)}><ChevronRight size={14}/></button>
      </div>}
     </div>
     {((!focused&&current.item.memberName)||current.item.activity)&&<p>{[!focused&&current.item.memberName,current.item.activity].filter(Boolean).join(' · ')}</p>}
     {'title' in current.item&&current.item.title&&<p>{current.item.title}</p>}
     {entryTime(current)&&<p className="cr-time">{current.item.finishedAt?'结束于':'创建于'} {workDate(current)}</p>}
    </section>:snapshot&&<p className="cr-note cr-no-work">{filter?'此成员暂无该类工作。':'快照中暂无关联工作。'}</p>}
    <div className="cr-actions">
     {inbox&&<button onClick={onInbox}>前往收件箱 <Inbox size={14}/></button>}
     {open&&<button onClick={open}>打开会话 <ArrowUpRight size={14}/></button>}
    </div>
    <div className="cr-route-heading"><h2>交接记录{routes.length>0&&<small> {routes.length}</small>}</h2>
     {routes.length>0&&<button aria-label={playing?'暂停回放':'回放交接'} onClick={play}>{playing?<Pause size={13}/>:<Play size={13}/>} {playing?'暂停':'回放'}</button>}
    </div>
    {selected&&<button className="cr-replaying" onClick={stop}>
     <span>{routes.length-routes.indexOf(selected)} / {routes.length}　{selected.kind==='request'?'派发':'回传'}</span>查看全部路径 <X size={12}/>
    </button>}
    {routes.length>0?<div className="cr-history" ref={history}>
     {routes.map(({from,to,kind,messageId},index)=><button key={messageId} data-tone={kind} aria-pressed={route?.messageId===messageId||!!live&&!selected&&!!newRoutes?.includes(routes[index])}
       onPointerEnter={()=>{if(!selected)setPeek(routes[index]);}} onPointerLeave={()=>setPeek(undefined)}
       onClick={()=>inspect(index)}>
      <span>{kind==='request'?'派发':'回传'}</span><strong>{name(from)}</strong><ArrowRight size={13}/><strong>{name(to)}</strong>
     </button>)}
    </div>:<p className="cr-note" role="status">{loading?'正在读取交接记录…':failed?'暂时无法核对交接，请手动刷新。':focused?'此节点暂无可核对的交接。':'此会话暂无可核对的交接。'}</p>}
   </aside>
   <Queue sectors={sectors} unavailable={snapshot?.run.ok===false} limited={snapshot?.limited} selected={current?.key} choose={(entry,group)=>select(group.key,stationKey(entry),entry.key)}
    onPreview={(group,entry)=>setPreview(group?.key===sector?.key&&entry?stationKey(entry):undefined)}
    filter={filter} onReset={()=>changeFilter()}/>
  </div>
 </>;
}

export function StatusBoardPage({onClose,...context}:Context & {onClose:()=>void}) {
 const [snapshot,setSnapshot]=useState<StatusBoardSnapshot>();
 const [loading,setLoading]=useState(true),[refreshing,setRefreshing]=useState(false),[error,setError]=useState('');
 const [expanded,setExpanded]=useState(false);
 const refreshPending=useRef(false);
 useEffect(()=>{
  let active=true;
  void api.statusBoard().then(view=>{
   if(active&&'ranAt' in view)setSnapshot(view);
  }).catch(()=>{if(active)setError('读取团队指挥室失败');})
   .finally(()=>{if(active)setLoading(false);});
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
   setError('刷新团队指挥室失败');
  } finally {
   refreshPending.current=false;
   setRefreshing(false);
  }
 };
 return <section className="status-board-page" data-expanded={expanded} aria-label="团队指挥室"
   onKeyDown={event=>{if(event.key==='Escape'&&expanded)setExpanded(false);}}>
  <header className="cr-top drag">
   <h1><Radar size={21}/>团队指挥室</h1>
   {snapshot&&<span className="cr-meta">{snapshot.numbers.teams??'—'} 个团队 · {snapshot.numbers.workingMembers} 位成员工作中</span>}
   {snapshot&&<span>快照 <time dateTime={snapshot.ranAt}>{new Date(snapshot.ranAt).toLocaleString('zh-CN')}</time></span>}
   <button disabled={loading||refreshing} onClick={()=>void refresh()}><RefreshCw size={14} className={refreshing?'spinner':''}/>{refreshing?'正在刷新…':'手动刷新'}</button>
   <button aria-label={expanded?'退出全屏地图':'全屏地图'} onClick={()=>setExpanded(!expanded)}>{expanded?<Minimize2 size={16}/>:<Expand size={16}/>}</button>
   <button aria-label="关闭团队指挥室" onClick={onClose}><X size={18}/></button>
  </header>
  {loading?<p className="cr-note" role="status">正在读取上次结果…</p>:<>
   {!snapshot&&!error&&<p className="cr-warning" role="status">{refreshing?'正在生成快照…':'点击“手动刷新”生成第一份工作快照。'}</p>}
   <StatusBoardResults {...context} snapshot={snapshot} error={error}/>
  </>}
 </section>;
}
