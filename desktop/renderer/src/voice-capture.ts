import {openVoiceMicrophone} from './voice-microphone';
import {api} from './api';
import {encodeMonoWav} from './voice-audio';

export function base64(bytes:Uint8Array){
 let result='';
 for(let i=0;i<bytes.length;i+=8192)result+=String.fromCharCode(...bytes.subarray(i,i+8192));
 return btoa(result);
}

export async function microphone(signal:AbortSignal,receive:(pcm:Int16Array)=>void,onFailure:()=>void,mode:'conversation'|'control'='conversation',hearComputer?:boolean){
 const reserve=window.kteam&&Object.hasOwn(window.kteam,'mainMicrophone')?window.kteam.mainMicrophone:undefined;
 if(!reserve)return capture(signal,receive,onFailure,mode,hearComputer);
 const token=await reserve();
 if(!token)throw Error('voice_panel_busy');
 const release=()=>{void reserve(token).catch(()=>{});};
 try{
  signal.throwIfAborted();
  await capture(signal,receive,onFailure,mode,hearComputer);
  if(signal.aborted)release();
  else signal.addEventListener('abort',release,{once:true});
 }catch(error){release();throw error;}
}

async function capture(signal:AbortSignal,receive:(pcm:Int16Array)=>void,onFailure:()=>void,mode:'conversation'|'control',hearComputer?:boolean){
 const {audio,track,release:stopTracks,prepare}=await openVoiceMicrophone(navigator.mediaDevices,signal,mode,hearComputer);
 let context:AudioContext|undefined,node:AudioWorkletNode|undefined,closed=false;
 const release=()=>{
  if(closed)return;
  closed=true;
  signal.removeEventListener('abort',release);
  track.onended=null;
  if(node){node.onprocessorerror=null;node.port.onmessage=null;node.disconnect();node.port.close();}
  stopTracks();
  void context?.close().catch(()=>{});
 };
 const failed=()=>{if(!closed){release();onFailure();}};
 const check=()=>{
  signal.throwIfAborted();
  if(closed||track.readyState!=='live')throw Error('voice_recorder_unavailable');
 };
 try{
  check();
  signal.addEventListener('abort',release,{once:true});
  track.onended=failed;
  context=new AudioContext({sampleRate:16000});
  await context.audioWorklet.addModule(new URL('./voice-pcm.js',document.baseURI).href);
  check();
  node=new AudioWorkletNode(context,'voice-pcm',{channelCount:1,channelCountMode:'explicit'});
  node.port.onmessage=e=>{
   if(closed||signal.aborted)return;
   prepare?.(e.data);
   receive(e.data);
  };
  node.onprocessorerror=failed;
  context.createMediaStreamSource(audio).connect(node).connect(context.destination);
  await context.resume();
  check();
 }catch(e){release();throw e;}
}

export function utterance(config:any,partial:(text:string)=>void,fail:(e:unknown)=>void){
 const voice=config.settings.voice,profile=voice.profiles[voice.defaultProfileId];
 const live=profile?.provider==='volcengine'&&/^wss?:/.test(profile.baseUrl);
 const frames:Int16Array[]=[];
 let pending=Promise.resolve(),sequence=0,id='',closed=false,latest='',count=0;
 let cancellation:Promise<boolean>|undefined;
 const cancel=()=>{
  closed=true;
  for(const frame of frames)frame.fill(0);
  frames.length=0;
  if(id&&!cancellation)cancellation=api.voiceStream({action:'cancel',id}).then(()=>true,()=>false);
 };
 const send=(final:boolean)=>{
  const samples=new Int16Array(frames.length*320);
  frames.forEach((frame,i)=>samples.set(frame,i*320));
  const pcm=base64(new Uint8Array(samples.buffer));
  frames.length=0;
  pending=pending.then(async()=>{
   if(closed)return;
   if(!id){
    id=(await api.voiceStream({action:'start',expectedRevision:config.revision})).id;
    if(closed){cancel();return;}
   }
   const {text}=await api.voiceStream({action:final?'finish':'audio',id,sequence:sequence++,pcm});
   if(!closed&&text&&text!==latest){latest=text;if(!final)partial(text);}
  }).catch(e=>{if(!closed){cancel();fail(e);}});
 };
 return {live,cancel,async drained(){await pending;return cancellation??true;},
  feed(frame:Int16Array){
   if(closed||count>=3000)return;
   if(live&&frames.length===5)send(false);
   frames.push(frame);count++;
  },
  async finish(){
   if(!count)throw Error('voice_no_speech');
   if(live){
    send(true);await pending;
    if(closed||!latest)throw Error('voice_no_speech');
    return latest;
   }
   const samples=new Float32Array(count*320);
   frames.forEach((frame,i)=>{for(let j=0;j<frame.length;j++)samples[i*320+j]=frame[j]!/32768;});
   const result=await api.transcribeAudio({mimeType:'audio/wav',audioBase64:base64(new Uint8Array(encodeMonoWav(samples))),expectedRevision:config.revision});
   return result.text as string;
  }
 };
}
