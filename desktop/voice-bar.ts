import {voiceFocus} from '../src/protocol/voice-focus.js';
import {spokenMessage} from '../src/service/spoken-message.js';
import {windowScope,type VoiceWindowPreferences} from './voice-window-preferences.js';
import {voiceAppHint,windowPreference} from '../src/service/voice-preferences.js';
import type {VideoSink} from './assist-capture.js';
import {VoiceObservationPolicy} from './voice-observation-policy.js';
import {AdaptiveVideoCadence,VideoEncodingCache} from './assist-stream.js';
import {VoiceMedia} from '../src/service/voice-media.js';
import {VoiceTiming} from './voice-timing.js';
import {VoiceTiles} from './voice-tiles.js';
import type {VoicePerformance} from './voice-performance.js';
import type {Progress} from './voice-computer.js';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {VoiceComputer} from './voice-computer.js';
import {KTeamError} from '../src/errors.js';
import {voicePacket,voiceSegmentLimit,type VoicePacket} from '../src/protocol/assist-voice.js';
import {controlPlan} from '../src/protocol/voice-control.js';
import type {AssistText} from '../src/protocol/screen-assist.js';

const route='/v1/screen-assist';
const id=z.string().uuid(),sequence=z.number().int().positive();
const origin=z.string().refine(value=>URL.canParse(value)&&new URL(value).origin===value);
const destination=z.object({ok:z.literal(true),stamp:z.string().min(1).max(256),provider:origin,
 model:z.string().min(1),asr:origin,streaming:z.boolean(),realtime:z.string().optional(),sampled:z.literal(true).optional(),preference:windowPreference.optional()});
const request=z.discriminatedUnion('action',[
 z.strictObject({action:z.literal('inspect'),control:z.literal(true).optional(),windowId:id.optional(),followFront:z.literal(true).optional()}),
 z.strictObject({action:z.enum(['speechStart','speechQuiet','speechCancel']),id}),
 z.strictObject({action:z.literal('speechEnd'),id,quiet:z.number().int().min(0).max(3000),kind:z.enum(['navigation','sequence','sentence','open','default']).optional()}),
 z.strictObject({action:z.literal('decide'),id,sequence,approvalId:id,allow:z.boolean()}),
 z.strictObject({action:z.literal('begin'),stamp:id,confirmed:z.literal(true),control:z.literal(true).optional(),
  quickNavigation:z.literal(true).optional(),remember:z.boolean().optional(),brief:z.literal(true).optional(),realtime:z.literal(true).optional()}),
 z.strictObject({action:z.literal('cancelBegin'),stamp:id}),
 z.strictObject({action:z.enum(['stop','heartbeat']),id}),
 z.strictObject({action:z.literal('audio'),id,packet:voicePacket,tentative:z.literal(true).optional()}),
 z.strictObject({action:z.literal('draft'),id,sequence,question:z.string().trim().min(1).max(2000)}),
 z.strictObject({action:z.enum(['accept','interrupt','hold']),id,sequence})
]);
type Target={roomId:string;botId:string};
type Options={quickNavigation?:true;remember?:boolean;brief?:true;realtime?:true};
type Candidate=Target&{scope?:string;hint?:string;sampled?:true;realtime?:string;computer?:VoiceComputer;followFront?:true;stamp:string;hostStamp:string;streaming:boolean;expires:number};
type Context=AssistText&{question:string};
type Hold={release:()=>void;started:boolean};
type Session=Target&{
 quickNavigation?:boolean;sampled?:true;video?:{busy:boolean;opened?:()=>void;partial?:(text:string)=>void;stop?:()=>void};
 localNavigation?:boolean;media?:VoiceMedia;timing?:VoiceTiming;endTurn?:(failed:boolean,interrupted:boolean)=>void;
 followFront?:true;front?:{identity:string;label:string};
 speech?:{ended:boolean;probing?:boolean;binding?:Promise<void>;bound?:boolean};
 assistId:string;key:string;stamp:string;ready:boolean;streaming:boolean;beat:number;
 sequence:number;failedControl?:number;turn?:{question:string;answer?:AssistText;hold?:Hold;localOnly?:boolean};previous?:Context;interrupting:boolean;
 computer?:VoiceComputer;instruction?:{question:string;controlId:string;clip:string;sequence:number;spellingPrior?:string};
 stream?:{id?:string;next:number;pending:boolean;sequence:number;hold?:Hold;speech?:Session['speech']};segments:Set<string>;
};
const fail=(code:string)=>new KTeamError(code,409);
const same=(a:Target,b:Target)=>a.roomId===b.roomId&&a.botId===b.botId;
const ok={ok:true as const};
const needsFrame=z.strictObject({ok:z.literal(true),needsFrame:z.literal(true),focus:voiceFocus.optional()});
const missingMedia=z.strictObject({ok:z.literal(true),mediaMissing:z.literal(true)});
const acceptedVideo=z.strictObject({ok:z.literal(true),base:id});
const refusedVideo=z.strictObject({ok:z.literal(true),skipped:z.literal(true),backpressure:z.literal(true),clip:id,retained:id});
const navigationResult=z.strictObject({ok:z.literal(true),localNavigation:z.literal(true),
 finalAction:z.boolean(),plan:controlPlan,metrics:z.unknown().optional()});

