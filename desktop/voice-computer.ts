import type {PanelStage,PanelReadStage} from './voice-panel.js';
import {cornerButtonIds,planningImage} from './voice-focus.js';
import type {VoiceFocus} from '../src/protocol/voice-focus.js';
import {canWaitForRepaint,choiceForConfirmation,disclosureSample,sameControlRegion} from './voice-region.js';
import {actionGuide,answerGuide,type Guide} from './voice-guidance.js';
import {randomUUID} from 'node:crypto';
import {setTimeout as pause} from 'node:timers/promises';
import {KTeamError} from '../src/errors.js';
import {genericEntryTarget,spokenComposition,spokenEntry} from '../src/service/spoken-entry.js';
import {safeComposedLine} from '../src/service/voice-control.js';
import {spokenApplication} from '../src/service/spoken-application.js';
import {isApplicationSpelling,repairApplication} from '../src/service/spoken-application-repair.js';
import {spokenConversation} from '../src/service/spoken-conversation.js';
import {spokenMessage} from '../src/service/spoken-message.js';
import {applicationSession,type voiceApplication} from './voice-application.js';
import {bottomEditor} from './voice-controls.js';
import {pureNavigationStop} from '../src/service/spoken-navigation.js';
import {controlPlan,controlStepLimit,verifiedControlResult,type PartialControlResult} from '../src/protocol/voice-control.js';
import type {AssistText} from '../src/protocol/screen-assist.js';
import {createAssistCapture,VoiceSelectionChanged,type VideoSink} from './assist-capture.js';
import type {PanelBounds,InputWatch} from './voice-takeover.js';
import {canVerifyEntry,canVerifyLocally,describeAction,directEntrySite,disclosureControl,quickNavigationTarget,sameFocusSite,webPanelTarget,verifyAction,verifiedLocalTarget,verifyLocalChange,type VoiceAction,type VoiceSurface} from './voice-controls.js';

type Capture=Pick<ReturnType<typeof createAssistCapture>,'controlList'|'observe'|'perform'|'close'>&
 Partial<Pick<ReturnType<typeof createAssistCapture>,'frontControl'|'releaseControl'|'checkControl'|'startControl'|'localReceipt'|'guide'|'watchInput'|'setVideoSink'|'reviewAfter'|'fieldFocused'|'focusedEditor'|'applicationSource'|'openConversation'|'writeConversation'>>;
type Observation=Awaited<ReturnType<Capture['observe']>>;
type Selection={windowId:string;identity:string;app:string;switchOnly?:Awaited<ReturnType<typeof voiceApplication.source>>};
type Warm={selected:Selection;reading:boolean;capturedAt?:number;extended?:boolean;controller:AbortController;read:Promise<Observation|undefined>;expires?:NodeJS.Timeout;
 video?:symbol;queued?:symbol;probing?:boolean;invalid?:boolean;probe?:Promise<{error:unknown}|undefined>};
