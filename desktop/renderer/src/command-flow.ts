import {drawCommandCore} from './command-core';
import type {CommandRoute} from '../../../src/protocol/command-map';

export type Point={x:number;y:number};
export type Pin=Point&{key:string;botId?:string};
export type Scene={
 pins:Pin[]; hub:Point; sky:boolean; light:boolean; highlight?:string; routes:CommandRoute[];
 route?:CommandRoute; parallel:CommandRoute[]; paused:boolean; playing:boolean; onFinish:()=>void;
};
const night={request:'#ffd38c',result:'#76eedc',silver:'#b3d2de'};
const day={request:'#af6108',result:'#007d72',silver:'#3a717c'};
const tau=Math.PI*2;
const clamp=(t:number)=>Math.max(0,Math.min(1,t));
const smooth=(t:number)=>t*t*(3-2*t);
type Brush=CanvasRenderingContext2D;
type Curve=(t:number)=>Point;

function glow(c:Brush,p:Point,r:number,color:string,alpha:number) {
 const g=c.createRadialGradient(p.x,p.y,0,p.x,p.y,r);
 g.addColorStop(0,color);g.addColorStop(.28,color+'66');g.addColorStop(1,color+'00');
 c.fillStyle=g;c.globalAlpha=clamp(alpha);c.fillRect(p.x-r,p.y-r,2*r,2*r);
}
function dot(c:Brush,p:Point,r:number,color:string,alpha:number) {
 c.fillStyle=color;c.globalAlpha=clamp(alpha);
 c.beginPath();c.arc(p.x,p.y,r,0,tau);c.fill();
}
function line(c:Brush,path:Curve,color:string,alpha:number,width:number,start=0,end=1) {
 if(alpha<=0||end<=start)return;
 const steps=Math.ceil(54*(end-start));
 c.globalAlpha=clamp(alpha);c.lineWidth=width;c.strokeStyle=color;
 c.beginPath();
 for(let i=0;i<=steps;i++){
  const {x,y}=path(start+(end-start)*i/steps);
  c.lineTo(x,y);
 }
 c.stroke();
}
function pulse(c:Brush,p:Point,age:number,color:string) {
 if(age<=0||age>=1)return;
 c.strokeStyle=color;c.lineWidth=1.4-age;
 c.globalAlpha=1-age;
 c.beginPath();c.arc(p.x,p.y,5+33*Math.sqrt(age),0,tau);c.stroke();
 glow(c,p,38,color,.55*(1-age));
}

// Braided threads oscillate around a fixed centreline. Their ends stay attached
// to the card and the optical axis, even as the viewport changes size.
function strand(pin:Point,hub:Point,phase:number,amplitude:number):Curve {
 return t=>{
  const envelope=Math.sin(t*Math.PI);
  return {x:pin.x+(hub.x-pin.x)*t,
   y:pin.y+(hub.y-pin.y)*smooth(Math.min(1,t*1.24))+amplitude*envelope*Math.sin(phase-8.5*t)};
 };
}
function ribbon(c:Brush,pin:Point,hub:Point,time:number,index:number,power:number,tone:string,silver:string) {
 const phase=time*2.5+index*1.7;
 const width=Math.min(33,Math.abs(pin.x-hub.x)*.125);
 const color=power>.05?tone:silver;
 const fade=1+Math.min(0,power)*.66;
 for(let j=-7;j<=7;j++){
  const t=j/7;
  const wave=strand(pin,hub,phase+t*.45,width*t);
  line(c,wave,color,fade*(.12+.14*Math.max(0,power))*(1-.24*Math.abs(t)),.75);
 }
 const centre=strand(pin,hub,phase,0);
 line(c,centre,color,fade*(.24+.42*Math.max(0,power)),1);
 // Shimmer on a connection is local. Only a receipt can send a packet across it.
 for(let i=0;i<27;i++){
  const pos=(i*.618+index*.38)%1;
  const strength=.5+.5*Math.sin(time*2.7+i*3.2);
  const p=strand(pin,hub,phase,width*Math.sin(i*15))(pos);
  dot(c,p,.42+.68*strength,color,fade*strength*(.4+.5*power));
 }
 dot(c,pin,2.15,color,.92);glow(c,pin,9,color,.56);
 if(power>0){
  line(c,centre,tone,.075*power,9);
  glow(c,pin,28,tone,.37*power);
  // Moving caustics on a hovered strand stop at the central lens.
  for(let i=0;i<19;i++){
   const t=(i/19+time*.54)%1;
   const sheen=Math.sin(Math.PI*t)*power;
   dot(c,centre(t),.8+Math.sin(13*i)*.48,'#fff8e7',sheen);
  }
 }
}
function arc(a:Point,b:Point,hub:Point):Curve {
 const dx=b.x-a.x,dy=b.y-a.y;
 const d=Math.max(1,Math.hypot(dx,dy));
 const side=(a.x-hub.x)*dy-(a.y-hub.y)*dx;
 const lift=(side>=0?1:-1)*Math.min(91,d*.3)+(Math.abs(side)<1?0:9);
 return t=>({x:a.x+dx*t+4*t*(1-t)*dy/d*lift,y:a.y+dy*t-4*t*(1-t)*dx/d*lift});
}
function flight(c:Brush,path:Curve,progress:number,color:string) {
 const head=clamp((progress-.055)/.76);
 const fade=clamp((1-progress)*5);
 line(c,path,color,.72,1.05,0,head);
 if(progress>=1)return;
 pulse(c,path(0),progress*3.35,color);
 pulse(c,path(1),(progress-.77)/.23,color);
 const p=path(head);
 glow(c,p,36,color,.45*fade);
 glow(c,p,12,color,fade);
 for(let i=0;i<38;i++){
  const t=head-i*.006;
  if(t<0)break;
  const strength=(1-i/38)*fade;
  const q=path(t);
  line(c,path,color,strength*.32,6,Math.max(0,t-.006),t);
  line(c,path,'#fffbe7',strength,2.15,Math.max(0,t-.006),t);
  for(let j=0;j<3;j++){
   const noise=4+i*.3;
   dot(c,{x:q.x+Math.cos(i*19+j*9)*noise,y:q.y+Math.sin(i*7+j*4)*noise},1.18-(i%5)*.15,color,strength*.86);
  }
 }
 dot(c,p,3.25,'#fffff3',fade);
}

