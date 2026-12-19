import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {decodeVoiceVideo} from './voice-video.js';
import {intersect,maxVoicePatchBytes,maxVoiceRegions,stripLayout} from '../protocol/voice-regions.js';

const side=z.number().int().min(1).max(1152);
const offset=z.number().int().min(0).max(1151);
const size=z.strictObject({width:side,height:side});
const rect={left:offset,top:offset,width:side,height:side};
const tile=z.strictObject({base:z.string().uuid(),...rect,fullWidth:side,fullHeight:side,
 regions:z.array(z.strictObject(rect)).min(2).max(maxVoiceRegions).optional()}).refine(t=>{
 const {regions,width,height,fullWidth,fullHeight}=t;
 if(!regions)return t.left+width<=fullWidth&&t.top+height<=fullHeight&&width*height<fullWidth*fullHeight;
 if(t.left||t.top||width*height*3>fullWidth*fullHeight||regions.length>maxVoiceRegions)return false;
 const strip=stripLayout(regions);
 return strip.width===width&&strip.height===height&&regions.every((r,i)=>{
  const prev=regions[i-1];
  return r.left+r.width<=fullWidth&&r.top+r.height<=fullHeight&&
   (!prev||prev.top<r.top||prev.top===r.top&&prev.left<r.left)&&
   !regions.slice(0,i).some(p=>intersect(p,r));
 });
});
export const voiceFrameFields={clip:z.string().uuid(),size:size.optional(),tile:tile.optional()};
type Geometry={size?:z.infer<typeof size>;tile?:z.infer<typeof tile>};
type Base={width:number;height:number;depth:number;id:string};
export type CheckedPicture={bytes:Buffer;media:'image/jpeg'|'image/png';position:string};

// One chain per active speech clip. Never infer a base from window size,
// a matching hash or a previous clip, even within the same window.
export class VoiceFrames{
 private base?:Base;
 private sending=false;
 private closed=false;
 close(){this.closed=true;this.base=undefined;}
 // A skipped frame can only refer to the exact previously accepted chain.
 // During delivery even the previous base is uncertain and cannot be kept.
 retained({size:key,tile:part}:Geometry){
  const old=this.base;
  if(!old||this.closed||this.sending||!!key===!!part)return;
  if(part&&part.base===old.id&&part.fullWidth===old.width&&part.fullHeight===old.height&&old.depth<4&&
     tile.safeParse(part).success)return old.id;
  if(key&&key.width===old.width&&key.height===old.height)return old.id;
 }
 async deliver(area:Geometry,packet:Buffer,signal:AbortSignal,
   send:(frame:CheckedPicture)=>Promise<boolean>,decode=decodeVoiceVideo){
  const {size:key,tile:part}=area;
  if(this.closed||this.sending||signal.aborted||!!key===!!part)return;
  const old=this.base;
  if(part&&!this.retained(area))return;
  this.sending=true;
  // A failed or uncertain upload forces a full refresh.
  this.base=undefined;
  let bytes:Buffer|undefined;
  try{
   const {default:sharp}=await import('sharp');
   if(this.closed||signal.aborted)return;
   const limit={limitInputPixels:1152*1152,failOn:'error' as const};
   let next:Base,frame:CheckedPicture;
   if(part&&old){
    if(packet.length>maxVoicePatchBytes)return;
    const {width,height,left,top,regions}=part;
    const src=sharp(packet,limit);
    const meta=await src.metadata();
    if(meta.format!=='png'||meta.width!==width||meta.height!==height||meta.channels!==3||
       (meta.pages??1)!==1||meta.orientation!==undefined)return;
    bytes=await src.png().toBuffer();
    next={...old,id:randomUUID(),depth:old.depth+1};
    const position=regions?
     '局部拼图，非实际布局。原图 '+old.width+'×'+old.height+'，左对齐，自上而下各块的原图坐标和大小为 '+
      regions.map(r=>'('+r.left+','+r.top+') '+r.width+'×'+r.height).join('、')+'。忽略灰色填充和分隔行。':
     '局部更新，原图 '+old.width+'×'+old.height+'，左上角 ('+left+','+top+')，大小 '+width+'×'+height+'。';
    frame={bytes,media:'image/png',position:position+'其余区域不在此图中。'};
   }else if(key){
    bytes=await decode(packet,signal);
    const meta=await sharp(bytes,limit).metadata();
    if(meta.format!=='jpeg'||meta.width!==key.width+key.width%2||meta.height!==key.height+key.height%2)return;
    next={...key,id:randomUUID(),depth:0};
    frame={bytes,media:'image/jpeg',position:'当前完整画面 '+key.width+'×'+key.height+'。'};
   }else return;
   if(this.closed||signal.aborted||!await send(frame)||this.closed||signal.aborted)return;
   this.base=next;
   return next.id;
  }finally{bytes?.fill(0);this.sending=false;}
 }
}
