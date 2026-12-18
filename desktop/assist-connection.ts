import type {Client} from '@modelcontextprotocol/client';
import {execFile} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {lstat,readdir,realpath} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {isDeepStrictEqual,promisify} from 'node:util';
import {findCuaDriver,parseCuaPermissions} from '../src/service/cua-driver.js';

export const treeBudget=6000;
type Item=Record<string,unknown>;
const record=(value:unknown):value is Item=>!!value&&typeof value==='object'&&!Array.isArray(value);
const fail=(code='assist_capture'):never=>{throw Error(code);};
const check=(signal:AbortSignal)=>{if(signal.aborted)fail('assist_cancelled');};
const exec=promisify(execFile);

async function verifySignature(command:string,signal:AbortSignal){
 check(signal);
 try{
  await exec('/usr/bin/codesign',['--verify','--strict',
   '-R=identifier "com.trycua.driver" and anchor apple generic and certificate leaf[subject.OU] = "YCK386LBJ7"',command],
   {signal,timeout:5000,maxBuffer:512*1024});
 }catch{check(signal);fail();}
}

// Strict signature verification belongs to process launch. Before reusing
// that process check every member of its bundle, including the resource seal.
// A link, special file or large bundle falls back to a full verification.
export async function driverVersion(command:string,signal:AbortSignal){
 check(signal);
 const root=dirname(dirname(dirname(command)));
 const paths=[root];
 const digest=createHash('sha256');
 for(let i=0;i<paths.length;i++){
  check(signal);
  const path=paths[i]!;
  const info=await lstat(path,{bigint:true});
  if(info.isDirectory()){
   const entries=await readdir(path);
   if(entries.length+paths.length>128)return;
   for(const entry of entries.sort())paths.push(join(path,entry));
  }else if(!info.isFile())return;
  else if(process.platform==='win32'){
   // Consecutive same-size writes can share all NTFS timestamps. Keep
   // content boundaries explicit and bound memory while reading the file.
   const contents=createHash('sha256');
   try{
    for await(const bytes of createReadStream(path,{signal}))contents.update(bytes);
   }catch(error){check(signal);throw error;}
   digest.update(contents.digest());
  }
  digest.update(path).update('\0').update([info.dev,info.ino,info.size,info.ctimeNs,info.mtimeNs,info.mode,info.nlink].join(':')).update('\0');
 }
 return digest.digest('hex');
}

async function identity(command:string,signal:AbortSignal){
 const file=await lstat(command,{bigint:true});
 if(!file.isFile())return fail('assist_unavailable');
 const version=await driverVersion(command,signal);
 if(version)return version;
 return 'full:'+[file.dev,file.ino,file.size,file.ctimeNs,file.mtimeNs].join(':');
}

async function assertVersion(command:string,version:string,signal:AbortSignal){
 check(signal);
 const current=await identity(command,signal).catch(()=>undefined);
 check(signal);
 if(current!==version)fail('assist_changed');
}

export async function driver(signal:AbortSignal){
 check(signal);
 if(process.platform!=='darwin')return fail('assist_unavailable');
 const command=await realpath(findCuaDriver()).catch(()=>fail('assist_unavailable'));
 if(!command.endsWith('/CuaDriver.app/Contents/MacOS/cua-driver'))return fail('assist_unavailable');
 const version=await identity(command,signal).catch(()=>{check(signal);return fail('assist_unavailable');});
 if(version.startsWith('full:')){
  await verifySignature(command,signal);
  await assertVersion(command,version,signal);
 }
 check(signal);
 return {command,version};
}

type Catalog=Awaited<ReturnType<Client['listTools']>>['tools'];
type ToolClient=Pick<Client,'listTools'|'callTool'>&{
 assertCurrent:(signal:AbortSignal)=>Promise<void>;
 catalog?:Catalog;
 startSession?:(signal:AbortSignal)=>Promise<void>;
 prepareMotion?:(signal:AbortSignal)=>Promise<void>;
 receiptReader?:(pid:number,windowId:number,signal:AbortSignal,depth?:number)=>Promise<Item|undefined>;
 receiptTree?:(pid:number,windowId:number,signal:AbortSignal)=>Promise<Item|undefined>;
};

