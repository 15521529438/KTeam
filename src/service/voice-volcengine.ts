import WebSocket from 'ws';
import type {IncomingMessage,ClientRequest} from 'node:http';
import {gzipSync,gunzipSync} from 'node:zlib';
import {randomUUID} from 'node:crypto';
import {KTeamError} from '../errors.js';

/** Send a completed recording to the native SAUC endpoint, returning only its final full transcript. */
export function transcribeVolcengineSocket(audio:Buffer,settings:any,headers:Record<string,string>,signal?:AbortSignal):Promise<string>{
 // Renderer normalizes browser containers to mono 16kHz PCM16 WAV before this call.
 if(audio.length<44||audio.toString('ascii',0,4)!=='RIFF'||audio.toString('ascii',8,12)!=='WAVE')throw new KTeamError('voice_audio_unsupported');
 let rate=0,channels=0,bits=0,pcm:Buffer|undefined;
 for(let offset=12;offset+8<=audio.length;){const size=audio.readUInt32LE(offset+4),start=offset+8;if(start+size>audio.length)throw new KTeamError('voice_audio_invalid');const tag=audio.toString('ascii',offset,offset+4);if(tag==='fmt '&&size>=16){if(audio.readUInt16LE(start)!==1)throw new KTeamError('voice_audio_unsupported');channels=audio.readUInt16LE(start+2);rate=audio.readUInt32LE(start+4);bits=audio.readUInt16LE(start+14);}if(tag==='data')pcm=audio.subarray(start,start+size);offset=start+size+(size%2);}
 if(!pcm?.length||channels!==1||rate!==16000||bits!==16||pcm.length%2||pcm.length>16000*2*60)throw new KTeamError('voice_audio_unsupported');
 signal?.throwIfAborted();
 const stream=openVolcengine(settings,headers);
 signal?.addEventListener('abort',stream.close,{once:true});
 for(let offset=0;offset<pcm.length;offset+=6400){
  const end=Math.min(offset+6400,pcm.length);
  stream.write(pcm.subarray(offset,end),end===pcm.length);
 }
 return stream.result.finally(()=>signal?.removeEventListener('abort',stream.close));
}

export function openVolcengine(settings:{baseUrl:string;model:string},headers:Record<string,string>){
 let partial='',failure:KTeamError|undefined,ended=false;
 let opened=false,disconnected=false,blankPreview:string|undefined;
 const pending:Buffer[]=[];
 const socket=new WebSocket(settings.baseUrl,{headers:{...headers,'X-Api-Connect-Id':randomUUID()},handshakeTimeout:15000,maxPayload:1024*1024,followRedirects:false});
 let close:()=>void;
 const frame=(type:number,flags:number,payload:Buffer,json=false)=>{const compressed=gzipSync(payload),size=Buffer.alloc(4);size.writeUInt32BE(compressed.length);return Buffer.concat([Buffer.from([0x11,type<<4|flags,json?0x11:0x01,0]),size,compressed]);};
 const result=new Promise<string>((resolve,reject)=>{
  let settled=false;
  const finish=(error?:KTeamError,text?:string)=>{
   if(settled)return;
   settled=true;failure=error;pending.length=0;clearTimeout(timer);socket.terminate();
   if(error)reject(error);else resolve(text!);
  };
  close=()=>finish(new KTeamError('voice_stream_closed',409));
  const timer=setTimeout(()=>finish(new KTeamError('voice_request_timeout',504)),75000);
  socket.on('open',()=>{
   if(settled)return;
   opened=true;
   socket.send(frame(1,0,Buffer.from(JSON.stringify({user:{uid:'kteam-desktop'},audio:{format:'pcm',codec:'raw',rate:16000,bits:16,channel:1},request:{model_name:settings.model,enable_itn:true,enable_punc:true,result_type:'full'}})),true));
   for(const packet of pending)socket.send(packet);
   pending.length=0;
  });
  socket.on('message',(raw:Buffer,binary:boolean)=>{
   if(settled)return;
   try{
    const data=Buffer.isBuffer(raw)?raw:Buffer.from(raw as ArrayBuffer);
    if(!binary||data.length<8||data[0]!>>4!==1)throw Error();
    const header=(data[0]!&15)*4,type=data[1]!>>4,flags=data[1]!&15,compression=data[2]!&15;
    if(header<4||header>data.length||![0,1].includes(compression))throw Error();
    if(type===15){finish(new KTeamError('voice_transcription_failed',502));return;}
    if(type!==9)throw Error();let offset=header+(flags&1?4:0);if(offset+4>data.length)throw Error();const length=data.readUInt32BE(offset);offset+=4;if(offset+length!==data.length)throw Error();
    const encoded=data.subarray(offset),decoded=compression?gunzipSync(encoded,{maxOutputLength:1024*1024}):encoded,value=JSON.parse(decoded.toString('utf8'));
    const text=value.result?.text;
    if(text!==undefined&&(typeof text!=='string'||text.length>32000))throw Error();
    if(flags&2){
     if(!ended)throw Error();
     // The quiet-tail candidate is still only an ASR preview. Its final
     // receipt stays gated by the actual finish packet in VoiceStream.
     // Only an explicit empty transcript may be checked against the last
     // server preview. An omitted result or a withdrawal is not evidence.
     if(typeof text==='string'&&/^[\p{P}\s]*$/u.test(text)&&partial&&partial.length<=320)blankPreview=partial;
     partial=text??'';
     finish(text?.trim()?undefined:new KTeamError('voice_no_speech',502),text);
    }else if(text!==undefined)partial=text;
   }catch{finish(new KTeamError('voice_transcription_failed',502));}
  });
  socket.on('unexpected-response',(_req:ClientRequest,response:IncomingMessage)=>{response.resume();finish(new KTeamError(response.statusCode===401||response.statusCode===403?'voice_auth_failed':response.statusCode===429?'voice_quota_exceeded':'voice_transcription_failed',502));});
  // Classify only an established transport dropping without a close
  // frame. Never let a subsequent close overwrite a server/protocol error.
  const lost=(abnormal:boolean)=>{
   if(settled)return;
   disconnected=opened&&abnormal;
   finish(new KTeamError('voice_transcription_failed',502));
  };
  socket.on('error',(error:NodeJS.ErrnoException)=>lost(['ECONNRESET','EPIPE','ENETRESET','ETIMEDOUT'].includes(error.code??'')));
  socket.on('close',(code:number)=>lost(code===1006));
 });
 // A disconnect may precede the next microphone packet.
 void result.catch(()=>{});
 return {result,close:close!,get disconnected(){return disconnected;},get blankPreview(){return blankPreview;},get partial(){
  if(failure&&failure.code!=='voice_no_speech')throw failure;
  return partial;
 },write(bytes:Buffer,final:boolean){
  if(failure)throw failure;
  if(ended)throw new KTeamError('voice_stream_closed',409);
  ended=final;
  const packet=frame(2,final?2:0,bytes);
  if(socket.readyState===WebSocket.OPEN)socket.send(packet);
  else if(socket.readyState===WebSocket.CONNECTING)pending.push(packet);
  else throw new KTeamError('voice_transcription_failed',502);
  return partial;
 }};
}
