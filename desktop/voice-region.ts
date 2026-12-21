import {remoteClockTicked,remoteTextMoved} from './voice-passive-text.js';
import {isDeepStrictEqual} from 'node:util';
import {createHash} from 'node:crypto';
import {canVerifyLocally,describeAction,disclosureControl,focusSite,localGuideTarget,quickNavigationTarget,remoteCounterChanged,sameFocusSite,samePanelLauncher,webPanelTarget,type VoiceAction,type VoiceSurface} from './voice-controls.js';

// Geometry and digests are never serialized to the planner.
type Frame={width:number;height:number;png:Buffer};
type Region={digest:string;geometry:string;crop:{left:number;top:number;width:number;height:number}};
const fingerprints=new WeakMap<VoiceSurface,Map<number,Region>>();
// A background toolbar can stop for several display ticks midway through
// repainting. Track only the reversible direct children, never AX tokens.
const backgroundBars=new WeakMap<VoiceSurface,ReadonlySet<number>>();
export function recordBackgroundToolbar(surface:VoiceSurface,ids?:ReadonlySet<number>){
 if(ids?.size)backgroundBars.set(surface,ids);
 else backgroundBars.delete(surface);
}

export async function recordControlRegions(surface:VoiceSurface,frame:Frame,
 window:{width:number;height:number},signal:AbortSignal,prior?:VoiceSurface){
 const {width,height,png}=frame;
 if(signal.aborted||!(width>0&&height>0&&window.width>0&&window.height>0))return;
 const regions=surface.controls.flatMap(({id,role,label,actions})=>{
  const box=localGuideTarget(surface,{id});
  if(!box)return [];
  if(actions.includes('focus')){
   if(!focusSite(surface,{action:'focus',id}))return [];
  }else{
   if(!['AXButton','AXRadioButton'].includes(role)||surface.controls.some(c=>c.id!==id&&c.label===label))return [];
   const click={action:'click',id} as const;
   if(!canVerifyLocally(surface,click)||!describeAction(surface,click).confirm)return [];
  }
  // Include borders and neighbouring pixels, rounding outwards in backing pixels.
  const padX=8/window.width,padY=8/window.height;
  const left=Math.max(0,Math.floor((box.x-padX)*width));
  const top=Math.max(0,Math.floor((box.y-padY)*height));
  const right=Math.min(width,Math.ceil((box.x+box.w+padX)*width));
  const bottom=Math.min(height,Math.ceil((box.y+box.h+padY)*height));
  if(box.w*width<4||box.h*height<4||left>=right||top>=bottom)return [];
  const geometry=JSON.stringify([width,height,box,left,top,right,bottom]);
  return [{id,geometry,left,top,right,bottom}];
 });
 if(!regions.length)return;
 // The new tree still supplies visibility and unique tokens. Reuse only
 // hashes of the very same pixels at the very same verified locations.
 const saved=prior&&prior.revision===surface.revision?fingerprints.get(prior):undefined;
 if(saved&&saved.size===regions.length&&regions.every(r=>saved.get(r.id)?.geometry===r.geometry)){
  fingerprints.set(surface,saved);
  return;
 }
 const {default:sharp}=await import('sharp');
 const raw=await sharp(png,{limitInputPixels:width*height,failOn:'error'}).raw().toBuffer({resolveWithObject:true});
 const {data,info}=raw;
 try{
  if(signal.aborted||info.width!==width||info.height!==height||info.channels!==3)return;
  const parts=new Map<number,Region>();
  for(const {id,geometry,left,top,right,bottom} of regions){
   const digest=createHash('sha256').update(geometry);
   for(let y=top;y<bottom;y++)digest.update(data.subarray((y*width+left)*3,(y*width+right)*3));
   parts.set(id,{digest:digest.digest('hex'),geometry,crop:{left,top,width:right-left,height:bottom-top}});
  }
  fingerprints.set(surface,parts);
 }finally{data.fill(0);}
}