const sessionTools=['start_session','end_session','set_agent_cursor_motion','get_window_state','check_permissions','get_recording_state','run_steps'];

type Transport=Pick<Client,'listTools'|'callTool'|'close'>;
type OpenReader=(signal:AbortSignal)=>Promise<Transport>;

function receiptData(data:unknown,pid:number,windowId:number){
 if(!record(data)||data.pid!==pid||data.window_id!==windowId||data.screenshot_file_path||data.since!=null||data.query!=null||data.diff!=null||
    data.since_status!=null||data.truncation_reason||data.ax_host_window_id!=null||
    data.returned_element_count!==undefined&&data.returned_element_count!==data.total_element_count)return fail();
 return data;
}

// This process has its own stdio queue. It inherits only the expected schema,
// never a grant or an action token. No cursor, start_session or recursive warmup.
function readOnlyClient(raw:Transport,catalog:Catalog,assertCurrent:ToolClient['assertCurrent']){
 const session='kr-'+randomUUID().slice(0,18);
 const reader:ToolClient={
  assertCurrent,catalog:structuredClone(catalog),
  listTools:raw.listTools.bind(raw),
  callTool:({name,arguments:args},options)=>{
   if(!['check_permissions','get_recording_state','get_window_state'].includes(name))return fail('assist_changed');
   const toolDefinition=reader.catalog?.find(t=>t.name===name);
   if(!toolDefinition)return fail('assist_changed');
   return raw.callTool({name,arguments:{...args,session}},{...options,toolDefinition});
  }
 };
 return reader;
}

