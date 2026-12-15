import {useEffect,useRef,useState} from 'react';
import {Mic,Square,X} from 'lucide-react';
import {api} from './api';
import type {AssistView} from '../../../src/protocol/screen-assist';
import {microphone,base64} from './voice-capture';
import {encodeMonoWav} from './voice-audio';

type Destination={revision:string;host:string;model:string};
type Stage='idle'|'opening'|'recording'|'review'|'uploading';

export function voiceDestination(config:Awaited<ReturnType<typeof api.integrationSettings>>):Destination|undefined{
 const voice=config?.settings?.voice,profile=voice?.defaultProfileId?voice.profiles?.[voice.defaultProfileId]:voice;
 if(!voice?.asrEnabled||!config.revision||!profile?.baseUrl||!profile.model)return;
 try{
  const {protocol,host}=new URL(profile.baseUrl);
  if(host&&['https:','http:','wss:','ws:'].includes(protocol))return {revision:config.revision,host,model:profile.model};
 }catch{return;}
}

// A recording is always local until the user confirms this exact segment.
export class VoiceSegment{
 private frames:Int16Array[]=[];
 private length=0;
 private discarded=false;
 feed(frame:Int16Array){
  if(this.discarded)return;
  const samples=frame.subarray(0,Math.min(frame.length,480000-this.length));
  this.frames.push(samples);
  this.length+=samples.length;
  return this.length===480000;
 }
 get duration(){return this.length/16000;}
 clear(){
  this.discarded=true;
  for(const frame of this.frames)frame.fill(0);
  this.length=0;this.frames=[];
 }
 consume(){
  if(!this.length||this.discarded)throw Error('voice_no_speech');
  const floats=new Float32Array(this.length);
  let offset=0;
  for(const frame of this.frames)for(const point of frame)floats[offset++]=point/32768;
  this.clear();
  const bytes=new Uint8Array(encodeMonoWav(floats));
  floats.fill(0);
  try{return base64(bytes);}finally{bytes.fill(0);}
 }
}

type Recording={controller:AbortController;audio:VoiceSegment;at:number;to:Destination};
type Props={assistId:string;revision:number;disabled:boolean;onTranscribed:(response:AssistView)=>void;busy:(enabled:boolean)=>void};
export function AssistVoice({assistId,revision,onTranscribed,busy,disabled}:Props){
 const [to,setTo]=useState<Destination>();
 const [stage,setStage]=useState<Stage>('idle');
 const [error,setError]=useState('');
 const current=useRef<Recording|undefined>(undefined);
 const timer=useRef<ReturnType<typeof setTimeout>>(undefined);
 const press=useRef(0);
 const skipClick=useRef(false),reviewPressed=useRef(false);
 function discard(){
  clearTimeout(timer.current);
  reviewPressed.current=false;
  const segment=current.current;
  current.current=undefined;
  segment?.controller.abort();
  segment?.audio.clear();
 }
 function reset(message=''){
  discard();busy(false);setStage('idle');setError(message);
 }
 useEffect(()=>{
  let active=true;
  void api.integrationSettings().then(config=>{if(active)setTo(voiceDestination(config));}).catch(()=>{});
  const stop=()=>{if(current.current)reset();};
  window.addEventListener('pagehide',stop);
  return ()=>{active=false;discard();window.removeEventListener('pagehide',stop);};
 },[]);
 useEffect(()=>{if(disabled&&current.current)reset();},[disabled]);
 function finish(){
  const segment=current.current;
  if(!segment||segment.controller.signal.aborted)return;
  segment.controller.abort();
  clearTimeout(timer.current);
  if(!segment.audio.duration){reset('没听到声音，请再试一次。');return;}
  segment.at=performance.now();
  timer.current=setTimeout(()=>reset('录音已过期，请重新录制。'),30000);
  setStage('review');
 }
 function record(){
  if(disabled||!to||current.current)return;
  setError('');busy(true);setStage('opening');
  const segment={controller:new AbortController(),audio:new VoiceSegment(),at:performance.now(),to};
  current.current=segment;
  timer.current=setTimeout(finish,30000);
  const fail=()=>{if(segment===current.current&&!segment.controller.signal.aborted)reset('麦克风不可用，请检查权限或直接输入。');};
  void microphone(segment.controller.signal,pcm=>{
   if(current.current===segment&&!segment.controller.signal.aborted&&segment.audio.feed(pcm))finish();
  },fail).then(()=>{
   if(current.current===segment&&!segment.controller.signal.aborted)setStage('recording');
  },fail);
 }
 async function confirm(){
  const segment=current.current;
  if(!segment||stage!=='review'||disabled)return;
  if(performance.now()-segment.at>=30000){reset('录音已过期，请重新录制。');return;}
  clearTimeout(timer.current);setStage('uploading');
  try{
   const audioBase64=segment.audio.consume();
   const response=await api.screenAssist({action:'transcribe',assistId,expectedRevision:revision,expectedIntegrationRevision:segment.to.revision,audioBase64,confirmed:true});
   if(current.current!==segment)return;
   if(typeof response.transcript!=='string'||!response.transcript.trim())throw Error('voice_no_speech');
   onTranscribed(response);
   reset();
  }catch{
   if(current.current===segment)reset('没有得到转写结果，请检查语音配置或直接输入。');
  }
 }
 if(!to)return null;
 return <div className="assist-voice">
  {['idle','opening','recording'].includes(stage)?<button key="record" type="button" className="text-button" disabled={disabled}
   onPointerDown={e=>{
    if(e.button!==0||!e.isPrimary)return;
    skipClick.current=stage==='idle';
    if(!skipClick.current)return;
    press.current=performance.now();e.currentTarget.setPointerCapture(e.pointerId);record();
   }}
   onPointerUp={()=>{if(press.current&&performance.now()-press.current>=450)finish();press.current=0;}}
   onPointerCancel={()=>{press.current=0;reset();}}
   onClick={e=>{if(e.detail&&skipClick.current){skipClick.current=false;return;}if(current.current)finish();else record();}}>
   {stage==='idle'?<><Mic size={15}/>录音提问</>:<><Square size={14}/>{stage==='opening'?'正在打开麦克风':'结束录音'}</>}</button>
   :stage==='review'?<button key="review" type="button" className="text-button" disabled={disabled}
    onPointerDown={e=>{reviewPressed.current=e.isPrimary&&e.button===0;}}
    onPointerCancel={()=>{reviewPressed.current=false;}}
    onClick={e=>{
     // Releasing the recording button can also produce a click. Require a fresh gesture on this button.
     if(e.detail&&!reviewPressed.current)return;
     reviewPressed.current=false;void confirm();
    }}>确认转写 {current.current?.audio.duration.toFixed(1)} 秒录音</button>
   :<span role="status">转写中…</span>}
  {stage!=='idle'&&<button type="button" className="text-button" onClick={()=>reset()}><X size={14}/>{stage==='uploading'?'忽略结果':'取消录音'}</button>}
  <small>{stage==='idle'?'按住说话或点按起止，确认后才发给 ':stage==='review'?'仅将录音交给 ':stage==='uploading'?'录音已交给 ':'本机录制中，待确认 · '}{to.host} · {to.model}</small>
  {error&&<small role="alert">{error}</small>}
 </div>;
}
