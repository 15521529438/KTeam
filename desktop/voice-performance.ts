import {appendVoiceMetrics} from '../src/service/voice-diagnostics.js';

const fields=[
 'failureKind','sourceCheck',
 'effect1Ms','effect2Ms','effect3Ms','effect4Ms','effect5Ms','effect6Ms','effect7Ms',
 'webInverse1','webInverse2','webInverse3','webInverse4','webInverse5','webInverse6','webInverse7',
 'driverAckMs','repaintWaitMs','axReadMs','receiptCheckMs','nativePinned','nativeProven','earlyReceipt','nativeDispatch',
 ...[2,3,4,5,6,7].flatMap(i=>['driverAck'+i+'Ms','repaintWait'+i+'Ms','axRead'+i+'Ms','receiptCheck'+i+'Ms','nativePinned'+i,'nativeProven'+i,'earlyReceipt'+i,'nativeDispatch'+i]),
 ...['',2,3,4,5,6,7].flatMap(i=>['axReads'+i,'axFirst'+i+'Ms','axLast'+i+'Ms']),
 'videoReason1','videoReason2','videoReason3','videoReason4',
 'videoClipMs','videoFirstSampleMs','videoFirstTicketMs','videoFirstBaseMs',
 'videoReused','videoDeferred','videoInitial','videoWindow','videoGeometry','videoDepth','videoSpread','videoAx','videoOversize','videoDelta','videoMulti','videoRegions',
 'visionStartMs','videoKeyFrames','videoMoving','videoTiles','videoDuplicates','videoSimilar','videoSkipped','videoKeyBytes','videoTileBytes',
 'stopToTurnMs','tailHintLeadMs','quietMs','boundaryKind','nativeObservations','localPlans','localReceiptMs','panelPriorReadMs','panelBodyReadStartMs','panelBodyReadEndMs','panelLauncherGoneMs','panelInverseMs','panelToolbarMs','panelBodyMs','sequence','spokenMs','stopToPlanMs','stopToDispatchMs','stopToEffectMs','stopToAnswerMs','elapsedMs','approvalMs','firstApprovalMs',
 'stopToTargetMs','stopToAcceptedMs','stopToVerifiedMs',
 'verified','interruptions','observations','observeMs','prefetched','calls','inputTokens','outputTokens','usageReported',
 'localModelCalls','localReadCalls','localModelMs','localModelFallbacks','localModelSkipped','localInputTokens','localOutputTokens',
 'corrected','modelMs','audioBytes','screenBytes','audioPackets','screenFrames','fallbacks','rtc','failed',
] as const;
const valid=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=Number.MAX_SAFE_INTEGER;
const round=(v:number)=>Math.round(v*1000)/1000;

// Process-wide counters include work between utterances. Electron's macOS
// wakeup rate is since its previous sample. Neither is a measure of watt-hours.
function snapshot(){
 const {voluntaryContextSwitches,involuntaryContextSwitches}=process.resourceUsage();
 let wakeups:number|undefined;
 if(process.platform==='darwin'){
  const main=process as NodeJS.Process&{getCPUUsage?:()=>{idleWakeupsPerSecond:number}};
  try{wakeups=main.getCPUUsage?.().idleWakeupsPerSecond;}catch{/* Optional in non-Electron hosts. */}
 }
 return {time:performance.now(),cpu:process.cpuUsage(),rss:process.memoryUsage.rss(),
  voluntaryContextSwitches,involuntaryContextSwitches,wakeups};
}

export class VoicePerformance{
 private previous?:ReturnType<typeof snapshot>;
 private lastSequence=-1;
 constructor(private root:string){}
 start(){
  this.stop();
  try{this.previous=snapshot();}catch{/* Metrics must never block a voice session. */}
 }
 stop(){this.previous=undefined;this.lastSequence=-1;}
 record(data:Record<string,number>){
  const old=this.previous;
  if(!old)return;
  try{
   const row:Record<string,number>=Object.create(null);
   for(const key of fields){
    const value=Object.getOwnPropertyDescriptor(data,key)?.value;
    if(valid(value))row[key]=value;
   }
   const id=row.sequence;
   if(!Object.keys(row).length||id!==undefined&&(!Number.isInteger(id)||id<=this.lastSequence))return;
   const next=snapshot();
   const interval=next.time-old.time;
   const user=next.cpu.user-old.cpu.user,system=next.cpu.system-old.cpu.system;
   Object.assign(row,{
    atMs:Date.now(),intervalMs:round(interval),cpuUserMs:user/1000,cpuSystemMs:system/1000,cpuMs:(user+system)/1000,
    cpuPercent:interval>0?round((user+system)/(interval*10)):0,rssBytes:next.rss,rssDeltaBytes:next.rss-old.rss,
    voluntarySwitches:next.voluntaryContextSwitches-old.voluntaryContextSwitches,
    involuntarySwitches:next.involuntaryContextSwitches-old.involuntaryContextSwitches,
   });
   if(valid(next.wakeups))row.idleWakeupsPerSecond=round(next.wakeups);
   this.previous=next;
   if(id!==undefined)this.lastSequence=id;
   appendVoiceMetrics(this.root,'voice-performance.jsonl',row);
  }catch{/* A failed diagnostics write must not change or replay an action. */}
 }
}
