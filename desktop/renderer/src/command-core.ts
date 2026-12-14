const half = Math.PI / 2;
const pitch = Math.PI / 15;
type Rim = [cx:number, rx:number, ry:number];
type Stop = [offset:number, color:string];
interface Coating {
 edge:Stop[]; reflection:Stop[]; metal:Stop[]; bevel:Stop[];
}
// The light finish uses blue-green shadows to preserve the glass edges and
// alternating metal faces on white. The highlights stay bright in both modes.
const daylight:Coating={
 edge:[[0,'#1f536d96'],[.16,'#2b697675'],[.38,'#4c87904d'],[.57,'#29727658'],[.82,'#529fa760'],[1,'#22506caa']],
 reflection:[[0,'#78b0c033'],[.29,'#83b9c60b'],[.49,'#94bfbe00'],[.76,'#94bfbe00'],[.97,'#29847c20'],[1,'#6ba59b0c']],
 metal:[
  [0,'#2f636b97'],[.08,'#81b3b65c'],[.16,'#206573bb'],[.3,'#6fa1aa79'],[.42,'#547989b3'],
  [.5,'#fde0a56c'],[.59,'#5898a1b3'],[.73,'#7098a580'],[.84,'#195768c4'],[.96,'#8dbdc58c'],[1,'#6fa9ae4d']
 ],
 bevel:[
  [0,'#4e82898c'],[.09,'#3b7986b4'],[.17,'#b7dfdce8'],[.25,'#356572cd'],[.31,'#88b3bad9'],
  [.45,'#e8fcfcf0'],[.5,'#fffffffd'],[.55,'#d8f0eff6'],[.72,'#406575c9'],[.87,'#a9d6d7dd'],[1,'#41727f96']
 ],
};
const night:Coating={
 edge:[[0,'#c7d9ed73'],[.16,'#b2c4d247'],[.38,'#b6c4d32c'],[.57,'#f5f8ff32'],[.82,'#afbecf39'],[1,'#e9f2ff67']],
 reflection:[[0,'#bed6f40c'],[.29,'#c0d6ea04'],[.49,'#c0d6ea00'],[.76,'#c0d6ea00'],[.97,'#e3f3ff10'],[1,'#e3f3ff04']],
 metal:[
  [0,'#bacbd837'],[.08,'#c6d7ea27'],[.16,'#e3edff71'],[.3,'#b7c7d643'],[.42,'#c6d2e28c'],
  [.5,'#fff8d6c4'],[.59,'#cbdaef89'],[.73,'#b1bfd354'],[.84,'#ecf3ff83'],[.96,'#a8b9ca3a'],[1,'#bbc8dd21']
 ],
 bevel:[
  [0,'#e9f1ff21'],[.09,'#b2ccdd69'],[.17,'#e8f4ffdf'],[.25,'#a8bed557'],[.31,'#e9f4ffd0'],
  [.45,'#fff7eee4'],[.5,'#fffffffd'],[.55,'#f3f9fff6'],[.72,'#b0c5db70'],[.87,'#eff6ffc0'],[1,'#cad8e835']
 ],
};

function stops(gradient:CanvasGradient, colors:Stop[]){
 for(const [offset,color] of colors)gradient.addColorStop(offset,color);
 return gradient;
}

function ellipse(ctx:CanvasRenderingContext2D, [cx,rx,ry]:Rim, stroke:string|CanvasGradient, width:number, fill?:CanvasGradient){
 ctx.beginPath();
 ctx.ellipse(cx,0,rx,ry,0,0,Math.PI*2);
 if(fill){ctx.fillStyle=fill;ctx.fill();}
 ctx.strokeStyle=stroke;
 ctx.lineWidth=width;
 ctx.stroke();
}

// A fixed instrument scale stays still while the rotor turns behind it.
let scaleMarks:Path2D|undefined;
function scale(ctx:CanvasRenderingContext2D,light:boolean){
 if(!scaleMarks){
  scaleMarks=new Path2D();
  for(let i=0;i<144;i++){
   const angle=i*Math.PI/72, x=Math.cos(angle), y=Math.sin(angle);
   const length=i%6===0?4:1.25;
   scaleMarks.moveTo(x*94,y*107);
   scaleMarks.lineTo(x*(94+length),y*(107+length));
  }
  for(const sign of [-1,1]){
   scaleMarks.moveTo(0,sign*109);
   scaleMarks.lineTo(0,sign*119);
  }
 }
 ctx.strokeStyle=light?'#2d616c68':'rgba(186,206,222,.26)';
 ctx.lineWidth=.65;
 ctx.stroke(scaleMarks);
 ctx.beginPath();
 for(const side of [-1,1]){
  for(const top of [-1,1]){
   ctx.moveTo(78*side,117*top);
   ctx.lineTo(85*side,117*top);
   ctx.lineTo(85*side,110*top);
  }
 }
 ctx.lineWidth=.75;
 ctx.strokeStyle=light?'#22546382':'rgba(219,230,244,.42)';
 ctx.stroke();
 ctx.fillStyle=light?'#246170cc':'#f8fbffcc';
 for(const sign of [-1,1]){
  ctx.beginPath();
  ctx.arc(0,sign*113,1.2,0,2*Math.PI);
  ctx.fill();
 }
}

