import {spawn,type ChildProcessByStdio} from 'node:child_process';
import {createHash} from 'node:crypto';
import type {Readable,Writable} from 'node:stream';
import {isWindowVideo,maxVideoBytes} from '../src/protocol/window-video.js';
import {navigationInverse} from './voice-controls.js';
import {dangerousVoiceControl} from '../src/protocol/voice-control.js';

export type StreamWindow={
 pid:number;window:number;stamp:string;bundle:string;app:string;document?:string;
 frontTitle?:string;
 x:number;y:number;width:number;height:number
};
export type HardwareVideoFrame={
 codec:'h264';format:'annexb';hardware:true;keyFrame:true;width:number;height:number;data:Buffer;
 // Unpadded RGB24, borrowed only until the synchronous sink returns.
 rgb?:Buffer;reused?:true
};
type WindowFrame={
 width:number;height:number;png:Buffer;revision?:string;
 video?:HardwareVideoFrame;videoUnavailable?:'hardware'|'encoding'
};
type Reply={header:Record<string,unknown>;pixels:Buffer;video:Buffer};
type ButtonBox={x:number;y:number;w:number;h:number;label:string};
type ButtonTarget=ButtonBox&{inverse:string};
type SectionTarget=ButtonBox&{expanded:boolean};
const invalid=()=>Error('assist_changed');
const unavailable=()=>Error('assist_stream_unavailable');
const maxHeader=16*1024;
const dimension=1152;
const isRevision=(value:unknown):value is string=>typeof value==='string'&&
 /^(?:0|[1-9][0-9]{0,19})$/u.test(value)&&BigInt(value)<=0xffffffffffffffffn;

// The helper independently resolves a single AXButton in this window.
// Never forward arbitrary AX attributes, caller-supplied JSON or commands.
function encodeButton(target:ButtonTarget|SectionTarget,ref:StreamWindow,section=false){
 if(!target||typeof target!=='object'||Reflect.ownKeys(target).length!==6||
    !['x','y','w','h','label',section?'expanded':'inverse'].every(key=>Object.hasOwn(target,key)))throw invalid();
 const {x,y,w,h,label}=target;
 const epsilon=1e-6;
 if(typeof label!=='string'||![x,y,w,h].every(Number.isFinite)||w<4||h<4||w>1024||h>1024||
    x<ref.x-epsilon||y<ref.y-epsilon||x+w>ref.x+ref.width+epsilon||y+h>ref.y+ref.height+epsilon)throw invalid();
 let state:{expanded:boolean}|{inverse:string};
 if(section){
  if(!('expanded' in target)||typeof target.expanded!=='boolean'||!label||label!==label.trim()||
     label.length>160||/[\p{C}]/u.test(label)||dangerousVoiceControl.test(label))throw invalid();
  state={expanded:target.expanded};
 }else{
  const inverse=navigationInverse(label);
  if(!('inverse' in target)||!inverse||inverse!==target.inverse)throw invalid();
  state={inverse};
 }
 const encoded=Buffer.from(JSON.stringify({x,y,w,h,label,...state})).toString('base64');
 if(encoded.length>1024)throw invalid();
 return encoded;
}
const proofFields=new Set(['pid','window','stamp','bundle','app','x','y','width','height','title','document','revision','frontmost']);

type Raster={owner:symbol;digest:string;width:number;height:number};
type Encoding=Raster&{png:Buffer;data:Buffer};
function wipe(encoded?:Encoding){encoded?.png.fill(0);encoded?.data.fill(0);}
const lookup=Symbol(),record=Symbol(),retire=Symbol();

