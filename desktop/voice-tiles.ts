import type {VideoSink} from './assist-capture.js';

type Frame=Parameters<VideoSink>[0];
type Size={width:number;height:number};
type Patch=Size&{left:number;top:number};
type Tile=Patch&{base:string;fullWidth:number;fullHeight:number};
type Upload=(bytes:Buffer,area:{size:Size}|{tile:Tile})=>Promise<string|{retained:string}|undefined>;
type Reference={id:string;pixels:Buffer;size:Size;image:string;ax:string;identity:string;depth:number};
type Result={event:'key'|'tile'|'near'|'same'|'skipped';bytes:number;retained?:true};
const block=32;
const limit=1152;
const maxDepth=4;

// Use the original, checked RGB values. A single changed glyph, indicator
// or edge pixel must still reach the model. Only widespread, one-level
// neutral flicker with unchanged accessibility state can be ignored.
function changes(before:Reference,pixels:Buffer,ax:string):Patch|'near'|undefined{
 const {width,height}=before.size;
 let minX=width,minY=height,maxX=-1,maxY=-1,changed=0,neutral=before.ax===ax;
 const row=width*3;
 for(let y=0;y<height;y++){
  const start=y*row,end=start+row;
  if(pixels.compare(before.pixels,start,end,start,end)===0)continue;
  minY=Math.min(minY,y);maxY=y;
  for(let i=start;i<end;i+=3){
   const r=pixels[i]!-before.pixels[i]!,g=pixels[i+1]!-before.pixels[i+1]!,b=pixels[i+2]!-before.pixels[i+2]!;
   if(!(r||g||b))continue;
   const x=(i-start)/3;
   minX=Math.min(minX,x);maxX=Math.max(maxX,x);
   changed++;
   if(Math.abs(r)>1||g!==r||b!==r)neutral=false;
  }
  if(!neutral&&(maxX-minX+1)*(maxY-minY+1)*3>width*height)return;
 }
 if(neutral&&(!changed||changed*4>=width*height))return 'near';
 if(!changed||before.depth>=maxDepth)return;
 // Add one context block on each side. Distant changes and large edits
 // refresh the whole frame instead of emitting many disconnected tiles.
 const left=Math.max(0,(Math.floor(minX/block)-1)*block),top=Math.max(0,(Math.floor(minY/block)-1)*block);
 const right=Math.min(width,(Math.floor(maxX/block)+2)*block),bottom=Math.min(height,(Math.floor(maxY/block)+2)*block);
 if((right-left)*(bottom-top)*3<=width*height)return {left,top,width:right-left,height:bottom-top};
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
 async offer(frame:Frame,send:Upload):Promise<Result|undefined>{
  if(this.#closed||this.#pending)return;
  const {stableHash:image,axRevision:ax,identity,source:{width,height,png}}=frame;
  const prior=this.#base;
  const matches=prior&&prior.identity===identity&&prior.size.width===width&&prior.size.height===height;
  if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width>limit||height>limit||
     frame.width!==width+width%2||frame.height!==height+height%2||!png.length||png.length>=4*1024*1024){
   this.clear();return {event:'skipped',bytes:0};
  }
  if(matches&&prior.image===image&&prior.ax===ax)return {event:'same',bytes:0};
  this.#pending=true;
  // The capture owner wipes both buffers as soon as the synchronous sink returns.
  const copy=Buffer.from(png),key=Buffer.from(frame.data);
  let pixels:Buffer|undefined,patch:Buffer|undefined;
  try{
   const {default:sharp}=await import('sharp');
   if(this.#closed)return;
   const decoded=await sharp(copy,{limitInputPixels:width*height,failOn:'error'}).raw().toBuffer({resolveWithObject:true});
   pixels=decoded.data;
   if(this.#closed)return;
   if(decoded.info.width!==width||decoded.info.height!==height||decoded.info.channels!==3)throw Error('voice_video_invalid');
   let region=matches?changes(prior,pixels,ax):undefined;
   if(region==='near')return {event:'near',bytes:0};
   const size={width,height};
   if(region){
    patch=await sharp(pixels,{raw:{width,height,channels:3}}).extract(region).png({compressionLevel:2}).toBuffer();
    if(this.#closed)return;
    // Large high-entropy crops can exceed the live image limit.
    if(patch.length>1024*1024){patch.fill(0);region=undefined;patch=undefined;}
   }
   const bytes=patch??key;
   copy.fill(0);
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
   return {event:region?'tile':'key',bytes:bytes.length};
  }catch{
   this.clear();
   if(!this.#closed)return {event:'skipped',bytes:0};
  }finally{
   this.#cancelUpload=undefined;this.#pending=false;
   copy.fill(0);key.fill(0);patch?.fill(0);pixels?.fill(0);
  }
 }
}
