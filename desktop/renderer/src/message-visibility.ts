// Share observation across the window of messages. Only fully visible rows
// need a dwell timer, and a blur or interrupted read starts the dwell over.
type Row={since:number;visible:boolean;read:()=>void;timer?:number};
const rows=new Map<Element,Row>();
let observer:IntersectionObserver|undefined;

function foreground(){
 return document.visibilityState==='visible'&&document.hasFocus();
}

function check(target:Element,row:Row){
 window.clearTimeout(row.timer);
 if(!row.visible||!foreground())return;
 row.timer=window.setTimeout(()=>{
  if(rows.get(target)===row&&target.isConnected&&row.visible&&foreground())row.read();
 },1000);
}

function refocus(){
 for(const [target,row] of rows)if(row.visible)check(target,row);
}

export function observeReading(target:Element,read:()=>void){
 if(!observer){
  observer=new IntersectionObserver(changes=>{
   for(const change of changes){
    const row=rows.get(change.target);
    if(!row||change.time<row.since)continue;
    const visible=change.intersectionRatio===1;
    if(row.visible===visible)continue;
    row.visible=visible;
    check(change.target,row);
   }
  },{threshold:1});
  document.addEventListener('visibilitychange',refocus);
  window.addEventListener('focus',refocus);
  window.addEventListener('blur',refocus);
 }
 const row:Row={since:performance.now(),visible:false,read};
 rows.set(target,row);
 observer.observe(target);
 return ()=>{
  window.clearTimeout(row.timer);
  if(rows.get(target)!==row)return;
  rows.delete(target);
  observer?.unobserve(target);
  if(rows.size)return;
  observer?.disconnect();
  observer=undefined;
  document.removeEventListener('visibilitychange',refocus);
  window.removeEventListener('focus',refocus);
  window.removeEventListener('blur',refocus);
 };
}
