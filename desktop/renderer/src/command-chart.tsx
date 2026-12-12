import {useEffect,useState} from 'react';
import {AlertTriangle,ArrowRight,ChevronLeft,ChevronRight,Clock3,Inbox,Network,RadioTower,UsersRound} from 'lucide-react';
import {routeStations,type Station,type CommandKind,type CommandRoom,type CommandRoute} from '../../../src/protocol/command-map';
import type {Bot,Room} from './api';
import {CommandTerrain} from './command-terrain';
import {Avatar} from './avatar';

export type Sector = CommandRoom & {room?: Room};
const capacity = 6;

type Point = [number, number];
const positions:Point[][] = [
 [],
 [[72,47]],
 [[21,36],[79,58]],
 [[49,14],[81,65],[19,65]],
 [[24,21],[76,21],[76,74],[24,74]],
 [[49,13],[84,36],[72,76],[28,76],[16,36]],
 [[31,15],[69,15],[84,47],[69,78],[31,78],[16,47]],
];
const place = ([x,y]:Point) => ({left:x+'%',top:y+'%'});
const statusIcon = {needsYou: Inbox,blocked: AlertTriangle,inProgress: Clock3};

function StationNode({station,bot,point,focused,onClick}:{
 station:Station;bot?:Bot;point:Point;focused:boolean;onClick:()=>void;
}) {
 const first = station.entries[0], kind = first?.kind;
 const Icon = kind ? statusIcon[kind] : UsersRound;
 const state=first?(first.item.memberName?first.item.label:category[first.kind]):'群成员';
 return <button type="button" className="cr-station" data-tone={kind} aria-pressed={focused}
    style={place(point)} title={station.name+' · '+state} onClick={onClick}>
  <span className="cr-orb">
   {bot || first?.item.memberName ? <Avatar {...bot} id={station.botId} name={station.name} front/> : <Icon size={23}/>}
   {kind&&<i><Icon size={11} strokeWidth={2.6}/></i>}
  </span>
  <span className="cr-caption"><strong>{station.name}</strong><small>{state}{station.entries.length>1?' +'+(station.entries.length-1):''}</small></span>
 </button>;
}

export const category:Record<CommandKind,string> = {inProgress:'进行中',blocked:'受阻',needsYou:'待处理'};

// A curve bends away from the hub. Reversed receipts take a separate lane.
function Route({start,end,points,kind,focused}:{
 start:Point;end:Point;points:Point[];kind:CommandRoute['kind'];focused:boolean;
}) {
 const [x,y]=start, dx=end[0]-x, dy=end[1]-y;
 const length = Math.hypot(dx,dy);
 const distance=((x-50)*dy-(y-47)*dx)/length;
 const lane=Math.abs(distance)<1?1:Math.sign(distance);
 const offset=lane*Math.max(10,44-2*Math.abs(distance))+(Math.abs(distance)<1?0:5);
 const ax=dy/length*offset,ay=-dx/length*offset;
 const path='M '+x+' '+y+' Q '+(x+dx/2+ax)+' '+(y+dy/2+ay)+' '+end.join(' ');
 const point=(t:number):Point=>[x+dx*t+2*t*(1-t)*ax,y+dy*t+2*t*(1-t)*ay];
 const t=[.5,.6,.4,.7,.3,.75,.25].find(step=>{
  const [px,py]=point(step);
  return points.every(([nx,ny])=>Math.abs(px-nx)>14||py<ny-10||py>ny+25);
 })??.5;
 const angle=Math.atan2(dy+(2-4*t)*ay,dx+(2-4*t)*ax)*180/Math.PI;
 return <g data-tone={kind} className={'cr-route'+(focused?' focused':'')}>
  <path d={path} className="cr-route-under"/>
  <path d={path}/>
  <path d={path} pathLength="100" className="cr-packet"/>
  <path transform={'translate('+point(t).join(' ')+') rotate('+angle+')'}
   d="M -1.2 -1.2 L 1 0 L -1.2 1.2 L -.65 0 Z" className="cr-arrow"/>
 </g>;
}

