import type {AssistRequest,AssistView} from '../../../src/protocol/screen-assist';
import {VoiceSegment} from './screen-assist-voice';
import {PauseDetector} from './voice-audio';

type Turn={segment:VoiceSegment;dispatchedAt?:number};
type Options={
 assistId:string;revision:number;signal:AbortSignal;
 request:(input:AssistRequest)=>Promise<AssistView>;
 apply:(view:AssistView)=>void;
 status:(text:string,waiting:boolean)=>void;
 fail:(error:unknown)=>void;
};

/** Each sentence owns its audio until dispatch. Only the latest one may publish a result. */
export function liveTurns({assistId,revision,signal,request,apply,status,fail}:Options){
 let pending:Turn|undefined,barrier:Promise<void>|undefined,lastFrame=-Infinity;
 let segment=new VoiceSegment(),detector=new PauseDetector(750),atLimit=false;
 const lead:Int16Array[]=[];
 signal.addEventListener('abort',()=>{
  pending?.segment.clear();pending=undefined;
  segment.clear();
  for(const pcm of lead)pcm.fill(0);
  lead.length=0;
 },{once:true});

 function accept(view:AssistView,canReuseRevision=false){
  signal.throwIfAborted();
  if(view.assistId!==assistId||!view.revision||view.revision<revision||!canReuseRevision&&view.revision===revision)
   throw Error('assist_changed');
  revision=view.revision;apply(view);
 }

 // A frame in progress must settle before another request. A dispatched ask instead
 // needs an explicit cancellation fence, without waiting for the model response.
 function control(action:'liveFrame'|'interrupt',expectedRevision:number){
  barrier=request({action,assistId,expectedRevision}).then(view=>{
   accept(view,action==='liveFrame');
   if(action==='interrupt'&&!pending&&!detector.started)status('已打断，请继续说…',false);
  }).catch(error=>{if(!signal.aborted)fail(error);}).finally(()=>{barrier=undefined;});
 }
 function interrupt(){
  const previous=pending;
  if(signal.aborted||!previous)return;
  pending=undefined;
  previous.segment.clear();
  if(atLimit){atLimit=false;detector=new PauseDetector(750);}
  if(previous.dispatchedAt!==undefined){
   status('正在打断，可以继续说…',false);
   control('interrupt',previous.dispatchedAt);
  }else status('已打断，请继续说…',false);
 }
 async function submit(turn:Turn){
  try{
   await barrier;
   if(signal.aborted||turn!==pending)return;
   turn.dispatchedAt=revision;
   const view=await request({action:'liveAsk',assistId,expectedRevision:revision,audioBase64:turn.segment.consume()});
   if(signal.aborted||turn!==pending)return;
   accept(view);
   pending=undefined;status(atLimit?'已达到 5 秒，请停顿后继续说…':'请继续说…',false);
  }catch(error){if(!signal.aborted&&turn===pending)fail(error);}
 }

 function receive(pcm:Int16Array){
  if(signal.aborted){pcm.fill(0);return;}
  const speaking=detector.started,done=detector.push(pcm);
  if(atLimit){
   // A single long utterance must not interrupt its own first five seconds.
   pcm.fill(0);
   if(done){
    atLimit=false;detector=new PauseDetector(750);
    status(pending?'等待答复，可以直接改口…':'请继续说…',!!pending);
   }
   return;
  }
  if(!detector.started){
   // Keep the onset during local speech detection, including while waiting for a reply.
   lead.push(pcm);
   if(lead.length>12)lead.shift()!.fill(0);
   return;
  }
  if(!speaking){
   interrupt();
   for(const frame of lead)segment.feed(frame);
   lead.length=0;status('正在听，请说短句…',false);
  }
  segment.feed(pcm);
  if(!barrier&&performance.now()-lastFrame>=1000){
   lastFrame=performance.now();control('liveFrame',revision);
  }
  if(!done&&segment.duration<5)return;
  pending={segment};segment=new VoiceSegment();
  atLimit=!done;
  if(!atLimit)detector=new PauseDetector(750);
  status(atLimit?'本段已满 5 秒，请停顿后继续说…':'等待答复，可以直接改口…',true);
  void submit(pending);
 }
 return {receive,interrupt};
}