function glass(ctx:CanvasRenderingContext2D,time:number,light:boolean){
 const coating=light?daylight:night;
 const edge=stops(ctx.createLinearGradient(0,-100,0,100),coating.edge);
 const reflection=stops(ctx.createLinearGradient(-75,-15,55,25),coating.reflection);
 const drift=Math.sin(time*.53);
 ellipse(ctx,[0,79,91],light?'#36636f35':'#c1d7ed23',.65);
 ellipse(ctx,[-8,67,100],edge,.88,reflection);
 ellipse(ctx,[-5,55+drift*2,100],edge,.74);
 ellipse(ctx,[-4,46,81],light?'#1e526640':'#dbe8f32e',.75);
 ellipse(ctx,[5,53-drift*3,100],light?'#265f7057':'#e2ecf941',.7);
 ellipse(ctx,[21,28+drift*2,100],edge,.82,reflection);
 ellipse(ctx,[24,27+drift*2,100],light?'#264f673b':'#dce6ff2a',.68);
}

const inner:Rim=[-9,57,81], outer:Rim=[-9,75,100], far:Rim=[15,60,100];

// Each curved face joins corresponding angles on two projected rims. A single
// fill per material keeps the specular reflection continuous across facets.
function facets(ctx:CanvasRenderingContext2D, start:Rim, end:Rim, angle:number, fill:CanvasGradient, edge:string){
 const [x,a,b]=start,[u,c,d]=end;
 ctx.beginPath();
 for(let i=-1;i<15;i++){
  const phase=-half+i*pitch+angle;
  const lo=Math.max(-half,phase+.012),hi=Math.min(half,phase+pitch-.012);
  if(lo>=hi)continue;
  ctx.moveTo(x+a*Math.cos(lo),b*Math.sin(lo));
  ctx.ellipse(x,0,a,b,0,lo,hi);
  ctx.ellipse(u,0,c,d,0,hi,lo,true);
  ctx.closePath();
 }
 ctx.fillStyle=fill;
 ctx.fill();
 ctx.lineWidth=.55;
 ctx.strokeStyle=edge;
 ctx.stroke();
}

function rotor(ctx:CanvasRenderingContext2D,time:number,light:boolean){
 const angle=time*.19%pitch;
 const coating=light?daylight:night;
 const metal=stops(ctx.createLinearGradient(0,-100,0,100),coating.metal);
 const bevel=stops(ctx.createLinearGradient(0,-100,0,100),coating.bevel);
 facets(ctx,inner,outer,angle,metal,light?'#23556464':'#e5efff54');
 facets(ctx,outer,far,angle,bevel,light?'#1d596686':'#e9f4ff7a');
 ctx.beginPath();
 for(let i=0;i<5;i++){
  const t=i/4;
  ctx.moveTo(-9+24*t,-100);
  ctx.ellipse(-9+24*t,0,75-15*t,100,0,-half,half);
 }
 ctx.strokeStyle=light?'#3866726b':'#e7f2ff6b';
 ctx.lineWidth=.65;
 ctx.stroke();
 ctx.beginPath();
 ctx.ellipse(inner[0],0,inner[1],inner[2],0,-half,half);
 ctx.strokeStyle=light?'#1d536397':'#e6f2ff87';
 ctx.stroke();
}

// Stretch only the small optical highlight, leaving the rest of the field clear.
function flare(ctx:CanvasRenderingContext2D,x:number,width:number,height:number,color:string,alpha:number){
 ctx.save();
 ctx.translate(x,0);
 ctx.scale(width,height);
 ctx.globalAlpha*=alpha;
 ctx.fillStyle=stops(ctx.createRadialGradient(0,0,0,0,0,1),[
  [0,'#fffdf3'],[.11,color+'aa'],[.37,color+'44'],[1,color+'00']
 ]);
 ctx.fillRect(-1,-1,2,2);
 ctx.restore();
}

export function drawCommandCore(ctx:CanvasRenderingContext2D,x:number,y:number,radius:number,time:number,energy:number,color:string,light:boolean):void{
 if(radius<=0)return;
 ctx.save();
 ctx.translate(x,y);
 ctx.scale(radius/100,radius/100);
 scale(ctx,light);
 glass(ctx,time,light);
 rotor(ctx,time,light);
 const lens=stops(ctx.createLinearGradient(26,0,39,0),[
  [0,'#ffffff00'],[.65,color+'12'],[1,'#fffbec4b']
 ]);
 ellipse(ctx,[33,5,15],color+'73',.85,lens);
 ellipse(ctx,[34,4.5,13],'#fffbe87d',.7);
 flare(ctx,33,62,13+energy*13,color,.34+energy*.45);
 flare(ctx,64,18,25,color,.15+energy*.44);
 flare(ctx,22,96,2.25+energy*1.8,color,.63+energy*.35);
 flare(ctx,33,6+energy*9,6+energy*8,color,.84+energy*.16);
 ctx.restore();
}
