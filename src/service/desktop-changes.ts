import {fields, KTeamError, record} from '../errors.js';

/** A wake-up hint only. Each reader still goes through the normal scoped APIs.
 * The cursor covers writes during a refresh as well as a replaced host. */
export class DesktopChanges {
 private writes=0;
 private closed=false;
 private flush?:ReturnType<typeof setTimeout>;
 private readonly waiters=new Set<()=>void>();
 constructor(private readonly instance:string,private readonly revision:()=>number){}
 private snapshot(){return this.instance+':'+this.revision()+':'+this.writes;}

 // Called inside SQLite triggers too. Never read the database until after commit.
 readonly notify=()=>{
  if(this.closed||!this.waiters.size||this.flush)return;
  this.flush=setTimeout(()=>{
   this.flush=undefined;
   for(const check of this.waiters)check();
  },100);
  this.flush.unref();
 };
 readonly upstreamWrite=()=>{this.writes++;this.notify();};

 async wait(value:unknown,signal:AbortSignal){
  const input=record(value);fields(input,['cursor']);
  const cursor=input.cursor;
  if(cursor!==undefined&&(typeof cursor!=='string'||!/^[-\da-f]{36}:\d{1,16}:\d{1,16}$/.test(cursor)))throw new KTeamError('desktop_cursor_invalid');
  if(this.closed)throw new KTeamError('host_closing',503);
  const current=this.snapshot();
  if(cursor===current&&!signal.aborted){
   if(this.waiters.size>=8)throw new KTeamError('desktop_watch_busy',429);
   await new Promise<void>(resolve=>{
    const finish=()=>{
     clearTimeout(timeout);
     this.waiters.delete(check);
     signal.removeEventListener('abort',finish);
     resolve();
    };
    const check=()=>{if(this.closed||cursor!==this.snapshot())finish();};
    const timeout=setTimeout(finish,15_000);
    this.waiters.add(check);
    signal.addEventListener('abort',finish,{once:true});
   });
  }
  if(this.closed)throw new KTeamError('host_closing',503);
  const next=this.snapshot();
  return {ok:true,cursor:next,changed:cursor!==undefined&&cursor!==next,
   upstreamChanged:typeof cursor==='string'&&(cursor.split(':')[0]!==this.instance||cursor.split(':')[2]!==String(this.writes))};
 }
 close(){
  this.closed=true;
  clearTimeout(this.flush);
  for(const check of this.waiters)check();
 }
}
