import type {StepEvent} from './voice-computer.js';
import type {VoiceMedia} from '../src/service/voice-media.js';
import type {VoicePerformance} from './voice-performance.js';

type Stats=VoiceMedia['stats'];
const refreshFields={initial:'videoInitial',window:'videoWindow',geometry:'videoGeometry',depth:'videoDepth',
 spread:'videoSpread',ax:'videoAx',oversize:'videoOversize',delta:'videoDelta',multi:'videoMulti'} as const;
// Stable numeric codes in the order in which the bounded observer
// accepted images. Join to usage by visionStartMs and observation index.
const reasonCode={initial:1,window:2,geometry:3,depth:4,spread:5,ax:6,oversize:7,delta:8,multi:9} as const;
// Stable identifiers only. Do not store messages, transcripts or provider payloads.
const failures=new Map<string,number>([
 ['team_budget_exhausted',1],['team_paused',2],['assist_model_rate_limit',3],['assist_model_quota',4],
 ['assist_model_balance',5],['assist_control_protocol',6],['assist_control_provider',7],['assist_capture',8],
 ['assist_changed',9],['assist_taken_over',10],['assist_recheck_failed',11],['assist_effect_unknown',12],
 ['assist_capture_sensitive',13],['assist_permission',14],['assist_timeout',15],
]);
const videoFields={reused:'videoReused',deferred:'videoDeferred',moving:'videoMoving',key:'videoKeyFrames',tile:'videoTiles',same:'videoDuplicates',near:'videoSimilar',skipped:'videoSkipped'} as const;
type Mark={frames?:number;video?:Record<string,number>;start:number;hintAt?:number;stop?:number;quiet?:number;kind?:number;base:Stats};
const empty=()=>({audioBytes:0,screenBytes:0,audioPackets:0,screenFrames:0,fallbacks:0});