function useMotion() {
 const [active,setActive]=useState(false);
 useEffect(()=>{
  const update=()=>setActive(document.visibilityState==='visible'&&document.hasFocus());
  update();
  window.addEventListener('focus',update);
  window.addEventListener('blur',update);
  document.addEventListener('visibilitychange',update);
  return ()=>{
   window.removeEventListener('focus',update);
   window.removeEventListener('blur',update);
   document.removeEventListener('visibilitychange',update);
  };
 },[]);
 return active;
}

export function CommandChart({sector,stations,bots,routes,route,focus,onFocus,onOpen}:{
 sector:Sector;stations:Station[];bots:Map<string,Bot>;routes:CommandRoute[];route?:CommandRoute;focus?:string;onFocus:(key?:string)=>void;onOpen?:()=>void;
}) {
 const active = useMotion();
 const [page,setPage]=useState(0);
 const pages = Math.max(1,Math.ceil(stations.length/capacity));
 const index=stations.findIndex(node=>node.key===focus);
 const selectedPage=index<0?Math.min(page,pages-1):Math.floor(index/capacity);
 const slice=stations.slice(selectedPage*capacity,(selectedPage+1)*capacity);
 const crossPage=route&&[route.from,route.to].some(id=>!slice.some(node=>node.botId===id));
 const current=crossPage?0:selectedPage;
 const visible=crossPage?routeStations(stations,route).slice(0,capacity):slice;
 const points = positions[visible.length];
 const hub:Point=visible.length===1?[28,47]:[50,47];
 const byBot = new Map(visible.map((node,i)=>[node.botId,points[i]]));
 const drawn = new Set<string>();
 const change = (page:number)=>{setPage(page);onFocus();};
 return <div className="cr-field" data-motion={active} role="group" aria-label="协作地图">
  <CommandTerrain/>
  <div className="cr-plot">
   <div className="cr-range" style={place(hub)} aria-hidden="true"><i/><i/><i/><b/></div>
   <svg className="cr-links" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
    {visible.map(({key,entries},i)=><path key={key} className="cr-spoke" data-tone={entries[0]?.kind}
      d={'M '+hub.join(' ')+' L '+points[i].join(' ')}/>)}
    {(route?[route]:routes).map(({from,to,kind})=>{
     const start=byBot.get(from),end=byBot.get(to),key=JSON.stringify([from,to,kind]);
     if(!start||!end||drawn.has(key))return null;
     drawn.add(key);
     return <Route key={key} points={[...points,hub]} start={start} end={end} kind={kind} focused={!!route||focus==='bot:'+from||focus==='bot:'+to}/>;
    })}
   </svg>
   <button className="cr-hub" type="button" style={place(hub)} disabled={!onOpen} onClick={onOpen}
     title={onOpen?'打开会话 · '+sector.title:sector.title}>
    <span className="cr-beacon"><RadioTower size={28}/></span><span className="cr-caption"><strong>{sector.title}</strong></span>
   </button>
   {visible.map((station,i)=><StationNode key={station.key} station={station} bot={station.botId?bots.get(station.botId):undefined}
     point={points[i]} focused={route?[route.from,route.to].includes(station.botId??''):focus===station.key} onClick={()=>{setPage(current);onFocus(focus===station.key?undefined:station.key);}}/>)}
  </div>
  <div className="cr-legend"><span><Network size={13}/>会话关联</span><span data-tone="request"><ArrowRight size={15}/>派发</span><span data-tone="result"><ArrowRight size={15}/>回传</span></div>
  {pages>1&&<div className="cr-pages">
   <button aria-label="上一组节点" disabled={!current} onClick={()=>change(current-1)}><ChevronLeft size={16}/></button>
   {current+1} / {pages}
   <button aria-label="下一组节点" disabled={current>=pages-1} onClick={()=>change(current+1)}><ChevronRight size={16}/></button>
  </div>}
 </div>;
}
