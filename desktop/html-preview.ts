import {createHash,randomBytes} from 'node:crypto';
import {KTeamError} from '../src/errors.js';
import {artifactDownloadIdentity,artifactDownloadRoute,maxArtifactDownloadBytes,type ArtifactDownloadIdentity} from '../src/protocol/artifact-download.js';
import {hostArtifactDownload,hostRequest} from '../src/service/client.js';
import {offlineHtmlPolicy} from './message-html-document.js';

const headers={
 'Content-Type':'text/html; charset=utf-8',
 'Content-Security-Policy':'sandbox allow-scripts; '+offlineHtmlPolicy,
 'X-Content-Type-Options':'nosniff',
 'Cache-Control':'no-store',
 'Referrer-Policy':'no-referrer',
 'Permissions-Policy':'camera=(), microphone=(), geolocation=(), display-capture=(), usb=(), serial=(), hid=(), bluetooth=(), payment=(), clipboard-read=(), clipboard-write=(), fullscreen=()',
};
const unavailable=()=>new Response('<!doctype html><meta charset="utf-8"><p>网页不可用，请关闭后重新预览。</p>',{status:404,headers});
type Ticket={source:ArtifactDownloadIdentity;expires:number;sha256:string;generation:number};

// A cross-origin frame cannot use desktop IPC. Hand out a short-lived, single
// navigation, never a filesystem URL or an endpoint that accepts a path.
export function htmlPreviews(root:string,now:()=>number=Date.now){
 const pending=new Map<string,Ticket>();
 let generation=0;
 return {
  clear(){generation++;pending.clear();},
  async prepare(input:unknown){
   const source=artifactDownloadIdentity(input);
   const current=generation;
   const {name,bytes,sha256}=await hostRequest(root,'kteam-main',artifactDownloadRoute+'?metadata=1&preview=html',source);
   if(current!==generation||typeof name!=='string'||!name.toLowerCase().endsWith('.html')||
    typeof bytes!=='number'||!Number.isSafeInteger(bytes)||bytes<1||bytes>maxArtifactDownloadBytes||
    typeof sha256!=='string'||!/^[a-f0-9]{64}$/.test(sha256))throw new KTeamError('message_html_unavailable',404);
   const time=now(),url='kteam-preview://page/'+randomBytes(32).toString('hex');
   for(const [key,ticket] of pending)if(ticket.expires<=time||pending.size>=16)pending.delete(key);
   pending.set(url,{source,expires:time+30000,sha256,generation});
   return {ok:true as const,url,name,bytes};
  },
  permits(url:string){
   const ticket=pending.get(url);
   return !!ticket&&ticket.expires>now();
  },
  async respond(request:Request){
   const ticket=pending.get(request.url);
   if(request.method!=='GET'||!ticket)return unavailable();
   pending.delete(request.url);
   if(ticket.expires<=now())return unavailable();
   try{
    // Host checks current membership and original file identity again here.
    const bytes=await hostArtifactDownload(root,ticket.source);
    if(generation!==ticket.generation||ticket.expires<=now()||createHash('sha256').update(bytes).digest('hex')!==ticket.sha256)return unavailable();
    return new Response(new Uint8Array(bytes),{headers});
   }catch{return unavailable();}
  },
 };
}
