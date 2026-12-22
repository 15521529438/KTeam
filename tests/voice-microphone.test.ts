import assert from 'node:assert/strict';
import {test} from 'node:test';
import {openVoiceMicrophone} from '../desktop/renderer/src/voice-microphone.js';

function input(echoCancellation:boolean|string|undefined,state='live'){
 const requests:MediaStreamConstraints[]=[];
 let stopped=0;
 const track={readyState:state,getSettings:()=>({echoCancellation}),stop(){stopped++;}};
 const stream={getAudioTracks:()=>[track],getTracks:()=>[track]} as unknown as MediaStream;
 const devices={async getUserMedia(options:MediaStreamConstraints={}){requests.push(options);return stream;}};
 return {devices,requests,stopped:()=>stopped};
}

test('voice strip suppresses system playback by default and accepts speaker input only for that recording',async()=>{
 for(const mode of ['control','conversation'] as const){
  for(const hear of [false,true,false,undefined]){
   const echo=hear===undefined?true:hear?false:'all';
   const d=input(echo);
   const mic=await openVoiceMicrophone(d.devices,new AbortController().signal,mode,hear);
   assert.deepEqual(d.requests,[{audio:{channelCount:1,noiseSuppression:mode!=='control'||hear!==true,autoGainControl:mode!=='control',
    echoCancellation:hear===undefined?true:{exact:echo}}}]);
   assert.equal(d.stopped(),0);
   const pcm=Int16Array.of(-32768,-120,0,120,32767);
   mic.prepare?.(pcm);
   assert.deepEqual([...pcm],mode==='control'&&hear===true?[-32768,-357,0,357,32767]:[-32768,-120,0,120,32767]);
   mic.release();
   assert.equal(d.stopped(),1);
  }
 }
});

test('voice strip refuses missing, weakened or ignored echo settings without a second capture',async()=>{
 for(const [hear,actual] of [[false,true],[false,false],[false,'remote-only'],[false,undefined],[true,'all']] as const){
  const d=input(actual);
  await assert.rejects(openVoiceMicrophone(d.devices,new AbortController().signal,'control',hear),/voice_echo_unavailable/);
  assert.equal(d.stopped(),1);
  assert.equal(d.requests.length,1);
 }
 const d=input('all','ended');
 await assert.rejects(openVoiceMicrophone(d.devices,new AbortController().signal,'control',false),/voice_recorder_unavailable/);
 assert.equal(d.stopped(),1);
});

test('microphone cancellation while requesting permission releases a late stream and never reopens it',async()=>{
 const d=input('all'),controller=new AbortController();
 const opening=openVoiceMicrophone(d.devices,controller.signal,'control',false);
 controller.abort();
 await assert.rejects(opening,{name:'AbortError'});
 await assert.rejects(openVoiceMicrophone(d.devices,controller.signal,'control',true),{name:'AbortError'});
 assert.equal(d.stopped(),1);
 assert.equal(d.requests.length,1);
});

test('unsupported echo constraints are distinct from an OS microphone denial',async()=>{
 for(const name of ['OverconstrainedError','NotAllowedError']){
  const error=new DOMException('microphone',name);
  const devices={async getUserMedia():Promise<MediaStream>{throw error;}};
  await assert.rejects(openVoiceMicrophone(devices,new AbortController().signal,'control',false),
   name==='NotAllowedError'?{name}:/voice_echo_unavailable/);
 }
});
