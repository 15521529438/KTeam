import {useEffect,useLayoutEffect,useRef,useState,useSyncExternalStore} from 'react';
import {ArrowRight,ChevronLeft,ChevronRight,Layers,Pause,Play,RadioTower} from 'lucide-react';
import {commandKinds,routeStations,type Station,type CommandKind,type CommandRoom,type CommandRoute} from '../../../src/protocol/command-map';
import type {Bot,Room} from './api';
import {CommandTerrain} from './command-terrain';
import {drawFlow,type Scene,type Point} from './command-flow';
import {Avatar} from './avatar';

export type Sector = CommandRoom & {room?: Room};
export const category:Record<CommandKind,string> = {inProgress:'进行中',blocked:'受阻',needsYou:'待处理',completed:'已交付',inactive:'其他状态'};
const capacity=6;
const starPositions=[
 [],[[.73,.46]],[[.2,.35],[.8,.56]],[[.5,.14],[.81,.64],[.19,.64]],
 [[.24,.2],[.76,.2],[.76,.72],[.24,.72]],
 [[.5,.14],[.84,.35],[.72,.74],[.28,.74],[.16,.35]],
 [[.31,.15],[.69,.15],[.84,.46],[.69,.74],[.31,.74],[.16,.46]],
];
const place=({x,y}:Point)=>({left:x*100+'%',top:y*100+'%'});
const duration=1850;

// The shell resolves both saved preferences and system changes. Canvas pixels
// can't inherit CSS, so observe only that resolved value while the map is open.
function watchTheme(notify:()=>void) {
 const observer=new MutationObserver(notify);
 observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-app-theme']});
 return ()=>observer.disconnect();
}
const lightTheme=()=>document.documentElement.dataset.appTheme!=='dark';

function FlowSurface({scene,flightId,track}:{scene:Scene;flightId:string;track:React.RefObject<HTMLDivElement|null>}) {
 const ref=useRef<HTMLCanvasElement>(null);
 const model=useRef(scene);
 const paint=useRef<(redraw:boolean)=>void>(undefined);
 const clock=useRef({id:flightId,elapsed:0});
 useLayoutEffect(()=>{
  const previous=model.current;
  model.current=scene;
  if(clock.current.id===flightId&&previous.playing===scene.playing&&previous.paused===scene.paused&&
     previous.light===scene.light&&previous.highlight===scene.highlight&&previous.sky===scene.sky&&previous.pins.length===scene.pins.length&&
     previous.routes===scene.routes&&previous.pins.every((p,i)=>p.key===scene.pins[i].key))return;
  if(clock.current.id!==flightId)clock.current={id:flightId,elapsed:0};
  paint.current?.(previous.light!==scene.light);
 });
 useEffect(()=>{
  const canvas=ref.current!;
  const ctx=canvas.getContext('2d');
  if(!ctx)return;
  const reduced=window.matchMedia('(prefers-reduced-motion: reduce)');
  const levels=new Map<string,number>();
  let w=0,h=0,visible=true,frame=0,timer=0,last=0,time=0;
  function cancel(){
   window.cancelAnimationFrame(frame);
   window.clearTimeout(timer);
   last=0;
  }
  function render(now:number){
   const state=model.current;
   const moving=!!state.route&&!state.paused&&clock.current.elapsed<duration;
   const gap=last?now-last:0;
   if(last&&gap<(moving||state.highlight?14:32)){frame=requestAnimationFrame(render);return;}
   const delta=Math.min(80,gap);
   last=now;
   time+=delta/1000;
   if(moving)clock.current.elapsed+=delta;
   const progress=reduced.matches?1:Math.min(1,clock.current.elapsed/duration);
   if(track.current&&state.route){
    const cursor=state.routes.findIndex(r=>r.messageId===state.route?.messageId);
    const part=state.routes.length-1-cursor;
    const travel=state.playing||state.paused?progress:1;
    const pos=state.routes.length>1?Math.max(0,(part-1+travel)/(state.routes.length-1)):progress;
    const stop=pos*100+'%';
    if(track.current.style.getPropertyValue('--travel')!==stop)track.current.style.setProperty('--travel',stop);
   }
   const phase=progress<.34?'send':progress<.73?'transfer':'receive';
   if(canvas.dataset.phase!==phase)canvas.dataset.phase=phase;
   drawFlow(ctx!,state,w,h,time,progress,levels,reduced.matches?1:delta/1000);
   if(state.playing&&progress>=1){
    if(reduced.matches)timer=window.setTimeout(()=>model.current.onFinish(),duration);
    else state.onFinish();
   }
   if(!reduced.matches)frame=requestAnimationFrame(render);
  }
  function update(){refresh(false);}
  function refresh(redraw:boolean){
   cancel();
   if(!visible||!w||!h||document.visibilityState!=='visible'||!document.hasFocus()){
    // A background window can still be visible. Repaint without advancing playback.
    if(w&&h&&(redraw||!time)){
     const progress=reduced.matches?1:Math.min(1,clock.current.elapsed/duration);
     drawFlow(ctx!,model.current,w,h,time,progress,levels,1);
    }
    return;
   }
   render(performance.now());
  }
  const resize=new ResizeObserver(([{contentRect:box}])=>{
   w=box.width;h=box.height;
   const ratio=Math.min(window.devicePixelRatio,2,Math.sqrt(1_800_000/Math.max(1,w*h)));
   canvas.width=Math.round(w*ratio);canvas.height=Math.round(h*ratio);
   ctx.setTransform(ratio,0,0,ratio,0,0);
   refresh(true);
  });
  const observer=new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;update();});
  resize.observe(canvas);observer.observe(canvas);
  reduced.addEventListener('change',update);
  window.addEventListener('focus',update);
  window.addEventListener('blur',update);
  document.addEventListener('visibilitychange',update);
  paint.current=refresh;
  return ()=>{
   paint.current=undefined;
   cancel();observer.disconnect();resize.disconnect();
   reduced.removeEventListener('change',update);
   window.removeEventListener('focus',update);
   window.removeEventListener('blur',update);
   document.removeEventListener('visibilitychange',update);
  };
 },[]);
 return <canvas className="cr-light" ref={ref} aria-hidden="true"/>;
}

