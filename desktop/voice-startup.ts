import {randomUUID} from 'node:crypto';
import {voiceAssistChoices} from './point-assist-access.js';

type Call=(path:string,value?:unknown)=>Promise<any>;
const route='/v1/screen-assist';

// Run once after the main window has loaded. This entry point is kept out
// of the renderer API. There is no window, microphone or transcript to send.
export function scheduleVoiceStartup(call:Call,idle:()=>boolean,delayMs=6000){
 let stopped=false,active=false;
 const id=randomUUID();
 const available=()=>!stopped&&idle();
 const start=async()=>{
  if(!available())return;
  const prefs=await call(route+'/preferences');
  if(!available()||!prefs.enabled||!prefs.continuous||!prefs.localModel?.enabled)return;
  const [{rooms},{bots}]=await Promise.all([call('/v1/teams'),call('/v1/bots')]);
  if(!available())return;
  const first=voiceAssistChoices(rooms,bots)[0];
  if(!first)return;
  active=true;
  try{
   await call(route,{action:'prepareLocal',id,roomId:first.roomId,botId:first.botId,expectedRevision:prefs.revision});
  }finally{active=false;}
 };
 const timer=setTimeout(()=>{void start().catch(()=>{});},delayMs);
 timer.unref();
 return ()=>{
  if(stopped)return;
  stopped=true;
  clearTimeout(timer);
  if(active)void call(route,{action:'cancelLocalPreparation',id}).catch(()=>{});
 };
}
