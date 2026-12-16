import {spawn,type ChildProcessByStdio} from 'node:child_process';
import type {Readable,Writable} from 'node:stream';

export type StreamWindow={
 pid:number;window:number;stamp:string;bundle:string;app:string;document?:string;
 x:number;y:number;width:number;height:number
};
type Reply={header:Record<string,unknown>;pixels:Buffer};
const invalid=()=>Error('assist_changed');
const unavailable=()=>Error('assist_stream_unavailable');
const maxHeader=16*1024;
const dimension=1152;

// Exactly one request is in flight. A broken or interrupted reply retires
// the whole pipe, so late frames can never satisfy a subsequent request.
export class WindowStream{
 private child?:ChildProcessByStdio<Writable,Readable,null>;
 private reject?:(err:Error)=>void;
 private dead=false;
 constructor(private helper:string,private ref:StreamWindow){}
 private open(){
  if(this.dead)throw unavailable();
  if(this.child)return this.child;
  const child=this.child=spawn(this.helper,['--assist-stream',String(this.ref.pid),String(this.ref.window)],
    {stdio:['pipe','pipe','ignore']});
  const stop=()=>this.close();
  child.on('error',stop);
  child.on('close',stop);
  child.stdin.on('error',stop);
  child.stdout.on('error',stop);
  return child;
 }
 close(){
  if(this.dead)return;
  this.dead=true;
  const child=this.child;
  this.child=undefined;
  this.reject?.(unavailable());
  if(child){
   child.stdin.end();
   child.stdout.destroy();
   if(child.exitCode===null&&child.signalCode===null)child.kill();
  }
 }
 private async request(command:'check'|'frame',signal:AbortSignal){
  if(signal.aborted)throw Error('assist_cancelled');
  if(this.reject)throw invalid();
  const child=this.open();
  return new Promise<Reply>((resolve,reject)=>{
   let line=Buffer.alloc(0),pixels=Buffer.alloc(0),received=0;
   let header:Record<string,unknown>|undefined;
   const clean=()=>{
    clearTimeout(timeout);
    signal.removeEventListener('abort',abort);
    child.stdout.off('data',data);
    this.reject=undefined;
   };
   const fail=this.reject=(error:Error)=>{
    clean();
    pixels.fill(0);
    this.close();
    reject(error);
   };
   const abort=()=>fail(Error('assist_cancelled'));
   const timeout=setTimeout(()=>fail(unavailable()),command==='frame'?1500:1000).unref();
   const data=(chunk:Buffer)=>{
    try{
     if(!header){
      const index=chunk.indexOf(10);
      const part=index===-1?chunk:chunk.subarray(0,index);
      if(line.length+part.length>maxHeader)throw invalid();
      line=Buffer.concat([line,part]);
      if(index===-1)return;
      const h:Record<string,unknown>=JSON.parse(line.toString('utf8'));
      if(h.failed===true)throw h.changed===true?invalid():unavailable();
      for(const key of ['pid','window','stamp','bundle','app','x','y','width','height'] as const){
       if(h[key]!==this.ref[key])throw invalid();
      }
      if(typeof h.title!=='string'||this.ref.document&&this.ref.document!==h.document||
         h.document!==undefined&&typeof h.document!=='string')throw invalid();
      header=h;
      if(command==='frame'){
       const {pixelWidth:w,pixelHeight:hgt,bytes}=h;
       if(typeof w!=='number'||typeof hgt!=='number'||!Number.isSafeInteger(w)||!Number.isSafeInteger(hgt)||
          w<1||hgt<1||w>dimension||hgt>dimension||bytes!==w*hgt*4)throw invalid();
       pixels=Buffer.alloc(bytes);
      }else if(h.bytes!==undefined)throw invalid();
      chunk=chunk.subarray(index+1);
     }
     if(received+chunk.length>pixels.length)throw invalid();
     received+=chunk.copy(pixels,received);
     if(received===pixels.length){
      clean();
      resolve({header,pixels});
     }
    }catch(error){fail(error instanceof Error&&error.message==='assist_stream_unavailable'?error:invalid());}
    finally{chunk.fill(0);}
   };
   signal.addEventListener('abort',abort,{once:true});
   child.stdout.on('data',data);
   child.stdin.write(command+'\n');
  });
 }
 async check(signal:AbortSignal){
  const {header}=await this.request('check',signal);
  return {title:header.title as string,document:header.document as string|undefined};
 }
 async frame(title:string,signal:AbortSignal){
  const {header,pixels}=await this.request('frame',signal);
  try{
   if(header.title!==title)throw invalid();
   const width=header.pixelWidth as number,height=header.pixelHeight as number;
   const {default:sharp}=await import('sharp');
   if(signal.aborted)throw Error('assist_cancelled');
   // The single-window helper composites onto white. Reject transparency,
   // convert BGRA in place and encode once without source metadata.
   for(let i=0;i<pixels.length;i+=4){
    if(pixels[i+3]!==255)throw invalid();
    const b=pixels[i]!;
    pixels[i]=pixels[i+2]!;
    pixels[i+2]=b;
   }
   const png=await sharp(pixels,{raw:{width,height,channels:4}}).removeAlpha().png({compressionLevel:2}).toBuffer();
   if(this.dead||signal.aborted||png.length>=4*1024*1024){
    png.fill(0);
    throw Error(signal.aborted?'assist_cancelled':'assist_capture');
   }
   return {width,height,png};
  }catch(error){this.close();throw error;}
  finally{pixels.fill(0);}
 }
}
