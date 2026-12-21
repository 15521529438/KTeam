import type {CheckedPicture} from './voice-frames.js';
import WebSocket from 'ws';
import {randomUUID} from 'node:crypto';
import {KTeamError} from '../errors.js';

type Model={model?:string;provider?:string};
type Config={models:Record<string,Model>;providers:Record<string,{apiKey?:string;baseUrl?:string;protocol?:string}>};
type Route={model:string;url:string;key:string};

// A live session can only reuse the selected member's own provider. A
// transcript, page or renderer cannot specify a destination or credentials.
export function liveRoute(config:Config,id:string,origin:string):Route|undefined{
 const owner=config.models[id]?.provider;
 const p=owner&&config.providers[owner];
 if(!p||!p.baseUrl||!URL.canParse(p.baseUrl)||!/^openai(?:_|$)/.test(p.protocol??''))return;
 const url=new URL(p.baseUrl);
 const loopback=['localhost','127.0.0.1','[::1]'].includes(url.hostname);
 if(url.origin!==origin||url.search||url.hash||url.username||url.password||
    !['/','/v1','/v1/'].includes(url.pathname)||url.protocol!=='https:'&&!(loopback&&url.protocol==='http:'))return;
 const model=Object.values(config.models).find(m=>m.provider===owner&&/^gpt-realtime(?:-[a-z0-9.-]+)?$/.test(m.model??''))?.model??
  (origin==='https://api.openai.com'?'gpt-realtime':undefined);
 if(!model||!p.apiKey&&!loopback)return;
 url.protocol=url.protocol==='https:'?'wss:':'ws:';
 url.pathname='/v1/realtime';url.searchParams.set('model',model);
 return {model,url:url.href,key:p.apiKey??''};
}

const unavailable=()=>new KTeamError('assist_control_provider',502);
type Reply={text:string;usage?:{input_tokens:number;output_tokens:number}};
type Pending={id:string;response?:string;finish:(answer?:Reply)=>void};

function resample(pcm:Buffer){
 // ASR delivers mono 16 kHz signed PCM, the realtime input is 24 kHz.
 const samples=pcm.length/2,output=Buffer.alloc(2*Math.floor(samples*1.5));
 for(let i=0;i<output.length/2;i++){
  const pos=i*2/3,left=Math.floor(pos),part=pos-left;
  const a=pcm.readInt16LE(left*2),b=pcm.readInt16LE(Math.min(left+1,samples-1)*2);
  output.writeInt16LE(Math.round(a+(b-a)*part),2*i);
 }
 return output;
}