// Only an unselected, uniquely bound choice with an independently
// verifiable state can use the read-only settling path.
function boundChoice(surface:VoiceSurface,action:VoiceAction){
 return action.action==='click'&&!!fingerprints.get(surface)?.has(action.id)&&
  surface.controls.some(c=>c.id===action.id&&c.role==='AXRadioButton')&&canVerifyLocally(surface,action);
}

function sameBinding(before:VoiceSurface,action:VoiceAction,current:VoiceSurface){
 if(action.action!=='click'||before.identity!==current.identity||before.axRevision!==current.axRevision)return false;
 const region=fingerprints.get(before)?.get(action.id);
 return !!region&&region.geometry===fingerprints.get(current)?.get(action.id)?.geometry;
}

export function canWaitForRepaint(before:VoiceSurface,action:VoiceAction,current:VoiceSurface){
 return sameBinding(before,action,current)&&
  (quickNavigationTarget(before,action)&&quickNavigationTarget(current,action)||
   boundChoice(before,action)&&boundChoice(current,action));
}

// After a first approval, an expanded/collapsed control may briefly
// repaint its highlight. This only permits waiting for the exact approved
// revision. It never transfers an approval to a different image.
export function canAwaitApprovedRevision(before:VoiceSurface,action:VoiceAction,current:VoiceSurface,renewed:boolean){
 return canWaitForRepaint(before,action,current)||
  !renewed&&sameBinding(before,action,current)&&disclosureControl(before,action)&&disclosureControl(current,action);
}

// The first frame of a visual choice or reversible disclosure may be transient. Bind
// its first approval to the stable image. Never refresh an approval already
// granted, transfer a token, change the target, or issue input from here.
export async function choiceForConfirmation(plan:VoiceSurface,action:VoiceAction,
 read:()=>Promise<VoiceSurface>,signal:AbortSignal,visual=false){
 // A floating panel launcher may still be painting on the first local
 // plan. Settle it before asking, without changing a granted approval.
 const panel=webPanelTarget(plan,action);
 const eligible=(next:VoiceSurface)=>canWaitForRepaint(plan,action,next)||
  panel&&webPanelTarget(next,action)&&(sameBinding(plan,action,next)||sameControlRegion(plan,action,next))||
  visual&&sameBinding(plan,action,next)&&disclosureControl(plan,action)&&disclosureControl(next,action);
 if(!eligible(plan))return plan;
 const background=action.action==='click'&&quickNavigationTarget(plan,action)&&backgroundBars.get(plan)?.has(action.id);
 let repainted=false,stable=0;
 let previous=plan;
 for(let i=0;i<(repainted?5:3);i++){
  signal.throwIfAborted();
  const current=await read();
  signal.throwIfAborted();
  if(!eligible(current)){
   // Unrelated content may change before the user has seen a prompt.
   // For a uniquely bound launcher with unchanged surrounding pixels
   // collect a second complete view. A torn or moving tree cannot pass.
   if(!panel||visual||!samePanelLauncher(plan,action,current)||!canResampleNavigation(plan,action,current))break;
   if(i>0&&current.revision===previous.revision)return current;
   previous=current;
   continue;
  }
  // Only a changing background target pays for the additional read. Two
  // identical frames can still be an intermediate toolbar paint. Ask once
  // the new image has settled. Dispatch will independently recheck it.
  if(background&&action.action==='click'){
   if(!backgroundBars.get(current)?.has(action.id))break;
   if(!sameControlRegion(plan,action,current))repainted=true;
   if(repainted){
    stable=previous.revision===current.revision?stable+1:1;
    if(stable>=3)return current;
    previous=current;
    continue;
   }
  }
  // A visual plan can be older than the animation. Compare two post-plan
  // reads. A changed target must settle on two identical complete frames.
  if((!visual||i>0)&&(current.revision===previous.revision||
    sameControlRegion(plan,action,current)&&sameControlRegion(previous,action,current)))return current;
  previous=current;
 }
 throw Error('assist_changed');
}

