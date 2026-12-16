import {randomUUID} from 'node:crypto';
import {setTimeout as pause} from 'node:timers/promises';
import {KTeamError} from '../src/errors.js';
import {controlPlan,controlStepLimit,verifiedControlResult,type PartialControlResult} from '../src/protocol/voice-control.js';
import type {AssistText} from '../src/protocol/screen-assist.js';
import {createAssistCapture,VoiceSelectionChanged} from './assist-capture.js';
import {describeAction,verifyAction,type VoiceAction,type VoiceSurface} from './voice-controls.js';

type Capture=Pick<ReturnType<typeof createAssistCapture>,'controlList'|'observe'|'perform'|'close'>&
 Partial<Pick<ReturnType<typeof createAssistCapture>,'checkControl'|'startControl'|'localReceipt'>>;
type Observation=Awaited<ReturnType<Capture['observe']>>;
type Warm={reading:boolean;extended?:boolean;controller:AbortController;read:Promise<Observation|undefined>;expires?:NodeJS.Timeout};
export type StepEvent='plan'|'dispatch'|'verified'|'approval'|'observe'|'prefetched'|'native'|'localReceipt'|'localPlan';
export type Progress={sequence:number;step:number;message:string;approval?:{id:string;label:string}};
type Turn={generation:number;held?:Promise<void>;controller:AbortController;progress:Progress;decide?:(allow:boolean)=>void};
type Input={
 notify?:(value:Progress)=>void;
 metric?:(name:StepEvent,ms?:number)=>void;
 sequence:number;controlId:string;previous?:AssistText&{question:string};
 localNavigation?:boolean;
 guard:()=>void;revalidate:()=>Promise<void>;
 request:(value:Record<string,unknown>,signalLocal?:(finalAction:boolean)=>void)=>Promise<unknown>;
};
const failure=(code:string)=>new KTeamError(code,409);
// IDs and image bytes change as the UI redraws. A spoken turn may act on a
// verified semantic target only once, even after navigation renumbers it.
function controlKey(control:VoiceSurface['controls'][number]){
 return JSON.stringify([control.role,control.label,control.actions]);
}
const answer=(suggestion:string):AssistText=>({suggestion,tradeoff:'',draft:''});

