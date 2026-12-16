import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {KTeamError} from '../src/errors.js';
import {assistLiveConfigReasons,type AssistLiveReason,type AssistText,type AssistView} from '../src/protocol/screen-assist.js';
import {createAssistCapture,getAssistAnchor,getAssistText,redactAssistFrame,type AssistFrame} from './assist-capture.js';

const id=z.string().min(1).max(256);
const configReasons=z.array(z.enum(assistLiveConfigReasons)).max(assistLiveConfigReasons.length);
const target={roomId:id,botId:id},ref={assistId:z.string().uuid()},active={...ref,expectedRevision:z.number().int().positive()};
const unit=z.number().min(0).max(1),box=z.strictObject({x:unit,y:unit,w:unit,h:unit});
const request=z.discriminatedUnion('action',[
 z.strictObject({action:z.literal('list'),...target}),
 z.strictObject({action:z.literal('start'),...target,windowId:id}),
 z.strictObject({action:z.literal('cancelStart'),windowId:id}),
 z.strictObject({action:z.enum(['heartbeat','stop']),...ref}),
 z.strictObject({action:z.enum(['extend','ocr','liveFrame']),...active}),
 z.strictObject({action:z.literal('mask'),...active,crop:box.optional(),masks:z.array(box).max(32)}),
 z.strictObject({action:z.literal('transcribe'),...active,confirmed:z.literal(true),audioBase64:z.string().max(1280060),expectedIntegrationRevision:id}),
 z.strictObject({action:z.literal('liveStart'),...active,confirmed:z.literal(true)}),
 z.strictObject({action:z.literal('liveAsk'),...active,audioBase64:z.string().max(213396)}),
 z.strictObject({action:z.literal('interrupt'),...active}),
 z.strictObject({action:z.literal('followup'),...active,confirmed:z.literal(true),question:z.string().trim().min(1).max(2000),
  previous:z.strictObject({suggestion:z.string().max(2400),tradeoff:z.string().max(2400),draft:z.string().max(2400)})}),
 z.strictObject({action:z.literal('ask'),...active,confirmed:z.literal(true),question:z.string().trim().min(1).max(2000),context:z.string().max(4000).optional()})
]);
type Input=z.infer<typeof request>;
type Question=Extract<Input,{action:'ask'|'followup'|'liveAsk'}>;
type LiveText=AssistText&{question:string};
type Turn={revision:number;kind:'ask'|'followup'|'live';sequence?:number;prior?:LiveText;controller:AbortController};
type Reader=Pick<ReturnType<typeof createAssistCapture>,'list'|'check'|'stable'|'capture'|'close'>;
type Candidate={roomId:string;botId:string;stamp:string;expires:number;windows:Set<string>;live:boolean;liveReasons?:AssistLiveReason[]};
type Session={controller:AbortController;windowId:string;assistId:string;key:string;revision:number;sequence:number;sent:boolean;busy:boolean;live:boolean;
 turn?:Turn;previous?:LiveText;
 liveAvailable:boolean;liveReasons?:AssistLiveReason[];stable:boolean;lastFrame:number;frame?:AssistFrame;ocr?:string;expires:number;idle:number;hard:number;beat:number};
const fail=(code:string)=>new KTeamError(code,409);
const route='/v1/screen-assist';
const screenError=(error:unknown)=>{
 if(error instanceof KTeamError)return error;
 const message=error instanceof Error?error.message:'';
 return fail(/^assist_[a-z_]+$/.test(message)?message:'assist_capture');
};