// A short visible glide only belongs to our private transport. The wrapper
// adds the label synchronously, including to the final run_steps call.
export function bindAssistTools(client:Transport,assertCurrent:ToolClient['assertCurrent'],openReader?:OpenReader){
 let session:string|undefined,reader:string|undefined,closed=false;
 let click:{pid:unknown;window:unknown}|undefined;
 const lifetime=new AbortController();
 let warming:Promise<Transport|undefined>|undefined;
 const consume=(pid:number,windowId:number)=>{
  const target=click;
  click=undefined;
  if(closed||!session||!target||target.pid!==pid||target.window!==windowId||
     !Number.isSafeInteger(pid)||pid<=0||!Number.isSafeInteger(windowId)||windowId<=0)fail('assist_changed');
 };
 const warm=(args:Item)=>{
  const catalog=tools.catalog;
  const {pid,window_id:windowId}=args;
  if(!openReader||!session||!tools.receiptTree||!catalog||warming||args.tree_format!=='elements'||args.include_screenshot!==false||
     args.max_elements!==2000||args.query!=null||args.since!=null||args.max_depth!=null||
     typeof pid!=='number'||!Number.isSafeInteger(pid)||pid<=0||typeof windowId!=='number'||!Number.isSafeInteger(windowId)||windowId<=0)return;
  warming=openReader(lifetime.signal).then(raw=>{
   if(closed)return raw;
   const isolated=readOnlyClient(raw,catalog,assertCurrent);
   tools.receiptReader=async(p,w,signal,depth)=>{
    consume(p,w);
    const active=AbortSignal.any([signal,lifetime.signal]);
    check(active);
    if(p!==pid||w!==windowId)fail('assist_changed');
    const call=await guardTools(isolated,active);
    const limit=isolated.catalog?.find(t=>t.name==='get_window_state')?.inputSchema.properties?.max_depth;
    const bounded=depth!==undefined&&Number.isSafeInteger(depth)&&depth>=2&&depth<=8&&
     record(limit)&&(limit.type==='number'||limit.type==='integer')&&
     (limit.minimum===undefined||typeof limit.minimum==='number'&&limit.minimum<=depth);
    const result=await call('get_window_state',{pid,window_id:windowId,tree_format:'elements',max_elements:2000,
     include_screenshot:false,timeout_ms:treeBudget,...(bounded?{max_depth:depth}:{})});
    check(active);
    await isolated.assertCurrent(active);
    check(active);
    if(bounded&&result.data.pid===pid&&result.data.window_id===windowId&&result.data.truncated===true&&
       result.data.truncation_reason==='max_depth')return;
    const data=receiptData(result.data,pid,windowId);
    if(data.truncated!==false||data.degraded_reason||data.degraded===true||data.observations_truncated===true||
       !Array.isArray(data.elements)||data.elements.length!==data.total_element_count||
       data.elements.length>2000||data.tree_diff!=null||data.error||data.isError)return fail();
    // Even a complete response to a bounded query is a projection. It
    // cannot establish absence or supply input tokens to another action.
    if((bounded||data.elements_complete!==true)&&(
       !data.elements.length||data.tree_format!=='elements'||typeof data.snapshot_id!=='string'||!data.snapshot_id||
       data.element_count!==data.elements.length||data.returned_element_count!==data.elements.length||
       data.elements.some((row,i)=>!record(row)||row.element_index!==i)))return;
    return bounded?{...data,elements_complete:false}:data;
   };
   return raw;
  },error=>{
   // A missing auxiliary process leaves the original guarded path intact.
   if(!closed&&error instanceof Error&&['assist_changed','assist_cancelled'].includes(error.message))
    tools.receiptReader=async(p,w)=>{consume(p,w);throw error;};
   return undefined;
  });
 };
 const tools:ToolClient={
  assertCurrent,
  listTools:client.listTools.bind(client),
  callTool:(params,options)=>{
   if(closed)throw Error('assist_cancelled');
   // listTools(refresh) invalidates the SDK's whole validator index.
   // Supply the exact revalidated definition so only this tool is checked,
   // reusing the SDK validator without retrying a header mismatch.
   const toolDefinition=tools.catalog?.find(t=>t.name===params.name);
   if(!toolDefinition)return fail('assist_changed');
   if(params.name==='run_steps'){
    const args=params.arguments;
    click=args&&Array.isArray(args.steps)&&args.steps.length===1&&record(args.steps[0])&&args.steps[0].tool==='click'?
     {pid:args.pid,window:args.window_id}:undefined;
   }else if(params.name==='get_window_state'){
    click=undefined;
    if(params.arguments)warm(params.arguments);
   }
   return client.callTool(session?{...params,arguments:{...params.arguments,session}}:params,{...options,toolDefinition});
  },
  async startSession(signal){
   if(session)return;
   const properties=(name:string)=>tools.catalog?.find(t=>t.name===name)?.inputSchema.properties;
   const motion=properties('set_agent_cursor_motion');
   const timing=motion?.timing,glide=motion?.glide_duration_ms,dwell=motion?.dwell_after_click_ms;
   if(!record(timing)||timing.type!=='string'||!Array.isArray(timing.enum)||!timing.enum.includes('fixed')||
      !record(glide)||glide.type!=='number'||!record(dwell)||dwell.type!=='number'||
      !sessionTools.every(name=>{
       const field=properties(name)?.session;
       return record(field)&&field.type==='string';
      }))return;
   check(signal);
   session='kt-'+randomUUID().slice(0,18);
   const opened=await tools.callTool({name:'start_session',arguments:{}},{signal,timeout:3000});
   if(opened.isError)fail();
   // Snapshots invalidate tokens within a session. Never let the read-only
   // path borrow the action label or accept a tool name from its caller.
   tools.receiptTree=async(pid,windowId,active)=>{
    check(active);
    consume(pid,windowId);
    const toolDefinition=tools.catalog?.find(t=>t.name==='get_window_state');
    if(!toolDefinition)return fail('assist_changed');
    reader??='kr-'+randomUUID().slice(0,18);
    const result=await client.callTool({name:'get_window_state',arguments:{
     session:reader,pid,window_id:windowId,tree_format:'elements',max_elements:2000,
     include_screenshot:false,timeout_ms:treeBudget
    }},{signal:active,timeout:treeBudget+2500,toolDefinition});
    check(active);
    if(result.isError)return;
    return receiptData(result.structuredContent,pid,windowId);
   };
   // A refused cosmetic setting keeps the private session's default.
   tools.prepareMotion=async active=>{
    tools.prepareMotion=undefined;
    // The window guide has already animated the destination. Don't
    // replay a second animation on dispatch. A zero glide selects the
    // driver's long default, so use its smallest nonzero interval.
    const effects=motion?.effects;
    const flags=record(effects)&&record(effects.properties)?effects.properties:undefined;
    const supported=['squish','ripple'].every(key=>{
     const option=flags?.[key];
     return record(option)&&Array.isArray(option.enum)&&option.enum.includes('off');
    });
    const args={timing:'fixed',glide_duration_ms:1,dwell_after_click_ms:0,
     ...(supported?{effects:{squish:'off',ripple:'off'}}:{})};
    await tools.callTool({name:'set_agent_cursor_motion',arguments:args},{signal:active,timeout:3000});
    check(active);
    const overlay=properties('set_agent_cursor_enabled');
    if(record(overlay?.session)&&overlay.session.type==='string'&&record(overlay.enabled)&&overlay.enabled.type==='boolean'){
     // KTeam draws the pointer itself. Only suppress the duplicate cursor
     // on this private session. Older drivers retain the short glide.
     await tools.callTool({name:'set_agent_cursor_enabled',arguments:{enabled:false}},{signal:active,timeout:3000});
     check(active);
    }
   };
  },
 };
 return {client:tools,async close(){
  if(closed)return;
  closed=true;
  lifetime.abort();
  try{
   const toolDefinition=tools.catalog?.find(t=>t.name==='end_session');
   const stop=async(label:string)=>{
    if((await client.callTool({name:'end_session',arguments:{session:label}},{timeout:1500,toolDefinition})).isError)fail();
   };
   try{if(reader)await stop(reader);}finally{if(session)await stop(session);}
  }finally{try{await client.close();}finally{await (await warming)?.close();}}
 }};
}

