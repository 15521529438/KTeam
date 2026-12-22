import {execFile,spawn} from 'node:child_process';
import {basename,isAbsolute,join} from 'node:path';
import {promisify} from 'node:util';
import {z} from 'zod';

const nameSchema=z.string().max(128).normalize('NFKC').trim().min(1).max(64)
 .regex(/^(?!-)(?=.*[\p{L}\p{N}])[\p{L}\p{N}\p{M} +&()_-]+$/u);
const switchStamp=z.string().length(72).regex(/^switch1-[a-f0-9]{64}$/);
const captureSource=z.strictObject({
 pid:z.int().positive().max(0x7fffffff),window:z.int().positive().max(0xffffffff),
 stamp:z.string().max(256).regex(/^\d+\.\d+-[A-Za-z0-9+/]{20,128}={0,2}$/),
});
const switchSource=captureSource.extend({window:z.int().min(0).max(0xffffffff),stamp:switchStamp});
const sourceSchema=z.union([captureSource,switchSource]);
const bindingSchema=z.string().length(64).regex(/^[a-f0-9]+$/);
const lookup=z.union([
 z.strictObject({status:z.enum(['already','running','installed']),binding:bindingSchema,fullName:nameSchema.optional()}),
 z.strictObject({status:z.literal('suggestion'),fullName:nameSchema}),
 z.strictObject({status:z.enum(['notFound','ambiguous','blocked'])}),
]);
const outcome=z.strictObject({status:z.enum([
 'already','activated','launched','changed','takenOver','unknown','notFound','ambiguous','blocked',
])});

const run=promisify(execFile);
function program(){
 const resources=(process as NodeJS.Process&{resourcesPath?:string}).resourcesPath;
 if(process.platform==='darwin'&&resources&&isAbsolute(resources)&&basename(resources)==='Resources')
  return join(resources,'..','Helpers','KTeamPoint');
}

async function invoke(helper:string,args:string[],signal:AbortSignal):Promise<unknown>{
 const {stdout}=await run(helper,args,{signal,encoding:'utf8',shell:false,timeout:7_000,killSignal:'SIGKILL',maxBuffer:1024});
 if(!signal.aborted)return JSON.parse(stdout);
}

// Only the trusted desktop host calls this module. The native helper resolves
// the installation twice and binds the action to the original source window.
export const voiceApplication={
 async source(signal:AbortSignal):Promise<z.infer<typeof switchSource>|undefined>{
  const helper=program();
  if(!helper||signal.aborted)return;
  try{
   return switchSource.parse(await invoke(helper,['--assist-application-source'],signal));
  }catch{return;}
 },
 async check(name:string,signal:AbortSignal):Promise<z.infer<typeof lookup>>{
  const helper=program(),label=nameSchema.safeParse(name);
  if(!helper||!label.success||signal.aborted)return {status:'blocked'};
  try{
   return lookup.parse(await invoke(helper,['--assist-application-check',label.data],signal));
  }catch{return {status:'blocked'};}
 },
 async perform(name:string,source:z.infer<typeof sourceSchema>,binding:string,signal:AbortSignal):Promise<z.infer<typeof outcome>['status']>{
  const helper=program(),label=nameSchema.safeParse(name),window=sourceSchema.safeParse(source);
  if(!helper||!label.success||!window.success||!bindingSchema.safeParse(binding).success)return 'blocked';
  if(signal.aborted)return 'takenOver';
  const {pid,window:id,stamp}=window.data;
  try{
   return outcome.parse(await invoke(helper,['--assist-application',label.data,String(pid),String(id),stamp,binding],signal)).status;
  }catch{
   // Cancellation, timeout or invalid output may arrive after a dispatch.
   return 'unknown';
  }
 },
};

// Per foreground voice session. The native reader retains app names only.
// Neither an installation binding nor a launch result is cached here.
export function applicationSession(){
 function connect(helper:string){
  const child=spawn(helper,['--assist-application-index'],{stdio:['pipe','pipe','ignore'],shell:false});
  let pending:((value?:z.infer<typeof lookup>)=>void)|undefined;
  let buffer='',retired=false;
  const stop=()=>{
   if(retired)return;
   retired=true;
   if(reader?.child===child)reader=undefined;
   pending?.();
   child.stdin.destroy();
   if(child.exitCode===null&&child.signalCode===null)child.kill();
  };
  child.on('error',stop);child.once('exit',stop);
  child.stdin.on('error',stop);child.stdout.on('error',stop);
  child.stdout.setEncoding('utf8').on('data',(part:string)=>{
   buffer+=part;
   if(!pending||buffer.length>1024)return stop();
   const end=buffer.indexOf('\n');
   if(end<0)return;
   if(end!==buffer.length-1)return stop();
   try{
    const value=lookup.parse(JSON.parse(buffer));
    buffer='';
    pending(value);
   }catch{stop();}
  });
  function query(name:string,signal:AbortSignal){
   if(retired||signal.aborted)return;
   // The owner serializes turns. Never interpret a late line from an
   // interrupted lookup as the response to a different name.
   if(pending){stop();return;}
   return new Promise<z.infer<typeof lookup>|undefined>(resolve=>{
    const timeout=setTimeout(stop,1800).unref();
    pending=value=>{
     pending=undefined;
     signal.removeEventListener('abort',stop);
     clearTimeout(timeout);resolve(value);
    };
    signal.addEventListener('abort',stop,{once:true});
    try{child.stdin.write(JSON.stringify({name})+'\n');}catch{stop();}
   });
  }
  return {child,query,stop};
 }
 let reader:ReturnType<typeof connect>|undefined,closed=false;
 const prepare=()=>{
  const helper=program();
  if(!closed&&helper&&!reader){
   try{reader=connect(helper);}catch{return;}
  }
  return reader;
 };
 return {...voiceApplication,prepare(){prepare();},close(){closed=true;reader?.stop();},
  async check(name:string,signal:AbortSignal):Promise<z.infer<typeof lookup>>{
   const label=nameSchema.safeParse(name);
   if(closed||signal.aborted||!label.success)return {status:'blocked'};
   const match=await prepare()?.query(label.data,signal);
   if(closed||signal.aborted)return {status:'blocked'};
   // Only a read may fall back to the independent one-shot resolver.
   return match??voiceApplication.check(label.data,signal);
  }};
}
