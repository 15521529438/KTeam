type Binary={command:string;version:string};
type Connection={close():Promise<void>};
const check=(signal:AbortSignal)=>{if(signal.aborted)throw Error('assist_cancelled');};

// Only the transport and its last checked image digest may survive a sample.
// Authority, window state and element tokens are resolved again on every read.
export class AssistDriver<C extends Connection>{
 private tail=Promise.resolve();
 private owner?:object;
 private selection=new AbortController();
 private current?:Binary&{client:C;expired?:boolean};
 private disarm?:()=>void;

 constructor(private connect:(command:string,signal:AbortSignal,version:string)=>Promise<C>,private idleMs=15000){}

 private enqueue<T>(run:()=>Promise<T>){
  const result=this.tail.then(run);
  this.tail=result.then(()=>{},()=>{});
  return result;
 }
 private async release(){
  this.disarm?.();
  const current=this.current;
  this.current=undefined;
  await current?.client.close().catch(()=>{});
 }
 reset(){
  this.owner=undefined;
  this.disarm?.();
  this.selection.abort();
  this.selection=new AbortController();
  return this.enqueue(()=>this.release());
 }

 run<T extends {frame:{png:Buffer}|undefined}>(owner:object,signal:AbortSignal,authorize:(active:AbortSignal)=>Promise<Binary>,
  sample:(client:C,active:AbortSignal)=>Promise<T>){
  if(this.owner&&this.owner!==owner)void this.reset();
  this.owner=owner;
  const active=AbortSignal.any([signal,this.selection.signal]);
  return this.enqueue(async()=>{
   this.disarm?.();
   try{
    check(active);
    const {command,version}=await authorize(active);
    check(active);
    if(this.current&&(this.current.expired||this.current.command!==command||this.current.version!==version))await this.release();
    check(active);
    if(!this.current)this.current={command,version,client:await this.connect(command,active,version)};
    check(active);
    const current=this.current;
    const result=await sample(current.client,active);
    if(active.aborted){result.frame?.png.fill(0);throw Error('assist_cancelled');}
    // A previous turn may end with another read already waiting in the queue.
    // Retire only its connection, never the new turn's authorization.
    const expire=()=>{
     current.expired=true;
     void this.enqueue(async()=>{if(this.current===current)await this.release();});
    };
    const idle=setTimeout(expire,this.idleMs).unref();
    active.addEventListener('abort',expire,{once:true});
    this.disarm=()=>{
     this.disarm=undefined;
     clearTimeout(idle);
     active.removeEventListener('abort',expire);
    };
    return result;
   }catch(error){
    await this.release();
    throw error;
   }
  });
 }
}
