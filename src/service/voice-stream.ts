import {randomUUID} from 'node:crypto';
import {fields,KTeamError,record} from '../errors.js';
import {readIntegrations,integrationRevision} from './integration-settings.js';
import {dangerousVoiceControl} from '../protocol/voice-control.js';
import {volcHeaders} from './voice.js';
import {openVolcengine} from './voice-volcengine.js';

type Socket=ReturnType<typeof openVolcengine>;
type Tail={audio:Buffer[];preview?:{command:string;object:string};silence:number;sealed?:number;open:()=>Socket};
type Capture={id:string;revision:string;next:number;bytes:number;socket:Socket;tail?:Tail};
function release(capture:Capture){
 const tail=capture.tail;
 capture.tail=undefined;
 if(tail)for(const bytes of tail.audio)bytes.fill(0);
}

// The hint is not a transcript or an endpoint. Count only consecutive
// quiet 20 ms PCM frames in the authenticated stream, even across packets.
function quietBytes(bytes:Buffer,prior:number){
 if(bytes.length%640)return 0;
 let count=prior;
 for(let i=0;i<bytes.length;i+=640){
  let energy=0;
  for(let j=i;j<i+640;j+=2)energy+=bytes.readInt16LE(j)**2;
  count=energy<=320*240**2?count+640:0;
 }
 return count;
}

// A partial can flag a truncated final, never supply the target. Only
// simple, affirmative navigation in a control session is eligible.
function navigation(text:string){
 if(text.length>72||dangerousVoiceControl.test(text)||/别|不|取消|然后|接着|或者|填写|输入|说|吗|么|呢/u.test(text))return;
 const line=text.normalize('NFKC').replace(/\s+/gu,'').replace(/[。.!]$/u,'');
 const match=/^((?:请|麻烦)?你?(?:帮我)?先?(?:展开|显示|隐藏|切换到|切换至|选择|点击|点按|单击))([\p{L}\p{N}]{0,24})$/u.exec(line);
 if(match)return {command:match[1]!,object:match[2]!};
}