// A single use owner for the window picker, local tokens and pending decision.
// The renderer never receives a driver token, a process ID or an executable plan.
export class VoiceComputer{
 private choices?:Awaited<ReturnType<Capture['controlList']>>;
 private selected?:{windowId:string;identity:string};
 private turn?:Turn;
 private warm?:Warm;
 private lastWarm=-Infinity;
 // A pause can overlap recognition with a local read. It never authorizes a
 // plan. Use a single slot, no history, and discard on cancellation or expiry.
 prefetch(stage?:(png:Buffer)=>void,quiet=false){
  if(!this.ready||!this.selected||this.turn||!this.capture.checkControl)return;
  if(this.warm?.reading){
   // A large window can still be enumerating when the first pause arrives.
   // Give that one read time to finish. Never refresh the screenshot timestamp.
   if(quiet&&!this.warm.extended){
    this.warm.extended=true;
    this.expireWarm(this.warm);
   }
   return;
  }
  if(performance.now()-this.lastWarm<950)return;
  this.lastWarm=performance.now();
  this.discardWarm();
  const windowId=this.selected.windowId,controller=new AbortController();
  const read=this.capture.observe(windowId,controller.signal).catch(()=>undefined);
  const warm:Warm=this.warm={controller,read,reading:true};
  void read.then(observation=>{
   warm.reading=false;
   if(observation&&this.warm===warm&&this.selected?.identity===observation.surface.identity)stage?.(observation.frame.png);
  }).catch(()=>{});
  this.expireWarm(warm);
 }
 private expireWarm(warm:Warm){
  clearTimeout(warm.expires);
  warm.expires=setTimeout(()=>{if(this.warm===warm)this.discardWarm();},2400).unref();
 }
 discardWarm(){
  const warm=this.warm;if(!warm)return;
  this.warm=undefined;clearTimeout(warm.expires);
  if(warm.reading)warm.controller.abort();
  void warm.read.then(result=>result?.frame.png.fill(0));
 }
 private async firstObservation(windowId:string,signal:AbortSignal,metric:Input['metric']){
  const warm=this.warm;
  if(warm){
   this.warm=undefined;clearTimeout(warm.expires);
   const claimedAt=performance.now();
   const cancel=()=>warm.controller.abort();
   signal.addEventListener('abort',cancel,{once:true});
   const observation=await warm.read;
   signal.removeEventListener('abort',cancel);
   if(observation){
    try{
     signal.throwIfAborted();
     await this.capture.checkControl!(windowId,signal);
     const age=performance.now()-(observation.capturedAt??-Infinity);
     // A slow tree can finish long after the screenshot. A shot actually
     // captured after this turn asked for it is a regular fresh read.
     const afterClaim=observation.capturedAt!==undefined&&observation.capturedAt>=claimedAt;
     if(age>=0&&(afterClaim||age<1350)){metric?.('prefetched');return observation;}
    }catch(error){observation.frame.png.fill(0);throw error;}
    observation.frame.png.fill(0);
   }
  }
  signal.throwIfAborted();
  return this.capture.observe(windowId,signal);
 }
 private lifetime=new AbortController();
 constructor(private capture:Capture=createAssistCapture()){}
 get ready(){return !!this.selected&&!this.lifetime.signal.aborted;}
 startControl(){
  if(!this.selected||!this.ready||this.turn)throw failure('assist_stale');
  this.capture.startControl?.(this.selected.windowId);
 }
 get progress(){return this.turn?.held?undefined:this.turn?.progress;}
 hold(sequence:number){
  const turn=this.turn;
  // The answer may already be on its way to the panel. VoiceBar still
  // fences acceptance using its own turn until the candidate is resolved.
  if(!turn)return ()=>{};
  if(turn.progress.sequence!==sequence||turn.held)throw failure('assist_stale');
  const {signal}=turn.controller;
  let resolve!:()=>void;
  const held=turn.held=new Promise<void>(done=>{resolve=done;});
  turn.generation++;
  const release=()=>{
   signal.removeEventListener('abort',release);
   if(turn.held===held)turn.held=undefined;
   resolve();
  };
  signal.addEventListener('abort',release,{once:true});
  return release;
 }
 interrupt(){
  this.lastWarm=-Infinity;
  this.discardWarm();
  const turn=this.turn;
  this.turn=undefined;
  turn?.controller.abort();
 }
 close(){
  this.interrupt();this.lifetime.abort();this.capture.close();
  this.choices=undefined;this.selected=undefined;
 }
 async preview(requested?:string){
  this.discardWarm();
  const signal=this.lifetime.signal;
  this.selected=undefined;
  if(!this.choices)this.choices=await this.capture.controlList(signal);
  const rows=this.choices;
  if(!rows.length)throw failure('assist_no_window');
  const windows=rows.map(({id,label})=>({id,label}));
  const row=rows.find(r=>requested?r.id===requested:r.frontmost);
  if(!row){
   if(requested)throw failure('assist_changed');
   return {windows,windowId:''};
  }
  const {surface,frame}=await this.capture.observe(row.id,signal);
  try{
   signal.throwIfAborted();
   this.selected={windowId:row.id,identity:surface.identity};
   return {windows,windowId:row.id,preview:{png:frame.png.toString('base64'),width:frame.width,height:frame.height}};
  }finally{frame.png.fill(0);}
 }
 decide(sequence:number,approvalId:string,allow:boolean){
  const turn=this.turn;
  if(!turn?.decide||turn.held||turn.progress.sequence!==sequence||turn.progress.approval?.id!==approvalId)throw failure('assist_stale');
  turn.decide(allow);
 }
 private confirm(turn:Turn,label:string,input:Input){
  const at=performance.now();
  const {signal}=turn.controller;
  return new Promise<boolean>(resolve=>{
   const finish=(allow:boolean)=>{
    clearTimeout(timer);signal.removeEventListener('abort',cancel);
    turn.decide=undefined;delete turn.progress.approval;
    input.metric?.('approval',performance.now()-at);
    resolve(allow);
   };
   const cancel=()=>finish(false);
   const timer=setTimeout(cancel,25000).unref();
   turn.progress.approval={id:randomUUID(),label};
   turn.decide=finish;
   input.notify?.({...turn.progress});
   signal.addEventListener('abort',cancel,{once:true});
  });
 }
 async run(input:Input):Promise<AssistText|{partial:PartialControlResult}>{
  if(!this.selected||this.turn||!this.ready)throw failure('assist_stale');
  const {windowId,identity}=this.selected;
  const {sequence,controlId,previous}=input;
  const turn:Turn={generation:0,controller:new AbortController(),progress:{sequence,step:1,message:'正在查看窗口'}};
  this.turn=turn;
  const {signal}=turn.controller;
  const guard=()=>{
   if(signal.aborted||turn!==this.turn)throw failure('assist_cancelled');
   input.guard();
  };
  const results:string[]=[],used=new Set<string>();
  let pending:{before:VoiceSurface;action:VoiceAction;label:string;app:string;last:boolean}|undefined;
  let navigating=false;
  try{
   for(let step=1;step<=controlStepLimit;step++){
    while(turn.held)await turn.held;
    guard();
    turn.progress={sequence,step,message:pending?'正在核对操作结果':'正在查看窗口'};
    input.notify?.({...turn.progress});
    const observed=performance.now();
    // Only a host-confirmed final navigation step can finish without another
    // picture. A missing predicate falls back to observation, never another click.
    const receiptOnly=pending?.last;
    if(pending?.last&&this.capture.localReceipt){
     const verified=await this.capture.localReceipt(windowId,pending.before,pending.action,signal);
     while(turn.held)await turn.held;
     guard();
     if(verified){
      input.metric?.('localReceipt',performance.now()-observed);
      input.metric?.('verified');
      results.push(verifiedControlResult(pending.label));
      const app=pending.app;
      pending=undefined;
      const result=await input.request({sequence,step,controlId,app,controls:[],results:[...results],previous});
      while(turn.held)await turn.held;
      guard();
      const receipt=controlPlan.parse(result);
      if(receipt.action!=='answer')throw failure('assist_invalid');
      return answer(receipt.text);
     }
    }
    let observation=step===1?await this.firstObservation(windowId,signal,input.metric):await this.capture.observe(windowId,signal);
    input.metric?.('observe',performance.now()-observed);
    // A slow UI can expose the previous state once. Only re-read the same
    // window. An uncertain side effect must never cause another dispatch.
    if(pending&&observation.surface.identity===identity&&!verifyAction(pending.before,pending.action,observation.surface)){
     observation.frame.png.fill(0);
     guard();
     await pause(180,undefined,{signal});
     while(turn.held)await turn.held;
     guard();
     const retry=performance.now();
     observation=await this.capture.observe(windowId,signal);
     input.metric?.('observe',performance.now()-retry);
    }
    const {surface,frame,app}=observation;
    if(observation.native)input.metric?.('native');
    let png:string|undefined;
    try{
     guard();
     if(surface.identity!==identity)throw failure('assist_changed');
     if(pending){
      if(!verifyAction(pending.before,pending.action,surface))throw failure('assist_effect_unknown');
      input.metric?.('verified');
      results.push(verifiedControlResult(pending.label));
      pending=undefined;
     }
     if(!navigating)png=frame.png.toString('base64');
    }finally{frame.png.fill(0);}
    while(turn.held)await turn.held;
    guard();
    turn.progress.message=step===1?'正在理解画面':'正在核对下一步';
    const controls=receiptOnly?[]:surface.controls.filter(c=>!used.has(controlKey(c)));
    let response:unknown,last=false;
    try{
     response=await input.request({sequence,step,controlId,app,...(png?{png}:{}),controls,results:[...results],previous},final=>{
      if(input.localNavigation){
       input.metric?.('localPlan');
       navigating=true;
       last=final;
      }
     });
    }catch(error){
     while(turn.held)await turn.held;
     guard();
     // Only locally verified effects count. A failed plan never authorizes another action.
     if(results.length&&error instanceof Error&&(error.message==='assist_control_protocol'||error.message==='assist_control_provider')){
      return {partial:{verifiedSteps:results.length,issue:error.message==='assist_control_protocol'?'protocol':'provider'}};
     }
     throw error;
    }
    while(turn.held)await turn.held;
    guard();
    const action=controlPlan.parse(response);
    input.metric?.('plan');
    if(action.action==='answer')return answer(action.text);
    if(receiptOnly)throw failure('assist_invalid');
    const {label,confirm}=describeAction(surface,action);
    const target=surface.controls.find(c=>c.id===action.id)!;
    if(step===controlStepLimit||used.has(controlKey(target)))return answer('已停止重复操作，请核对当前窗口。');
    used.add(controlKey(target));
    if(confirm){
     turn.progress.message='等待确认';
     const allowed=await this.confirm(turn,label,input);
     while(turn.held)await turn.held;
     guard();
     if(!allowed)return answer('未执行这一步，后续操作已取消。');
    }
    turn.progress.message=label;
    let approved=surface;
    // A hold can arrive inside either permission or driver checks. Only
    // our own pre-dispatch exception proves the action was never sent.
    for(;;){
     while(turn.held)await turn.held;
     guard();
     const generation=turn.generation;
     await input.revalidate();guard();
     if(generation!==turn.generation)continue;
     const held=new Error('assist_held');
     let passedDispatchCheck=false;
     pending={before:approved,action,label,app,last};
     try{
      await this.capture.perform(windowId,approved,action,signal,()=>{
       guard();
       if(generation!==turn.generation)throw held;
       passedDispatchCheck=true;
       input.metric?.('dispatch');
      },approved===surface?undefined:surface.image);
      break;
     }catch(error){
      if(error instanceof VoiceSelectionChanged){
       if(passedDispatchCheck)throw failure('assist_effect_unknown');
       pending=undefined;
       const fresh=error.surface;
       if(approved!==surface||!confirm||target.role!=='AXRadioButton'||target.value!=='未选中'||
          action.action!=='click'||fresh.identity!==surface.identity||fresh.axRevision!==surface.axRevision||
          fresh.image===surface.image||describeAction(fresh,action).label!==label)throw failure('assist_changed');
       while(turn.held)await turn.held;
       guard();
       // The old decision authorized a different image. A new approval ID
       // is required even when the radio choice is still identical.
       const renewed=await this.confirm(turn,'画面已变化，请重新确认 · '+label,input);
       while(turn.held)await turn.held;
       guard();
       if(!renewed)return answer('未执行这一步，后续操作已取消。');
       approved=fresh;
       continue;
      }
      // The same read error after dispatch cannot prove the step was skipped.
      if(!passedDispatchCheck&&error instanceof Error&&error.message==='assist_capture'){
       pending=undefined;
       throw failure('assist_recheck_failed');
      }
      if(error!==held)throw error;
      pending=undefined;
     }
    }
    guard();
   }
   return answer('已到本轮操作上限，请查看当前窗口。');
  }catch(error){
   while(turn.held)await turn.held;
   guard();
   if(error instanceof Error&&error.message==='assist_changed')throw failure('assist_changed');
   if(pending)throw failure('assist_effect_unknown');
   if(error instanceof Error&&error.message==='assist_control_blocked')return answer('无法唯一、安全地定位这个控件，请手动选择。');
   throw error;
  }finally{if(this.turn===turn)this.turn=undefined;}
 }
}