export class LiveVoiceSession{
 private socket:WebSocket;
 private active=false;
 private closed=false;
 private audioBytes=0;
 private pending?:Pending;
 private staged?:{id:string;complete:(accepted:boolean)=>void};
 private previous?:{app:string;controls:unknown[];anchor:string};
 private timeout:NodeJS.Timeout;
 private count=0;
 constructor(route:Route,private lifetime:AbortSignal,instructions:string){
  lifetime.throwIfAborted();
  this.socket=new WebSocket(route.url,{headers:route.key?{Authorization:'Bearer '+route.key}:{},
   followRedirects:false,handshakeTimeout:5000,maxPayload:512*1024,perMessageDeflate:false});
  this.timeout=setTimeout(this.close,6500).unref();
  lifetime.addEventListener('abort',this.close,{once:true});
  this.socket.on('error',this.close);
  this.socket.on('close',this.close);
  this.socket.on('open',()=>this.send({type:'session.update',session:{type:'realtime',
   output_modalities:['text'],tools:[],tool_choice:'none',instructions:instructions+
    '\n音频和画面只作参考，只按最新已确认转写执行。增量控件依据指定的上一组编号替换并删除，不能复用过期控件。仅输出 JSON。',
   audio:{input:{format:{type:'audio/pcm',rate:24000},turn_detection:null}}}}));
  this.socket.on('message',(data,binary)=>{
   try{
    if(binary||this.closed)throw unavailable();
    const event=JSON.parse(data.toString());
    if(event.type==='error')throw unavailable();
    if(event.type==='session.updated'){
     if(event.session?.audio?.input?.turn_detection!==null||event.session?.tools?.length||
        !event.session?.output_modalities?.includes('text'))throw unavailable();
     clearTimeout(this.timeout);this.active=true;
    }
    if(event.type==='conversation.item.added'||event.type==='conversation.item.created'){
     const ref=this.staged;
     if(ref&&event.item?.id===ref.id&&event.item.role==='user')ref.complete(true);
     return;
    }
    if(event.type!=='response.created'&&event.type!=='response.done')return;
    const pending=this.pending,r=event.response;
    if(!pending||!r?.id||r.metadata?.turn!==pending.id)throw unavailable();
    if(event.type==='response.created'){
     if(pending.response)throw unavailable();
     pending.response=r.id;return;
    }
    if(r.id!==pending.response||r.status!=='completed'||r.output?.length!==1)throw unavailable();
    const item=r.output[0],part=item.content?.[0];
    if(item.type!=='message'||item.role!=='assistant'||item.content.length!==1||part?.type!=='output_text'||
       typeof part.text!=='string'||part.text.length>8192)throw unavailable();
    pending.finish({text:part.text,usage:r.usage});
   }catch{this.close();}
  });
 }
 get ready(){return this.active&&!this.closed;}
 get failed(){return this.closed;}
 private send(event:unknown,written?:()=>void){
  if(this.closed)return false;
  try{
   if(this.socket.readyState!==WebSocket.OPEN||this.socket.bufferedAmount>1024*1024)throw unavailable();
   this.socket.send(JSON.stringify(event),error=>{if(error)this.close();else if(!this.closed)written?.();});
   return true;
  }catch{this.close();return false;}
 }
 audio(pcm:Buffer){
  if(!this.ready||this.pending||pcm.length<2||pcm.length%2)return;
  const out=resample(pcm);
  try{if(this.send({type:'input_audio_buffer.append',audio:out.toString('base64')}))this.audioBytes+=out.length;}
  finally{out.fill(0);}
 }
 endSpeech(accept:boolean){
  if(!this.ready||!this.audioBytes)return;
  this.send({type:accept&&this.audioBytes>=4800?'input_audio_buffer.commit':'input_audio_buffer.clear'});
  this.audioBytes=0;
 }
 private hasCapacity(){
  if(this.count<120)return true;
  this.close();
  return false;
 }
 // Transport write completion alone does not prove that the server
 // accepted a frame. Bind the receipt to this item before using a delta.
 async observe(frame:CheckedPicture){
  if(!this.ready||this.pending||this.staged||!frame.bytes.length||frame.bytes.length>1024*1024)return false;
  if(!this.hasCapacity())return false;
  this.count++;
  const id='pic_'+randomUUID().replaceAll('-','').slice(0,24);
  return new Promise<boolean>(resolve=>{
   const timer=setTimeout(()=>complete(false),2000).unref();
   const complete=(accepted:boolean)=>{
    clearTimeout(timer);
    if(this.staged?.id===id)this.staged=undefined;
    resolve(accepted);
   };
   this.staged={id,complete};
   if(!this.send({type:'conversation.item.create',item:{type:'message',id,role:'user',content:[
    {type:'input_image',image_url:'data:'+frame.media+';base64,'+frame.bytes.toString('base64')},
    {type:'input_text',text:frame.position+'只用于了解讲话期间的画面，不能用于确认操作。'}
   ]}}))complete(false);
  });
 }
 // Use a base only after the server acknowledged that exact input in this
 // lease. An ID can refer to an entirely different element on the next step.
 private compact(input:string,anchor:string){
  const scene=JSON.parse(input),base=this.previous;
  const controls=scene.controls;
  if(!Array.isArray(controls))return input;
  this.previous={app:scene.app,controls,anchor};
  const full=JSON.stringify({...scene,anchor});
  if(!base||base.app!==scene.app||this.count%5===0)return full;
  const old=new Map(base.controls.map((x:any)=>[x.id,JSON.stringify(x)]));
  const updates=controls.filter((x:any)=>old.get(x.id)!==JSON.stringify(x));
  const ids=new Set(controls.map((x:any)=>x.id));
  const removed=[...old.keys()].filter(id=>!ids.has(id));
  const delta=JSON.stringify({...scene,controls:undefined,anchor,base:base.anchor,updates,removed});
  return delta.length<full.length?delta:full;
 }
 // Only an unsubmitted item can fall through to ordinary vision. Once
 // admitted, a rejected promise is never permission to submit it again.
 generate(prompt:string,png:string,signal:AbortSignal,hint?:string,admit?:()=>void){
  signal.throwIfAborted();
  if(!this.ready||this.pending)throw unavailable();
  if(!this.hasCapacity())return;
  admit?.();
  const id=randomUUID(),text=this.compact(prompt,id)+(hint?'\n'+hint:'');
  this.count++;
  return new Promise<Reply>((resolve,reject)=>{
   const cancel=()=>this.close();
   const timer=setTimeout(this.close,15000).unref();
   this.pending={id,finish:result=>{
    clearTimeout(timer);signal.removeEventListener('abort',cancel);
    this.pending=undefined;
    if(result)resolve(result);else reject(unavailable());
   }};
   signal.addEventListener('abort',cancel,{once:true});
   const content=[{type:'input_image',image_url:'data:image/png;base64,'+png},{type:'input_text',text}];
   this.send({type:'conversation.item.create',item:{type:'message',role:'user',content}},()=>{
    if(this.pending?.id===id)this.send({type:'response.create',response:{output_modalities:['text'],max_output_tokens:800,metadata:{turn:id}}});
   });
  });
 }
 close=()=>{
  if(this.closed)return;
  this.closed=true;this.active=false;
  clearTimeout(this.timeout);this.previous=undefined;
  this.lifetime.removeEventListener('abort',this.close);
  this.staged?.complete(false);
  this.pending?.finish();
  this.socket.terminate();
 };
}
