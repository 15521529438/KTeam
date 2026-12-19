import {intersect,maxVoicePatchBytes,maxVoiceRegions,stripLayout,type Region} from '../src/protocol/voice-regions.js';
import type {VideoSink} from './assist-capture.js';

type Frame=Parameters<VideoSink>[0];
type Size={width:number;height:number};
type Patch=Region&{regions?:Region[]};
type Tile=Patch&{base:string;fullWidth:number;fullHeight:number};
type Upload=(bytes:Buffer,area:{size:Size}|{tile:Tile})=>Promise<string|{retained:string}|undefined>;
type Reference={id:string;pixels:Buffer;size:Size;image:string;ax:string;identity:string;depth:number};
export type FrameReason='initial'|'window'|'geometry'|'depth'|'spread'|'ax'|'oversize'|'delta'|'multi';
export type VoiceChange={reason:FrameReason;regions:number;changedRatio:number;axChanged:boolean;subtle:boolean};
type Result={event:'key'|'tile'|'near'|'same'|'skipped';bytes:number;retained?:true;reason?:FrameReason;regions?:number};
const block=32;
const limit=1152;
const maxDepth=4;

// SSIM over the original RGB channels. A high score can also mean a small
// important change, so it protects context instead of discarding pixels.
function similarity(a:Buffer,b:Buffer,stride:number,r:Region){
 const count=r.width*r.height;
 let score=0;
 for(let channel=0;channel<3;channel++){
  let x=0,y=0,xx=0,yy=0,xy=0;
  for(let j=0;j<r.height;j++){
   const start=((r.top+j)*stride+r.left)*3+channel;
   for(let i=start;i<start+r.width*3;i+=3){
    const m=a[i]!,n=b[i]!;
    x+=m;y+=n;xx+=m*m;yy+=n*n;xy+=m*n;
   }
  }
  const mx=x/count,my=y/count;
  const luminance=(2*mx*my+2.55**2)/(mx*mx+my*my+2.55**2);
  score+=luminance*(2*(xy/count-mx*my)+7.65**2)/((xx+yy)/count-mx*mx-my*my+7.65**2);
 }
 return score/3;
}

function union(a:Region,b:Region):Region{
 const left=Math.min(a.left,b.left),top=Math.min(a.top,b.top);
 return {left,top,width:Math.max(a.left+a.width,b.left+b.width)-left,
  height:Math.max(a.top+a.height,b.top+b.height)-top};
}

function crop(cells:Region[],size:Size,halo:number):Patch|undefined{
 const {width,height}=size,regions:Region[]=[];
 for(const r of cells){
  const left=Math.max(0,r.left-halo),top=Math.max(0,r.top-halo);
  let area={left,top,width:Math.min(r.left+r.width+halo,width)-left,
   height:Math.min(r.top+r.height+halo,height)-top};
  // A merge may reach another previously disjoint component.
  for(let i=0;i<regions.length;){
   if(!intersect(area,regions[i]!)){i++;continue;}
   area=union(area,regions.splice(i,1)[0]!);i=0;
  }
  if(area.width*area.height*3>width*height)return;
  regions.push(area);
 }
 const bounds=regions.reduce(union),area=bounds.width*bounds.height;
 if(regions.length>=2&&regions.length<=maxVoiceRegions){
  regions.sort((a,b)=>a.top-b.top||a.left-b.left);
  const strip=stripLayout(regions),packed=strip.width*strip.height;
  // Keep a single patch when including the gap costs less than a strip
  // and the additional coordinates, or when the strip would be oversized.
  if(strip.height<=limit&&packed*3<=width*height&&(area*3>width*height||packed*2<area))
   return {left:0,top:0,width:strip.width,height:strip.height,regions};
 }
 if(area*3<=width*height)return bounds;
}

function changes(before:Reference,pixels:Buffer,ax:string):'near'|{advice:VoiceChange;region?:Patch}{
 const {width,height}=before.size;
 const columns=Math.ceil(width/block),counts=new Uint16Array(columns*Math.ceil(height/block));
 let changed=0,neutral=before.ax===ax;
 const row=width*3;
 for(let y=0;y<height;y++){
  const start=y*row,end=start+row;
  if(pixels.compare(before.pixels,start,end,start,end)===0)continue;
  const first=Math.floor(y/block)*columns;
  for(let i=start;i<end;i+=3){
   const r=pixels[i]!-before.pixels[i]!,g=pixels[i+1]!-before.pixels[i+1]!,b=pixels[i+2]!-before.pixels[i+2]!;
   if(!(r||g||b))continue;
   changed++;
   counts[first+Math.floor((i-start)/(3*block))]!++;
   if(Math.abs(r)>1||g!==r||b!==r)neutral=false;
  }
 }
 if(neutral&&(!changed||changed*4>=width*height))return 'near';
 const changedRatio=changed/(width*height),axChanged=before.ax!==ax;
 let subtle=false,region:Patch|undefined;
 if(changed&&changedRatio<=1/3){
  const cells:Region[]=[];
  for(let i=0;i<counts.length;i++){
   if(!counts[i])continue;
   const left=i%columns*block,top=Math.floor(i/columns)*block;
   const r={left,top,width:Math.min(width-left,block),height:Math.min(height-top,block)};
   cells.push(r);
   subtle ||= counts[i]!<=8||similarity(before.pixels,pixels,width,r)>=0.95;
  }
  // For pronounced changes the half-block halo can keep a wide edit
  // within budget. Sparse or low-contrast edits retain all context.
  if(before.depth<maxDepth)
   region=crop(cells,before.size,block)??(subtle?undefined:crop(cells,before.size,block/2));
 }
 const reason=!changed?'ax':before.depth>=maxDepth?'depth':!region?'spread':region.regions?'multi':'delta';
 return {region,advice:{reason,regions:region?.regions?.length??(region?1:0),changedRatio,axChanged,subtle}};
}