function StationNode({station,bot,point,sky,focused,selectedEntry,endpoint,dim,onClick,onHover}:{
 station:Station;selectedEntry?:string;bot?:Bot;point:Point;sky:boolean;focused:boolean;endpoint?:'from'|'to';dim:boolean;
 onClick:()=>void;onHover:(key?:string)=>void;
}) {
 const first=station.entries.find(e=>e.key===selectedEntry)??station.entries.find(e=>e.kind==='inProgress')??station.entries[0];
 const kind=first?.kind;
 const kinds=commandKinds.filter(key=>station.entries.some(entry=>entry.kind===key));
 const summary=kinds.map(key=>category[key]+' '+station.entries.filter(entry=>entry.kind===key).length).join(' · ');
 const state=first?(first.item.memberName?first.item.label:category[first.kind]):'群成员';
 return <button type="button" className="cr-station" title={summary||undefined} data-tone={kind} data-end={endpoint}
    data-dim={dim} data-side={point.x<.5?'left':'right'} aria-pressed={focused}
    style={place(point)} onClick={onClick} onPointerEnter={()=>onHover(station.key)} onPointerLeave={()=>onHover()}
    onFocus={()=>onHover(station.key)} onBlur={()=>onHover()}>
  <span className="cr-orb">
   {station.botId?<Avatar {...bot} id={station.botId} name={station.name} front/>:<Layers size={18}/>}
   {kind&&<span className="cr-signals" aria-hidden="true">{kinds.map(k=><i key={k} data-tone={k}/>)}</span>}
  </span>
  <span className="cr-caption"><strong>{station.name}</strong><small>{state}{station.entries.length>1?' +'+(station.entries.length-1):''}</small></span>
  {!sky&&endpoint&&<ArrowRight size={14}/>}
 </button>;
}

function lane(index:number,count:number):Point {
 const left=Math.max(1,Math.floor(count/2));
 const side=index<left;
 const n=side?left:count-left;
 const row=side?index:index-left;
 return {x:side ? .232 : .768,y:.48+(row-(n-1)/2)*(n===2 ? .4 : .31)};
}

