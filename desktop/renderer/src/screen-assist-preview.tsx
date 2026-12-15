import {useEffect,useRef,useState,type CSSProperties,type KeyboardEvent,type PointerEvent} from 'react';
import {Crop,EyeOff} from 'lucide-react';
import type {AssistView} from '../../../src/protocol/screen-assist';

type Frame=NonNullable<AssistView['preview']>;
type Box={x:number;y:number;w:number;h:number};
type Edit='crop'|'mask';
type Point={x:number;y:number};
const clamp=(n:number,min=0,max=1)=>Math.min(max,Math.max(min,n));
function locate(e:PointerEvent<HTMLDivElement>):Point{
 const rect=e.currentTarget.getBoundingClientRect();
 return {x:clamp((e.clientX-rect.x)/rect.width),y:clamp((e.clientY-rect.y)/rect.height)};
}
export function selection(a:Point,b:Point):Box{
 const left=clamp(Math.min(a.x,b.x)),top=clamp(Math.min(a.y,b.y));
 return {x:left,y:top,w:clamp(Math.max(a.x,b.x))-left,h:clamp(Math.max(a.y,b.y))-top};
}
function boxStyle(box:Box):CSSProperties{
 return {left:box.x*100+'%',top:box.y*100+'%',width:box.w*100+'%',height:box.h*100+'%'};
}
const keys:Record<string,[number,number]>={
 ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1],
};
export function adjust(box:Box,key:string,resize:boolean){
 const offsets=keys[key];
 if(!offsets)return box;
 const dx=offsets[0]*.02,dy=offsets[1]*.02;
 return resize?{...box,w:clamp(box.w+dx,.02,1-box.x),h:clamp(box.h+dy,.02,1-box.y)}
  :{...box,x:clamp(box.x+dx,0,1-box.w),y:clamp(box.y+dy,0,1-box.h)};
}
const initial={x:.2,y:.2,w:.6,h:.4};
type Props={frame:Frame;highlight?:Box;canEdit:boolean;edit?:Edit;setEdit:(mode?:Edit)=>void;apply:(mode:Edit,box:Box)=>void};

export function AssistPreview({frame,highlight,edit,setEdit,canEdit,apply}:Props){
 const [origin,setOrigin]=useState<Point>(),[box,setBox]=useState(initial);
 const canvas=useRef<HTMLDivElement>(null);
 useEffect(()=>{if(edit)canvas.current?.focus();},[edit]);
 const valid=box.w*frame.width>=2&&box.h*frame.height>=2;
 function down(e:PointerEvent<HTMLDivElement>){
  if(!edit||!canEdit||!e.isPrimary||e.button!==0)return;
  e.currentTarget.setPointerCapture(e.pointerId);
  const point=locate(e);
  setOrigin(point);setBox(selection(point,point));
 }
 function draw(e:PointerEvent<HTMLDivElement>){
  if(!edit||!origin||!e.isPrimary||!canEdit)return;
  setBox(selection(origin,locate(e)));
 }
 function move(e:KeyboardEvent<HTMLDivElement>){
  if(!edit||!canEdit||!keys[e.key])return;
  e.preventDefault();setBox(current=>adjust(current,e.key,e.shiftKey));
 }
 function change(mode?:Edit){
  setBox(initial);setOrigin(undefined);setEdit(mode);
 }
 return <div className="assist-preview">
  <div className="assist-frame">
   <div ref={canvas} className={'assist-canvas '+(edit??'')} style={{aspectRatio:frame.width+'/'+frame.height,width:'min(100%, '+(frame.width/frame.height*36)+'vh)'}}
    role="group" aria-label={edit?'拖动选区，方向键移动，Shift 加方向键调整大小':'已选窗口的单次快照'}
    tabIndex={edit?0:undefined} onKeyDown={move} onPointerDown={down} onPointerMove={draw}
    onPointerUp={event=>{draw(event);setOrigin(undefined);}} onPointerCancel={()=>change()}>
    <img src={'data:image/png;base64,'+frame.png} alt="待核对的窗口画面" draggable={false}/>
    {edit&&<span className="assist-selection" style={boxStyle(box)}/>}
    {highlight&&!edit&&<span role="img" aria-label={'建议位置，距左 '+Math.round(highlight.x*100)+'%，距顶 '+Math.round(highlight.y*100)+'%'} className="assist-highlight" style={boxStyle(highlight)}/>}
   </div>
  </div>
  {canEdit&&<div className="assist-preview-actions">
   {edit?<><small>拖动框选，或用方向键移动，按住 Shift 调整大小。</small>
    <button type="button" className="secondary" onClick={()=>change()}>取消</button>
    <button type="button" className="primary" disabled={!valid||!!origin} onClick={()=>apply(edit,box)}>{edit==='mask'?'应用遮挡':'保留选区'}</button></>:<>
    <button type="button" className="secondary" onClick={()=>change('crop')}><Crop size={15}/>裁剪</button>
    <button type="button" className="secondary" onClick={()=>change('mask')}><EyeOff size={15}/>遮挡</button>
    <small>可重复遮挡</small>
   </>}
  </div>}
 </div>;
}
