import {createHash} from 'node:crypto';
import {canVerifyLocally,describeAction,localGuideTarget,remoteCounterChanged,type VoiceAction,type VoiceSurface} from './voice-controls.js';

// Only local digests survive the observation. They are never serialized to the planner.
const fingerprints=new WeakMap<VoiceSurface,Map<number,string>>();

export async function recordControlRegions(surface:VoiceSurface,frame:{width:number;height:number;png:Buffer},
 window:{width:number;height:number},signal:AbortSignal){
 const {width,height,png}=frame;
 if(signal.aborted||!(width>0&&height>0&&window.width>0&&window.height>0))return;
 const regions=surface.controls.flatMap(({id,role,label})=>{
  const box=localGuideTarget(surface,{id});
  if(!box||!['AXButton','AXRadioButton'].includes(role)||
     surface.controls.some(c=>c.id!==id&&c.label===label))return [];
  const click={action:'click',id} as const;
  if(!canVerifyLocally(surface,click)||!describeAction(surface,click).confirm)return [];
  // Include borders and neighbouring pixels, rounding outwards in backing pixels.
  const padX=8/window.width,padY=8/window.height;
  const left=Math.max(0,Math.floor((box.x-padX)*width));
  const top=Math.max(0,Math.floor((box.y-padY)*height));
  const right=Math.min(width,Math.ceil((box.x+box.w+padX)*width));
  const bottom=Math.min(height,Math.ceil((box.y+box.h+padY)*height));
  if(box.w*width<4||box.h*height<4||left>=right||top>=bottom)return [];
  return [{id,box,left,top,right,bottom}];
 });
 if(!regions.length)return;
 const {default:sharp}=await import('sharp');
 const raw=await sharp(png,{limitInputPixels:width*height,failOn:'error'}).raw().toBuffer({resolveWithObject:true});
 const {data,info}=raw;
 try{
  if(signal.aborted||info.width!==width||info.height!==height||info.channels!==3)return;
  const parts=new Map<number,string>();
  for(const {id,box,left,top,right,bottom} of regions){
   const digest=createHash('sha256').update(JSON.stringify([width,height,box,left,top,right,bottom]));
   for(let y=top;y<bottom;y++)digest.update(data.subarray((y*width+left)*3,(y*width+right)*3));
   parts.set(id,digest.digest('hex'));
  }
  fingerprints.set(surface,parts);
 }finally{data.fill(0);}
}

export function sameControlRegion(before:VoiceSurface,action:VoiceAction,current:VoiceSurface){
 if(action.action!=='click'||before.identity!==current.identity)return false;
 const a=fingerprints.get(before)?.get(action.id);
 return a!==undefined&&a===fingerprints.get(current)?.get(action.id)&&
  (before.axRevision===current.axRevision||remoteCounterChanged(before,action.id,current));
}
