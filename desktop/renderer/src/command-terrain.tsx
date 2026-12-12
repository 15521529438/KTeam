import {useEffect,useRef} from 'react';

// Relative position and luminosity only. The chart above owns all member and work data.
const clusters = [
 [.01,.58,.4],[.13,.38,1],[.19,.2,.35],[.3,.66,.95],[.37,.31,.55],
 [.46,.18,.8],[.54,.72,.75],[.64,.37,.45],[.79,.24,1],[.88,.62,.8],[.98,.35,.6],
];

function draw(canvas:HTMLCanvasElement,w:number,h:number) {
 const ctx=canvas.getContext('2d');
 if(!ctx||!w||!h)return;
 const scale=Math.min(window.devicePixelRatio,1.5,Math.sqrt(800_000/(w*h)));
 canvas.width=Math.round(w*scale);
 canvas.height=Math.round(h*scale);
 ctx.scale(scale,scale);
 ctx.globalCompositeOperation='lighter';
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
 const cloud=sprite(32,[[0,'#359d9f'],[.38,'#337fa05f'],[1,'#207da000']]);
 const star=sprite(12,[[0,'#ebffff'],[.11,'#a4ffff'],[.23,'#53edeb66'],[.55,'#42dcd41c'],[1,'#47d4d900']]);
 const light=(stamp:HTMLCanvasElement,x:number,y:number,size:number,strength:number)=>{
  const radius=size*unit;
  const layer=stamp===cloud?fog:ctx;
  layer.globalAlpha=strength;
  layer.drawImage(stamp,x-radius,y-radius,2*radius,2*radius);
 };
 for(let i=0;i<950;i++)light(star,random()*w,random()*h,1+3*random(),.07+.28*random());

 // Each cluster has several smaller knots and thin, branching filaments.
 ctx.strokeStyle='#77dede';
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

 // Perspective rows of particles soften toward the horizon and the lower edge.
 ctx.fillStyle='#80cedd';
 const columns=Math.ceil(w/(5*unit));
 for(let row=0;row<28;row++){
  const z=row/28;
  const size=unit*(.7+z*.8);
  for(let i=0;i<columns;i++){
   const x=(i/columns-.5)*(1+z*.5)+.5;
   const wave=Math.sin(19*x+z*5)+.56*Math.sin(40*x-z*6)+.32*Math.sin(8*x+z*8);
   const y=.816+.205*z*z+.037*wave;
   ctx.globalAlpha=Math.sin(Math.PI*z)*(.23-wave*.082);
   ctx.fillRect(x*w,y*h,size,size);
  }
 }
}

export function CommandTerrain() {
 const surface=useRef<HTMLCanvasElement>(null);
 useEffect(()=>{
  const canvas=surface.current!;
  let pending:number|undefined;
  const observer=new ResizeObserver(([{contentRect:{width,height}}])=>{
   window.clearTimeout(pending);
   if(!canvas.width)draw(canvas,width,height);
   else pending=window.setTimeout(()=>draw(canvas,width,height),100);
  });
  observer.observe(canvas);
  return ()=>{observer.disconnect();window.clearTimeout(pending);};
 },[]);
 return <canvas ref={surface} width={0} aria-hidden="true" style={{position:'absolute',inset:0,width:'100%',height:'100%',pointerEvents:'none'}}/>;
}