export type StepEvent='sourceCheck'|'target'|'accepted'|'plan'|'dispatch'|'verified'|'approval'|'observe'|'prefetched'|'native'|'localReceipt'|'localPlan'|'driverAck'|'repaintWait'|'axRead'|'receiptCheck'|'nativePinned'|'nativeProven'|'earlyReceipt'|'nativeDispatch'|'webInverse'|PanelStage|PanelReadStage;
export type Progress={sequence:number;step:number;message:string;pulse?:true;approval?:{id:string;label:string}};
type Turn={generation:number;held?:Promise<void>;controller:AbortController;progress:Progress;decide?:(allow:boolean)=>void};
type Input={
 notify?:(value:Progress)=>void;
 metric?:(name:StepEvent,ms?:number)=>void;
 sequence:number;controlId:string;question?:string;previous?:AssistText&{question:string};
 localNavigation?:boolean;
 quickNavigation?:boolean;
 directEntry?:boolean;
 claimApplication?:(clarify?:boolean)=>Promise<string>;
 spellingPrior?:string;
 claimSpelling?:()=>Promise<string|undefined>;
 claimConversation?:()=>Promise<string>;
 claimMessage?:()=>Promise<NonNullable<ReturnType<typeof spokenMessage>>>;
 noWindow?:()=>Promise<void>;
 panelBounds?:PanelBounds;
 onTakeover?:()=>void;
 guard:()=>void;revalidate:()=>Promise<void>;
 request:(value:Record<string,unknown>,signalLocal?:(finalAction:boolean,visual?:boolean)=>void,claimImage?:(focus?:VoiceFocus)=>Promise<string>)=>Promise<unknown>;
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
 private selected?:Selection;
 private front?:AbortController;
 private guideWindow?:string;
 private turn?:Turn;
 private answerHint?:{sequence:number;guide:Guide};
 clearGuide(){
  this.answerHint=undefined;
  const id=this.selected?.windowId??this.guideWindow;
  if(id&&!this.applicationOnly)this.capture.guide?.(id);
  this.guideWindow=undefined;
 }
 acceptGuide(sequence:number){
  const hint=this.answerHint;
  this.answerHint=undefined;
  const id=this.selected?.windowId??this.guideWindow;
  if(hint?.sequence===sequence&&id&&!this.lifetime.signal.aborted&&!this.turn)
   this.capture.guide?.(id,hint.guide);
 }
 private warm?:Warm;
 private refresh?:Warm;
 private videoSink?:VideoSink;
 private videoClip?:symbol;
 private lastWarm=-Infinity;
 // A pause can overlap recognition with a local read. It never authorizes a
 // plan. Use a single slot, no history, and discard on cancellation or expiry.
 prefetch(stage?:(png:Buffer)=>void,quiet=false,videoSample=false){
  if(!this.ready||!this.selected||this.applicationOnly||this.turn||!this.capture.checkControl)return;
  const video=this.videoSink?.ready?.()===false?undefined:this.videoClip;
  if(videoSample&&!video)return;
  if(this.refresh||this.warm?.probing)return;
  if(this.warm?.reading){
   // A local warm read may predate the live clip. Coalesce its first
   // ready tick and re-enter the normal age and rate gates after the read.
   // Do not stage that earlier PNG or start a second concurrent capture.
   const prior=this.warm;
   if(videoSample&&video&&prior.video!==video&&prior.queued!==video){
    prior.queued=video;
    void prior.read.then(observation=>{
     if(observation?.surface.identity===prior.selected.identity&&this.selected===prior.selected&&
        this.warm===prior&&prior.queued===video&&this.videoClip===video&&!prior.controller.signal.aborted)
      this.prefetch(undefined,false,true);
    }).catch(()=>{});
   }
   // A large window can still be enumerating when the first pause arrives.
   // Give that one read time to finish. Never refresh the screenshot timestamp.
   if(quiet&&!this.warm.extended){
    this.warm.extended=true;
    this.expireWarm(this.warm);
   }
   return;
  }
  // The onset read of a short utterance can be stale by the time the
  // final transcript arrives. Refresh during the first pause, keeping
  // the same age and window-revision checks when a frame is claimed.
  if(performance.now()-this.lastWarm<(videoSample?150:quiet?420:950))return;
  this.lastWarm=performance.now();
  // On a short phrase an already checked, native sample can still have
  // enough lifetime for the entire navigation pause. Verify its revision
  // now instead of unconditionally queuing another capture and OCR pass.
  // The planning read checks it again, including its original timestamp.
  const previous=this.warm;
  if(quiet&&!videoSample&&!stage&&previous?.capturedAt!==undefined&&!previous.probe){
   const age=this.lastWarm-previous.capturedAt;
   if(age>=0&&age<800){
    this.prepareTurn(()=>this.warm===previous);
    return;
   }
  }
  const prior=videoSample?this.warm:undefined;
  if(!prior)this.discardWarm();
  const selected=this.selected,controller=new AbortController();
  const read=this.capture.observe(selected.windowId,controller.signal,false,true,undefined,selected.identity).catch(()=>undefined);
  const warm:Warm={selected,controller,read,reading:true,video};
  if(prior)this.refresh=warm;
  else this.warm=warm;
  void read.then(observation=>{
   warm.reading=false;
   if(observation?.native&&observation.revision!==undefined)warm.capturedAt=observation.capturedAt;
   if(prior){
    // Never evict a checked frame for an incomplete video sample or
    // overwrite an observation already claimed by a planning turn.
    if(this.refresh!==warm)return;
    this.refresh=undefined;
    if(this.turn||this.warm!==prior||!observation||this.selected!==selected||selected.identity!==observation.surface.identity){
     this.releaseWarm(warm);
     return;
    }
    this.releaseWarm(prior);
    this.warm=warm;
   }
   if(observation&&this.warm===warm&&this.selected===selected&&selected.identity===observation.surface.identity)stage?.(observation.frame.png);
  }).catch(()=>{});
  this.expireWarm(warm);
 }
 private readonly quietChecks=new WeakMap<Warm,number>();
 // The full tree may have taken longer than a redraw. Check for a
 // superseded screenshot while final speech recognition is still running.
 // Nothing here can authorize a plan or deliver a frame to a model.
 prepareTurn(active:()=>boolean,final=false){
  const {warm,selected}=this;
  if(!selected||this.refresh||!this.capture.checkControl||!active())return;
  if(!warm){this.prefetch();return;}
  if(warm.probe){
   // A quiet hint can precede the final boundary by several redraws.
   // Recheck at most once after a successful hint. Never displace a
   // pending probe or mask its failure. A recent result needs no repeat.
   const checked=this.quietChecks.get(warm);
   if(!final||checked===undefined)return;
   this.quietChecks.delete(warm);
   const now=performance.now();
   if(now-checked<150&&now-(warm.capturedAt??-Infinity)<1350)return;
  }
  const live=()=>this.ready&&!this.turn&&!this.refresh&&this.selected===selected&&
   this.warm===warm&&!warm.controller.signal.aborted&&active();
  warm.probe=warm.read.then(async observation=>{
   if(!live()||!observation?.native||!observation.revision||observation.surface.identity!==selected.identity)return;
   const age=performance.now()-(observation.capturedAt??-Infinity);
   if(age>=0&&age<1350){
    warm.probing=true;
    try{
     if(await this.capture.checkControl!(selected.windowId,warm.controller.signal,observation.revision)===true){
      const now=performance.now();
      if(now-(observation.capturedAt??-Infinity)<1350){
       if(!final)this.quietChecks.set(warm,now);
       return;
      }
     }
    }finally{warm.probing=false;}
   }
   // A claim may have started during the check. That claim must also
   // discard a superseded frame, without launching a competing read.
   warm.invalid=true;
   if(!live())return;
   // Only a known miss supersedes the quiet read. Keep the replacement
   // single use, under the same timeout and final validation as any read.
   this.lastWarm=-Infinity;
   this.prefetch();
  }).then(()=>undefined,error=>({error}));
 }
 private expireWarm(warm:Warm){
  clearTimeout(warm.expires);
  warm.expires=setTimeout(()=>{
   if(this.warm===warm)this.warm=undefined;
   else if(this.refresh===warm)this.refresh=undefined;
   else return;
   this.releaseWarm(warm);
  },2400).unref();
 }
 private releaseWarm(warm:Warm){
  clearTimeout(warm.expires);
  if(warm.reading||warm.probing)warm.controller.abort();
  void warm.read.then(result=>result?.frame.png.fill(0));
 }
 discardWarm(){
  if(this.warm)this.releaseWarm(this.warm);
  if(this.refresh)this.releaseWarm(this.refresh);
  this.warm=this.refresh=undefined;
 }
 private async claimWarm(warm:Warm,windowId:string,signal:AbortSignal,claimedAt?:number,refresh?:Warm){
  const cancel=()=>warm.controller.abort();
  signal.addEventListener('abort',cancel,{once:true});
  const observation=await warm.read;
  const failed=warm.probe&&await warm.probe;
  signal.removeEventListener('abort',cancel);
  if(!observation)return;
  try{
   signal.throwIfAborted();
   if(failed)throw failed.error;
   // A queued refresh can finish after it leaves the prefetch slot.
   // Equal app names and titles do not identify a window or a selection.
   if(warm.selected!==this.selected||warm.selected.windowId!==windowId||
      warm.selected.identity!==observation.surface.identity)throw failure('assist_changed');
   // An unbound native frame is never eligible. Go straight to the next
   // guarded sample instead of querying an already superseded revision.
   // If an update already owns the driver queue, keep the normal guard
   // behind it so a usable update isn't cancelled along with the old PNG.
   const bound=!observation.native||observation.revision!==undefined;
   const current=(bound||refresh?.reading)&&!warm.invalid&&await this.capture.checkControl!(windowId,signal,observation.revision);
   signal.throwIfAborted();
   if(warm.selected!==this.selected)throw failure('assist_changed');
   const age=performance.now()-(observation.capturedAt??-Infinity);
   // Only an ordinary read started for this turn may finish after
   // the age bound. A speculative video refresh never gets this exemption.
   const afterClaim=claimedAt!==undefined&&observation.capturedAt!==undefined&&observation.capturedAt>=claimedAt;
   if(bound&&current===true&&age>=0&&(afterClaim||age<1350))return observation;
  }catch(error){observation.frame.png.fill(0);throw error;}
  observation.frame.png.fill(0);
 }
 private async firstObservation(windowId:string,signal:AbortSignal,metric:Input['metric']){
  const {warm,refresh}=this;
  if(warm){
   this.warm=undefined;clearTimeout(warm.expires);
   // A revision probe queues behind an in-flight video sample. A miss
   // can use that completed sample instead of starting a third AX walk.
   // Never wait for video or accept a stale, unbound or unchecked result.
   if(refresh){this.refresh=undefined;clearTimeout(refresh.expires);}
   const claimedAt=performance.now();
   let usedRefresh=false;
   try{
    const first=await this.claimWarm(warm,windowId,signal,claimedAt,refresh);
    if(first){metric?.('prefetched');return first;}
    if(refresh?.capturedAt!==undefined&&!refresh.reading&&!refresh.controller.signal.aborted){
     const newer=await this.claimWarm(refresh,windowId,signal);
     if(newer){
      usedRefresh=true;
      metric?.('prefetched');
      return newer;
     }
    }
   }finally{
    if(refresh&&!usedRefresh)this.releaseWarm(refresh);
   }
  }
  signal.throwIfAborted();
  return this.capture.observe(windowId,signal);
 }
 private lifetime=new AbortController();
 constructor(private capture:Capture=createAssistCapture(),private applications:Pick<typeof voiceApplication,'check'|'perform'>&
  Partial<Pick<typeof voiceApplication,'source'>>&{prepare?:()=>void;close?:()=>void}=applicationSession()){}
 prepareApplications(){this.applications.prepare?.();}
 get applicationOnly(){return !!this.selected?.switchOnly;}
 setVideoSink(sink?:VideoSink,unavailable?:()=>void){
  if(this.lifetime.signal.aborted)return;
  this.videoSink=sink;
  const clip=this.videoClip=sink?Symbol():undefined;
  this.capture.setVideoSink?.(sink,sink?()=>{
   if(this.videoClip!==clip||this.videoSink!==sink)return;
   this.setVideoSink();
   unavailable?.();
  }:undefined);
 }
 get ready(){return !!this.selected&&!this.lifetime.signal.aborted;}
 // Each utterance owns one binding. Window identity is local to the main
 // process, independent of the one-use selection ID and of the app label.
 async followFront():Promise<{label:string;identity:string}>{
  if(this.lifetime.signal.aborted)throw failure('assist_cancelled');
  if(this.turn||this.choices||this.selected&&!this.front)throw failure('assist_busy');
  if(!this.capture.frontControl||!this.capture.startControl)throw failure('assist_unavailable');
  this.clearGuide();
  this.releaseFront();
  const owner=this.front=new AbortController();
  try{
   const row=await this.capture.frontControl(owner.signal).catch(async error=>{
    if(!(error instanceof Error)||error.message!=='assist_no_window'||!this.capture.watchInput||owner.signal.aborted)throw error;
    const source=await this.applications.source?.(owner.signal);
    if(!source)throw error;
    return {switchOnly:source};
   });
   if(this.front!==owner||owner.signal.aborted||this.lifetime.signal.aborted)throw failure('assist_cancelled');
   if('switchOnly' in row){
    const identity=randomUUID(),app='仅可切换应用';
    this.selected={windowId:randomUUID(),identity,app,switchOnly:row.switchOnly};
    return {label:app,identity};
   }
   this.selected={windowId:row.id,identity:row.identity,app:row.app};
   this.capture.startControl(row.id);
   return {label:row.label,identity:row.windowKey};
  }catch(error){
   if(this.front===owner)this.releaseFront();
   throw error;
  }
 }
 releaseFront(){
  if(!this.front||this.turn)return;
  this.front.abort();
  this.front=undefined;
  this.lastWarm=-Infinity;
  this.discardWarm();
  this.setVideoSink();
  if(this.selected){
   if(this.answerHint)this.guideWindow=this.selected.windowId;
   if(!this.applicationOnly)this.capture.releaseControl?.(this.selected.windowId,!!this.answerHint);
   this.selected=undefined;
  }
 }
 startControl(){
  if(!this.selected||!this.ready||this.turn||this.applicationOnly)throw failure('assist_stale');
  this.capture.startControl?.(this.selected.windowId);
  this.warmSelected();
 }
 private warmSelected(){
  // One local read per confirmed selection or completed navigation. An
  // idle session does not poll, and this cannot stage pixels for a model.
  if(!this.capture.startControl||!this.capture.checkControl)return;
  this.lastWarm=-Infinity;
  this.prefetch();
 }
 get progress(){return this.turn?.held?undefined:this.turn?.progress;}
 hold(sequence:number){
  this.clearGuide();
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
  this.clearGuide();
  this.lastWarm=-Infinity;
  this.discardWarm();
  const turn=this.turn;
  this.turn=undefined;
  turn?.controller.abort();
  this.releaseFront();
 }
 close(){
  this.setVideoSink();this.interrupt();this.lifetime.abort();this.applications.close?.();this.capture.close();
  this.choices=undefined;this.selected=undefined;
 }
 async preview(requested?:string){
  if(this.front)throw failure('assist_busy');
  this.clearGuide();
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
  const {surface,frame,app}=await this.capture.observe(row.id,signal);
  try{
   signal.throwIfAborted();
   this.selected={windowId:row.id,identity:surface.identity,app};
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
   signal.addEventListener('abort',cancel,{once:true});
   input.notify?.({...turn.progress});
  });
 }
 async run(input:Input):Promise<AssistText|{partial:PartialControlResult}>{
  if(!this.selected||this.turn||!this.ready)throw failure('assist_stale');
  this.clearGuide();
  const selected=this.selected;
  const {windowId,identity}=selected;
  const {sequence,controlId,previous}=input;
  const turn:Turn={generation:0,controller:new AbortController(),progress:{sequence,step:1,message:'正在查看窗口'}};
  this.turn=turn;
  const {signal}=turn.controller;
  let watch:InputWatch|undefined,takenOver=false,unverified=false;
  const request:Input['request']=(...args)=>{
   if(!watch)return input.request(...args);
   // An unresponsive model must not keep a takeover or a cancelled
   // approval alive. The host receives its own explicit interrupt.
   return new Promise((resolve,reject)=>{
    const cancel=()=>reject(failure('assist_cancelled'));
    if(signal.aborted)return cancel();
    signal.addEventListener('abort',cancel,{once:true});
    input.request(...args).then(resolve,reject).finally(()=>signal.removeEventListener('abort',cancel));
   });
  };
  const guard=()=>{
   if(takenOver)throw failure(unverified?'assist_effect_unknown':'assist_taken_over');
   if(signal.aborted||turn!==this.turn)throw failure('assist_cancelled');
   if(this.selected!==selected)throw failure('assist_changed');
   input.guard();
  };
  const results:string[]=[],used=new Set<string>();
  let pending:{before:VoiceSurface;action:VoiceAction;label:string;app:string;last:boolean;checkReceipt:boolean;
   directEntry?:boolean;dispatchGeneration?:number;verifiedByReceipt?:boolean;receipt?:{generation:number;elapsed:number}}|undefined;
  let navigating=false,completed=false;
  let ahead:Promise<Observation|{error:unknown}|undefined>|undefined;
  let reusable:Observation|undefined;
  // A read-only review owns cancellation only while it is in flight. At
  // an approval prompt, an interruption must revoke the action, not kill
  // the idle connection of an already finished read. The next turn still
  // needs its own window, permission and takeover checks.
  const review=async (previous:VoiceSurface,beforeRead?:()=>Promise<void>,approval=false)=>{
   guard();
   const active=new AbortController();
   const abort=()=>active.abort();
   signal.addEventListener('abort',abort,{once:true});
   try{
    const fresh=beforeRead&&this.capture.reviewAfter?
     await this.capture.reviewAfter(windowId,active.signal,previous,beforeRead):
     await this.capture.observe(windowId,active.signal,false,false,previous,undefined,undefined,approval);
    if(signal.aborted){fresh.frame.png.fill(0);throw failure('assist_cancelled');}
    return fresh;
   }finally{signal.removeEventListener('abort',abort);}
  };
  const read=async(settleDisclosure=false)=>{
   const next=ahead;
   ahead=undefined;
   const result=await next;
   if(result&&'error' in result)throw result.error;
   return result??this.capture.observe(windowId,signal,settleDisclosure);
  };
  try{
   watch=this.capture.watchInput?.(input.panelBounds,()=>{
    if(turn!==this.turn||signal.aborted)return;
    takenOver=true;
    turn.controller.abort();
    this.clearGuide();
    input.onTakeover?.();
   });
   signal.addEventListener('abort',()=>watch?.close(),{once:true});
   const message=input.question&&spokenMessage(input.question);
   if(message&&(message.text||message.name)&&!selected.switchOnly&&this.front&&input.localNavigation){
    this.discardWarm();
    if(!input.claimMessage)throw failure('assist_control_blocked');
    while(turn.held)await turn.held;
    guard();
    const claimed=await input.claimMessage();
    guard();
    if(claimed.app!==message.app||claimed.name!==message.name||claimed.text!==message.text)throw failure('assist_invalid');
    if(message.app&&message.app!==selected.app)return answer('请先切到「'+message.app+'」再说，未写入或发送。');
    if(!input.directEntry||!watch||!this.capture.writeConversation)return answer('请切到要发消息的聊天窗口，开启窗口操作后再说。');
    const {name,text}=message;
    if(!text)return answer('要给「'+name+'」发什么？请说「给'+name+'发消息说」并接上正文。');
    const revalidate=async()=>{guard();await input.revalidate();guard();};
    const beforeDispatch=()=>{
     guard();
     if(turn.held||turn.generation||unverified)throw failure('assist_taken_over');
     input.metric?.('dispatch');unverified=true;
    };
    const settled=()=>{
     guard();
     if(turn.held||turn.generation)throw failure(unverified?'assist_effect_unknown':'assist_taken_over');
    };
    input.metric?.('localPlan');input.metric?.('plan');
    turn.progress.message='正在核对收件人和输入框';
    input.notify?.({...turn.progress});
    try{
     const report=(code:number)=>input.metric?.('sourceCheck',code);
     const write=()=>this.capture.writeConversation!(windowId,name,text,signal,watch!,revalidate,beforeDispatch,report);
     let draft=await write();
     settled();
     // Only a proven absence before any write permits navigation.
     if(!draft&&name&&!unverified&&this.capture.openConversation){
      const outcome=await this.capture.openConversation(windowId,name,signal,watch,revalidate,beforeDispatch,report);
      settled();
      if(outcome==='opened'){
       unverified=false;
       input.metric?.('verified');
       draft=await write();
       settled();
      }else if(!unverified&&outcome==='ambiguous')return answer('有多个同名会话。请打开要联系的会话，未写入或发送。');
     }
     if(!draft){
      if(unverified)throw failure('assist_effect_unknown');
      return answer('未能核对'+(name?'「'+name+'」的':'当前')+'聊天输入框。请打开对应会话后再说。');
     }
     if(!unverified||name&&draft.name!==name)throw failure('assist_effect_unknown');
     unverified=false;
     input.metric?.('verified');
     if(draft.send)this.answerHint={sequence,guide:{kind:'point',text:'',...draft.send}};
     return answer('已写入「'+draft.name+'」的输入框，尚未发送。请核对后点发送。');
    }catch(error){
     if(unverified)throw failure('assist_effect_unknown');
     if(error instanceof Error&&error.message==='assist_entry_not_empty')return answer('无法确认聊天输入框为空，已保留原内容，未写入或发送。');
     throw error;
    }
   }
   const sender=this.front&&input.question&&input.localNavigation&&spokenConversation(input.question);
   if(sender&&!selected.switchOnly){
    if(!watch||!input.claimConversation||!this.capture.openConversation)throw failure('assist_control_blocked');
    this.discardWarm();
    while(turn.held)await turn.held;
    guard();
    if(await input.claimConversation()!==sender)throw failure('assist_invalid');
    guard();
    input.metric?.('localPlan');input.metric?.('plan');
    turn.progress.message='正在核对会话';
    input.notify?.({...turn.progress});
    const outcome=await this.capture.openConversation(windowId,sender,signal,watch,async()=>{
     guard();await input.revalidate();guard();
    },()=>{
     guard();
     if(turn.held||turn.generation)throw failure('assist_taken_over');
     input.metric?.('dispatch');unverified=true;
    },code=>input.metric?.('sourceCheck',code));
    guard();
    if(turn.held||turn.generation)throw failure(unverified?'assist_effect_unknown':'assist_taken_over');
    if(outcome==='opened'||outcome==='already'){
     unverified=false;
     input.metric?.('verified');
     return answer('已打开「'+sender+'」的会话。');
    }
    if(unverified)throw failure('assist_effect_unknown');
    if(outcome==='ambiguous')return answer('当前列表中有同名会话，未打开。请先选中要查看的会话。');
    if(outcome==='missing')return answer('当前列表中没找到「'+sender+'」。请说出列表里显示的完整名字。');
    return answer('无法确认「'+sender+'」的会话入口。请先显示会话列表。');
   }
   if(!sender&&this.front&&watch&&input.question&&input.localNavigation&&input.claimApplication&&(selected.switchOnly||this.capture.applicationSource)){
    const spelling=isApplicationSpelling(input.question);
    const target=spelling?repairApplication(input.question,input.spellingPrior):spokenApplication(input.question);
    if(spelling&&!target){
     this.discardWarm();
     while(turn.held)await turn.held;
     guard();
     if(!input.claimSpelling)throw failure('assist_control_blocked');
     if(await input.claimSpelling()!==undefined)throw failure('assist_invalid');
     guard();
     // A repeated explanation is never a second launch instruction.
     const last=input.question.trim().replace(/[。.!！]+$/u,'').at(-1);
     if(last&&!selected.switchOnly&&selected.app.endsWith(last))return answer(selected.app+'已在前台。');
     return answer('听到了字词说明。要打开应用，请说「打开」加应用全名。');
    }
    if(target){
     guard();
     const match=await this.applications.check(target.name,signal);
     guard();
     if(target.explicit||selected.switchOnly||match.status!=='notFound'){
      this.discardWarm();
      while(turn.held)await turn.held;
      guard();
      const claimed=spelling?await input.claimSpelling?.():
       await input.claimApplication(match.status==='suggestion'||match.status==='notFound');
      if(claimed!==target.name)throw failure('assist_invalid');
      guard();
      input.metric?.('localPlan');input.metric?.('plan');
      // An explicit spelling must not be corrected back to a homophone.
      if(spelling&&'fullName' in match&&match.fullName&&!match.fullName.endsWith(target.name))
       return answer('没有找到用字为「'+target.name+'」的应用，未切换。');
      if(!('binding' in match)){
       if(match.status==='suggestion')return answer('你说的是「'+match.fullName+'」吗？可以说「打开'+match.fullName+'」，或告诉我哪个字听错了。');
       if(match.status==='ambiguous')return answer('有多个同名应用，未切换。请说出完整的应用名称。');
       if(match.status==='blocked')return answer('无法安全打开这个应用，请手动打开。');
       return answer('没有找到这个应用，请核对应用名称。');
      }
      turn.progress.message=match.status==='installed'?'正在启动应用':match.status==='running'?'正在切换应用':'正在核对当前应用';
      input.notify?.({...turn.progress});
      const source=selected.switchOnly??await this.capture.applicationSource!(windowId,signal,
       code=>input.metric?.('sourceCheck',code));
      await watch.check();
      guard();
      if(turn.held||turn.generation)throw failure('assist_taken_over');
      input.metric?.('dispatch');
      unverified=true;
      const outcome=await this.applications.perform(target.name,source,match.binding,signal).catch(()=>'unknown' as const);
      guard();
      if(outcome==='takenOver')throw failure('assist_taken_over');
      if(outcome==='changed')throw failure('assist_changed');
      if(outcome!=='activated'&&outcome!=='launched'&&outcome!=='already')throw failure('assist_effect_unknown');
      unverified=false;
      input.metric?.('verified');
      const label=match.fullName??target.name;
      return answer(outcome==='activated'?'已切换到'+label+'。':outcome==='launched'?'已启动并打开'+label+'。':label+'已在前台。');
     }
    }
   }
   if(selected.switchOnly){
    guard();
    await input.noWindow?.();
    guard();
    return answer('当前窗口无法查看。可以说「打开」加应用名称，切换到其他应用。');
   }
   // A pure stop has no target. Recheck the selected window and let the
   // host consume its own final transcript. Offer no image or action.
   if(input.localNavigation&&input.question&&this.capture.checkControl&&pureNavigationStop(input.question)){
    guard();
    this.discardWarm();
    // Binding and permission failures throw. The boolean compares a pixel
    // revision, which a stop never claims or reuses after a repaint.
    await this.capture.checkControl(windowId,signal);
    await watch?.check();
    while(turn.held)await turn.held;
    guard();
    const reply=await request({sequence,step:1,controlId,app:selected.app,controls:[],results:[],previous});
    while(turn.held)await turn.held;
    guard();
    const plan=controlPlan.parse(reply);
    if(plan.action!=='answer')throw failure('assist_invalid');
    input.metric?.('localPlan');
    input.metric?.('plan');
    return answer(plan.text);
   }
   for(let step=1;step<=controlStepLimit;step++){
    while(turn.held)await turn.held;
    guard();
    turn.progress={sequence,step,message:pending?'正在核对操作结果':'正在查看窗口'};
    input.notify?.({...turn.progress});
    const observed=performance.now();
    // The same positive OS transition proves a click anywhere in a local
    // sequence. Only a final step can finish on that evidence alone: an
    // intermediate step still needs the settled frame before continuing.
    const receiptOnly=pending?.last;
    if(pending?.checkReceipt&&this.capture.localReceipt){
     const generation=turn.generation;
     const local=pending.receipt?.generation===generation?pending.receipt:undefined;
     // A write receipt must belong to this exact dispatch. Never reuse a
     // detached read (or a pre-interruption result) as proof of a write.
     if(pending.directEntry&&!local)throw failure('assist_effect_unknown');
     const verified=!!local||pending.action.action!=='setText'&&
      await this.capture.localReceipt(windowId,pending.before,pending.action,signal,input.metric);
     if(verified&&!local)await watch?.check();
     while(turn.held)await turn.held;
     guard();
     if(pending.directEntry&&generation!==turn.generation)throw failure('assist_effect_unknown');
     if(verified&&generation===turn.generation){
      pending.verifiedByReceipt=true;
      input.metric?.('localReceipt',local?.elapsed??performance.now()-observed);
      input.metric?.('verified');
      if(pending.last){
       unverified=false;
       results.push(verifiedControlResult(pending.label));
       const app=pending.app;
       pending=undefined;
       const result=await request({sequence,step,controlId,app,controls:[],results:[...results],previous});
       while(turn.held)await turn.held;
       guard();
       const receipt=controlPlan.parse(result);
       if(receipt.action!=='answer')throw failure('assist_invalid');
       completed=true;
       return answer(receipt.text);
      }
     }
    }
    let focused:VoiceSurface|undefined;
    const effect=(current:VoiceSurface)=>{
     if(!pending)return false;
     if(pending.action.action==='focus')return focused===current;
     return navigating&&canVerifyLocally(pending.before,pending.action)?
      verifyLocalChange(pending.before,pending.action,current):verifyAction(pending.before,pending.action,current);
    };
    // A disclosure can expose its reverse button while the panel is still
    // changing layout. Even when the tree has settled, the inverse control
    // can still be animating. Require consecutive matching views of it.
    const dispatched=pending;
    const settle=dispatched&&!dispatched.last&&navigating&&canVerifyLocally(dispatched.before,dispatched.action)&&
     dispatched.before.controls.some(c=>c.id===dispatched.action.id&&c.role==='AXButton');
    let observation=step===1?await this.firstObservation(windowId,signal,input.metric):await read(!!settle);
    input.metric?.('observe',performance.now()-observed);
    let settledInverse:number|undefined;
    let previousEffect:VoiceSurface|undefined;
    let extraReads=false;
    let sample:Awaited<ReturnType<typeof disclosureSample>>;
    try{
     for(let attempt=0;pending&&observation.surface.identity===identity;attempt++){
      const current=observation.surface;
      if(pending.action.action==='focus'&&sameFocusSite(pending.before,pending.action,current)){
       try{
        const generation=turn.generation;
        const active=await this.capture.fieldFocused?.(windowId,current,pending.action,signal);
        await watch?.check();
        while(turn.held)await turn.held;
        guard();
        if(active&&generation===turn.generation)focused=current;
       }catch(error){observation.frame.png.fill(0);throw error;}
      }
      const confirmed=pending.verifiedByReceipt&&pending.dispatchGeneration===turn.generation;
      if(extraReads&&!confirmed){
       observation.frame.png.fill(0);
       throw failure('assist_effect_unknown');
      }
      const inverse=settle?verifiedLocalTarget(pending.before,pending.action,current):undefined;
      const changed=settle?inverse!==undefined:effect(current);
      if(changed&&!settle)break;
      const stableTree=inverse!==undefined&&previousEffect?.axRevision===current.axRevision;
      // Quick reversals do not pause for a human decision. The first
      // matching pair can still precede a delayed accessibility update.
      // Check the next paint too, before planning the inverse. The receipt
      // already verified the first click and never authorizes another one.
      const quickReverse=confirmed&&input.quickNavigation&&quickNavigationTarget(pending.before,pending.action);
      const earlyPair=attempt===1&&quickReverse;
      if(!earlyPair&&stableTree&&previousEffect&&(previousEffect.image===current.image||
         sameControlRegion(previousEffect,{action:'click',id:inverse},current))){
       settledInverse=inverse;
       break;
      }
      if(stableTree&&attempt===2)sample=await disclosureSample(current,inverse,observation.frame,signal);
      if(stableTree&&attempt===3&&await sample?.stable(current,inverse,observation.frame)){
       settledInverse=inverse;
       break;
      }
      // The OS may acknowledge a sidebar before the window completes its
      // layout. Allow at most two extra reads of a unique inverse, never a
      // second click. Require the same two stable observations to proceed.
      if(attempt===2&&!stableTree&&previousEffect&&inverse!==undefined&&confirmed&&
         quickNavigationTarget(pending.before,pending.action))extraReads=true;
      const lastRead=extraReads?4:stableTree?3:settle?2:1;
      if(attempt>=lastRead||extraReads&&inverse===undefined){
       observation.frame.png.fill(0);
       throw failure(confirmed&&settle?'assist_capture':'assist_effect_unknown');
      }
      previousEffect=changed?current:undefined;
      observation.frame.png.fill(0);
      guard();
      // Require the same interval between independent pictures. For a
      // bound native inverse, AX and image checks already run after the
      // pixels arrived. Do not sleep that time a second time. Keep the
      // full delay for a missing effect or an unbound timestamp.
      let wait=changed?60:180;
      // For automatic reversals allow AX to catch up *after* the
      // complete read. The same pixels can precede a delayed layout
      // commit. No previous or tentative sample can authorize a click.
      if(changed&&settle&&!quickReverse&&observation.native&&observation.revision!==undefined&&observation.frameReadyAt!==undefined){
       const elapsed=performance.now()-observation.frameReadyAt;
       if(Number.isFinite(elapsed)&&elapsed>0)wait-=elapsed;
      }
      const due=performance.now()+wait;
      const ready=async()=>{
       const remaining=Math.ceil(due-performance.now());
       if(remaining>0)await pause(remaining,undefined,{signal});
       while(turn.held)await turn.held;
       guard();
      };
      // Once the dispatch has a receipt, prepare the reader even if the
      // inverse hasn't painted yet. Keep the entire settling interval:
      // permissions, recording status, pixels and AX must follow the gate.
      const overlap=confirmed&&settle&&wait>0&&!turn.held&&this.capture.reviewAfter;
      if(!overlap)await ready();
      const retry=performance.now();
      observation=settle?await review(current,overlap?ready:undefined):await this.capture.observe(windowId,signal);
      input.metric?.('observe',performance.now()-retry);
     }
    }finally{sample?.clear();}
    const {surface,frame,app}=observation;
    if(observation.native)input.metric?.('native');
    let response:unknown,last=false,localStep=false;
    let controls=receiptOnly?[]:surface.controls.filter(c=>!used.has(controlKey(c)));
    try{
     guard();
     if(surface.identity!==identity)throw failure('assist_changed');
     if(pending){
      if(!effect(surface))throw failure('assist_effect_unknown');
      unverified=false;
      if(!pending.verifiedByReceipt)input.metric?.('verified');
      results.push(verifiedControlResult(pending.label));
      pending=undefined;
     }
     while(turn.held)await turn.held;
     guard();
     turn.progress.message=step===1?'正在理解画面':'正在核对下一步';
     if(input.directEntry&&this.front&&step===1&&input.question){
      const position=genericEntryTarget(input.question);
      if(position&&(spokenEntry(input.question,controls)==='ambiguous'||spokenComposition(input.question,controls)==='ambiguous')){
       const id=position==='bottom'?bottomEditor(surface):await this.capture.focusedEditor?.(windowId,surface,signal);
       guard();
       if(id!==undefined)controls=controls.filter(c=>c.id===id||!['AXTextField','AXTextArea','AXSearchField'].includes(c.role));
      }
     }
     const cornerIds=input.localNavigation&&step===1&&input.question?cornerButtonIds(surface,input.question):undefined;
     // Keep the original checked frame local. Only an unclaimed first step
     // can request its bytes, exactly once, within this live request.
     let available=input.localNavigation&&step===1;
     const claimImage=async(focus?:VoiceFocus)=>{
      // A tentative interruption can overlap the host's needsFrame reply.
      // Wait for silence or cancellation before exposing this one frame.
      while(turn.held)await turn.held;
      guard();
      if(!available||navigating)throw failure('assist_invalid');
      available=false;
      const image=await planningImage(frame.png,surface,focus);
      while(turn.held)await turn.held;
      guard();
      return image;
     };
     const png=!navigating&&!available?frame.png.toString('base64'):undefined;
     if(!available&&!receiptOnly)frame.png.fill(0);
     try{
      response=await request({sequence,step,controlId,app,...(png?{png}:{}),controls,...(cornerIds?{cornerIds}:{}),results:[...results],previous},(final,visual)=>{
       if(input.localNavigation){
        if(!visual)input.metric?.('localPlan');
        localStep=!visual;
        navigating=true;
        last=final;
       }
      },available?claimImage:undefined);
     }finally{available=false;}
     if(receiptOnly&&navigating&&this.capture.checkControl)reusable=observation;
    }catch(error){
     while(turn.held)await turn.held;
     guard();
     // Only locally verified effects count. A failed plan never authorizes another action.
     if(results.length&&error instanceof Error&&(error.message==='assist_control_protocol'||error.message==='assist_control_provider')){
      return {partial:{verifiedSteps:results.length,issue:error.message==='assist_control_protocol'?'protocol':'provider'}};
     }
     throw error;
    }finally{if(reusable!==observation)frame.png.fill(0);}
    while(turn.held)await turn.held;
    guard();
    const action=controlPlan.parse(response);
    input.metric?.('plan');
    if(action.action==='answer'){
     completed=!!receiptOnly;
     if(!results.length&&input.question&&this.capture.guide){
      const guide=answerGuide(surface,input.question,action.text);
      if(guide)this.answerHint={sequence,guide};
     }
     return answer(action.text);
    }
    if(receiptOnly)throw failure('assist_invalid');
    // Only a single, terminal instruction resolved from the user's words
    // on the host can focus a field. No model-authored focus or follow-up.
    if(action.action==='focus'&&(!localStep||!last||step!==1||!this.capture.fieldFocused))throw failure('assist_invalid');
    // Only the host's terminal plan and an independent match against the
    // current transcript may bind the editor. Composition supplies text only.
    const direct=input.directEntry===true&&!!this.front&&localStep&&action.action==='setText';
    if(direct){
     if(step!==1||!last||!input.question||!watch||!this.capture.localReceipt)throw failure('assist_invalid');
     const literal=spokenEntry(input.question,controls);
     const compose=!literal&&spokenComposition(input.question,controls);
     if(!(typeof literal==='object'&&literal.plan.action==='setText'&&literal.plan.id===action.id&&literal.plan.text===action.text||
        typeof compose==='object'&&compose.id===action.id&&safeComposedLine(action.text)))throw failure('assist_invalid');
     if(!directEntrySite(surface,action))return answer('输入框已有内容或无法确认可以安全填写，未写入。');
    }
    const {label,confirm}=describeAction(surface,action,direct);
    const target=surface.controls.find(c=>c.id===action.id)!;
    if(step===controlStepLimit||used.has(controlKey(target)))return answer('已停止重复操作，请核对当前窗口。');
    used.add(controlKey(target));
    input.metric?.('target');
    const visualClick=action.action==='click'&&!localStep&&input.localNavigation;
    const quick=input.quickNavigation===true&&localStep&&quickNavigationTarget(surface,action);
    // The local inverse was just observed twice. Keep the last checked frame
    // for its first prompt. The driver still revalidates before dispatch.
    const justSettled=localStep&&action.action==='click'&&settledInverse===action.id;
    // A local disclosure can be planned from a frame captured while the
    // speaker was still talking. Recheck an older frame before prompting,
    // using the same two independent reads as for a visual disclosure.
    const section=disclosureControl(surface,action)&&!quickNavigationTarget(surface,action)&&!webPanelTarget(surface,action);
    const staleDisclosure=localStep&&observation.capturedAt!==undefined&&
     performance.now()-observation.capturedAt>=250&&section;
    const settleApproval=confirm&&!quick&&!justSettled&&
     (visualClick||staleDisclosure||quickNavigationTarget(surface,action)||webPanelTarget(surface,action));
    let compared=surface;
    const basis=settleApproval?await choiceForConfirmation(surface,action,async()=>{
     while(turn.held)await turn.held;
     guard();
     const start=performance.now();
     const latest=await review(compared,undefined,section);
     try{
      guard();
      input.metric?.('observe',performance.now()-start);
      compared=latest.surface;
      return compared;
     }finally{latest.frame.png.fill(0);}
    },signal,visualClick||staleDisclosure):surface;
    while(turn.held)await turn.held;
    guard();
    if(!direct)this.capture.guide?.(windowId,actionGuide(basis,action));
    if((confirm||visualClick)&&!quick&&!direct){
     turn.progress.message='等待确认';
     const allowed=await this.confirm(turn,label,input);
     while(turn.held)await turn.held;
     guard();
     if(!allowed)return answer('未执行这一步，后续操作已取消。');
    }
    turn.progress.message=label;
    let approved=basis;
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
     // A focused visual choice is terminal and always explicitly approved.
     // Require the original and approved images to bind the same unique,
     // unchecked radio and region. A model suggestion alone is not proof.
     const visualChoice=visualClick&&last&&confirm&&!quick&&target.role==='AXRadioButton'&&
      canWaitForRepaint(surface,action,approved);
     const checkReceipt=!!this.capture.localReceipt&&(visualChoice||localStep&&(canVerifyLocally(approved,action)||
      last&&confirm&&!quick&&canVerifyEntry(approved,action,direct)));
     pending={before:approved,action,label,app,last,checkReceipt,directEntry:direct};
     const current=pending;
     try{
      await this.capture.perform(windowId,approved,action,signal,()=>{
       guard();
       if(generation!==turn.generation)throw held;
       passedDispatchCheck=true;
       current.dispatchGeneration=generation;
       unverified=true;
       input.metric?.('dispatch');
       // The production capture serializes reads behind the running action.
       // Queue at most one result, never a second action or an approval.
       if(navigating&&!checkReceipt&&this.capture.startControl&&this.capture.checkControl&&canVerifyLocally(approved,action)){
        ahead=Promise.resolve().then(()=>{
         guard();
         if(turn.held||generation!==turn.generation)return;
         return this.capture.observe(windowId,signal,!last&&target.role==='AXButton');
        }).catch((error:unknown)=>({error}));
       }
      },approved===basis?undefined:basis.image,watch,
      checkReceipt?elapsed=>{
       if(passedDispatchCheck&&pending===current&&generation===turn.generation&&!signal.aborted)
        current.receipt={generation,elapsed};
      }:undefined,input.metric,quick&&approved===basis,direct);
      guard();
      this.capture.guide?.(windowId);
      break;
     }catch(error){
      if(error instanceof VoiceSelectionChanged){
       if(passedDispatchCheck)throw failure('assist_effect_unknown');
       pending=undefined;
       const fresh=error.surface;
       if(approved!==basis||!confirm||!canVerifyLocally(approved,action)||
          action.action!=='click'||fresh.identity!==surface.identity||fresh.axRevision!==surface.axRevision||
          fresh.image===basis.image||describeAction(fresh,action).label!==label)throw failure('assist_changed');
       while(turn.held)await turn.held;
       guard();
       // The old decision authorized a different image. A new approval ID
       // is required even when the radio choice is still identical.
       this.capture.guide?.(windowId,actionGuide(fresh,action));
       const renewed=await this.confirm(turn,'画面已变化，请重新确认 · '+label,input);
       while(turn.held)await turn.held;
       guard();
       if(!renewed)return answer('未执行这一步，后续操作已取消。');
       approved=fresh;
       continue;
      }
      if(direct&&passedDispatchCheck)throw failure('assist_effect_unknown');
      if(direct&&error instanceof Error&&error.message==='assist_entry_not_empty'){
       pending=undefined;
       return answer('无法确认当前输入框为空，未写入。请换到空白输入框后再说。');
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
   // A receipt can prove the preceding effect even if the next read fails.
   // It cannot replace a stable target, survive an interruption or start a new step.
   if(pending?.verifiedByReceipt&&!pending.last&&pending.dispatchGeneration===turn.generation&&error instanceof Error){
    if(error.message==='assist_capture')return {partial:{verifiedSteps:results.length+1,issue:'capture'}};
    if(error.message==='assist_capture_sensitive'||error.message==='assist_permission')throw error;
   }
   if(pending)throw failure('assist_effect_unknown');
   if(error instanceof Error&&error.message==='assist_control_blocked')return answer('无法唯一、安全地定位这个控件，请手动选择。');
   throw error;
  }finally{
   watch?.close();
   if(ahead)void ahead.then(result=>{if(result&&'frame' in result)result.frame.png.fill(0);});
   if(this.turn===turn){
    if(!selected.switchOnly)this.capture.guide?.(windowId);
    this.turn=undefined;
    if(this.front)this.releaseFront();
    else if(completed&&navigating&&!signal.aborted&&this.selected===selected){
     if(reusable&&reusable.revision!==undefined){
      this.lastWarm=performance.now();
      this.warm={selected,controller:new AbortController(),reading:false,read:Promise.resolve(reusable)};
      this.expireWarm(this.warm);
      reusable=undefined;
     }else this.warmSelected();
    }
   }
   reusable?.frame.png.fill(0);
  }
 }
}
