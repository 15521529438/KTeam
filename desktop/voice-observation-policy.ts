import {narrationOnly,operationRequested} from '../src/service/spoken-navigation.js';
import type {VoiceChange} from './voice-tiles.js';

// Per-utterance speculation only. A partial result is never a plan, proof,
// permission, or a substitute for a fresh observation at dispatch time.
export class VoiceObservationPolicy{
 private intent:'unknown'|'watch'|'navigate'='unknown';
 private acceptedAt?:number;
 constructor(private sampled:boolean, private now:()=>number){}
 partial(text:string){
  const value=text.trim().slice(0,512);
  const previous=this.intent;
  this.intent=!value?'unknown':narrationOnly(value)?'watch':operationRequested(value,1)?'navigate':'watch';
  return this.sampled&&previous!==this.intent&&this.intent==='watch';
 }
 accepted(){this.acceptedAt=this.now();}
 expired(){this.acceptedAt=undefined;}
 delay(idleDelay:number){
  if(!this.sampled||this.acceptedAt===undefined)return idleDelay;
  if(this.intent==='watch')return Math.min(idleDelay,500);
  return Math.min(1600,Math.max(idleDelay,this.intent==='navigate'?480:300));
 }
 // The ordinary observer only supplies earlier context for read-only
 // questions. Keep one speculative overview until we know whether the
 // speaker is asking about changes. Long dictation still gets a refresh.
 admit(change:VoiceChange){
  if(!this.sampled||this.acceptedAt===undefined)return true;
  const elapsed=this.now()-this.acceptedAt;
  if(elapsed<0)return false;
  if(this.intent==='watch')return true;
  if(this.intent==='navigate')return change.axChanged&&elapsed>=3000;
  return elapsed>=3000||change.axChanged&&change.subtle&&change.regions>0&&elapsed>=900;
 }
}
