import {spawn} from 'node:child_process';

function launch(program:string){
 return spawn(program,['--voice-option'],{
  stdio:['pipe','pipe','ignore'],env:{HOME:process.env.HOME,PATH:'/usr/bin:/bin'}
 });
}

// The signed helper sends two fixed messages. No key data crosses into Electron.
export function voiceOption(program:string,unavailable:()=>void,start=launch){
 let child:ReturnType<typeof launch>|undefined;
 let open:(()=>void)|undefined,paused=false,epoch=0;
 let timer:ReturnType<typeof setTimeout>|undefined;
 function stop(){
  epoch++;clearTimeout(timer);
  const old=child;
  child=undefined;
  old?.stdin.end();
  old?.kill();
 }
 function listen(retry=true){
  if(!open||paused||child)return;
  let current:ReturnType<typeof launch>;
  try{current=child=start(program);}catch{
   const started=epoch;
   queueMicrotask(()=>{if(started===epoch)unavailable();});
   return;
  }
  let buffer='',ready=false;
  function failed(){
   if(current!==child)return;
   stop();
   if(retry)timer=setTimeout(()=>listen(false),400);
   else unavailable();
  }
  timer=setTimeout(failed,5000);
  current.once('error',failed);
  current.once('close',failed);
  current.stdin.on('error',failed);
  current.stdout.on('error',failed);
  current.stdout.setEncoding('utf8');
  current.stdout.on('data',(text:string)=>{
   if(current!==child)return;
   buffer+=text;
   if(buffer.length>64)return failed();
   let trigger=false;
   while(buffer.includes('\n')){
    const i=buffer.indexOf('\n'),event=buffer.slice(0,i);
    buffer=buffer.slice(i+1);
    if(!ready&&event==='ready'){ready=true;clearTimeout(timer);}
    else if(ready&&event==='open')trigger=true;
    else return failed();
   }
   if(buffer.length>5)return failed();
   if(trigger&&!paused)open?.();
  });
 }
 return {
  register(action:()=>void){
   if(open)return false;
   open=action;
   listen();
   return true;
  },
  unregister(){open=undefined;stop();},
  pause(){paused=true;stop();},
  resume(){paused=false;listen();}
 };
}