// One speech clip owns at most one acknowledged encoding and one candidate.
// The helper always returns new BGRA bytes. This cache only avoids computing
// the same two encodings again, never an AX read, an OCR check or a receipt.
export class VideoEncodingCache{
 #issued=new WeakMap<Buffer,Raster>();
 #base?:Encoding;
 #pending?:Encoding;
 #closed=false;
 [lookup](owner:symbol){
  return this.#base?.owner===owner?this.#base:undefined;
 }
 [record](data:Buffer,raster:Raster){
  if(!this.#closed)this.#issued.set(data,raster);
 }
 [retire](owner:symbol){
  if(this.#pending?.owner===owner){wipe(this.#pending);this.#pending=undefined;}
  if(this.#base?.owner===owner){wipe(this.#base);this.#base=undefined;}
 }
 stage(frame:HardwareVideoFrame&{source:{png:Buffer}}):(event?:string)=>void{
  const raster=this.#issued.get(frame.data);
  this.#issued.delete(frame.data);
  if(this.#closed||!raster||this.#pending)return ()=>{};
  const base=this[lookup](raster.owner);
  const next=this.#pending=base&&frame.reused?base:
   {...raster,png:Buffer.from(frame.source.png),data:Buffer.from(frame.data)};
  let done=false;
  return event=>{
   if(done||this.#pending!==next)return;
   done=true;
   this.#pending=undefined;
   const prior=this.#base;
   if(event==='key'||event==='tile')this.#base=next;
   else if(event!=='same'&&event!=='near')this.#base=undefined;
   if(prior!==this.#base)wipe(prior);
   if(next!==this.#base)wipe(next);
  };
 }
 close(){
  this.#closed=true;
  wipe(this.#base);wipe(this.#pending);
  this.#base=this.#pending=undefined;
 }
}

// The caller schedules one sample after the last acknowledgement. There is
// no polling timer in a dormant window and no backlog of stale frames.
export class AdaptiveVideoCadence{
 private idle=0;
 reset(){this.idle=0;}
 nextDelay(changed:boolean,busy=false){
  this.idle=busy?Math.max(3,this.idle):changed?0:Math.min(this.idle+1,5);
  return 125*2**this.idle;
 }
}

// Exactly one request is in flight. A broken or interrupted reply retires
// the whole pipe, so late frames can never satisfy a subsequent request.
export class WindowStream{
 private readonly owner=Symbol();
 private cache?:VideoEncodingCache;
 private child?:ChildProcessByStdio<Writable,Readable,null>;
 private reject?:(err:Error)=>void;
 private binding?:{title:string;document?:string;active:boolean};
 private pinSequence=0;
 private pinned?:AbortSignal;
 private dead=false;
 constructor(private helper:string,private ref:StreamWindow){}
 private open(){
  if(this.dead)throw unavailable();
  if(this.child)return this.child;
  const child=this.child=spawn(this.helper,['--assist-stream',String(this.ref.pid),String(this.ref.window),
   ...(this.ref.frontTitle!==undefined?['front']:[])],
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
  this.cache?.[retire](this.owner);this.cache=undefined;
  this.pinned=undefined;
  const child=this.child;
  this.child=undefined;
  this.reject?.(unavailable());
  if(!child||child.exitCode!==null||child.signalCode!==null)return;
  // Retire the caller immediately but let ScreenCaptureKit finish an
  // in-flight still while its requesting process can still be identified.
  // EOF stops the helper. Never parse, cache or forward its final bytes.
  child.stdout.on('data',(bytes:Buffer)=>{bytes.fill(0);});
  const deadline=setTimeout(()=>{
   child.stdout.destroy();
   if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
  },500).unref();
  child.once('close',()=>clearTimeout(deadline));
  child.stdin.end();
 }
 private async request(command:'check'|'frame'|'approval'|'wait'|'video'|'prewarm'|'pin'|'exp'|'pnl'|'prove'|'web'|'roi',signal:AbortSignal,argument?:string){
  if(signal.aborted)throw Error('assist_cancelled');
  if(this.reject)throw invalid();
  const image=command==='frame'||command==='video'||command==='approval';
  if(image||command==='prewarm')this.pinned=undefined;
  const child=this.open();
  return new Promise<Reply>((resolve,reject)=>{
   let line=Buffer.alloc(0),pixels=Buffer.alloc(0),video=Buffer.alloc(0),received=0;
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
    video.fill(0);
    this.close();
    reject(error);
   };
   const abort=()=>fail(Error('assist_cancelled'));
   const timeout=setTimeout(()=>fail(unavailable()),image?1500:command==='wait'?150:1000).unref();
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
      if(this.ref.frontTitle!==undefined&&(h.frontmost!==true||this.ref.frontTitle!==h.title||this.ref.document!==h.document))throw invalid();
      if(this.binding&&(this.binding.title!==h.title||this.binding.document!==h.document))throw invalid();
      if((command==='wait'||command==='pin'||command==='exp'||command==='pnl'||command==='prove'||command==='web'||h.revision!==undefined)&&!isRevision(h.revision))throw invalid();
      if(command==='roi'){
       if(!isRevision(h.revision)||typeof h.frontmost!=='boolean'||typeof h.webReader!=='boolean'||
          h.regionRevision!==undefined&&!isRevision(h.regionRevision)||
          Object.keys(h).some(k=>k!=='regionRevision'&&k!=='webReader'&&!proofFields.has(k)))throw invalid();
      }else if(h.regionRevision!==undefined)throw invalid();
      if(command==='pin'||command==='exp'||command==='pnl'||command==='prove'||command==='web'){
       const key=command==='web'?'webInverse':command==='prove'?'proven':'pinned';
       if(typeof h[key]!=='boolean'||h.frontmost!==undefined&&typeof h.frontmost!=='boolean'||
          Object.keys(h).some(k=>k!==key&&!proofFields.has(k)))throw invalid();
      }else if(h.pinned!==undefined||h.proven!==undefined||h.webInverse!==undefined)throw invalid();
      this.binding??={title:h.title,document:h.document as string|undefined,active:false};
      this.binding.active||=h.revision!==undefined;
      header=h;
      if(image){
       const {pixelWidth:w,pixelHeight:hgt,bytes}=h;
       if(typeof w!=='number'||typeof hgt!=='number'||!Number.isSafeInteger(w)||!Number.isSafeInteger(hgt)||
          w<1||hgt<1||w>dimension||hgt>dimension||bytes!==w*hgt*4)throw invalid();
       pixels=Buffer.alloc(bytes);
      }else if(h.bytes!==undefined)throw invalid();
      if(h.videoCached!==undefined){
       if(command!=='video'||!argument||h.videoCached!==true||h.videoUnavailable!==undefined||
          h.videoHardware!==undefined||h.videoBytes!==undefined)throw invalid();
      }else if(command==='video'&&h.videoUnavailable===undefined){
       const size=h.videoBytes;
       if(h.videoHardware!==true||typeof size!=='number'||!Number.isSafeInteger(size)||size<15||size>maxVideoBytes)throw invalid();
       video=Buffer.alloc(size);
      }else if(h.videoBytes!==undefined||
        (command==='prewarm'?typeof h.videoHardware!=='boolean':h.videoHardware!==undefined)||
        (command==='video'?h.videoUnavailable!=='hardware'&&h.videoUnavailable!=='encoding':h.videoUnavailable!==undefined))throw invalid();
      chunk=chunk.subarray(index+1);
     }
     if(received+chunk.length>pixels.length+video.length)throw invalid();
     const copied=received<pixels.length?chunk.copy(pixels,received):0;
     received+=copied;
     if(copied<chunk.length)received+=chunk.copy(video,received-pixels.length,copied);
     if(received===pixels.length+video.length){
      clean();
      resolve({header,pixels,video});
     }
    }catch(error){fail(error instanceof Error&&error.message==='assist_stream_unavailable'?error:invalid());}
    finally{chunk.fill(0);}
   };
   signal.addEventListener('abort',abort,{once:true});
   child.stdout.on('data',data);
   child.stdin.write((argument===undefined?command:command+' '+argument)+'\n');
  });
 }
 async check(signal:AbortSignal,target?:ButtonTarget){
  if(target&&!this.binding?.active)throw invalid();
  const {header}=target?await this.request('roi',signal,encodeButton(target,this.ref)):await this.request('check',signal);
  return {title:header.title as string,document:header.document as string|undefined,
   ...(header.webReader===true?{webReader:true}:{}),
   ...(isRevision(header.regionRevision)?{regionRevision:header.regionRevision}:{}),
   ...(typeof header.frontmost==='boolean'?{frontmost:header.frontmost}:{}),
   ...(isRevision(header.revision)?{revision:header.revision}:{})};
 }
 // Invalidate before validation or I/O. Even a rejected replacement must
 // prevent a late acknowledgement from restoring the previous target.
 pin(target:ButtonTarget,signal:AbortSignal){
  return this.bindButton(target,signal,'pin');
 }
 pinSection(target:SectionTarget,signal:AbortSignal){
  return this.bindButton(target,signal,'exp');
 }
 pinLauncher(target:SectionTarget,signal:AbortSignal){
  return this.bindButton(target,signal,'pnl');
 }
 private async bindButton(target:ButtonTarget|SectionTarget,signal:AbortSignal,kind:'pin'|'exp'|'pnl'):Promise<boolean>{
  const sequence=++this.pinSequence;
  this.pinned=undefined;
  if(!this.binding?.active)throw invalid();
  const payload=encodeButton(target,this.ref,kind!=='pin');
  if(kind==='pnl'&&(!('expanded' in target)||target.expanded!==false||!/^\p{L}[\p{L}\p{M}]{1,23}$/u.test(target.label)))throw invalid();
  const {header}=await this.request(kind,signal,payload);
  if(signal.aborted)throw Error('assist_cancelled');
  if(this.dead||sequence!==this.pinSequence)throw invalid();
  if(header.pinned!==true)return false;
  this.pinned=signal;
  return true;
 }
 // A direct web disclosure may replace the element itself. Require a
 // fresh, window-bound inverse check rather than reusing a pinned AX node.
 async webInverse(target:ButtonTarget,signal:AbortSignal){
  const sequence=++this.pinSequence;
  this.pinned=undefined;
  if(!this.binding?.active)throw invalid();
  const {header}=await this.request('web',signal,encodeButton(target,this.ref));
  if(signal.aborted)throw Error('assist_cancelled');
  if(this.dead||sequence!==this.pinSequence)throw invalid();
  return header.webInverse===true;
 }
 async prove(signal:AbortSignal):Promise<boolean>{
  const sequence=this.pinSequence,source=this.pinned;
  this.pinned=undefined;
  if(!this.binding||!source)throw invalid();
  if(source.aborted)throw Error('assist_cancelled');
  const {header}=await this.request('prove',signal);
  if(source.aborted||signal.aborted)throw Error('assist_cancelled');
  if(this.dead||sequence!==this.pinSequence)throw invalid();
  return header.proven===true;
 }
 // A change can wake an observation early. Neither a wakeup nor a timeout
 // establishes an action's effect or authorizes input.
 async waitForChange(revision:string,signal:AbortSignal):Promise<boolean>{
  if(!isRevision(revision)||!this.binding)throw invalid();
  const {header}=await this.request('wait',signal,revision);
  return header.revision!==revision;
 }
 async prewarmVideo(signal:AbortSignal):Promise<boolean>{
  if(!this.binding)throw invalid();
  const {header}=await this.request('prewarm',signal);
  return header.videoHardware===true;
 }
 async frame(title:string,signal:AbortSignal,video:boolean|VideoEncodingCache=false,approval=false):Promise<WindowFrame>{
  if((video||approval)&&!this.binding||approval&&video)throw invalid();
  const cache=typeof video==='object'?video:undefined;
  const previous=cache?.[lookup](this.owner);
  if(cache)this.cache=cache;
  const {header,pixels,video:packet}=await this.request(video?'video':approval?'approval':'frame',signal,previous?.digest);
  let rgb:Buffer|undefined;
  try{
   if(this.dead||header.title!==title||packet.length&&!isWindowVideo(packet))throw invalid();
   const width=header.pixelWidth as number,height=header.pixelHeight as number;
   const digest=cache?createHash('sha256').update(pixels).digest('base64'):undefined;
   const revision=isRevision(header.revision)?{revision:header.revision}:{};
   if(header.videoCached){
    if(!previous||width!==previous.width||height!==previous.height||digest!==previous.digest)throw invalid();
    if(signal.aborted)throw Error('assist_cancelled');
    // A segment may have ended while the pipe was in flight. In that case
    // use the new pixels below and never read the now-retired cache.
    if(cache?.[lookup](this.owner)===previous){
     const data=Buffer.from(previous.data);
     cache[record](data,{owner:this.owner,width,height,digest});
     return {width,height,png:Buffer.from(previous.png),...revision,video:{codec:'h264',format:'annexb',
      hardware:true,keyFrame:true,width:width+width%2,height:height+height%2,data,reused:true}};
    }
   }
   const {default:sharp}=await import('sharp');
   if(signal.aborted)throw Error('assist_cancelled');
   // The single-window helper composites onto white. Reject transparency,
   // pack RGB in place and encode once without source metadata. A first
   // live frame can feed the region detector without decompressing PNG.
   const packed=pixels.subarray(0,width*height*3);
   for(let i=0,j=0;i<pixels.length;i+=4,j+=3){
    if(pixels[i+3]!==255)throw invalid();
    const b=pixels[i]!,g=pixels[i+1]!;
    pixels[j]=pixels[i+2]!;
    pixels[j+1]=g;
    pixels[j+2]=b;
   }
   const png=await sharp(packed,{raw:{width,height,channels:3}}).png({compressionLevel:2}).toBuffer();
   if(this.dead||signal.aborted||png.length>=4*1024*1024){
    png.fill(0);
    throw Error(signal.aborted?'assist_cancelled':'assist_capture');
   }
   const result:WindowFrame={width,height,png,...revision};
   if(packet.length){
    if(cache&&digest){
     cache[record](packet,{owner:this.owner,width,height,digest});
     pixels.fill(0,packed.length);
     rgb=packed;
    }
    result.video={codec:'h264',format:'annexb',hardware:true,keyFrame:true,
     width:width+width%2,height:height+height%2,data:packet,...(rgb?{rgb}:{})};
   }
   else if(header.videoUnavailable==='hardware'||header.videoUnavailable==='encoding')result.videoUnavailable=header.videoUnavailable;
   return result;
  }catch(error){rgb=undefined;packet.fill(0);this.close();throw error;}
  finally{if(!rgb)pixels.fill(0);}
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
