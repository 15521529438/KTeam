import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {RTCDataChannel,RTCPeerConnection} from 'werift';

// Only the authenticated desktop and its own host participate. Do not accept
// arbitrary SDP, candidate addresses, ICE servers or media from the renderer.
export const mediaSignal=z.strictObject({
 port:z.number().int().min(1024).max(65535),
 user:z.string().regex(/^[a-zA-Z0-9+/]{4,32}$/),
 password:z.string().regex(/^[a-zA-Z0-9+/]{22,64}$/),
 fingerprint:z.string().regex(/^(?:[A-Fa-f0-9]{2}:){31}[A-Fa-f0-9]{2}$/)
});
export type MediaSignal=z.infer<typeof mediaSignal>;
type Lane='audio'|'screen';
const maximum=4*1024*1024;
const caps={audio:960044,screen:maximum};
const ttl=3000;
const digest=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const expired=()=>Error('assist_media_closed');

function local(sdp:string):MediaSignal{
 const field=(name:string)=>sdp.split('\r\n').find(s=>s.startsWith(name))?.slice(name.length);
 const candidates=sdp.split('\r\n').filter(s=>s.startsWith('a=candidate:'));
 const udp=candidates[0]?.match(/^a=candidate:\S+ 1 udp \d+ 127\.0\.0\.1 (\d+) typ host\b/i);
 if(candidates.length!==1||!udp)throw expired();
 return mediaSignal.parse({port:Number(udp[1]),user:field('a=ice-ufrag:'),password:field('a=ice-pwd:'),fingerprint:field('a=fingerprint:sha-256 ')});
}
function description(type:'offer'|'answer',raw:MediaSignal){
 const s=mediaSignal.parse(raw);
 return {type,sdp:[
  'v=0','o=- 1 0 IN IP4 0.0.0.0','s=-','t=0 0','a=group:BUNDLE 0',
  'm=application 9 UDP/DTLS/SCTP webrtc-datachannel','c=IN IP4 0.0.0.0',
  'a=candidate:1 1 udp 2122317823 127.0.0.1 '+s.port+' typ host','a=end-of-candidates',
  'a=ice-ufrag:'+s.user,'a=ice-pwd:'+s.password,'a=fingerprint:sha-256 '+s.fingerprint,
  'a=setup:'+(type==='offer'?'actpass':'active'),'a=mid:0','a=sctp-port:5000','a=max-message-size:'+maximum,''
 ].join('\r\n')};
}