// A torn sample can justify another read, never a click. The new sample
// must pass the original approval checks, including the full AX revision
// when the image is identical.
export function canResampleNavigation(before:VoiceSurface,action:VoiceAction,current:VoiceSurface){
 if((action.action!=='click'&&action.action!=='focus')||before.identity!==current.identity)return false;
 const region=fingerprints.get(before)?.get(action.id);
 if(!region||region.digest!==fingerprints.get(current)?.get(action.id)?.digest||
    !isDeepStrictEqual(before.controls,current.controls)||!isDeepStrictEqual(before.fields,current.fields))return false;
 if(action.action==='focus')return sameFocusSite(before,action,current);
 return quickNavigationTarget(before,action)&&quickNavigationTarget(current,action)||
  webPanelTarget(before,action)&&webPanelTarget(current,action);
}

export function sameControlRegion(before:VoiceSurface,action:VoiceAction,current:VoiceSurface){
 if((action.action!=='click'&&action.action!=='focus')||before.identity!==current.identity)return false;
 const a=fingerprints.get(before)?.get(action.id);
 if(!a||a.digest!==fingerprints.get(current)?.get(action.id)?.digest)return false;
 if(action.action==='focus')return before.axRevision===current.axRevision&&sameFocusSite(before,action,current);
 if(before.axRevision===current.axRevision||remoteCounterChanged(before,action.id,current))return true;
 if(webPanelTarget(before,action)&&webPanelTarget(current,action)&&remoteClockTicked(before,current))return true;
 const box=localGuideTarget(current,action);
 return !!box&&quickNavigationTarget(before,action)&&quickNavigationTarget(current,action)&&
  remoteTextMoved(before,current,box);
}


// Only for the final read while waiting for an already dispatched disclosure.
// A small, widespread colour fluctuation can prevent exact settling. Never
// use this comparison to approve, dispatch, or reuse a previous decision.
export async function disclosureSample(surface:VoiceSurface,id:number,frame:Frame,signal:AbortSignal){
 const region=fingerprints.get(surface)?.get(id);
 if(!region||signal.aborted||region.crop.width*region.crop.height*3>256*1024)return;
 const {geometry,crop,digest}=region;
 const pixels=async(source:Frame,expected:string)=>{
  const {default:sharp}=await import('sharp');
  const buf=await sharp(source.png,{limitInputPixels:source.width*source.height,failOn:'error'})
   .extract(crop).raw().toBuffer();
  if(!signal.aborted&&buf.length===crop.width*crop.height*3&&
     createHash('sha256').update(geometry).update(buf).digest('hex')===expected)return buf;
  buf.fill(0);
 };
 const prior=await pixels(frame,digest).catch(()=>undefined);
 if(!prior)return;
 let cleared=false;
 const clear=()=>{
  cleared=true;
  prior.fill(0);
  clearTimeout(timer);
  signal.removeEventListener('abort',clear);
 };
 const timer=setTimeout(clear,1350);
 signal.addEventListener('abort',clear,{once:true});
 if(signal.aborted){clear();return;}
 return {clear,async stable(next:VoiceSurface,target:number,latest:Frame){
  const current=fingerprints.get(next)?.get(target);
  if(cleared||target!==id||next.identity!==surface.identity||next.axRevision!==surface.axRevision||
     current?.geometry!==geometry)return false;
  const data=await pixels(latest,current.digest).catch(()=>undefined);
  if(!data)return false;
  try{
   if(cleared)return false;
   let different=0,sum=0;
   for(let i=0;i<data.length;i+=3){
    const delta=Math.max(Math.abs(data[i]!-prior[i]!),Math.abs(data[i+1]!-prior[i+1]!),Math.abs(data[i+2]!-prior[i+2]!));
    if(delta>6)return false;
    if(delta){different++;sum+=delta;}
   }
   return different*4>=data.length/3&&sum<=different*1.5;
  }finally{data.fill(0);}
 }};
}
