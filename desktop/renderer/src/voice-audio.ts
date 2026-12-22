import {SpokenInterruption} from './voice-interruption.js';

/** PCM16 WAV is accepted by both Chinese ASR services regardless of MediaRecorder's container. */
export function encodeMonoWav(samples:Float32Array,sampleRate=16000):ArrayBuffer {
 const buffer=new ArrayBuffer(44+samples.length*2),view=new DataView(buffer);
 const text=(offset:number,value:string)=>{for(let i=0;i<value.length;i++)view.setUint8(offset+i,value.charCodeAt(i));};
 text(0,'RIFF');view.setUint32(4,36+samples.length*2,true);text(8,'WAVE');text(12,'fmt ');view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,sampleRate,true);view.setUint32(28,sampleRate*2,true);view.setUint16(32,2,true);view.setUint16(34,16,true);text(36,'data');view.setUint32(40,samples.length*2,true);
 for(let i=0;i<samples.length;i++){const value=Math.max(-1,Math.min(1,samples[i]??0));view.setInt16(44+i*2,value<0?value*32768:value*32767,true);}return buffer;
}
export async function prepareVoiceAudio(blob:Blob,provider:string){
 if(blob.size===0||blob.size>8*1024*1024)throw Error('voice_audio_invalid');
 let audio=blob;
 if(provider==='volcengine'){
  const context=new AudioContext();
  try{
   const decoded=await context.decodeAudioData(await blob.arrayBuffer());
   if(!decoded.duration||decoded.duration>60)throw Error('voice_audio_invalid');
   const renderer=new OfflineAudioContext(1,Math.ceil(decoded.duration*16000),16000),source=renderer.createBufferSource();source.buffer=decoded;source.connect(renderer.destination);source.start();
   const pcm=await renderer.startRendering();audio=new Blob([encodeMonoWav(pcm.getChannelData(0))],{type:'audio/wav'});
  }catch{throw Error('voice_audio_conversion_failed');}finally{await context.close();}
 }
 const audioBase64=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onerror=()=>reject(Error('voice_audio_invalid'));reader.onload=()=>resolve(String(reader.result).split(',')[1]??'');reader.readAsDataURL(audio);});
 return {audioBase64,mimeType:audio.type};
}

export type SpeechBoundary='open'|'sentence'|'navigation'|'disclosure'|'sequence'|'halt'|'continuation';
export type SpeechEndpoint=Exclude<SpeechBoundary,'halt'|'disclosure'|'continuation'>|'default';

// A single knock or an initial pause must not complete an utterance.
export class PauseDetector {
 private voiced=0;
 private weak=0;
 private quiet=0;
 private interruption?:SpokenInterruption;
 private following?:SpokenInterruption;
 started=false;
 endpointKind:SpeechEndpoint='default';
 get silentMs(){return this.started?this.quiet:0;}
 private foreground=0;
 private samples=0;
 constructor(private pauseMs=1600,private floor=80,private reference=0,private rejected=0){}
 next(){return new PauseDetector(this.pauseMs,this.floor,this.foreground);}
 afterSilence(candidate:PauseDetector){
  // The rejected segment is not a new speaker. Keep the previous reference
  // and discard accumulated onset frames. Bound the noise correction so
  // even after repeated silence a deliberate short word can still interrupt.
  const level=Math.max(candidate.reference,this.interruption?.onsetLevel??0);
  const background=Math.min(640,this.reference*.255,Math.max(this.rejected,level*1.4));
  return new PauseDetector(this.pauseMs,this.floor,this.reference,background);
 }
 push(frame:Int16Array,interrupting=false,allowClausePause=false,boundary?:SpeechBoundary){
  if(interrupting&&!this.started){
   const gate=this.interruption??=new SpokenInterruption(this.floor,this.reference,this.rejected);
   this.started=gate.push(frame);
   this.floor=gate.floor;
   return false;
  }
  if(!this.started&&this.interruption){
   // Noise learned while waiting for an answer can exceed a quieter
   // second speaker. Start a fresh articulation check without carrying
   // a partial interruption into the next turn.
   if(allowClausePause&&this.reference>0&&this.floor>80)
    this.following=new SpokenInterruption(Math.min(350,this.floor));
   this.interruption=undefined;
  }
  let energy=0;
  for(const sample of frame)energy+=sample*sample;
  const rms=Math.sqrt(energy/frame.length);
  if(this.following){
   if(this.started||this.floor<=80)this.following=undefined;
   else if(this.following.push(frame)){
    // Lower the excessive noise estimate only after a voiced syllable.
    // The normal five-frame onset gate and final ASR are still required.
    this.floor=Math.min(this.floor,rms/4);
    this.following=undefined;
   }
  }
  // Release below the onset threshold so background sound after a
  // correction cannot keep a suspended operation waiting for silence.
  const release=this.interruption?Math.min(640,this.reference*.18):0;
  // A soft ending can bridge voiced frames, but it must never start
  // speech or keep an open microphone recording a steady background.
  this.weak=rms>240?0:this.weak+1;
  const threshold=allowClausePause&&this.started&&this.weak<16?190:240;
  const speech=rms>Math.max(threshold,this.floor*3,release);
  // A scalar from the last utterance, never the microphone samples. Ignore
  // the trailing silence so the replacement threshold won't decay with it.
  if(speech)this.foreground+=(rms-this.foreground)/++this.samples;
  // Learn rising room noise between utterances. Inside a control phrase
  // a weak syllable must not raise the threshold for the next one.
  if(!speech&&(!allowClausePause||!this.started||rms<this.floor))this.floor=this.floor*.95+Math.min(Math.max(350,this.floor),rms)*.05;
  this.voiced=speech?this.voiced+1:Math.max(0,this.voiced-1);
  if(this.voiced>=5)this.started=true;
  this.quiet=speech?0:this.quiet+20;
  const kind=this.endpoint(allowClausePause,boundary);
  if(!kind)return false;
  this.endpointKind=kind;
  return true;
 }
 // An ASR reply can change the boundary between two microphone frames.
 // Recheck the accumulated PCM silence without advancing the detector.
 endpoint(allowClausePause:boolean,boundary?:SpeechBoundary):SpeechEndpoint|undefined{
  // Keep the long pause for uncertain boundaries and unfinished clauses.
  // A stable sentence hint may shorten a pause, never replace PCM silence.
  let endpoint=this.pauseMs;
  let kind:SpeechEndpoint='default';
  if(boundary==='continuation'){
   endpoint=Math.max(endpoint,2200);
   kind='open';
  }else if(allowClausePause&&(this.samples>=25||boundary==='open'||boundary==='halt')){
   kind=boundary==='halt'?'sentence':boundary==='disclosure'?'navigation':boundary??'default';
   if(boundary==='navigation')endpoint=240;
   // A complete toggle can also be the first half of a reversible pair.
   // Leave a short gap for its continuation, including on a delayed ACK.
   else if(boundary==='disclosure')endpoint=380;
   else if(boundary==='sequence')endpoint=260;
   else if(boundary==='halt')endpoint=320;
   else endpoint=Math.max(endpoint,boundary==='sentence'?800:1300);
  }
  if(this.started&&this.quiet>=endpoint)return kind;
 }
}