function write(capture:Capture,pcm:Buffer,final:boolean,quiet:boolean){
 const tail=capture.tail;
 if(!tail)return capture.socket.write(pcm,final);
 // Finish collecting the bounded, in-memory control clip after a socket
 // reset. A cancelled clip never reaches the one-shot recognition below.
 if(capture.socket.disconnected&&capture.bytes<=8*32000){
  tail.audio.push(pcm);
  return '';
 }
 const last=tail.silence;
 tail.silence=quietBytes(pcm,last);
 if(tail.sealed!==undefined){
  const partial=capture.socket.partial;
  if(quiet&&tail.silence===last+pcm.length){
   // Allow the full 1300 ms pause plus packet slack. A stuck hint must
   // neither retain an unbounded clip nor trigger another recognition.
   if(capture.bytes-tail.sealed>2*32000)throw new KTeamError('voice_audio_invalid');
   tail.audio.push(pcm);
   return partial;
  }
  // Speech resumed. Replace the provisional recognition with the complete
  // longer utterance, once, on the same pinned provider. No model request,
  // control receipt, or user action was issued for the shorter clip.
  capture.socket.close();
  capture.socket=tail.open();
  for(const bytes of tail.audio)capture.socket.write(bytes,false);
  release(capture);
 }else if(capture.bytes<=8*32000){
  tail.audio.push(pcm);
  if(!final&&quiet&&tail.silence>=5*640&&capture.bytes-tail.silence>=10*640){
   tail.sealed=capture.bytes;
   return capture.socket.write(pcm,true);
  }
 }else release(capture);
 return capture.socket.write(pcm,final);
}
export class VoiceStream {
 private active?:Capture;
 get occupied(){return !!this.active;}
 private timeout?:NodeJS.Timeout;
 private stopped=false;
 private end(capture?:Capture){
  if(!capture||capture!==this.active)return;
  clearTimeout(this.timeout);
  this.active=undefined;
  release(capture);
  capture.socket.close();
 }
 close(){this.stopped=true;this.end(this.active);}
 private resetTimeout(capture:Capture,ms=10000){
  clearTimeout(this.timeout);
  this.timeout=setTimeout(()=>this.end(capture),ms);
 }
 private async recognizeAgain(capture:Capture,tail:Tail){
  // Charge the same utterance at most one extra recognition. Consume its
  // audio before awaiting a result; never replay a control or a model call.
  const revision=await integrationRevision();
  if(this.active!==capture||capture.tail!==tail)throw new KTeamError('voice_stream_closed',409);
  if(revision!==capture.revision)throw new KTeamError('integration_changed',409);
  const clip=Buffer.concat(tail.audio);
  release(capture);
  try{
   capture.socket=tail.open();
   for(let i=0;i<clip.length;i+=6400)capture.socket.write(clip.subarray(i,i+6400),i+6400>=clip.length);
  }finally{clip.fill(0);}
  const result=await capture.socket.result;
  if(capture.revision!==await integrationRevision())throw new KTeamError('integration_changed',409);
  if(this.active!==capture)throw new KTeamError('voice_stream_closed',409);
  return result;
 }
 async handle(value:unknown,{prepareFinal=false,quiet=false}:{prepareFinal?:boolean;quiet?:boolean}={}){
  const v=record(value);
  if(v.action==='start'){
   fields(v,['action','expectedRevision']);
   const revision=await integrationRevision();
   if(v.expectedRevision!==revision)throw new KTeamError('integration_changed',409);
   const {voice}=await readIntegrations('voice');
   const profile=voice.profiles[voice.defaultProfileId];
   if(!voice.asrEnabled||profile?.provider!=='volcengine'||!/^wss?:/.test(profile.baseUrl))throw new KTeamError('voice_asr_unconfigured');
   if(revision!==await integrationRevision())throw new KTeamError('integration_changed',409);
   if(this.stopped||this.active)throw new KTeamError('voice_stream_busy',409);
   const id=randomUUID();
   const open=()=>openVolcengine(profile,volcHeaders(profile));
   this.active={id,revision,next:0,bytes:0,socket:open(),tail:prepareFinal?{audio:[],silence:0,open}:undefined};
   this.resetTimeout(this.active);
   return {ok:true,id};
  }
  const capture=this.active;
  if(v.action==='cancel'){
   fields(v,['action','id']);
   if(capture&&capture.id===v.id)this.end(capture);
   return {ok:true};
  }
  fields(v,['action','id','sequence','pcm']);
  if(!capture||v.id!==capture.id)throw new KTeamError('voice_stream_closed',409);
  const final=v.action==='finish';
  if(!final&&v.action!=='audio')throw new KTeamError('voice_audio_invalid');
  if(capture.revision!==await integrationRevision()){
   this.end(capture);throw new KTeamError('integration_changed',409);
  }
  if(this.active!==capture||capture.next!==v.sequence||capture.next<0)throw new KTeamError('voice_stream_closed',409);
  try{
   if(typeof v.pcm!=='string'||v.pcm.length>9000)throw new KTeamError('voice_audio_invalid');
   const pcm=Buffer.from(v.pcm,'base64');
   if(!pcm.length||pcm.length%2||pcm.length>6400||!final&&pcm.length<640||pcm.toString('base64')!==v.pcm||
      (capture.bytes+=pcm.length)>16000*2*60)throw new KTeamError('voice_audio_invalid');
   capture.next=final?-1:capture.next+1;
   this.resetTimeout(capture,final?15000:10000);
   let text:string;
   try{text=write(capture,pcm,final,quiet);}
   finally{if(capture.tail?.audio.at(-1)!==pcm)pcm.fill(0);}
   const tail=capture.tail;
   if(!final){
    if(tail&&text){
     const hint=navigation(text);
     if(hint?.object)tail.preview=hint;
     else if(!hint||hint.command!==tail.preview?.command)tail.preview=undefined;
    }
    return {ok:true,text};
   }
   try{
    const originalSocket=capture.socket;
    let result:string;
    try{result=await originalSocket.result;}
    catch(error){
     if(!tail||this.active!==capture||capture.bytes>8*32000)throw error;
     if(originalSocket.disconnected)return {ok:true,text:await this.recognizeAgain(capture,tail)};
     if(!(error instanceof KTeamError)||error.code!=='voice_no_speech'||!originalSocket.blankPreview)throw error;
     result='';
    }
    if(this.active!==capture)throw new KTeamError('voice_stream_closed',409);
    const blank=originalSocket.blankPreview;
    if(tail&&blank&&capture.bytes<=8*32000&&!dangerousVoiceControl.test(blank)&&
       (blank.match(/[\p{L}\p{N}]/gu)?.length??0)>=4){
     const second=await this.recognizeAgain(capture,tail);
     // Even punctuation must match. Never substitute the withdrawn text.
     if(second!==blank)throw new KTeamError('voice_no_speech',502);
     return {ok:true,text:second};
    }
    if(!result)throw new KTeamError('voice_no_speech',502);
    const preview=tail?.preview;
    const original=preview&&navigation(result);
    if(tail&&preview&&original&&!original.object&&original.command===preview.command){
     const second=await this.recognizeAgain(capture,tail);
     const verified=navigation(second);
     // A conflicting target remains unresolved. Only the full final
     // transcript ever reaches the planner, with its original punctuation.
     if(verified?.object&&verified.command===original.command&&
        verified.object.toLowerCase().startsWith(preview.object.toLowerCase()))result=second;
    }
    if(this.active!==capture)throw new KTeamError('voice_stream_closed',409);
    return {ok:true,text:result};
   }finally{this.end(capture);}
  }catch(error){this.end(capture);throw error;}
 }
}