export async function connectDriver(command:string,signal:AbortSignal,version:string,allowReader=true){
 const main=await connectTransport(command,signal,version);
 return bindAssistTools(main,active=>assertVersion(command,version,active),
  allowReader?active=>connectTransport(command,active,version):undefined);
}

async function connectTransport(command:string,signal:AbortSignal,version:string){
 const [{Client},{StdioClientTransport}]=await Promise.all([import('@modelcontextprotocol/client'),import('@modelcontextprotocol/client/stdio')]);
 await verifySignature(command,signal);
 await assertVersion(command,version,signal);
 check(signal);
 const client=new Client({name:'kteam-screen-assist',version:'1.0.0'},{capabilities:{}});
 const transport=new StdioClientTransport({command,args:['mcp'],stderr:'ignore',maxBufferSize:10*1024*1024});
 try{
  await client.connect(transport,{signal,timeout:5000});
  await assertVersion(command,version,signal);
  return client;
 }catch(error){
  await client.close().catch(()=>{});
  check(signal);
  if(error instanceof Error&&error.message==='assist_changed')throw error;
  return fail();
 }
}

// Never cache grants. Ask the process doing the work, with prompting and
// direct capture explicitly disabled. Re-read its tools on every sample.
async function capabilities(client:ToolClient,signal:AbortSignal,afterDispatch?:Promise<unknown>){
 check(signal);
 const {tools}=await client.listTools(undefined,{signal,timeout:3000,cacheMode:'refresh'});
 const used=tools.filter(t=>t.name==='click'||t.name==='set_value'||t.name==='set_agent_cursor_enabled'||sessionTools.includes(t.name))
  .sort((a,b)=>a.name.localeCompare(b.name));
 if(new Set(used.map(t=>t.name)).size!==used.length)return fail();
 const prior=client.catalog;
 if(prior&&!isDeepStrictEqual(used,prior))return fail('assist_changed');
 const properties=(name:string)=>used.find(t=>t.name===name)?.inputSchema.properties;
 const window=properties('get_window_state');
 if(!window||!['display_only','pid','window_id','include_accessibility_tree','include_screenshot','max_dimension'].every(k=>Object.hasOwn(window,k)))return fail();
 const permission=properties('check_permissions');
 if(!record(permission?.prompt)||permission.prompt.type!=='boolean')return fail('assist_permission');
 const supportsNoWait=(name:'click'|'set_value')=>{
  const wait=properties(name)?.post_action_wait;
  return record(wait)&&wait.type==='string'&&Array.isArray(wait.enum)&&wait.enum.includes('none');
 };
 const fastClick=supportsNoWait('click'),fastEntry=supportsNoWait('set_value');
 if(!prior){
  client.catalog=structuredClone(used);
  await client.startSession?.(signal);
 }
 check(signal);
 // Only the catalog refresh may overlap an already submitted click. The
 // permission, binary and recording probes still run after its success.
 if(afterDispatch){await afterDispatch;check(signal);}
 const probe=permission.probe_direct_capture;
 if(probe!==undefined&&(!record(probe)||probe.type!=='boolean'))return fail('assist_permission');
 const options=probe===undefined?{prompt:false}:{prompt:false,probe_direct_capture:false};
 const result=await client.callTool({name:'check_permissions',arguments:options},{signal,timeout:5000});
 const status=parseCuaPermissions(JSON.stringify(result.structuredContent));
 if(result.isError||!status.accessibility||!status.screenRecording)return fail('assist_permission');
 await client.assertCurrent(signal);
 return {fastClick,fastEntry};
}

