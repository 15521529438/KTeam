import {spawn,type ChildProcessByStdio} from 'node:child_process';
import type {Writable} from 'node:stream';
import type {StreamWindow} from './assist-stream.js';
import type {Guide} from './voice-guidance.js';

type Helper=ChildProcessByStdio<Writable,null,null>;

// An output-only channel. Neither its lifecycle nor its text supplies an
// approval, a control identifier, or a route back to the driver.
export class AssistGuide{
 private child?:Helper;
 private timer?:NodeJS.Timeout;
 constructor(private program:string,private ref:StreamWindow){}
 show(value:Guide){
  this.close();
  const {pid,window,stamp,bundle,x,y,width,height}=this.ref;
  try{
   const child=this.child=spawn(this.program,['--assist-guide',String(pid),String(window)],
    {stdio:['pipe','ignore','ignore']});
   const stop=()=>{if(child===this.child)this.close();};
   child.on('error',stop);
   child.on('close',stop);
   child.stdin.on('error',stop);
   const bind={kind:'bind',stamp,bundle,x,y,width,height,frontTitle:this.ref.frontTitle};
   child.stdin.write(JSON.stringify(bind)+'\n'+JSON.stringify(value)+'\n');
   this.timer=setTimeout(stop,value.kind==='answer'?11000:value.text?5500:4000).unref();
  }catch{this.close();}
 }
 close(){
  clearTimeout(this.timer);
  this.timer=undefined;
  const child=this.child;
  this.child=undefined;
  if(!child)return;
  child.stdin.destroy();
  if(child.exitCode===null&&child.signalCode===null)child.kill();
 }
}