interface Props {
 sector:Sector;stations:Station[];bots:Map<string,Bot>;routes:CommandRoute[];route?:CommandRoute;
 selectedEntry?:string;focus?:string;onFocus:(key?:string)=>void;onOpen?:()=>void;sky:boolean;preview?:string;
 playing:boolean;paused:boolean;live:boolean;newRoutes?:CommandRoute[];replayId:number;onFinish:()=>void;
 onPlay:()=>void;onSeek:(index:number)=>void;
}
export function CommandChart({sector,stations,bots,routes,route,focus,selectedEntry,onFocus,onOpen,sky,preview,
 playing,paused,live,newRoutes,replayId,onFinish,onPlay,onSeek}:Props) {
 const light=useSyncExternalStore(watchTheme,lightTheme,()=>true);
 const track=useRef<HTMLDivElement>(null);
 const [page,setPage]=useState(0);
 const [hover,setHover]=useState<string>();
 const pages=Math.max(1,Math.ceil(stations.length/capacity));
 const index=stations.findIndex(node=>node.key===focus);
 const selectedPage=index<0?Math.min(page,pages-1):Math.floor(index/capacity);
 const slice=stations.slice(selectedPage*capacity,(selectedPage+1)*capacity);
 const crossPage=route&&[route.from,route.to].some(id=>!slice.some(node=>node.botId===id));
 const current=crossPage?0:selectedPage;
 const visible=crossPage?routeStations(stations,route).slice(0,capacity):slice;
 const hub={x:visible.length===1?(sky ? .26 : .66):.5,y:sky ? .46 : .48};
 const pins=visible.map(({key,botId},i)=>{
  const [x,y]=starPositions[visible.length][i];
  return {key,botId,...(sky?{x,y}:lane(i,visible.length))};
 });
 const shown=new Set(visible.map(node=>node.botId));
 const parallel=live&&newRoutes?newRoutes.filter(r=>r!==route&&routes.includes(r)&&shown.has(r.from)&&shown.has(r.to)).slice(0,5):[];
 const change=(page:number)=>{setPage(page);onFocus();};
 const highlight=hover??preview??focus;
 const pin=pins.find(p=>p.key===highlight);
 const related=new Set(routes.filter(r=>r.from===pin?.botId||r.to===pin?.botId).flatMap(r=>[r.from,r.to]));
 const name=(id:string)=>visible.find(n=>n.botId===id)?.name??'成员';
 const cursor=route?routes.findIndex(r=>r.messageId===route.messageId):-1;
 const step=routes.length-1-cursor;
 const at=route?.at&&Number.isFinite(Date.parse(route.at))?new Date(route.at).toLocaleTimeString('zh-CN',{hour12:false}):undefined;
 const caption=route?(route.kind==='request'?'派发':'回传'):undefined;
 return <div className="cr-field" data-sky={sky} data-transfer={route?.kind} role="group" aria-label="协作地图">
  <div className="cr-stage">
   {sky&&<CommandTerrain light={light} focusX={pin?.x}/>}
   <div className="cr-plot" data-zoom={!!focus&&!route}
     style={{transformOrigin:place(pins.find(p=>p.key===focus)??hub).left+' 50%'}}>
    <FlowSurface track={track} flightId={JSON.stringify([replayId,route?.messageId,live])}
      scene={{pins,hub,sky,light,highlight,routes,route,parallel,paused,playing,onFinish}}/>
    <button className="cr-hub" type="button" style={place(hub)} disabled={!onOpen} onClick={onOpen}
      title={onOpen?'打开会话 · '+sector.title:sector.title}>
     {sky&&<span className="cr-beacon"><RadioTower size={23}/></span>}
     <span className="cr-hub-title">{sector.title}</span>
    </button>
    {visible.map((station,i)=>{
     const line=route&&[route,...parallel].find(r=>r.from===station.botId||r.to===station.botId);
     const endpoint=line?(line.from===station.botId?'from':'to'):undefined;
     const dim=route?!endpoint:!!pin&&pin.key!==station.key&&!related.has(station.botId??'');
     return <StationNode selectedEntry={selectedEntry} key={station.key} station={station} bot={station.botId?bots.get(station.botId):undefined}
      point={pins[i]} sky={sky} focused={focus===station.key} endpoint={endpoint} dim={dim} onHover={setHover}
      onClick={()=>{setPage(current);onFocus(focus===station.key?undefined:station.key);}}/>;
    })}
   </div>
   {pages>1&&<div className="cr-pages">
    <button aria-label="上一组节点" disabled={!current} onClick={()=>change(current-1)}><ChevronLeft size={16}/></button>
    {current+1} / {pages}
    <button aria-label="下一组节点" disabled={current>=pages-1} onClick={()=>change(current+1)}><ChevronRight size={16}/></button>
   </div>}
  </div>
  <div className="cr-timeline">
   {routes.length>0?<><button className="cr-play" aria-label={playing?'暂停时间轴':'播放时间轴'} onClick={onPlay}>
     {playing?<Pause size={13}/>:<Play size={13}/>}</button>
    {route?<div className="cr-journey" data-tone={route.kind} key={route.messageId}>
     <span>{live?'新交接 · ':''}{caption}</span>
     <strong>{name(route.from)}</strong><ArrowRight size={14}/><strong>{name(route.to)}</strong>{parallel.length>0&&<span>+{parallel.length}</span>}
    </div>:<span className="cr-legend"><span data-tone="request">派发</span><span data-tone="result">回传</span></span>}
    <div className="cr-scrub" ref={track} data-active={!!route}>
     <div aria-hidden="true">{routes.slice().reverse().map((row,i)=><i key={row.messageId} data-tone={row.kind} data-current={i===step} data-past={i<step}/>)}</div>
     <input type="range" min="0" max={routes.length-1} value={Math.min(step,routes.length-1)}
       aria-label="交接时间轴" aria-valuetext={route?caption+' '+name(route.from)+' 至 '+name(route.to):'全部交接'}
       onChange={e=>onSeek(routes.length-1-Number(e.currentTarget.value))}
       onPointerDown={e=>{const box=e.currentTarget.getBoundingClientRect();onSeek(routes.length-1-Math.round((routes.length-1)*(e.clientX-box.left)/box.width));}}/>
    </div>
    <time dateTime={route?.at}>{at}</time>
    <span>{cursor>=0?step+1+' / ':''}{routes.length} 次</span></>:
    <span>{pin?visible.find(n=>n.key===pin.key)?.name+' · ':''}会话关联</span>}
  </div>
 </div>;
}
