import {voiceSegmentLimit,type VoicePacket} from '../protocol/assist-voice.js';
import {KTeamError} from '../errors.js';
import type {readIntegrations} from './integration-settings.js';
import {VoiceStream} from './voice-stream.js';
import {transcribeAudio} from './voice.js';

export function voiceRoute(voice:Awaited<ReturnType<typeof readIntegrations>>['voice']){
 const profile=voice.defaultProfileId?voice.profiles[voice.defaultProfileId]:voice;
 if(voice.asrEnabled&&profile?.model&&profile.baseUrl&&URL.canParse(profile.baseUrl)){
  const url=new URL(profile.baseUrl);
  const streaming=!!voice.defaultProfileId&&profile.provider==='volcengine'&&/^wss?:/.test(profile.baseUrl);
  const secure=streaming?'wss:':'https:',loopback=streaming?'ws:':'http:';
  if(!url.username&&!url.password&&(url.protocol===secure||
    url.protocol===loopback&&['127.0.0.1','[::1]','localhost'].includes(url.hostname)))return {asr:url.origin,streaming};
 }
 throw new KTeamError('voice_asr_unconfigured');
}

/** One private ASR channel per lease. Cancelling a draft never blocks new speech. */
export class AssistVoiceAudio{
 private stream?:VoiceStream;
 private current?:{id:string;controller:AbortController};
 private used=new Set<string>();
 get occupied(){return !!this.current||!!this.stream?.occupied;}
 constructor(private revision:string,streaming:boolean,private signal:AbortSignal){
  if(streaming)this.stream=new VoiceStream();
  signal.addEventListener('abort',()=>this.stream?.close(),{once:true});
 }
 async handle(packet:VoicePacket,prepareFinal=false){
  this.signal.throwIfAborted();
  if(this.stream){
   if(packet.action==='transcribe')throw new KTeamError('assist_invalid');
   if('pcm' in packet){
    const {quietTail,...audio}=packet;
    return this.stream.handle(audio,{quiet:prepareFinal&&quietTail===true});
   }
   return this.stream.handle(packet.action==='start'?{...packet,expectedRevision:this.revision}:packet,{prepareFinal});
  }
  if(packet.action!=='transcribe'&&packet.action!=='cancel')throw new KTeamError('assist_invalid');
  // A cancellation can arrive before its larger recording. Never dispatch the same clip twice.
  if(!this.used.has(packet.id)&&this.used.size>=voiceSegmentLimit)throw new KTeamError('voice_stream_closed',409);
  if(packet.action==='cancel'){
   this.used.add(packet.id);
   if(this.current?.id===packet.id){this.current.controller.abort();this.current=undefined;}
   return {ok:true};
  }
  if(this.used.has(packet.id))throw new KTeamError('voice_stream_closed',409);
  if(this.current)throw new KTeamError('voice_stream_busy',409);
  const bytes=Buffer.from(packet.audioBase64,'base64');
  if(bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WAVE')throw new KTeamError('voice_audio_invalid');
  this.used.add(packet.id);
  const clip=this.current={id:packet.id,controller:new AbortController()};
  try{
   const result=await transcribeAudio({audioBase64:packet.audioBase64,mimeType:'audio/wav',expectedRevision:this.revision},
    AbortSignal.any([this.signal,clip.controller.signal,AbortSignal.timeout(45000)]));
   clip.controller.signal.throwIfAborted();
   return result;
  }catch(error){
   if(clip.controller.signal.aborted||this.signal.aborted)throw new KTeamError('assist_cancelled',409);
   throw error;
  }finally{if(this.current===clip)this.current=undefined;}
 }
}