export async function guardTools(client:ToolClient,signal:AbortSignal,afterDispatch?:Promise<unknown>){
 type Read='get_window_state'|'get_recording_state';
 const read=async(name:Read,args:Item)=>{
  check(signal);
  const timeout=name==='get_recording_state'?5000:args.include_screenshot===false?treeBudget+2500:6500;
  const response=await client.callTool({name,arguments:args},{signal,timeout});
  const data=response.structuredContent;
  if(response.isError||!record(data)||data.screenshot_file_path)return fail();
  return {data,content:response.content};
 };
 const {fastClick,fastEntry}=await capabilities(client,signal,afterDispatch);
 const observe=client.catalog?.find(tool=>tool.name==='run_steps')?.inputSchema.properties?.observe;
 const tree=client.catalog?.find(tool=>tool.name==='get_window_state')?.inputSchema.properties;
 const fullObservation=fastClick&&record(observe)&&observe.type==='object'&&!!tree&&
  ['tree_format','max_elements','include_screenshot','timeout_ms','since'].every(k=>Object.hasOwn(tree,k));
 if((await read('get_recording_state',{})).data.enabled!==false)return fail();
 check(signal);
 await client.prepareMotion?.(signal);
 check(signal);
 // A long observation or approval must not carry old privileges to input.
 const call=async(name:Read,args:Item)=>{
  if(name==='get_recording_state')await capabilities(client,signal);
  return read(name,args);
 };
 const limit=tree?.max_depth;
 const toolbarObservation=fullObservation&&record(limit)&&(limit.type==='integer'||limit.type==='number')&&
  (limit.minimum===undefined||typeof limit.minimum==='number'&&limit.minimum<=2)&&
  (limit.maximum===undefined||typeof limit.maximum==='number'&&limit.maximum>=2);
 return Object.assign(call,{fastClick,fastEntry,fullObservation,toolbarObservation});
}
