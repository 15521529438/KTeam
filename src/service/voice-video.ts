import {spawn,type ChildProcessByStdio} from 'node:child_process';
import {realpathSync} from 'node:fs';
import {basename,dirname,join} from 'node:path';
import type {Readable,Writable} from 'node:stream';
import {isWindowVideo,maxVideoBytes} from '../protocol/window-video.js';

type Decoder=ChildProcessByStdio<Writable,Readable,null>;
const unavailable=()=>Error('voice_video_unavailable');
const cancelled=()=>Error('assist_cancelled');
let child:Decoder|undefined,idle:NodeJS.Timeout|undefined,rejectActive:(()=>void)|undefined;

function retire(){
 clearTimeout(idle);
 const old=child;
 child=undefined;
 if(old){
  old.stdin.destroy();
  old.stdout.destroy();
  if(old.exitCode===null&&old.signalCode===null)old.kill('SIGKILL');
 }
}
function decoder(){
 if(child)return child;
 const bin=process.execPath,dir=dirname(bin),contents=dirname(dir);
 if(process.platform!=='darwin'||basename(bin)!=='KTeam'||basename(dir)!=='MacOS'||
   basename(contents)!=='Contents'||!dirname(contents).endsWith('.app'))throw unavailable();
 const helper=join(contents,'Helpers','KTeamPoint');
 try{if(realpathSync(helper)!==helper)throw unavailable();}catch{throw unavailable();}
 const active=child=spawn(helper,['--assist-video-jpeg'],{stdio:['pipe','pipe','ignore']});
 const stop=()=>{
  if(child!==active)return;
  if(rejectActive)rejectActive();else retire();
 };
 active.on('error',stop);
 active.on('close',stop);
 active.stdin.on('error',stop);
 active.stdout.on('error',stop);
 return active;
}

// One request at a time. Abort retires the entire decoder. Neither a late
// sample nor a frame from another call can satisfy the next request.
export async function decodeVoiceVideo(frame:Buffer,signal:AbortSignal):Promise<Buffer>{
 if(signal.aborted)throw cancelled();
 if(rejectActive||!isWindowVideo(frame))throw unavailable();
 const active=decoder();
 clearTimeout(idle);
 return new Promise<Buffer>((resolve,reject)=>{
  const prefix=Buffer.alloc(4);
  let jpeg=Buffer.alloc(0),received=0;
  const clear=()=>{
   clearTimeout(timer);
   active.stdout.off('data',data);
   signal.removeEventListener('abort',abort);
   rejectActive=undefined;
  };
  const fail=()=>{
   clear();
   jpeg.fill(0);
   retire();
   reject(signal.aborted?cancelled():unavailable());
  };
  const abort=()=>fail();
  const timer=setTimeout(fail,1500).unref();
  const data=(chunk:Buffer)=>{
   try{
    let at=0;
    if(received<4){
     at=chunk.copy(prefix,received);
     received+=at;
     if(received<4)return;
     const size=prefix.readUInt32BE();
     if(size<4||size>maxVideoBytes)return fail();
     jpeg=Buffer.alloc(size);
    }
    if(received-4+chunk.length-at>jpeg.length)return fail();
    received+=chunk.copy(jpeg,received-4,at);
    if(received-4===jpeg.length){
     if(jpeg.readUInt16BE()!==0xffd8||jpeg.readUInt16BE(jpeg.length-2)!==0xffd9)return fail();
     clear();
     idle=setTimeout(retire,1800).unref();
     resolve(jpeg);
    }
   }finally{chunk.fill(0);}
  };
  rejectActive=fail;
  signal.addEventListener('abort',abort,{once:true});
  active.stdout.on('data',data);
  const length=Buffer.alloc(4);
  length.writeUInt32BE(frame.length);
  active.stdin.cork();
  active.stdin.write(length);
  active.stdin.write(frame);
  active.stdin.uncork();
 });
}