// Work in CSS pixels. Pixel ratio only affects the backing store.
export function drawFlow(c:Brush,scene:Scene,width:number,height:number,time:number,progress:number,levels:Map<string,number>,delta:number) {
 const {sky,route,routes,pins,highlight,light}=scene;
 const palette=light?day:night;
 const project=(p:Point)=>({x:p.x*width,y:p.y*height});
 const hub=project(scene.hub);
 const positions=new Map(pins.map(p=>[p.botId,project(p)]));
 const tone=palette[route?.kind??'request'];
 const intensity=route?Math.exp(-(((progress-.44)*8)**2)):0;
 const radius=Math.min(height*.345,width*.144,153);
 c.clearRect(0,0,width,height);
 c.save();
 // Additive light washes out the intersections on a pale background.
 c.globalCompositeOperation=light?'source-over':'lighter';
 c.lineCap='round';
 // Ambient points breathe in place, independently of verified task transfers.
 for(let i=0;i<180;i++){
  const x=((i*241.7)%173)/173*width,y=((i*31.31)%113)/113*height;
  dot(c,{x,y},.52+(i%4)*.11,palette.silver,.1+.12*Math.sin(i+time*.87));
 }
 if(!sky) {
  glow(c,hub,radius*1.85,tone,.048+intensity*.12);
  for(const [i,pin] of pins.entries()){
   const member=route&&(pin.botId===route.from||pin.botId===route.to||
    scene.parallel.some(r=>pin.botId===r.from||pin.botId===r.to));
   const target=member||pin.key===highlight?1:highlight||route?-1:0;
   const value=levels.get(pin.key)??0;
   const next=value+(target-value)*Math.min(1,delta*9);
   levels.set(pin.key,next);
   const entry=route||highlight?0:Math.max(0,1-Math.abs(time-.68-i*.105)*1.85);
   ribbon(c,project(pin),hub,time,i,Math.max(next,entry||-1),tone,palette.silver);
  }
  c.save();c.globalAlpha=1;c.globalCompositeOperation='source-over';
  drawCommandCore(c,hub.x,hub.y,radius,time,.09+(highlight ? .34 : 0)+intensity*.57,tone,light);
  c.restore();
 } else {
  for(const pin of pins){
   const p=project(pin);
   const active=highlight===pin.key||!!route&&(pin.botId===route.from||pin.botId===route.to);
   if(active)glow(c,p,65,tone,.33);
   line(c,t=>({x:p.x+(hub.x-p.x)*t,y:p.y+(hub.y-p.y)*t}),active?tone:palette.silver,active ? .58 : .22,.8);
  }
  const seen=new Set<string>();
  for(const link of routes) {
   const a=positions.get(link.from),b=positions.get(link.to);
   const key=JSON.stringify([link.from,link.to,link.kind]);
   if(!a||!b||seen.has(key))continue;
   seen.add(key);
   line(c,arc(a,b,hub),palette[link.kind],route?.messageId===link.messageId ? .7 : route ? .11 : .48,1.1);
  }
 }
 if(!route){c.restore();return;}
 for(const [i,transfer] of [route,...scene.parallel].entries()){
  const a=positions.get(transfer.from),b=positions.get(transfer.to);
  if(a&&b) {
   const enter=strand(a,hub,0,0),exit=strand(b,hub,0,0);
   const path:Curve=sky?arc(a,b,hub):t=>t<.5?enter(t*2):exit(2-t*2);
   const lag=.22*i/Math.max(1,scene.parallel.length);
   flight(c,path,clamp((progress-lag)/(1-lag)),palette[transfer.kind]);
  }
 }
 c.restore();
}
