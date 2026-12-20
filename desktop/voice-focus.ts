import type {VoiceFocus} from '../src/protocol/voice-focus.js';
import {localGuideTarget,type VoiceSurface} from './voice-controls.js';

// Derive the box from the same snapshot as the control IDs. Keep context
// around a candidate and never stitch unrelated regions together. If an
// anchor is stale/obscured or the crop would lose little, use the full view.
export async function planningImage(png:Buffer,surface:VoiceSurface,focus?:VoiceFocus){
 if(!focus)return png.toString('base64');
 let left=1,top=1,right=0,bottom=0;
 if('corner' in focus){
  left=focus.corner.startsWith('左')?0:0.42;
  top=focus.corner.endsWith('上')?0:0.42;
  right=left+0.58;bottom=top+0.58;
 }else{
  for(const id of focus.ids){
   const box=localGuideTarget(surface,{id});
   if(!box)return png.toString('base64');
   left=Math.min(left,box.x);top=Math.min(top,box.y);
   right=Math.max(right,box.x+box.w);bottom=Math.max(bottom,box.y+box.h);
  }
  const dx=Math.max(0.11,(0.42-right+left)/2),dy=Math.max(0.12,(0.42-bottom+top)/2);
  left=Math.max(0,left-dx);top=Math.max(0,top-dy);
  right=Math.min(1,right+dx);bottom=Math.min(1,bottom+dy);
 }
 if((right-left)*(bottom-top)>0.72)return png.toString('base64');
 const {default:sharp}=await import('sharp');
 const source=sharp(png,{limitInputPixels:4096*4096,failOn:'error'});
 const {width,height,format}=await source.metadata();
 if(format!=='png'||!width||!height)throw new Error('assist_invalid');
 const x=Math.floor(width*left),y=Math.floor(height*top);
 const image=await source.extract({left:x,top:y,width:Math.min(width,Math.ceil(width*right))-x,
  height:Math.min(height,Math.ceil(height*bottom))-y}).png().toBuffer();
 try{return image.toString('base64');}finally{image.fill(0);}
}
