// A renderer-wide hint for the button. Never retain settings or authorize capture here.
export function createVoiceAvailability(events:EventTarget,read:()=>Promise<boolean>){
 const listeners=new Set<()=>void>();
 let enabled=false,dirty=true,loading=false,watching=false;
 async function refresh(){
  if(!dirty||loading||!listeners.size)return;
  loading=true;dirty=false;
  let next:boolean|undefined;
  try{next=await read();}catch{/* Retry on the next subscription, save or focus. */}
  loading=false;
  // A save or focus during the request invalidated its result.
  if(dirty){void refresh();return;}
  if(next===undefined){dirty=true;return;}
  if(next===enabled)return;
  enabled=next;
  for(const notify of listeners)notify();
 }
 function invalidate(){dirty=true;void refresh();}
 return {
  getSnapshot:()=>enabled,
  subscribe(notify:()=>void){
   if(!watching){
    // Keep invalidations even when no room is open, but defer reads until needed.
    events.addEventListener('focus',invalidate);
    events.addEventListener('kteam:integration-settings-saved',invalidate);
    watching=true;
   }
   listeners.add(notify);
   void refresh();
   return ()=>{listeners.delete(notify);};
  }
 };
}