/** No renderer-supplied pixels, process identifiers, raw driver calls or file paths. */
export class ScreenAssist{
 private picker?:Candidate;
 private capture?:Reader;
 private current?:Session;
 private opening?:string;
 private timer?:NodeJS.Timeout;
 private deadline?:NodeJS.Timeout;
 private serial=0;
 constructor(private call:(route:string,input:unknown)=>Promise<any>,
  private create:()=>Reader=createAssistCapture,private now=()=>performance.now(),private ocr=getAssistText,private locate=getAssistAnchor){}
 get occupied(){return !!this.current||!!this.opening;}
 private clearFrame(s:Session){s.frame?.png.fill(0);s.frame=undefined;s.ocr=undefined;}
 private singleTurn(s:Session){
  s.liveAvailable=false;
  if(!s.liveReasons?.includes('frame_edited'))s.liveReasons=[...(s.liveReasons??[]),'frame_edited'];
 }
 private invalidate(){
  this.serial++;
  clearTimeout(this.deadline);
  clearInterval(this.timer);
  const s=this.current;
  this.current=undefined;this.opening=undefined;this.picker=undefined;
  this.capture?.close();this.capture=undefined;
  if(s){s.controller.abort();s.turn?.controller.abort();s.turn=undefined;s.previous=undefined;this.clearFrame(s);}
  return s;
 }
 private remote(s:Session,action:string,payload:Record<string,unknown>={}){
  return this.call(route,{...payload,action,assistId:s.assistId,key:s.key});
 }
 async stop(){
  const prior=this.invalidate();
  if(prior)await this.remote(prior,'stop');
  return {ok:true as const};
 }
 close(){void this.stop().catch(()=>{});}
 private valid(s:Session){
  if(this.current!==s)throw fail('assist_cancelled');
  if(this.now()>=Math.min(s.hard,s.idle,s.beat)){this.close();throw fail('assist_expired');}
  if(this.now()>=s.expires)this.clearFrame(s);
 }
 private view(s:Session,preview=false):AssistView{
  this.valid(s);
  const epoch=(time:number)=>Date.now()+Math.floor(time-this.now());
  return {ok:true,assistId:s.assistId,revision:s.revision,liveAvailable:s.liveAvailable&&!s.sent&&(s.live||!!s.frame),liveReasons:s.liveReasons,
   idleUntil:epoch(s.idle),hardUntil:epoch(s.hard),...(preview&&s.frame?{
    preview:{png:s.frame.png.toString('base64'),width:s.frame.width,height:s.frame.height,expiresAt:epoch(s.expires)}
   }:{})};
 }
 private async list(input:Extract<Input,{action:'list'}>):Promise<AssistView>{
  if(this.current||this.opening)throw fail('assist_busy');
  this.invalidate();
  const {roomId,botId}=input,serial=this.serial;
  const capture=this.capture=this.create();
  try{
   const info=await this.call(route,{action:'inspect',roomId,botId});
   if(serial!==this.serial)throw fail('assist_cancelled');
   const rows=await capture.list();
   if(serial!==this.serial)throw fail('assist_cancelled');
   // Older hosts return only live. Missing reasons never grant continuous access.
   const liveReasons=configReasons.safeParse(info.liveReasons).data;
   this.picker={roomId,botId,stamp:info.stamp,expires:this.now()+60000,windows:new Set(rows.map(r=>r.id)),
    live:info.live===true&&(info.liveReasons===undefined||liveReasons?.length===0),liveReasons};
   this.deadline=setTimeout(()=>{if(serial===this.serial)this.close();},60000).unref();
   return {ok:true,windows:rows.map(r=>({id:r.id,label:r.app+' · '+r.ordinal})),provider:info.provider,model:info.model,
    local:info.local,notes:info.notes,vision:info.vision,liveReasons,canWrite:false,writeReason:info.writeReason};
  }catch(error){if(serial===this.serial)this.invalidate();throw error;}
 }
 private async start({roomId,botId,windowId}:Extract<Input,{action:'start'}>){
  const {capture,picker,serial}=this;
  if(this.current||this.opening)throw fail('assist_busy');
  if(!capture||!picker||picker.roomId!==roomId||picker.botId!==botId||this.now()>=picker.expires||!picker.windows.has(windowId))throw fail('assist_expired');
  this.opening=windowId;
  let frame:AssistFrame|undefined;
  try{
   await this.call(route,{action:'checkTarget',roomId,botId,stamp:picker.stamp});
   if(serial!==this.serial)throw fail('assist_cancelled');
   const stable=picker.live&&await capture.stable(windowId);
   if(serial!==this.serial)throw fail('assist_cancelled');
   const sampled=this.now();
   frame=await capture.capture(windowId);
   if(serial!==this.serial||this.now()>=sampled+30000)throw fail('assist_cancelled');
   const now=this.now();
   const s:Session={controller:new AbortController(),windowId,assistId:randomUUID(),key:randomUUID(),revision:1,sequence:0,busy:false,live:false,stable,
    liveAvailable:stable&&picker.live,liveReasons:picker.live&&!stable?['document_unverified']:picker.liveReasons,
    lastFrame:sampled,frame,sent:false,expires:sampled+30000,idle:now+60000,hard:now+600000,beat:now+3000};
   await this.remote(s,'begin',{roomId,botId,stamp:picker.stamp,continuous:s.liveAvailable});
   if(serial!==this.serial||this.now()>=s.expires){
    await this.remote(s,'stop').catch(()=>{});throw fail('assist_cancelled');
   }
   clearTimeout(this.deadline);
   this.opening=undefined;this.picker=undefined;
   this.current=s;
   s.beat=this.now()+3000;
   if(!stable){capture.close();this.capture=undefined;}
   this.timer=setInterval(()=>{try{this.valid(s);}catch{/* Expiry has already revoked the session. */}},200).unref();
   return this.view(s,true);
  }catch(error){
   frame?.png.fill(0);
   if(serial===this.serial)this.opening=undefined;
   throw error;
  }
 }
 private async guard(s:Session){
  this.valid(s);
  if(s.stable&&!await this.capture?.check(s.windowId)){
   if(this.current===s)this.close();
   throw fail('assist_changed');
  }
  this.valid(s);
 }
 private async interrupt(s:Session,expectedRevision:number){
  const turn=s.turn;
  if(!turn||turn.revision!==expectedRevision)throw fail('assist_stale');
  // Also catch a result on its way back to the renderer. Never invalidate
  // another operation that has already replaced this turn.
  s.turn=undefined;s.busy=true;
  turn.controller.abort();
  s.previous=turn.prior;
  try{
   if(turn.sequence)await this.remote(s,'interrupt',{kind:turn.kind,sequence:turn.sequence});
   this.valid(s);
   s.revision++;s.idle=this.now()+60000;
   return {...this.view(s),imageSubmitted:s.sent};
  }catch(error){
   if(this.current===s)this.close();
   throw error;
  }finally{s.busy=false;}
 }
 private async ask(s:Session,input:Question):Promise<AssistView>{
  const live=input.action==='liveAsk',follow=input.action==='followup';
  if(s.live!==live||s.sent!==follow)throw fail(s.sent?'assist_sent':'assist_stale');
  const turn:Turn={revision:s.revision,kind:live?'live':follow?'followup':'ask',prior:s.previous,controller:new AbortController()};
  s.turn=turn;s.busy=true;
  const valid=()=>{
   this.valid(s);
   if(s.turn!==turn)throw fail('assist_cancelled');
  };
  try{
   await this.guard(s);
   valid();
   const frame=follow?undefined:s.frame;
   if(!follow&&!frame)throw fail('assist_stale');
   const evidence=frame?(s.ocr?{ocr:s.ocr}:{png:frame.png.toString('base64')}):{};
   const payload=input.action==='liveAsk'?{audioBase64:input.audioBase64,previous:s.previous}:
    input.action==='followup'?{question:input.question,previous:input.previous,confirmed:true}:
    {question:input.question,context:input.context,confirmed:true};
   if(!live){s.sent=true;s.idle=this.now()+60000;}
   turn.sequence=++s.sequence;
   const reply=await this.remote(s,turn.kind,{...evidence,...payload,sequence:turn.sequence});
   valid();await this.guard(s);valid();
   const {anchor,suggestion,tradeoff,draft}=reply.answer;
   const box=anchor&&frame&&s.frame===frame&&!s.ocr
    ?await this.locate(frame,anchor,turn.controller.signal).catch(()=>undefined):undefined;
   valid();
   if(live&&reply.transcript)s.previous={question:reply.transcript,suggestion,tradeoff,draft};
   s.revision++;
   const answer={suggestion,tradeoff,draft,...(box&&s.frame===frame?{box}:{})};
   return {...this.view(s),answer,transcript:reply.transcript};
  }catch(error){
   valid();
   if(!live&&turn.sequence&&error instanceof KTeamError&&(error.code==='assist_timeout'||error.code==='assist_model')){
    s.revision++;
    return {...this.view(s),turnError:error.code};
   }
   throw error;
  }finally{if(s.turn===turn)s.busy=false;}
 }
 async invoke(raw:unknown):Promise<AssistView>{
  try{
   const parsed=request.safeParse(raw);
   if(!parsed.success)throw fail('assist_invalid');
   const input=parsed.data;
   if(input.action==='list')return await this.list(input);
   if(input.action==='start')return await this.start(input);
   if(input.action==='cancelStart'){
    if(this.opening===input.windowId||this.current?.windowId===input.windowId)return await this.stop();
    return {ok:true};
   }
   const s=this.current;
   if(input.action==='stop')return s?.assistId===input.assistId?await this.stop():{ok:true};
   if(!s||s.assistId!==input.assistId)throw fail('assist_expired');
   this.valid(s);
   if(input.action==='heartbeat'){
    s.beat=this.now()+3000;
    try{await Promise.all([this.remote(s,'heartbeat'),this.guard(s)]);}
    catch(error){if(s===this.current)this.close();throw error;}
    return this.view(s);
   }
   if(input.action==='interrupt')return await this.interrupt(s,input.expectedRevision);
   if(!('expectedRevision' in input)||s.revision!==input.expectedRevision)throw fail('assist_stale');
   if(input.action==='extend'){
    await this.remote(s,'extend');
    this.valid(s);s.idle=this.now()+60000;return this.view(s);
   }
   if(s.busy)throw fail('assist_busy');
   if(input.action==='ask'||input.action==='liveAsk'||input.action==='followup')return await this.ask(s,input);
   if(s.sent)throw fail('assist_sent');
   s.turn=undefined;
   s.busy=true;
   try{
    await this.guard(s);
    if(input.action==='liveStart'){
     if(!s.liveAvailable||s.live||!s.frame)throw fail('assist_stale');
     await this.remote(s,'liveStart',{confirmed:true});
     this.valid(s);s.live=true;s.idle=this.now()+60000;s.revision++;
     return this.view(s);
    }
    if(input.action==='liveFrame'){
     if(!s.live||!this.capture)throw fail('assist_invalid');
     if(this.now()-s.lastFrame<1000)return this.view(s);
     s.lastFrame=this.now();
     const frame=await this.capture.capture(s.windowId).catch(error=>{if(s===this.current)this.close();throw error;});
     try{await this.guard(s);}catch(error){frame.png.fill(0);throw error;}
     if(frame.png.equals(s.frame?.png??Buffer.alloc(0))){frame.png.fill(0);return this.view(s);}
     this.clearFrame(s);s.frame=frame;s.expires=s.lastFrame+30000;s.revision++;
     return this.view(s,true);
    }
    if(!s.frame||s.live)throw fail('assist_stale');
    const frame=s.frame;
    if(input.action==='mask'||input.action==='ocr'){
     const result=input.action==='mask'?await redactAssistFrame(frame,input):await this.ocr(frame,s.controller.signal);
     this.valid(s);
     if(!s.frame)throw fail('assist_stale');
     try{
      await this.remote(s,'extend');this.valid(s);
      if(!s.frame)throw fail('assist_stale');
     }catch(error){if(typeof result!=='string')result.png.fill(0);throw error;}
     if(typeof result==='string')s.ocr=result.slice(0,16000);
     else {this.clearFrame(s);s.frame=result;}
     this.singleTurn(s);
     s.idle=this.now()+60000;s.revision++;
     return {...this.view(s,true),ocr:s.ocr};
    }
    if(input.action==='transcribe'){
     this.singleTurn(s);
     const {transcript}=await this.remote(s,'transcribe',{audioBase64:input.audioBase64,confirmed:true,
      revision:input.expectedIntegrationRevision,sequence:++s.sequence});
     this.valid(s);s.idle=this.now()+60000;s.revision++;
     return {...this.view(s),transcript};
    }
    throw fail('assist_invalid');
   }finally{s.busy=false;}
  }catch(error){throw screenError(error);}
 }
}
