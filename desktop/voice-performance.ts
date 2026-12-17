import {closeSync,constants,fchmodSync,fstatSync,ftruncateSync,lstatSync,openSync,readSync,writeSync} from 'node:fs';
import {join} from 'node:path';

const limit=512*1024;
const fields=[
 'stopToTurnMs','tailHintLeadMs','quietMs','boundaryKind','nativeObservations','localPlans','localReceiptMs','sequence','spokenMs','stopToPlanMs','stopToDispatchMs','stopToEffectMs','stopToAnswerMs','elapsedMs','approvalMs','firstApprovalMs',
 'verified','interruptions','observations','observeMs','prefetched','calls','inputTokens','outputTokens','usageReported',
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

function append(root:string,row:Record<string,number>){
 const line=Buffer.from(JSON.stringify(row)+'\n');
 if(line.length>limit||!lstatSync(root).isDirectory())return;
 const path=join(root,'voice-performance.jsonl');
 const prior=lstatSync(path,{throwIfNoEntry:false});
 if(prior&&!prior.isFile())return;
 // On Windows an append-only handle cannot truncate a damaged file.
 // Keep the same checked descriptor for both rotation and the next write.
 const windows=process.platform==='win32';
 const fd=openSync(path,constants.O_CREAT|constants.O_RDWR|(windows?0:constants.O_APPEND)|constants.O_NOFOLLOW|constants.O_NONBLOCK,0o600);
 try{
  const info=fstatSync(fd);
  if(!info.isFile()||info.nlink!==1||process.getuid&&info.uid!==process.getuid())return;
  if(!windows&&(info.mode&0o777)!==0o600)fchmodSync(fd,0o600);
  // Never concatenate a new record with a line torn by a previous crash.
  const last=Buffer.alloc(1);
  let end=info.size;
  if(end>0&&(end+line.length>limit||readSync(fd,last,0,1,end-1)!==1||last[0]!==10)){
   ftruncateSync(fd,0);
   end=0;
  }
  for(let offset=0;offset<line.length;){
   const n=writeSync(fd,line,offset,line.length-offset,windows?end+offset:null);
   if(!n)return;
   offset+=n;
  }
 }finally{closeSync(fd);}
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
   append(this.root,row);
  }catch{/* A failed diagnostics write must not change or replay an action. */}
 }
}
