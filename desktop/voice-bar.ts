import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {readVoiceApp} from './assist-capture.js';
import {answerCurrentApp,asksForCurrentApp} from './voice-foreground.js';
import {KTeamError} from '../src/errors.js';
import {voicePacket,voiceSegmentLimit,type VoicePacket} from '../src/protocol/assist-voice.js';
import type {AssistText} from '../src/protocol/screen-assist.js';

const route='/v1/screen-assist';
const id=z.string().uuid(),sequence=z.number().int().positive();
const origin=z.string().refine(value=>URL.canParse(value)&&new URL(value).origin===value);
const destination=z.object({ok:z.literal(true),stamp:z.string().min(1).max(256),provider:origin,
 model:z.string().min(1),asr:origin,streaming:z.boolean()});
const request=z.discriminatedUnion('action',[
 z.strictObject({action:z.literal('inspect')}),
 z.strictObject({action:z.literal('begin'),stamp:id,confirmed:z.literal(true)}),
 z.strictObject({action:z.literal('cancelBegin'),stamp:id}),
 z.strictObject({action:z.enum(['stop','heartbeat']),id}),
 z.strictObject({action:z.literal('audio'),id,packet:voicePacket}),
 z.strictObject({action:z.literal('draft'),id,sequence,question:z.string().trim().min(1).max(2000)}),
 z.strictObject({action:z.enum(['accept','interrupt']),id,sequence})
]);
type Target={roomId:string;botId:string};
type Candidate=Target&{stamp:string;hostStamp:string;streaming:boolean;expires:number};
type Context=AssistText&{question:string};
type Session=Target&{
 assistId:string;key:string;stamp:string;ready:boolean;streaming:boolean;beat:number;idle:number;hard:number;
 sequence:number;turn?:{question:string;answer?:AssistText};previous?:Context;interrupting:boolean;
 stream?:{id?:string;next:number;pending:boolean;lookup?:AbortController};segments:Set<string>;
};
const fail=(code:string)=>new KTeamError(code,409);
const same=(a:Target,b:Target)=>a.roomId===b.roomId&&a.botId===b.botId;
const ok={ok:true as const};

