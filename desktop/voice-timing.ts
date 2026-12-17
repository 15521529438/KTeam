import type {StepEvent} from './voice-computer.js';
import type {VoiceMedia} from '../src/service/voice-media.js';
import type {VoicePerformance} from './voice-performance.js';

type Stats=VoiceMedia['stats'];
type Mark={start:number;hintAt?:number;stop?:number;quiet?:number;kind?:number;base:Stats};
const empty=()=>({audioBytes:0,screenBytes:0,audioPackets:0,screenFrames:0,fallbacks:0});

export class VoiceTiming{
 private utterance?:Mark;
 private previous=empty();
 constructor(private now:()=>number,private monitor?:VoicePerformance){monitor?.start();}
 close(){this.monitor?.stop();}
 start(media?:VoiceMedia){this.utterance={start:this.now(),base:{...(media?.stats??empty())}};}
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
  const {start,stop,base,quiet,kind,hintAt}=this.utterance??{start:this.now(),base:this.previous};
  // A correction can finish ASR while the old action is suspended. Freeze
  // the current utterance's audio counters before accepting another onset.
  const audio=media?.stats??empty();
  const audioBytes=audio.audioBytes-base.audioBytes,audioPackets=audio.audioPackets-base.audioPackets;
  this.utterance=undefined;
  const since=()=>Math.max(0,this.now()-(stop??start));
  const values:Record<string,number>={sequence,spokenMs:(stop??start)-start};
  if(stop!==undefined)values.stopToTurnMs=since();
  if(quiet!==undefined){
   values.quietMs=quiet;
   if(hintAt!==undefined&&stop!==undefined&&hintAt>=stop)values.tailHintLeadMs=Math.max(0,quiet-(hintAt-stop));
  }
  if(kind!==undefined)values.boundaryKind=kind;
  const n={verified:0,observations:0,observeMs:0,approvalMs:0,prefetched:0,
   calls:0,inputTokens:0,outputTokens:0,modelMs:0,corrected:0,usageReported:1};
  const metric=(event:StepEvent,ms=0)=>{
   switch(event){
    case 'plan':values.stopToPlanMs??=since();break;
    case 'dispatch':values.stopToDispatchMs??=since();break;
    case 'verified':values.stopToEffectMs??=since();n.verified++;break;
    case 'observe':n.observations++;n.observeMs+=ms;break;
    case 'approval':n.approvalMs+=ms;if(values.stopToDispatchMs===undefined)values.firstApprovalMs=n.approvalMs;break;
    case 'native':values.nativeObservations=(values.nativeObservations??0)+1;break;
    case 'localPlan':values.localPlans=(values.localPlans??0)+1;break;
    case 'localReceipt':values.localReceiptMs=ms;break;
    case 'prefetched':n.prefetched++;break;
   }
  };
  const usage=(m?:{calls:number;inputTokens:number;outputTokens:number;modelMs:number;corrected:boolean;usageReported:boolean})=>{
   if(!m){n.usageReported=0;return;}
   for(const k of ['calls','inputTokens','outputTokens','modelMs'] as const)if(Number.isFinite(m[k]))n[k]+=m[k];
   if(m.corrected)n.corrected++;
   if(!m.usageReported)n.usageReported=0;
  };
  let done=false;
  const finish=(failed=false,interrupted=false)=>{
   if(done)return;
   done=true;
   const current=media?.stats??empty();
   for(const key of Object.keys(current) as (keyof Stats)[])values[key]=current[key]-this.previous[key];
   values.audioBytes=audioBytes;values.audioPackets=audioPackets;
   this.previous={...current};
   if(!failed)values.stopToAnswerMs=since();
   this.monitor?.record({...values,...n,elapsedMs:this.now()-start,failed:Number(failed),interruptions:Number(interrupted),
    rtc:Number((values.screenFrames??0)+(values.audioPackets??0)>0)});
  };
  return {metric,usage,finish};
 }
}
