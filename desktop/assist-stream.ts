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
const isRevision=(value:unknown):value is string=>typeof value==='string'&&
 /^(?:0|[1-9][0-9]{0,19})$/u.test(value)&&BigInt(value)<=0xffffffffffffffffn;

// Exactly one request is in flight. A broken or interrupted reply retires
// the whole pipe, so late frames can never satisfy a subsequent request.
export class WindowStream{
 private child?:ChildProcessByStdio<Writable,Readable,null>;
 private reject?:(err:Error)=>void;
 private binding?:{title:string;document?:string};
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
 private async request(command:'check'|'frame'|'wait',signal:AbortSignal,revision?:string){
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
   const timeout=setTimeout(()=>fail(unavailable()),command==='frame'?1500:command==='wait'?150:1000).unref();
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
      if(this.binding&&(this.binding.title!==h.title||this.binding.document!==h.document))throw invalid();
      if((command==='wait'||h.revision!==undefined)&&!isRevision(h.revision))throw invalid();
      this.binding??={title:h.title,document:h.document as string|undefined};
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
   child.stdin.write((command==='wait'?'wait '+revision:command)+'\n');
  });
 }
 async check(signal:AbortSignal){
  const {header}=await this.request('check',signal);
  return {title:header.title as string,document:header.document as string|undefined,
   ...(typeof header.frontmost==='boolean'?{frontmost:header.frontmost}:{}),
   ...(isRevision(header.revision)?{revision:header.revision}:{})};
 }
 // A change can wake an observation early. Neither a wakeup nor a timeout
 // establishes an action's effect or authorizes input.
 async waitForChange(revision:string,signal:AbortSignal):Promise<boolean>{
  if(!isRevision(revision)||!this.binding)throw invalid();
  const {header}=await this.request('wait',signal,revision);
  return header.revision!==revision;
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
   return {width,height,png,...(isRevision(header.revision)?{revision:header.revision}:{})};
  }catch(error){this.close();throw error;}
  finally{pixels.fill(0);}
 }
}

type OCRChild=ChildProcessByStdio<Writable,Readable,null>;
const ocrError=()=>Error('assist_ocr');
const pngSignature=Buffer.from('89504e470d0a1a0a','hex');

// Keep Vision warm only for the selected window. This pipe accepts one
// normalized image at a time. Losing a reply never replays that image.
export class WindowOCR{
 private child?:OCRChild;
 private sequence=0;
 private closed=false;
 private reject?:(error:Error)=>void;
 constructor(private helper:string){}
 private open(){
  if(this.child)return this.child;
  const child=this.child=spawn(this.helper,['--assist','ocr-stream'],{stdio:['pipe','pipe','ignore']});
  const stop=()=>{
   if(child!==this.child)return;
   if(this.reject)this.reject(ocrError());
   else this.retire();
  };
  child.on('error',stop);
  child.on('close',stop);
  child.stdin.on('error',stop);
  child.stdout.on('error',stop);
  return child;
 }
 private retire(){
  const child=this.child;
  this.child=undefined;
  if(!child)return;
  child.stdin.destroy();
  child.stdout.destroy();
  if(child.exitCode===null&&child.signalCode===null)child.kill();
 }
 close(){
  this.closed=true;
  this.reject?.(ocrError());
  this.retire();
 }
 async recognize(png:Buffer,signal:AbortSignal):Promise<string>{
  if(signal.aborted)throw Error('assist_cancelled');
  if(this.closed||this.reject||png.length>4*1024*1024||!png.subarray(0,8).equals(pngSignature))throw ocrError();
  const child=this.open();
  const sequence=this.sequence=(this.sequence+1)>>>0;
  const header=Buffer.alloc(8);
  header.writeUInt32BE(sequence);
  header.writeUInt32BE(png.length,4);
  return new Promise<string>((resolve,reject)=>{
   const reply=Buffer.alloc(8+3*16000);
   let size=0;
   const clean=()=>{
    clearTimeout(timer);
    this.reject=undefined;
    signal.removeEventListener('abort',abort);
    child.stdout.off('data',receive);
    reply.fill(0);
   };
   const fail=this.reject=(error:Error)=>{
    clean();
    this.retire();
    reject(error);
   };
   const abort=()=>fail(Error('assist_cancelled'));
   const timer=setTimeout(()=>fail(ocrError()),8000).unref();
   const receive=(chunk:Buffer)=>{
    try{
     if(size+chunk.length>reply.length)throw ocrError();
     size+=chunk.copy(reply,size);
     if(size<8)return;
     const expected=8+reply.readUInt32BE(4);
     if(reply.readUInt32BE(0)!==sequence||expected>reply.length||size>expected)throw ocrError();
     if(size<expected)return;
     const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(reply.subarray(8,size));
     if(text.length>16000)throw ocrError();
     clean();
     resolve(text);
    }catch{fail(ocrError());}
    finally{chunk.fill(0);}
   };
   signal.addEventListener('abort',abort,{once:true});
   child.stdout.on('data',receive);
   child.stdin.write(header);
   child.stdin.write(png);
  });
 }
}