/** A single panel owns the host secret, the speech stream and the last accepted text. */
export class VoiceBar{
 private candidate?:Candidate;
 private inspection=0;
 private current?:Session;
 private timer?:NodeJS.Timeout;
 constructor(private call:(route:string,input:unknown)=>Promise<any>,private now=()=>performance.now(),private createComputer=()=>new VoiceComputer(),
  private events?:{preferences?:VoiceWindowPreferences;panelBounds?:()=>{x:number;y:number;width:number;height:number}|undefined;notify:(id:string,progress:Progress)=>void;performance?:VoicePerformance}){}
 get pendingApproval(){return this.current?.computer?.progress?.approval?.id;}
 get occupied(){return !!this.current;}
 get acceptedText(){
  const answer=this.current?.previous;
  return answer?.draft||answer?.suggestion;
 }
 private async remote(s:Session,action:string,payload:Record<string,unknown>={}){
  const result=await this.call(route,{...payload,action,assistId:s.assistId,key:s.key});
  if(result?.ok!==true)throw fail('assist_unavailable');
  return result;
 }
 private revoke(){
  this.inspection++;this.candidate?.computer?.close();this.candidate=undefined;
  const s=this.current;
  this.current=undefined;clearInterval(this.timer);
  if(s){s.video?.stop?.();s.video=undefined;s.endTurn?.(true,true);s.timing?.close();s.media?.close();s.turn=undefined;s.previous=undefined;s.computer?.close();s.instruction=undefined;s.stream=undefined;s.segments.clear();}
  return s;
 }
 private async stop(){
  const s=this.revoke();
  // An opening request must be stopped after beginVoice completes, not before it arrives.
  if(s?.ready)await this.remote(s,'stop');
  return ok;
 }
 close(){void this.stop().catch(()=>{});}
 // Silence is not a disconnect. Only the visible panel can renew this lease.
 private expired(s:Session){return this.now()>=s.beat;}
 private check(s:Session){
  if(this.current!==s)throw fail('assist_cancelled');
  if(this.expired(s)){this.close();throw fail('assist_expired');}
 }
 private async inspect(target:Target,control?:true,windowId?:string,followFront?:true){
  if(this.occupied)throw fail('assist_busy');
  const {roomId,botId}=target,prior=this.candidate;
  if(followFront&&(!control||windowId)||windowId&&prior?.followFront)throw fail('assist_invalid');
  if(windowId&&(!control||!prior?.computer||!same(prior,target)||this.now()>=prior.expires))throw fail('assist_changed');
  const ticket=++this.inspection;
  this.candidate=undefined;
  if(!windowId)prior?.computer?.close();
  const computer=control?(windowId?prior!.computer:this.createComputer()):undefined;
  try{
   const info=destination.safeParse(await this.call(route,{action:'inspectVoice',roomId,botId,...(control?{control}:{})})).data;
   if(ticket!==this.inspection)throw fail('assist_cancelled');
   if(!info)throw fail('assist_unavailable');
   const selection=followFront?undefined:await computer?.preview(windowId);
   if(ticket!==this.inspection)throw fail('assist_cancelled');
   const stamp=randomUUID();
   const {preference,...display}=info;
   const selected=selection?.windows.find(w=>w.id===selection.windowId);
   const hint=selected&&voiceAppHint(target,selected.label);
   if(selection&&preference){
    const rank=(label:string)=>{const i=preference.recent.indexOf(voiceAppHint(target,label));return i<0?100:i;};
    selection.windows.sort((a,b)=>rank(a.label)-rank(b.label));
   }
   const scope=followFront?windowScope(target,info):undefined;
   const windowOptions=scope&&this.events?.preferences?.get(scope);
   this.candidate={roomId,botId,scope,stamp,hostStamp:info.stamp,streaming:info.streaming,expires:this.now()+60000,computer,hint,sampled:info.sampled,realtime:info.realtime,followFront};
   return {...display,stamp,...(windowOptions?{windowOptions}:{}),...(followFront?{followFront:true}:selection?{control:selection}:{}),...(preference?{remember:true,brief:preference.brief}:{})};
  }catch(error){computer?.close();throw error;}
 }
 private async begin({roomId,botId}:Target,stamp:string,control?:true,options:Options={}){
  if(this.occupied)throw fail('assist_busy');
  const c=this.candidate,now=this.now();
  if(!c||stamp!==c.stamp||!same(c,{roomId,botId})||now>=c.expires||
     !!control!==!!c.computer||(c.computer&&!c.followFront&&!c.computer.ready))throw fail('assist_changed');
  if(!control&&(options.realtime||options.quickNavigation||options.brief||options.remember!==undefined)||
     options.remember&&!c.hint||options.realtime&&!c.realtime)throw fail('assist_invalid');
  this.candidate=undefined;
  const s:Session={roomId,botId,assistId:randomUUID(),key:randomUUID(),stamp,ready:false,computer:c.computer,sampled:c.sampled,quickNavigation:options.quickNavigation,streaming:c.streaming,segments:new Set(),
   followFront:c.followFront,sequence:0,interrupting:false,beat:now+15000};
  this.current=s;
  this.timer=setInterval(()=>{if(this.current===s&&this.expired(s))this.close();},250).unref();
  try{
   const started=await this.remote(s,'beginVoice',{roomId,botId,stamp:c.hostStamp,confirmed:true,...(control?{control}:{}),
    ...(c.followFront?{followFront:true}:{}),
    ...(options.remember===undefined?{}:{remember:options.remember?c.hint:null}),
    ...(options.brief?{brief:true}:{}),...(options.realtime?{realtime:true}:{})});
   this.check(s);
   s.ready=true;s.beat=this.now()+3000;
   if(s.computer){
    if(!s.followFront)s.computer.startControl();
    s.localNavigation=started.localNavigation===true;
    if(s.followFront&&s.localNavigation)s.computer.prepareApplications?.();
    s.timing=new VoiceTiming(this.now,this.events?.performance);
    if(started.media==='rtc-v1'){
     const media=s.media=new VoiceMedia();
     if(started.realtime===true&&options.realtime)s.video={busy:false};
     void media.offer(async offer=>{
      this.check(s);
      const result=await this.remote(s,'voiceMedia',{offer});
      this.check(s);
      return result.answer;
     }).catch(()=>media.close());
    }
   }
   if(c.scope&&this.events?.preferences){
    if(options.realtime&&!s.video)throw fail('assist_changed');
    const prior=this.events.preferences.get(c.scope);
    const next={quickNavigation:!!options.quickNavigation,brief:!!options.brief,realtime:!!options.realtime};
    if(next.quickNavigation!==(prior?.quickNavigation??true)||next.brief!==!!prior?.brief||next.realtime!==!!prior?.realtime){
     try{this.events.preferences.set(c.scope,next);}catch{throw fail('assist_preferences');}
    }
   }
   return {...ok,id:s.assistId};
  }catch(error){
   if(this.current===s)this.revoke();
   void this.remote(s,'stop').catch(()=>{});
   throw error;
  }
 }
 private video(s:Session){
  const {computer,media,speech}=s;
  if(!s.video||!computer||!media||!speech)return;
  s.video.stop?.();
  if(s.turn||s.interrupting)return;
  // Every speech segment owns a fresh sink and reference. In-flight calls
  // from a previous segment cannot deliver, acknowledge or advance this one.
  const video:NonNullable<Session['video']>={busy:false};
  s.video=video;
  const tiles=new VoiceTiles(),cadence=new AdaptiveVideoCadence(),deadline=this.now()+30000;
  const encoding=new VideoEncodingCache(),policy=new VoiceObservationPolicy(!!s.sampled,this.now);
  let changed=false,acknowledged=false,timer:NodeJS.Timeout;
  const stop=()=>{
   if(video.stop!==stop)return;
   video.stop=undefined;
   clearTimeout(timer);tiles.close();encoding.close();video.opened=video.partial=undefined;computer.setVideoSink();
  };
  video.stop=stop;
  const valid=()=>video.stop===stop&&s.video===video&&this.current===s&&s.speech===speech&&!speech.ended&&
    !this.expired(s)&&this.now()<deadline&&!s.turn&&!s.interrupting;
  const ready=()=>!!s.stream?.id&&s.stream.speech===speech&&valid()&&!video.busy&&media.ready;
  const sample=()=>{
   if(!valid())return stop();
   if(ready())computer.prefetch(undefined,false,true);
   timer=setTimeout(sample,acknowledged?policy.delay(cadence.nextDelay(changed,video.busy)):160).unref();
   changed=false;
  };
  // The onset prefetch can finish before the host has a clip. Request
  // a guarded refresh now, still subject to the capture rate limit.
  video.opened=()=>{
   if(!valid()||acknowledged)return;
   s.timing?.frame('videoClipMs');
   clearTimeout(timer);
   sample();
  };
  video.partial=text=>{
   // Wake a quiet-page timer once on a change in intent. Repeated
   // partials must neither trigger a burst nor postpone the next sample.
   if(!policy.partial(text)||!valid())return;
   cadence.reset();
   clearTimeout(timer);
   timer=setTimeout(sample,125).unref();
  };
  computer.setVideoSink(Object.assign((frame:Parameters<VideoSink>[0])=>{
   const clip=s.stream?.id;
   if(!clip||!ready())return;
   s.timing?.frame('videoFirstSampleMs');
   if(frame.moving)s.timing?.video('moving');
   const current=()=>valid()&&s.stream?.id===clip&&s.stream.speech===speech;
   video.busy=true;
   const settle=encoding.stage(frame);
   if(frame.reused)s.timing?.video('reused');
   void tiles.offer(frame,async(bytes,area)=>{
    if(!current())return;
    const ref=await media.send('screen',bytes);
    if(!ref||!current())return;
    s.timing?.frame('videoFirstTicketMs');
    const reply=await this.remote(s,'voiceVideo',{clip,frame:ref,...area,...(frame.choiceReady===true?{choiceReady:true}:{})});
    if(!current())return;
    const refusal=refusedVideo.safeParse(reply).data;
    if(refusal?.clip===clip)return {retained:refusal.retained};
    return acceptedVideo.safeParse(reply).data?.base;
   },change=>{
    if(policy.admit(change))return true;
    s.timing?.video('deferred');
    return false;
   }).then(result=>{
    settle(current()?(result?.retained?'same':result?.event):undefined);
    if(!result||!current())return;
    if(result.event==='key'||result.event==='tile'){
     s.timing?.frame('videoFirstBaseMs');
     changed=acknowledged=true;policy.accepted();
     s.timing?.area(result.reason,result.regions);
    }else if(result.event==='skipped'&&!result.retained){
     acknowledged=false;policy.expired();
    }
    s.timing?.video(result.event,result.bytes);
   }).catch(stop).finally(()=>{video.busy=false;});
  },{encoding,ready}),stop);
  timer=setTimeout(sample,160).unref();
 }
 private async bindFront(s:Session,speech:NonNullable<Session['speech']>){
  const computer=s.computer!;
  const guard=()=>{
   this.check(s);
   if(s.speech!==speech||s.turn||s.interrupting)throw fail('assist_cancelled');
  };
  const next=await computer.followFront();
  guard();
  if(s.front&&next.identity!==s.front.identity){
   // No previous transcript, cached frame or provider conversation can
   // become the first context in another window.
   s.previous=undefined;
   s.media?.clearWindow();
   await this.remote(s,'changeVoiceWindow',{sequence:s.sequence});
   guard();
  }
  s.front=next;
  speech.bound=true;
  if(!speech.ended&&!computer.applicationOnly){
   if(s.video)this.video(s);
   computer.prefetch(s.localNavigation?undefined:png=>s.media?.stageScreen(png));
  }
 }
 private async audio(s:Session,packet:VoicePacket,tentative=false){
  const start=packet.action==='start'||packet.action==='transcribe';
  const hold=s.turn?.hold;
  if(tentative&&(!start||!s.computer||!hold||hold.started))throw fail('assist_invalid');
  if(start&&hold&&!tentative)throw fail('assist_stale');
  if(start&&s.followFront&&!tentative){
   const speech=s.speech;
   if(!speech?.binding)throw fail('assist_stale');
   await speech.binding;
   this.check(s);
   if(s.speech!==speech||!speech.bound||!s.computer?.ready)throw fail('assist_cancelled');
  }
  const send=async()=>{
   if(tentative&&hold)hold.started=true;
   const capture=s.stream;
   let encoded=packet;
   if('pcm' in packet||'audioBase64' in packet){
    const raw='pcm' in packet?packet.pcm:packet.audioBase64;
    if(raw.startsWith('rtc:'))throw fail('assist_invalid');
    if(s.media){
     const bytes=Buffer.from(raw,'base64');
     if(bytes.toString('base64')!==raw)throw fail('voice_audio_invalid');
     const ref=await s.media.send('audio',bytes);
     bytes.fill(0);
     this.check(s);
     if(s.stream!==capture)throw fail('assist_cancelled');
     if(ref)encoded='pcm' in packet?{...packet,pcm:ref}:{...packet,audioBase64:ref};
    }
   }
   const submit=(body:VoicePacket)=>this.remote(s,'voiceAudio',{packet:body,...(start&&s.computer?{sequence:s.sequence+1}:{}),
    ...(tentative?{tentative:true}:{})}).catch((error:unknown)=>{
     if(capture?.hold&&(packet.action==='finish'||packet.action==='transcribe')&&
        error instanceof Error&&error.message==='voice_no_speech')return {...ok,text:''};
     throw error;
    });
   let result=await submit(encoded);
   this.check(s);
   if(result.mediaMissing===true&&encoded!==packet&&s.media){
    if(s.stream!==capture)throw fail('assist_cancelled');
    s.media.stats.fallbacks++;
    result=await submit(packet);
    this.check(s);
   }
   return result;
  };
  // Only a final response from this audio stream can authorize a planner
  // request. The renderer never receives the single-use host receipt.
  const transcript=(result:{text?:string;controlId?:string;spellingPrior?:string},capture:NonNullable<Session['stream']>)=>{
   if(s.stream!==capture)throw fail('assist_cancelled');
   if(capture.hold){
    const turn=s.turn;
    if(!turn||turn.hold!==capture.hold)throw fail('assist_cancelled');
    if(packet.action==='transcribe'||packet.action==='finish'){
     // A failed, cancelled or superseded recording must never resume dispatch.
     if(typeof result.text!=='string')throw fail('assist_invalid');
     if(!result.text.trim()){
      if(result.controlId!==undefined)throw fail('assist_invalid');
      turn.hold=undefined;
      capture.hold.release();
      return {...ok,text:''};
     }
    }
   }
   const text=result.text;
   if(s.computer&&packet.action!=='audio'&&text?.trim()){
    if(!result.controlId||!id.safeParse(result.controlId).success)throw fail('assist_invalid');
    if(!capture.id||capture.sequence!==s.sequence+1)throw fail('assist_cancelled');
    s.instruction={question:text.trim(),controlId:result.controlId,clip:capture.id,sequence:capture.sequence,spellingPrior:result.spellingPrior};
   }
   if(s.followFront&&!capture.hold&&(packet.action==='finish'||packet.action==='transcribe')&&!text?.trim()&&
      capture.speech===s.speech)s.computer?.releaseFront();
   return {...ok,text};
  };
  const stream=s.stream;
  // Speech onsets arrive immediately. The audio queue may still be
  // opening or closing a previous clip. Only its owner can end the sink.
  const release=(owner:NonNullable<Session['stream']>)=>{
   if(s.stream!==owner)return;
   if(owner.speech===s.speech)s.video?.stop?.();
   s.stream=undefined;
  };
  if(!s.streaming&&(packet.action==='cancel'||packet.action==='transcribe')&&
   !s.segments.has(packet.id)&&s.segments.size>=voiceSegmentLimit)throw fail('voice_stream_closed');
  if(packet.action==='cancel'){
   if(!s.streaming)s.segments.add(packet.id);
   if(!s.speech||s.speech.ended||stream?.id===packet.id&&stream.speech===s.speech)s.computer?.discardWarm();
   if(s.instruction?.clip===packet.id){s.instruction=undefined;await send();}
   else if(stream?.id===packet.id){
    release(stream);
    await send();
   }
   return ok;
  }
  if(s.computer&&start&&!stream&&!tentative){
   if(s.turn)s.computer.interrupt();
   s.instruction=undefined;
  }
  if(packet.action==='transcribe'){
   if(s.streaming)throw fail('assist_invalid');
   if(s.stream)throw fail('voice_stream_busy');
   if(s.segments.has(packet.id))throw fail('assist_cancelled');
   s.segments.add(packet.id);
   const recording=s.stream={id:packet.id,next:0,pending:true,sequence:s.sequence+1,hold,speech:s.speech};
   try{
    const result=await send();
    return transcript(result,recording);
   }finally{if(s.stream===recording)s.stream=undefined;}
  }
  if(!s.streaming)throw fail('assist_invalid');
  if(packet.action==='start'){
   if(s.stream)throw fail('voice_stream_busy');
   const capture:NonNullable<Session['stream']>={next:0,pending:false,sequence:s.sequence+1,hold,speech:s.speech};
   s.stream=capture;
   try{
    const result=await send();
    if(!id.safeParse(result.id).success)throw fail('voice_stream_closed');
    capture.id=result.id;
    if(s.stream===capture&&s.speech===capture.speech){
     s.timing?.visionStart(result.visionStartMs);
     if(!hold)s.video?.opened?.();
    }
    return {...ok,id:capture.id};
   }catch(error){release(capture);throw error;}
  }
  if(!stream||stream.id!==packet.id||stream.pending||stream.next!==packet.sequence)throw fail('voice_stream_closed');
  stream.pending=true;
  try{
   const speech=stream.speech;
   if(packet.action==='audio'&&packet.quietTail&&s.computer&&speech&&s.speech===speech&&!speech.ended&&!speech.probing&&
      !s.turn&&!s.interrupting&&!stream.hold){
    // Recheck the cached frame while recognition is still running. A new
    // clip or pause cannot claim the pending refresh of a cancelled clip.
    speech.probing=true;
    s.timing?.hint();
    s.computer.prepareTurn(()=>this.current===s&&s.speech===speech&&s.stream===stream&&
     !this.expired(s)&&!s.turn&&!s.interrupting);
   }
   const result=await send();
   const reply=transcript(result,stream);
   if(packet.action==='audio'&&speech&&s.speech===speech&&!speech.ended&&!stream.hold&&typeof reply.text==='string')
    s.video?.partial?.(reply.text);
   stream.next++;
   return reply;
  }finally{
   stream.pending=false;
   if(packet.action==='finish')release(stream);
  }
 }
 private async visualStep(s:Session,payload:Record<string,unknown>,guard:()=>void){
  const png=payload.png;
  if(typeof png!=='string'||!png||png.startsWith('rtc:'))throw fail('assist_invalid');
  if(s.media){
   const bytes=Buffer.from(png,'base64');
   const ref=await s.media.screen(bytes).finally(()=>bytes.fill(0));
   guard();
   if(ref){
    const reply=await this.remote(s,'controlStep',{...payload,png:ref});
    if(reply.mediaMissing===undefined)return reply;
    if(!missingMedia.safeParse(reply).success)throw fail('assist_invalid');
    guard();
    s.media.stats.fallbacks++;
   }
  }
  return this.remote(s,'controlStep',payload);
 }
 private async draft(s:Session,sequence:number,question:string){
  if(s.interrupting||s.turn||sequence!==s.sequence+1)throw fail('assist_stale');
  const instruction=s.instruction;
  if(s.computer&&(instruction?.question!==question||instruction.sequence!==sequence))throw fail('assist_stale');
  s.instruction=undefined;
  s.sequence=sequence;
  const turn:Session['turn']={question};
  s.turn=turn;
  const guard=()=>{
   this.check(s);
   if(s.turn!==turn)throw fail('assist_cancelled');
  };
  const retireControl=()=>{
   s.turn=undefined;s.previous=undefined;s.failedControl=sequence;
  };
  const timing=s.timing?.turn(sequence,s.media);
  s.endTurn=timing?.finish;
  let navigating=false;
  if(s.followFront&&!s.computer?.ready){
   // A spoken correction cancels the previous action before it can take
   // over. It must stay in the same window as the interrupted command.
   const front=await s.computer!.followFront();
   guard();
   if(front.identity!==s.front?.identity)throw fail('assist_changed');
  }
  const result=s.computer?await s.computer.run({
   directEntry:s.followFront===true&&s.localNavigation===true,
   noWindow:s.followFront?async()=>{
    guard();
    await this.remote(s,'interrupt',{kind:'controlStep',sequence});
    guard();
   }:undefined,
   claimMessage:s.followFront?async()=>{
    guard();
    const result=await this.remote(s,'voiceMessage',{sequence,controlId:instruction!.controlId});
    guard();
    return result.message;
   }:undefined,
   claimConversation:s.followFront?async()=>{
    guard();
    const result=await this.remote(s,'voiceConversation',{sequence,controlId:instruction!.controlId});
    guard();
    return result.name;
   }:undefined,
   spellingPrior:instruction!.spellingPrior,
   claimSpelling:s.followFront?async()=>{
    guard();
    turn.localOnly=true;
    const result=await this.remote(s,'voiceSpelling',{sequence,controlId:instruction!.controlId});
    guard();
    return result.name;
   }:undefined,
   claimApplication:s.followFront?async clarify=>{
    guard();
    turn.localOnly=true;
    const result=await this.remote(s,clarify?'voiceApplicationHint':'voiceApplication',{sequence,controlId:instruction!.controlId});
    guard();
    return result.name;
   }:undefined,
   localNavigation:s.localNavigation,quickNavigation:s.quickNavigation,panelBounds:this.events?.panelBounds,
   onTakeover:()=>{
    if(this.current===s&&s.turn===turn)
     void this.remote(s,'interrupt',{kind:'controlStep',sequence}).catch(()=>{});
   },
   metric:(event,ms)=>{
    if(timing?.metric(event,ms)!=='accepted'||this.current!==s||s.turn!==turn||turn.hold)return;
    const progress=s.computer?.progress;
    if(!progress||progress.sequence!==sequence||progress.approval)return;
    // An ephemeral cue carries no control label and is never put in heartbeats.
    try{this.events?.notify(s.assistId,{sequence,step:progress.step,message:'',pulse:true});}
    catch{/* Losing the panel cannot change the outcome of a dispatched action. */}
   },
   notify:progress=>{if(this.current===s&&s.turn===turn&&!turn.hold)this.events?.notify(s.assistId,progress);},
   sequence,question:instruction!.question,controlId:instruction!.controlId,previous:s.previous,guard,
   revalidate:async()=>{await this.remote(s,'heartbeat');guard();},
   request:async(payload,signalLocal,claimImage)=>{
    guard();
    let reply,localFocus=false;
    if(s.localNavigation&&(payload.step===1||navigating)){
     const {png,...scene}=payload;
     const candidate=await this.remote(s,'controlStep',{...scene,navigationOnly:true});
     guard();
     // An explicit, unclaimed first-step response is the only case in which
     // a local probe can be followed by a model request.
     const frame=needsFrame.safeParse(candidate).data;
     if(frame){
      if(navigating||payload.step!==1||!claimImage)throw fail('assist_invalid');
      const image=await claimImage(frame.focus);
      guard();
      reply=await this.visualStep(s,{...payload,png:image},guard);
      if(frame.focus&&reply.controlError===undefined){
       const plan=controlPlan.parse(reply.plan);
       if(plan.action!=='answer'){
        if(plan.action!=='click'||!('ids' in frame.focus)||!frame.focus.ids.includes(plan.id))throw fail('assist_invalid');
        // The model can propose one confirmed click. The next step accepts
        // only its local effect receipt and grants no further interaction.
        navigating=true;
        signalLocal?.(true,true);
       }
      }
     }else{
      const local=navigationResult.safeParse(candidate).data;
      if(!local)throw fail('assist_invalid');
      if(local.plan.action==='click'||local.plan.action==='setText'||local.plan.action==='focus'){
       if(local.plan.action!=='click'&&(!local.finalAction||payload.step!==1))throw fail('assist_invalid');
       localFocus=local.plan.action==='focus';
       navigating=true;
       signalLocal?.(local.finalAction);
      }else if(local.plan.action!=='answer'||local.finalAction)throw fail('assist_invalid');
      reply=local;
     }
    }else reply=await this.visualStep(s,payload,guard);
    if(reply.mediaMissing!==undefined||reply.needsFrame!==undefined||reply.plan?.action==='focus'&&!localFocus)throw fail('assist_invalid');
    timing?.usage(reply.metrics);
    guard();
    if(reply.controlError!==undefined){
     if(reply.plan!==undefined||!['assist_control_protocol','assist_control_provider'].includes(reply.controlError))throw fail('assist_invalid');
     throw fail(reply.controlError);
    }
    return reply.plan;
   }
  }).catch((error:unknown)=>{
   timing?.finish(true,s.turn!==turn,error);
   guard();
   if(error instanceof Error&&['assist_control_protocol','assist_control_provider','assist_taken_over'].includes(error.message)){
    retireControl();
   }
   throw error;
  }):(await this.remote(s,'voiceDraft',{sequence,question,previous:s.previous})).answer;
  guard();
  if(result.partial){
   const {issue}=result.partial;
   timing?.finish(true,false,fail(issue==='capture'?'assist_capture':issue==='protocol'?'assist_control_protocol':'assist_control_provider'));
  }else timing?.finish();
  if(s.computer&&result.partial){
   retireControl();
   return {...ok,partial:result.partial};
  }
  const {suggestion,tradeoff,draft}=result;
  turn.answer={suggestion,tradeoff,draft};
  return {...ok,answer:{...turn.answer}};
 }
 private async interrupt(s:Session,sequence:number){
  // A cancellation may beat the draft IPC, or arrive while its answer is in transit.
  if(s.failedControl===sequence&&s.sequence===sequence&&!s.turn)return ok;
  if(s.interrupting||sequence!==(s.turn?s.sequence:s.sequence+1))throw fail('assist_stale');
  if(s.instruction?.sequence===sequence)s.instruction=undefined;
  s.video?.stop?.();s.speech=undefined;
  s.endTurn?.(true,true);s.computer?.interrupt();s.turn=undefined;s.sequence=sequence;s.interrupting=true;
  try{
   await this.remote(s,'interrupt',{kind:s.computer?'controlStep':'voiceDraft',sequence});
   this.check(s);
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
  if(input.action==='inspect')return this.inspect(target,input.control,input.windowId,input.followFront);
  if(input.action==='begin')return this.begin(target,input.stamp,input.control,input);
  const s=this.current;
  if(input.action==='cancelBegin'){
   if(this.candidate?.stamp===input.stamp&&same(this.candidate,target)){this.candidate.computer?.close();this.candidate=undefined;}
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
   case 'speechCancel':
    s.speech=undefined;
    s.video?.stop?.();
    if(s.followFront&&!s.turn)s.computer?.releaseFront();
    s.computer?.discardWarm();return ok;
   case 'speechStart':
   case 'speechEnd':
   case 'speechQuiet':
    if(!s.computer)throw fail('assist_invalid');
    if(input.action==='speechStart'){
     s.speech={ended:false};
     s.computer.clearGuide();
     s.timing?.start(s.media);
     if(s.followFront){
      s.video?.stop?.();
      if(!s.turn&&!s.interrupting){
       const binding=s.speech.binding=this.bindFront(s,s.speech);
       // Audio start awaits the same result. A cancelled onset may never
       // produce audio, so consume the rejection on that path as well.
       void binding.catch(()=>{});
      }
      return ok;
     }
     if(s.video)this.video(s);
     if(!s.turn&&!s.interrupting)s.computer.prefetch(s.localNavigation?undefined:png=>s.media?.stageScreen(png));
    }else if(input.action==='speechEnd'){
     s.video?.stop?.();
     s.timing?.end(input.quiet,input.kind);
     const speech=s.speech;
     if(speech&&!speech.ended){
      speech.ended=true;
      if((!s.followFront||speech.bound)&&!s.turn&&!s.interrupting)s.computer.prepareTurn(()=>this.current===s&&s.speech===speech&&
       !this.expired(s)&&!s.turn&&!s.interrupting,true);
     }
    }
    else if((!s.followFront||s.speech?.bound)&&!s.turn&&!s.interrupting)s.computer.prefetch(s.localNavigation?undefined:png=>s.media?.stageScreen(png),true);
    return ok;
   case 'heartbeat':
    s.beat=this.now()+3000;
    try{
     const {liveState}=await this.remote(s,'heartbeat');this.check(s);
     if(liveState==='fallback'&&s.video){s.video.stop?.();s.video=undefined;}
     return {...ok,...(s.followFront&&s.front&&s.computer?.ready?{windowLabel:s.front.label}:{}),
      ...(liveState?{liveState}:{}),...(s.computer?.progress?{progress:s.computer.progress}:{})};
    }
    catch(error){if(s===this.current)this.close();throw error;}
   case 'decide':
    if(!s.computer)throw fail('assist_invalid');
    s.computer.decide(input.sequence,input.approvalId,input.allow);
    return ok;
   case 'hold':
    if(!s.computer||!s.turn||s.sequence!==input.sequence||s.turn.hold||s.stream||s.interrupting)throw fail('assist_stale');
    s.turn.hold={release:s.computer.hold(input.sequence),started:false};
    return ok;
   case 'audio':return this.audio(s,input.packet,input.tentative);
   case 'draft':return this.draft(s,input.sequence,input.question);
   case 'interrupt':return this.interrupt(s,input.sequence);
   case 'accept':
    if(!s.turn?.answer||s.turn.hold||s.sequence!==input.sequence)throw fail('assist_stale');
    s.computer?.acceptGuide(input.sequence);
    s.previous=s.turn.localOnly||spokenMessage(s.turn.question)?undefined:{question:s.turn.question,...s.turn.answer};
    s.turn=undefined;
    return ok;
  }
 }
}
