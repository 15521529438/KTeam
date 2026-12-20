import {setTimeout as delay} from 'node:timers/promises';
import {prepareLocalVoiceModel} from './voice-local-model.js';
import {appendVoiceMetrics} from './voice-diagnostics.js';

// One bounded request per eligible lease. Never keep an idle model alive.
// A slow start must not stack an unbounded wait onto the selection deadline.
export class VoicePreparation{
 private readonly pending:Promise<boolean>;
 private failedAt?:number;
 constructor(target:Parameters<typeof prepareLocalVoiceModel>[0],root:string,visionStartMs:number,
  signal:AbortSignal,reserve:(witness:unknown)=>Promise<void>){
  const started=performance.now();
  let admitted=false;
  this.pending=prepareLocalVoiceModel(target,signal,async witness=>{
   await reserve(witness);
   admitted=true;
  }).catch(()=>({error:'aborted',usage:undefined})).then(result=>{
   const failed=!!result.error;
   if(failed)this.failedAt=performance.now();
   if(admitted){
    const input=result.usage?.prompt_tokens,output=result.usage?.completion_tokens;
    const reported=Number.isSafeInteger(input)&&input!>0&&Number.isSafeInteger(output)&&output!>=0;
    try{
     appendVoiceMetrics(root,'voice-preparation.jsonl',{atMs:Date.now(),visionStartMs,
      prepareCalls:1,prepareMs:performance.now()-started,prepareFailed:Number(failed),
      prepareUsageReported:Number(reported),prepareInputTokens:reported?input!:0,prepareOutputTokens:reported?output!:0});
    }catch{/* Diagnostics never retry a request. */}
   }
   return !failed;
  });
 }
 async ready(signal:AbortSignal){
  signal.throwIfAborted();
  if(this.failedAt!==undefined)return performance.now()-this.failedAt>=15000;
  const timer=new AbortController();
  try{
   return await Promise.race([this.pending,delay(550,false,{signal:AbortSignal.any([signal,timer.signal]),ref:false})]);
  }finally{timer.abort();}
 }
}
