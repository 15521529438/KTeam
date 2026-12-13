import type {RefreshOutcome} from './conversation-resume.js';

type WatchResult={cursor:string;changed:boolean;upstreamChanged:boolean};
type SyncActions={
 watch:(cursor?:string)=>Promise<WatchResult>;
 visible:()=>boolean;
 ready:()=>boolean;
 active:()=>boolean;
 connection:()=>Promise<boolean>;
 directory:()=>Promise<void>;
 inbox:()=>Promise<boolean|void>;
 room:(force:boolean)=>Promise<RefreshOutcome|undefined>;
};

/** One subscription per window, independent of navigation. A signal carries no
 * content. Reads always target the current session and the currently open room. */
export function startDesktopSync(actions:SyncActions){
 let stopped=false,watching=false,connected=false,cursor:string|undefined;
 let watchTimer:ReturnType<typeof setTimeout>|undefined;
 const visible=()=>!stopped&&actions.visible();
 // Each projection has at most one read and one trailing invalidation. A slow
 // directory must never hold a room update or an approval behind it.
 function projection(read:(force:boolean)=>Promise<number|void>,period:()=>number,minGap:number){
  let timer:ReturnType<typeof setTimeout>|undefined;
  let running=false,pending=false,forced=false,last=-Infinity;
  const schedule=(delay:number)=>{
   clearTimeout(timer);
   if(visible())timer=setTimeout(run,delay);
  };
  const run=async()=>{
   if(!visible()||running)return;
   running=true;pending=false;
   const force=forced;forced=false;last=performance.now();
   let retry:number|void;
   try{retry=await read(force);}catch{retry=2500;}
   running=false;
   if(pending)wake();
   else schedule(retry??period());
  };
  function wake(force=false){
   pending=true;forced||=force;
   if(!running)schedule(Math.max(0,minGap-(performance.now()-last)));
  }
  schedule(period());
  return {wake,clear:()=>clearTimeout(timer)};
 }
 const fast=()=>!connected||!actions.ready();
 const room=projection(async force=>{
  const result=await actions.room(force);
  if(result==='busy'){room.wake(force);return;}
  if(result==='offline')health.wake();
  if(result==='offline'||result==='error')return 2000;
 },()=>fast()||actions.active()?2000:15000,650);
 const inbox=projection(async()=>await actions.inbox()===false?2500:undefined,()=>fast()?2000:30000,1500);
 const directory=projection(()=>actions.directory(),()=>fast()?5000:30000,3500);
 const invalidate=(force=false)=>{room.wake(force);inbox.wake();directory.wake();};
 const health=projection(async()=>{
  const ready=actions.ready();
  if(!await actions.connection())return 3000;
  if(!ready)invalidate(true);
 },()=>fast()?5000:15000,1500);

 async function watch(){
  if(watching||!visible())return;
  watching=true;
  let delay=0;
  try{
   const result=await actions.watch(cursor);
   if(!result?.cursor||typeof result.changed!=='boolean')throw Error('desktop_watch_unavailable');
   const replaced=cursor!==undefined&&cursor.split(':')[0]!==result.cursor.split(':')[0];
   const recovering=(!connected&&cursor!==undefined)||replaced;
   if(replaced&&visible())health.wake();
   cursor=result.cursor;
   connected=true;
   if(visible()&&(result.changed||recovering))invalidate(result.upstreamChanged||recovering);
   // Limit resubscriptions during bursts. The cursor retains intervening writes.
   delay=result.changed?400:50;
  }catch{
   if(visible()){
    if(connected){health.wake();invalidate();}
    connected=false;
   }
   delay=5000;
  }finally{
   watching=false;
   if(visible())watchTimer=setTimeout(watch,delay);
  }
 }
 const clear=()=>{
  clearTimeout(watchTimer);
  room.clear();inbox.clear();directory.clear();health.clear();
 };
 void watch();
 return {
  resume(){
   if(!visible())return;
   clearTimeout(watchTimer);
   health.wake();invalidate(true);void watch();
  },
  pause:clear,
  stop(){stopped=true;clear();},
 };
}