// Two ordered WebRTC data channels preserve the exact PCM samples and PNG
// pixels used by ASR and the window guard. No lossy re-encoding or control RPCs.
type Pending={hash:string;done:(ref?:string)=>void};
type Frame={ref:string;data:Buffer;timer:NodeJS.Timeout};
export class VoiceMedia{
 private peer?:RTCPeerConnection;
 private channels=new Map<Lane,RTCDataChannel>();
 private pending=new Map<Lane,Pending>();
 private frames=new Map<Lane,Frame>();
 private windowRevision=0;
 private staged?:{at:number;hash:string;ack:Promise<string|undefined>};
 private dead=false;
 private opening=false;
 private timeout?:NodeJS.Timeout;
 private session?:AbortSignal;
 readonly stats={audioBytes:0,screenBytes:0,audioPackets:0,screenFrames:0,fallbacks:0};
 get ready(){return !this.dead&&this.channels.size===2&&Array.from(this.channels.values()).every(c=>c.readyState==='open');}
 constructor(signal?:AbortSignal){
  this.session=signal;
  if(signal?.aborted)this.dead=true;
  else signal?.addEventListener('abort',this.close,{once:true});
 }
 private async open(receiver:boolean){
  if(this.dead||this.opening)throw expired();
  this.opening=true;
  this.timeout=setTimeout(this.close,4500).unref();
  const {RTCPeerConnection}=await import('werift');
  if(this.dead)throw expired();
  const pc=this.peer=new RTCPeerConnection({iceServers:[],iceUseDefaultStunServer:false,
   iceInterfaceAddresses:{udp4:'127.0.0.1'},iceAdditionalHostAddresses:['127.0.0.1'],
   iceUseIpv6:false,iceUseTcp:false,maxMessageSize:maximum});
  pc.onconnectionstatechange=()=>{
   if(['failed','closed','disconnected'].includes(pc.connectionState))this.close();
  };
  for(const lane of ['audio','screen'] as const){
   const c=pc.createDataChannel(lane,{ordered:true,negotiated:true,id:lane==='audio'?0:2});
   this.channels.set(lane,c);
   c.onopen=()=>{if(this.ready)clearTimeout(this.timeout);};
   c.onclose=this.close;
   c.onerror=this.close;
   c.onMessage.subscribe(raw=>{
    if(this.dead)return;
    try{
     if(receiver){
      if(!Buffer.isBuffer(raw)||raw.length===0||raw.length>caps[lane])throw expired();
      this.clear(lane);
      const hash=digest(raw);
      const ticket=randomUUID();
      this.frames.set(lane,{ref:'rtc:'+ticket+':'+hash,data:raw,timer:setTimeout(()=>this.clear(lane),ttl).unref()});
      c.send(ticket+':'+hash);
     }else{
      const pending=this.pending.get(lane);
      if(!pending||typeof raw!=='string'||!z.string().uuid().safeParse(raw.slice(0,36)).success||raw.slice(36)!==':'+pending.hash)throw expired();
      pending.done('rtc:'+raw);
     }
    }catch{this.close();}
   });
  }
  return pc;
 }
 async offer(exchange:(offer:MediaSignal)=>Promise<MediaSignal>){
  try{
   const pc=await this.open(false);
   await pc.setLocalDescription(await pc.createOffer());
   const reply=await exchange(local(pc.localDescription!.sdp));
   if(this.dead)throw expired();
   await pc.setRemoteDescription(description('answer',reply));
  }catch{this.close();throw expired();}
 }
 async answer(offer:MediaSignal){
  try{
   const pc=await this.open(true);
   await pc.setRemoteDescription(description('offer',offer));
   await pc.setLocalDescription(await pc.createAnswer());
   if(this.dead)throw expired();
   return local(pc.localDescription!.sdp);
  }catch{this.close();throw expired();}
 }
 private clear(lane:Lane){
  const last=this.frames.get(lane);
  if(last){clearTimeout(last.timer);last.data.fill(0);this.frames.delete(lane);}
 }
 clearWindow(){
  this.windowRevision++;
  this.staged=undefined;
  this.clear('audio');this.clear('screen');
 }
 // Consume a refused screen ticket without making a base64 copy of its pixels.
 discardScreen(ref:string){
  if(this.dead||this.frames.get('screen')?.ref!==ref)return false;
  this.clear('screen');
  return true;
 }
 take(lane:Lane,ref:string){
  const frame=this.frames.get(lane);
  if(!frame||this.dead||frame.ref!==ref)return;
  const encoded=frame.data.toString('base64');
  this.clear(lane);
  return encoded;
 }
 // Stage the last locally checked frame while the recognizer is finalizing.
 // Planning can consume it only if the exact bytes still match on this lease.
 stageScreen(png:Buffer){
  if(!this.ready||this.pending.has('screen'))return;
  const at=performance.now(),hash=digest(png);
  if(this.staged?.hash===hash&&at-this.staged.at<ttl/2)return;
  const copy=Buffer.from(png);
  this.staged={at,hash,ack:this.send('screen',copy).finally(()=>copy.fill(0))};
 }
 async screen(png:Buffer){
  const staged=this.staged;
  this.staged=undefined;
  if(staged&&performance.now()-staged.at<ttl/2&&staged.hash===digest(png)&&this.ready)
   return staged.ack;
  return this.send('screen',png);
 }
 async send(lane:Lane,raw:Buffer):Promise<string|undefined>{
  const channel=this.channels.get(lane);
  if(!channel||!this.ready||this.pending.has(lane)||!raw.length||raw.length>caps[lane]||channel.bufferedAmount>maximum){
   this.stats.fallbacks++;return;
  }
  // SCTP queues Buffer slices by reference. On timeout the caller wipes its
  // input immediately, but unsent fragments must stay intact until the
  // matching receipt drains or this connection closes. One copy per lane.
  const queued=Buffer.from(raw),revision=this.windowRevision;
  const hash=digest(queued);
  const ref=await new Promise<string|undefined>(resolve=>{
   // An ACK can stall behind desktop load. Fall back inline for this
   // packet and fence the lane until that exact ACK drains. Reusing its
   // slot early could attribute a late ticket to identical PCM.
   let retire:NodeJS.Timeout|undefined;
   const done=(r?:string)=>{
    clearTimeout(timer);clearTimeout(retire);
    this.pending.delete(lane);queued.fill(0);
    resolve(r);
   };
   // Let full speech packets drain a short scheduling stall. Small tail
   // packets stay on the shorter deadline so the final transcript can finish.
   const timeout=lane==='screen'?450:queued.length>1280?240:120;
   const timer=setTimeout(()=>{
    resolve(undefined);
    retire=setTimeout(this.close,1500).unref();
   },timeout).unref();
   this.pending.set(lane,{hash,done});
   try{channel.send(queued);}catch{this.close();}
  });
  // Drain the exact ACK before freeing the lane, even after a window change.
  if(revision!==this.windowRevision)return;
  if(ref){
   if(lane==='audio'){this.stats.audioPackets++;this.stats.audioBytes+=raw.length;}
   else{this.stats.screenFrames++;this.stats.screenBytes+=raw.length;}
  }else this.stats.fallbacks++;
  return ref;
 }
 close=()=>{
  if(this.dead)return;
  this.dead=true;clearTimeout(this.timeout);
  this.session?.removeEventListener('abort',this.close);
  for(const task of this.pending.values())task.done();
  this.clearWindow();this.channels.clear();
  void this.peer?.close().catch(()=>{});
  this.peer=undefined;
 };
}
