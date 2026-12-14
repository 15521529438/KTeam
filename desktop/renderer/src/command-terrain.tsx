import {useEffect,useLayoutEffect,useRef} from 'react';

// Relative position and luminosity only. The chart above owns all member and work data.
const clusters = [
 [.01,.58,.4],[.13,.38,1],[.19,.2,.35],[.3,.66,.95],[.37,.31,.55],
 [.46,.18,.8],[.54,.72,.75],[.64,.37,.45],[.79,.24,1],[.88,.62,.8],[.98,.35,.6],
];

function drawStars(canvas:HTMLCanvasElement,w:number,h:number,daylight:boolean) {
 const ctx=canvas.getContext('2d');
 if(!ctx||!w||!h)return;
 const scale=Math.min(window.devicePixelRatio,1.5,Math.sqrt(800_000/(w*h)));
 canvas.width=Math.round(w*scale);
 canvas.height=Math.round(h*scale);
 ctx.scale(scale,scale);
 ctx.globalCompositeOperation=daylight?'source-over':'lighter';
 // Diffuse light can be composited at quarter resolution without softening the stars.
 const mist=document.createElement('canvas');
 mist.width=Math.ceil(w/4);
 mist.height=Math.ceil(h/4);
 const fog=mist.getContext('2d')!;
 fog.scale(.25,.25);
 let seed=817;
 const random=()=>{
  seed=(Math.imul(seed,1664525)+1013904223)>>>0;
  return seed/4294967296;
 };
 const scatter=()=>random()+random()+random()-1.5;
 const unit=Math.min(1.4,Math.max(.7,Math.sqrt(w*h/315000)));

 // Reuse one soft light and one star sprite for the entire canvas.
 function sprite(r:number,stops:[number,string][]) {
  const stamp=document.createElement('canvas');
  stamp.width=stamp.height=r*2;
  const brush=stamp.getContext('2d')!;
  const light=brush.createRadialGradient(r,r,0,r,r,r);
  for(const [offset,color] of stops)light.addColorStop(offset,color);
  brush.fillStyle=light;
  brush.fillRect(0,0,r*2,r*2);
  return stamp;
 }
 const cloud=sprite(32,daylight?[[0,'#42acaa'],[.38,'#357f985f'],[1,'#357f9800']]:
   [[0,'#359d9f'],[.38,'#337fa05f'],[1,'#207da000']]);
 const star=sprite(12,daylight?[[0,'#064d60'],[.11,'#00757e'],[.23,'#159e9666'],[.55,'#329c9a1c'],[1,'#329c9a00']]:
   [[0,'#ebffff'],[.11,'#a4ffff'],[.23,'#53edeb66'],[.55,'#42dcd41c'],[1,'#47d4d900']]);
 const light=(stamp:HTMLCanvasElement,x:number,y:number,size:number,strength:number)=>{
  const radius=size*unit;
  const layer=stamp===cloud?fog:ctx;
  layer.globalAlpha=strength;
  layer.drawImage(stamp,x-radius,y-radius,2*radius,2*radius);
 };
 for(let i=0;i<950;i++)light(star,random()*w,random()*h,1+3*random(),.07+.28*random());

 // Each cluster has several smaller knots and thin, branching filaments.
 ctx.strokeStyle=daylight?'#00696e':'#77dede';
 ctx.lineWidth=.6;
 ctx.beginPath();
 for(const [u,v,power] of clusters) {
  const x=u*w,y=v*h;
  light(cloud,x,y,156,power*.095);
  for(let j=0;j<13;j++){
   const dense=j<4;
   const ax=x+scatter()*(dense?29:100)*unit;
   const ay=y+scatter()*(dense?25:68)*unit;
   light(cloud,ax,ay,18+random()*42,power*(dense ? .13 : .062));
   ctx.moveTo(ax,ay);
   const radius=dense?10:39;
   for(let i=0;i<18;i++){
    const px=ax+scatter()*radius*unit,py=ay+scatter()*radius*unit;
    if(i<5)ctx.lineTo(px,py);
    if(!dense&&i%6===0)light(cloud,px,py,13+2*i,power*.078);
    const intensity=random()**4;
    light(star,px,py,1.8+intensity*(dense?9:6),power*(.18+intensity*.67));
   }
  }
 }
 ctx.globalAlpha=1;
 ctx.drawImage(mist,0,0,w,h);
 ctx.globalAlpha=.085;
 ctx.stroke();
}