function stripPixels(pixels:Buffer,stride:number,regions:Region[]){
 const {rows,width,height}=stripLayout(regions);
 const result=Buffer.alloc(width*height*3,128);
 for(const {region:r,y} of rows){
  for(let i=0;i<r.height;i++){
   const start=((r.top+i)*stride+r.left)*3;
   pixels.copy(result,(y+i)*width*3,start,start+r.width*3);
  }
 }
 return result;
}

// A reference exists only for this speech segment and the last acknowledged
// upload. It is not a source for OCR, authorization, planning or click proof.
export class VoiceTiles{
 #base?:Reference;
 #pending=false;
 #cancelUpload?:()=>void;
 #closed=false;
 private clear(){
  this.#base?.pixels.fill(0);
  this.#base=undefined;
 }
 close(){this.#closed=true;this.clear();this.#cancelUpload?.();}
 async offer(frame:Frame,send:Upload,admit?:(change:VoiceChange)=>boolean):Promise<Result|undefined>{
  if(this.#closed||this.#pending)return;
  const {stableHash:image,axRevision:ax,identity,source:{width,height,png}}=frame;
  const prior=this.#base;
  const matches=prior&&prior.identity===identity&&prior.size.width===width&&prior.size.height===height;
  if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width>limit||height>limit||
     frame.rgb&&frame.rgb.length!==width*height*3||frame.width!==width+width%2||frame.height!==height+height%2||
     !png.length||png.length>=4*1024*1024){
   this.clear();return {event:'skipped',bytes:0};
  }
  if(matches&&prior.image===image&&prior.ax===ax)return {event:'same',bytes:0};
  this.#pending=true;
  // The capture owner wipes both buffers as soon as the synchronous sink returns.
  const copy=frame.rgb?undefined:Buffer.from(png),key=Buffer.from(frame.data);
  let pixels:Buffer|undefined=frame.rgb?Buffer.from(frame.rgb):undefined,patch:Buffer|undefined;
  try{
   const {default:sharp}=await import('sharp');
   if(this.#closed)return;
   if(!pixels){
    const decoded=await sharp(copy!,{limitInputPixels:width*height,failOn:'error'}).raw().toBuffer({resolveWithObject:true});
    pixels=decoded.data;
    if(this.#closed)return;
    if(decoded.info.width!==width||decoded.info.height!==height||decoded.info.channels!==3)throw Error('voice_video_invalid');
   }
   let region:Patch|undefined,reason:FrameReason=!prior?'initial':prior.identity!==identity?'window':'geometry';
   if(matches){
    const diff=changes(prior,pixels,ax);
    if(diff==='near')return {event:'near',bytes:0};
    region=diff.region;reason=diff.advice.reason;
    if(admit&&!admit(diff.advice))return {event:'skipped',bytes:0,retained:true};
    if(this.#closed)return;
   }
   const size={width,height};
   if(region){
    if(region.regions){
     const strip=stripPixels(pixels,width,region.regions);
     try{
      patch=await sharp(strip,{raw:{width:region.width,height:region.height,channels:3}}).png({compressionLevel:2}).toBuffer();
     }finally{strip.fill(0);}
    }else patch=await sharp(pixels,{raw:{width,height,channels:3}}).extract(region).png({compressionLevel:2}).toBuffer();
    if(this.#closed)return;
    if(patch.length>maxVoicePatchBytes){patch.fill(0);region=undefined;patch=undefined;reason='oversize';}
   }
   const bytes=patch??key;
   copy?.fill(0);
   if(patch)key.fill(0);
   // Media transport takes its own synchronous copy. Retire this copy and
   // the candidate pixels immediately if the host receipt is still pending.
   this.#cancelUpload=()=>{bytes.fill(0);pixels?.fill(0);};
   const id=await send(bytes,region&&prior?{tile:{...region,fullWidth:width,fullHeight:height,base:prior.id}}:{size});
   if(this.#closed)return;
   // A refusal never advances the chain. Wipe the rejected pixels in finally.
   if(matches&&typeof id==='object'&&id.retained===prior.id)return {event:'skipped',bytes:0,retained:true};
   this.clear();
   if(typeof id!=='string'||!id||id===prior?.id)return {event:'skipped',bytes:0};
   this.#base={id,pixels,size,image,ax,identity,depth:region&&prior?prior.depth+1:0};
   pixels=undefined;
   return region?{event:'tile',bytes:bytes.length,reason,regions:region.regions?.length??1}:{event:'key',bytes:bytes.length,reason};
  }catch{
   this.clear();
   if(!this.#closed)return {event:'skipped',bytes:0};
  }finally{
   this.#cancelUpload=undefined;this.#pending=false;
   copy?.fill(0);key.fill(0);patch?.fill(0);pixels?.fill(0);
  }
 }
}