export class VoiceTiming{
 private utterance?:Mark;
 private previous=empty();
 constructor(private now:()=>number,private monitor?:VoicePerformance){monitor?.start();}
 close(){this.monitor?.stop();}
 start(media?:VoiceMedia){this.utterance={start:this.now(),base:{...(media?.stats??empty())}};}
 visionStart(at:unknown){
  if(!this.utterance||typeof at!=='number'||!Number.isSafeInteger(at)||at<=0)return;
  (this.utterance.video??={}).visionStartMs=at;
 }
 // All four milestones use the same speech onset, including time spent
 // establishing the clip. A transport receipt is not a model response.
 frame(stage:'videoClipMs'|'videoFirstSampleMs'|'videoFirstTicketMs'|'videoFirstBaseMs'){
  const current=this.utterance;
  if(!current||current.stop!==undefined)return;
  (current.video??={})[stage]??=Math.max(0,this.now()-current.start);
 }
 video(event:keyof typeof videoFields,bytes=0){
  const current=this.utterance;
  if(!current)return;
  const counters=current.video??={};
  const increment=(key:string,n:number)=>{counters[key]=(counters[key]??0)+n;};
  increment(videoFields[event],1);
  if(event==='key'||event==='tile')increment(event==='key'?'videoKeyBytes':'videoTileBytes',bytes);
 }
 area(reason?:keyof typeof refreshFields,regions=0){
  if(!this.utterance||!reason)return;
  const counters=this.utterance.video??={},field=refreshFields[reason];
  counters[field]=(counters[field]??0)+1;
  const index=this.utterance.frames=(this.utterance.frames??0)+1;
  if(index<=4)counters['videoReason'+index]=reasonCode[reason];
  if(regions)counters.videoRegions=(counters.videoRegions??0)+regions;
 }
 hint(){
  const m=this.utterance;
  if(m&&m.stop===undefined)m.hintAt??=this.now();
 }
 end(quiet:number,kind?:string){
  if(!this.utterance)return;
  this.utterance.stop=Math.max(this.utterance.start,this.now()-quiet);
  this.utterance.quiet=quiet;
  if(kind)this.utterance.kind=['default','navigation','sequence','sentence','open'].indexOf(kind);
 }
 turn(sequence:number,media?:VoiceMedia){
  const {start,stop,base,quiet,kind,hintAt,video}=this.utterance??{start:this.now(),base:this.previous};
  // A correction can finish ASR while the old action is suspended. Freeze
  // the current utterance's audio counters before accepting another onset.
  const audio=media?.stats??empty();
  const audioBytes=audio.audioBytes-base.audioBytes,audioPackets=audio.audioPackets-base.audioPackets;
  this.utterance=undefined;
  const since=()=>Math.max(0,this.now()-(stop??start));
  const values:Record<string,number>={...video,sequence,spokenMs:(stop??start)-start};
  if(stop!==undefined)values.stopToTurnMs=since();
  if(quiet!==undefined){
   values.quietMs=quiet;
   if(hintAt!==undefined&&stop!==undefined&&hintAt>=stop)values.tailHintLeadMs=Math.max(0,quiet-(hintAt-stop));
  }
  if(kind!==undefined)values.boundaryKind=kind;
  const n={verified:0,observations:0,observeMs:0,approvalMs:0,prefetched:0,
   calls:0,inputTokens:0,outputTokens:0,modelMs:0,corrected:0,usageReported:1};
  let dispatch:number|undefined,webInverse:number|undefined,lastVerified:number|undefined;
  let accepted=false,done=false;
  const metric=(event:StepEvent,ms=0)=>{
   if(done)return;
   switch(event){
    case 'sourceCheck':values.sourceCheck=ms;break;
    case 'plan':values.stopToPlanMs??=since();break;
    case 'target':values.stopToTargetMs??=since();break;
    case 'dispatch':
     dispatch=since();
     accepted=false;
     webInverse=undefined;
     values.stopToDispatchMs??=dispatch;
     break;
    case 'accepted':
     // A successful driver response is a progress cue, never proof of change.
     if(dispatch===undefined||accepted)break;
     accepted=true;
     values.stopToAcceptedMs??=since();
     return 'accepted' as const;
    // Only attribute a native web result to a verified, dispatched step.
    // Missing means the reader wasn't used. Zero means a guarded fallback.
    case 'webInverse':
     if(dispatch!==undefined&&(ms===0||ms===1))webInverse=ms;
     break;
    case 'verified':{
     const at=since();
     values.stopToEffectMs??=at;
     n.verified++;
     if(dispatch!==undefined){
      lastVerified=at;
      values['effect'+n.verified+'Ms']=Math.max(0,at-dispatch);
     }
     if(dispatch!==undefined&&webInverse!==undefined)values['webInverse'+n.verified]=webInverse;
     dispatch=undefined;
     break;
    }
    case 'observe':n.observations++;n.observeMs+=ms;break;
    case 'approval':n.approvalMs+=ms;if(values.stopToDispatchMs===undefined)values.firstApprovalMs=n.approvalMs;break;
    case 'native':values.nativeObservations=(values.nativeObservations??0)+1;break;
    case 'localPlan':values.localPlans=(values.localPlans??0)+1;break;
    case 'panelPriorRead':case 'panelBodyReadStart':case 'panelBodyReadEnd':
    case 'panelLauncherGone':case 'panelInverse':case 'panelToolbar':case 'panelBody':
     if(dispatch!==undefined)values[event+'Ms']??=ms;
     break;
    case 'localReceipt':values.localReceiptMs??=ms;break;
    case 'driverAck':case 'repaintWait':case 'axRead':case 'receiptCheck':case 'nativePinned':case 'nativeProven':case 'earlyReceipt':case 'nativeDispatch':{
     // These intervals may overlap. Keep the original keys for step one
     // and attribute subsequent probes only to their active dispatch.
     if(dispatch===undefined||n.verified>=7)break;
     const count=event==='nativePinned'||event==='nativeProven'||event==='earlyReceipt'||event==='nativeDispatch';
     const suffix=n.verified?String(n.verified+1):'';
     if(event==='axRead'){
      values['axReads'+suffix]=(values['axReads'+suffix]??0)+1;
      values['axFirst'+suffix+'Ms']??=ms;
      values['axLast'+suffix+'Ms']=ms;
     }
     const key=event+suffix+(count?'':'Ms');
     values[key]=(values[key]??0)+(count?1:ms);
     break;
    }
    case 'prefetched':n.prefetched++;break;
   }
  };
  const localFields=['localModelCalls','localReadCalls','localModelMs','localModelFallbacks','localModelSkipped','localInputTokens','localOutputTokens'] as const;
  const usage=(m?:Partial<Record<typeof localFields[number],number>>&{calls:number;inputTokens:number;outputTokens:number;modelMs:number;corrected:boolean;usageReported:boolean})=>{
   if(!m){n.usageReported=0;return;}
   for(const k of ['calls','inputTokens','outputTokens','modelMs'] as const)if(Number.isFinite(m[k]))n[k]+=m[k];
   for(const k of localFields)if(Number.isFinite(m[k]))values[k]=(values[k]??0)+m[k]!;
   if(m.corrected)n.corrected++;
   if(!m.usageReported)n.usageReported=0;
  };
  const finish=(failed=false,interrupted=false,error?:unknown)=>{
   if(done)return;
   done=true;
   if(failed&&!interrupted)values.failureKind=error instanceof Error?failures.get(error.message)??0:0;
   const current=media?.stats??empty();
   for(const key of Object.keys(current) as (keyof Stats)[])values[key]=current[key]-this.previous[key];
   values.audioBytes=audioBytes;values.audioPackets=audioPackets;
   this.previous={...current};
   if(!failed)values.stopToAnswerMs=since();
   // Keep stopToEffectMs as the first effect, including on partial turns.
   if(!failed&&!interrupted&&dispatch===undefined&&lastVerified!==undefined)values.stopToVerifiedMs=lastVerified;
   this.monitor?.record({...values,...n,elapsedMs:this.now()-start,failed:Number(failed),interruptions:Number(interrupted),
    rtc:Number((values.screenFrames??0)+(values.audioPackets??0)>0)});
  };
  return {metric,usage,finish};
 }
}