// Project a regular grid in world space. Nearer crests hide particles farther
// away along the same sight line. Stars repaint only on resize or theme changes.
function landscape(canvas:HTMLCanvasElement,w:number,h:number,daylight:boolean){
 const ctx=canvas.getContext('2d');
 if(!ctx)return;
 const ratio=Math.min(window.devicePixelRatio,1.5,Math.sqrt(800_000/(w*h)));
 canvas.width=Math.round(w*ratio);
 canvas.height=Math.round(h*ratio);
 ctx.scale(ratio,ratio);
 ctx.globalCompositeOperation=daylight?'source-over':'lighter';
 const peakColor=daylight?'#a35a04':'#ffe2ac',crest=daylight?'#166f76':'#e3fdff',ridgeColor=daylight?'#397b91':'#9ed9ed';
 const unit=Math.min(1.45,Math.max(.75,Math.sqrt(w*h/315000)));
 const columns=Math.min(180,Math.ceil(w/(5.8*unit)));
 const skyline=new Float32Array(Math.ceil(w/3)+1);
 return (time:number,focusX:number|undefined,age:number)=>{
  ctx.clearRect(0,h*.48,w,h*.52);
  skyline.fill(h);
  const sweep=(.52+time*.128)%1.7-.35;
  const surge=Math.sin(Math.min(1,age/1.45)*Math.PI)*Math.exp(-age*1.2);
  let peak=h,tint='';
  for(let row=0;row<48;row++){
   const z=(row/48)**1.25;
   const depth=1+z*1.95;
   const span=columns*depth;
   const stride=Math.floor(span*.5);
   const fog=(1-z*z)*Math.min(1,.25+z*12);
   const amplitude=1.05-.4*z;
   const radius=unit*(1.1-.56*z);
   const distance=(z-.24)*5.4;
   for(let i=-stride;i<=stride;i++){
    const u=i/columns;
    const x=.5+i/span;
    const ridge=Math.sin(13*u+z*9+time*.47)+.58*Math.sin(27*u-z*11-time*.35)+.36*Math.cos(7*u+z*18+time*.58);
    const dx=focusX===undefined?100:(x-focusX)*10;
    const local=focusX===undefined?0:1/(1+dx*dx+distance*distance);
    const high=.073*amplitude*ridge*(1-local*.75)+local*(.097+surge*.35);
    const y=h*(.554+(.486-high)/depth);
    const px=x*w, column=Math.floor(px/3);
    if(y>skyline[column]+.38||y>h)continue;
    skyline[column]=y;
    if(Math.abs(dx)<.17&&z<.46)peak=Math.min(peak,y);
    const beam=(x+.19*z-sweep)*16;
    const light=1/(1+beam*beam)+local*(.88+surge);
    const alpha=fog*(.27+.135*ridge+.47*light);
    const size=radius*(1+.32*light);
    ctx.globalAlpha=Math.max(.02,Math.min(1,alpha));
    const color=local>.36?peakColor:light>.45?crest:ridgeColor;
    if(color!==tint){ctx.fillStyle=color;tint=color;}
    ctx.fillRect(px,y,size,size);
   }
  }
  if(focusX!==undefined){
   ctx.save();
   ctx.translate(focusX*w,peak);
   ctx.scale(1.75,1);
   const r=Math.min(h*.13,unit*(53+surge*28));
   const light=ctx.createRadialGradient(0,0,0,0,0,r);
   light.addColorStop(0,daylight?'#eda22b':'#ffdaa8');
   light.addColorStop(.24,daylight?'#c685195e':'#facc895e');
   light.addColorStop(1,'#ffdca500');
   ctx.globalAlpha=.21+surge*.54;
   ctx.fillStyle=light;
   ctx.fillRect(-r,-r,2*r,2*r);
   ctx.restore();
  }
 };
}

const layer={position:'absolute',inset:0,width:'100%',height:'100%',pointerEvents:'none'} as const;
export function CommandTerrain({focusX,light}:{focusX?:number;light:boolean}){
 const stars=useRef<HTMLCanvasElement>(null);
 const ground=useRef<HTMLCanvasElement>(null);
 const focus=useRef<(x?:number)=>void>(undefined);
 const daylight=useRef(light);
 const repaint=useRef<()=>void>(undefined);
 useLayoutEffect(()=>{
  daylight.current=light;
  repaint.current?.();
 },[light]);
 useEffect(()=>{
  const sky=stars.current!,surface=ground.current!;
  const reduced=window.matchMedia('(prefers-reduced-motion: reduce)');
  let paint:ReturnType<typeof landscape>;
  let visible=false,frame=0,elapsed=0,previous=0,selectedAt=0;
  let anchor:number|undefined,pending:number|undefined;
  const draw=()=>paint?.(elapsed,anchor,reduced.matches?2:elapsed-selectedAt);
  const animate=(now:number)=>{
   if(now-previous>=1000/24-1){
    elapsed+=Math.min(80,now-previous)*.001;
    previous=now;
    draw();
   }
   frame=requestAnimationFrame(animate);
  };
  const stop=()=>{cancelAnimationFrame(frame);frame=0;};
  const sync=()=>{
   stop();
   if(!visible||document.hidden||!document.hasFocus()||!paint||reduced.matches)return;
   previous=performance.now();
   frame=requestAnimationFrame(animate);
  };
  const motion=()=>{
   selectedAt=elapsed-2;
   sync();
   if(reduced.matches)draw();
  };
  const resize=(width:number,height:number)=>{
   drawStars(sky,width,height,daylight.current);
   paint=landscape(surface,width,height,daylight.current);
   repaint.current=()=>resize(width,height);
   draw();
   sync();
  };
  focus.current=x=>{
   anchor=x;
   selectedAt=elapsed;
   if(!frame)draw();
  };
  const observer=new ResizeObserver(([{contentRect:{width,height}}])=>{
   window.clearTimeout(pending);
   if(!width||!height){paint=undefined;repaint.current=undefined;sync();}
   else if(!paint)resize(width,height);
   else pending=window.setTimeout(()=>resize(width,height),100);
  });
  const intersection=new IntersectionObserver(([entry])=>{
   visible=entry.isIntersecting;
   sync();
  });
  observer.observe(sky);
  intersection.observe(sky);
  window.addEventListener('blur',stop);
  window.addEventListener('focus',sync);
  document.addEventListener('visibilitychange',sync);
  reduced.addEventListener('change',motion);
  return ()=>{
   focus.current=undefined;
   repaint.current=undefined;
   observer.disconnect();
   intersection.disconnect();
   window.clearTimeout(pending);
   cancelAnimationFrame(frame);
   window.removeEventListener('blur',stop);
   window.removeEventListener('focus',sync);
   document.removeEventListener('visibilitychange',sync);
   reduced.removeEventListener('change',motion);
  };
 },[]);
 useEffect(()=>{focus.current?.(focusX);},[focusX]);
 return <>
  <canvas ref={stars} width={0} aria-hidden="true" style={layer}/>
  <canvas ref={ground} width={0} aria-hidden="true" style={layer}/>
 </>;
}