/** A single panel owns the host secret, the speech stream and the last accepted text. */
export class VoiceBar{
 private candidate?:Candidate;
 private inspection=0;
 private current?:Session;
 private timer?:NodeJS.Timeout;
 constructor(private call:(route:string,input:unknown)=>Promise<any>,private now=()=>performance.now(),private readApp=readVoiceApp){}
 get occupied(){return !!this.current;}
 private async remote(s:Session,action:string,payload:Record<string,unknown>={}){
  const result=await this.call(route,{...payload,action,assistId:s.assistId,key:s.key});
  if(result?.ok!==true)throw fail('assist_unavailable');
  return result;
 }
 private revoke(){
  this.inspection++;this.candidate=undefined;
  const s=this.current;
  this.current=undefined;clearInterval(this.timer);
  if(s){s.turn=undefined;s.previous=undefined;s.stream?.lookup?.abort();s.stream=undefined;s.segments.clear();}
  return s;
 }
 private async stop(){
  const s=this.revoke();
  // An opening request must be stopped after beginVoice completes, not before it arrives.
  if(s?.ready)await this.remote(s,'stop');
  return ok;
 }
 close(){void this.stop().catch(()=>{});}
 private expired(s:Session){return this.now()>=Math.min(s.beat,s.hard,s.idle);}
 private check(s:Session){
  if(this.current!==s)throw fail('assist_cancelled');
  if(this.expired(s)){this.close();throw fail('assist_expired');}
 }
 private async inspect({roomId,botId}:Target){
  if(this.occupied)throw fail('assist_busy');
  const ticket=++this.inspection;
  this.candidate=undefined;
  const info=destination.safeParse(await this.call(route,{action:'inspectVoice',roomId,botId})).data;
  if(ticket!==this.inspection)throw fail('assist_cancelled');
  if(!info)throw fail('assist_unavailable');
  const stamp=randomUUID();
  this.candidate={roomId,botId,stamp,hostStamp:info.stamp,streaming:info.streaming,expires:this.now()+60000};
  return {...info,stamp};
 }
 private async begin({roomId,botId}:Target,stamp:string){
  if(this.occupied)throw fail('assist_busy');
  const c=this.candidate,now=this.now();
  if(!c||stamp!==c.stamp||!same(c,{roomId,botId})||now>=c.expires)throw fail('assist_changed');
  this.candidate=undefined;
  const s:Session={roomId,botId,assistId:randomUUID(),key:randomUUID(),stamp,ready:false,streaming:c.streaming,segments:new Set(),
   sequence:0,interrupting:false,beat:now+15000,idle:now+60000,hard:now+600000};
  this.current=s;
  this.timer=setInterval(()=>{if(this.current===s&&this.expired(s))this.close();},250).unref();
  try{
   await this.remote(s,'beginVoice',{roomId,botId,stamp:c.hostStamp,confirmed:true});
   this.check(s);
   s.ready=true;s.beat=this.now()+3000;
   return {...ok,id:s.assistId};
  }catch(error){
   if(this.current===s)this.revoke();
   void this.remote(s,'stop').catch(()=>{});
   throw error;
  }
 }
 private async audio(s:Session,packet:VoicePacket){
  const send=async()=>{
   if(packet.action!=='cancel')s.idle=this.now()+60000;
   const result=await this.remote(s,'voiceAudio',{packet});
   this.check(s);
   return result;
  };
  // Only host ASR responses can request local context. Do not turn the answer
  // into a draft or a previous turn that could reach a model.
  const transcript=async(text:string,capture:NonNullable<Session['stream']>)=>{
   if(s.stream!==capture)throw fail('assist_cancelled');
   if(!asksForCurrentApp(text))return {...ok,text};
   if(packet.action==='audio')return {...ok,text,localPending:true};
   const lookup=capture.lookup=new AbortController();
   const localAnswer=await answerCurrentApp(this.readApp,lookup.signal);
   this.check(s);
   if(s.stream!==capture)throw fail('assist_cancelled');
   return {...ok,text,localAnswer};
  };
  const stream=s.stream;
  if(!s.streaming&&(packet.action==='cancel'||packet.action==='transcribe')&&
   !s.segments.has(packet.id)&&s.segments.size>=voiceSegmentLimit)throw fail('voice_stream_closed');
  if(packet.action==='cancel'){
   if(!s.streaming)s.segments.add(packet.id);
   if(stream?.id===packet.id){
    stream.lookup?.abort();s.stream=undefined;
    await send();
   }
   return ok;
  }
  if(packet.action==='transcribe'){
   if(s.streaming)throw fail('assist_invalid');
   if(s.stream)throw fail('voice_stream_busy');
   if(s.segments.has(packet.id))throw fail('assist_cancelled');
   s.segments.add(packet.id);
   const recording=s.stream={id:packet.id,next:0,pending:true};
   try{
    const result=await send();
    return await transcript(result.text,recording);
   }finally{if(s.stream===recording)s.stream=undefined;}
  }
  if(!s.streaming)throw fail('assist_invalid');
  if(packet.action==='start'){
   if(s.stream)throw fail('voice_stream_busy');
   const capture:NonNullable<Session['stream']>={next:0,pending:false};
   s.stream=capture;
   try{
    const result=await send();
    if(!id.safeParse(result.id).success)throw fail('voice_stream_closed');
    capture.id=result.id;
    return {...ok,id:capture.id};
   }catch(error){s.stream=undefined;throw error;}
  }
  if(!stream||stream.id!==packet.id||stream.pending||stream.next!==packet.sequence)throw fail('voice_stream_closed');
  stream.pending=true;
  try{
   const result=await send();
   const reply=await transcript(result.text,stream);
   stream.next++;
   return reply;
  }finally{
   stream.pending=false;
   if(s.stream===stream&&packet.action==='finish')s.stream=undefined;
  }
 }
 private async draft(s:Session,sequence:number,question:string){
  if(s.interrupting||s.turn||sequence!==s.sequence+1)throw fail('assist_stale');
  s.sequence=sequence;s.idle=this.now()+60000;
  const turn:Session['turn']={question};
  s.turn=turn;
  const result=await this.remote(s,'voiceDraft',{sequence,question,previous:s.previous});
  this.check(s);
  if(s.turn!==turn)throw fail('assist_cancelled');
  const {suggestion,tradeoff,draft}=result.answer;
  turn.answer={suggestion,tradeoff,draft};
  return {...ok,answer:{...turn.answer}};
 }
 private async interrupt(s:Session,sequence:number){
  // A cancellation may beat the draft IPC, or arrive while its answer is in transit.
  if(s.interrupting||sequence!==(s.turn?s.sequence:s.sequence+1))throw fail('assist_stale');
  s.turn=undefined;s.sequence=sequence;s.interrupting=true;
  try{
   await this.remote(s,'interrupt',{kind:'voiceDraft',sequence});
   this.check(s);s.idle=this.now()+60000;
   return ok;
  }catch(error){
   if(s===this.current)this.close();
   throw error;
  }finally{s.interrupting=false;}
 }
 async invoke(target:Target,raw:unknown){
  const parsed=request.safeParse(raw);
  if(!parsed.success)throw fail('assist_invalid');
  const input=parsed.data;
  if(input.action==='inspect')return this.inspect(target);
  if(input.action==='begin')return this.begin(target,input.stamp);
  const s=this.current;
  if(input.action==='cancelBegin'){
   if(this.candidate?.stamp===input.stamp&&same(this.candidate,target))this.candidate=undefined;
   if(s?.stamp===input.stamp&&same(s,target))return this.stop();
   return ok;
  }
  if(!s?.ready||s.assistId!==input.id||!same(s,target)){
   if(input.action==='stop')return ok;
   throw fail('assist_expired');
  }
  if(input.action==='stop')return this.stop();
  this.check(s);
  switch(input.action){
   case 'heartbeat':
    s.beat=this.now()+3000;
    try{await this.remote(s,'heartbeat');this.check(s);return ok;}
    catch(error){if(s===this.current)this.close();throw error;}
   case 'audio':return this.audio(s,input.packet);
   case 'draft':return this.draft(s,input.sequence,input.question);
   case 'interrupt':return this.interrupt(s,input.sequence);
   case 'accept':
    if(!s.turn?.answer||s.sequence!==input.sequence)throw fail('assist_stale');
    s.previous={question:s.turn.question,...s.turn.answer};
    s.turn=undefined;
    return ok;
  }
 }
}
