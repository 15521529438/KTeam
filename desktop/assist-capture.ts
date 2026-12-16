import {actionStep,describeAction,voiceSurface,type VoiceAction,type VoiceSurface} from './voice-controls.js';
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {realpath,stat} from 'node:fs/promises';
import type {Client} from '@modelcontextprotocol/client';
import {AssistDriver} from './assist-driver.js';
import {join} from 'node:path';
import type {AssistBox} from '../src/protocol/screen-assist.js';
import {findCuaDriver,parseCuaPermissions} from '../src/service/cua-driver.js';

export type AssistFrame={png:Buffer;width:number;height:number};
type Region={crop?:AssistBox;masks?:AssistBox[]};
type WindowRef={
 pid:number;window:number;bundle:string;stamp:string;app:string;frontmost?:boolean;
 x:number;y:number;width:number;height:number;document?:string;
};
type Item=Record<string,unknown>;
const limit=4*1024*1024;
const dimension=1152;
const record=(value:unknown):value is Item=>!!value&&typeof value==='object'&&!Array.isArray(value);
const fail=(code='assist_capture'):never=>{throw Error(code);};
const check=(signal?:AbortSignal)=>{if(signal?.aborted)fail('assist_cancelled');};
const pointProgram=()=>join((process as NodeJS.Process&{resourcesPath?:string}).resourcesPath??'','..','Helpers','KTeamPoint');

function pixels(box:AssistBox,width:number,height:number,mask:boolean){
 if(!box||![box.x,box.y,box.w,box.h].every(Number.isFinite)||box.x<0||box.y<0||box.w<=0||box.h<=0||
    box.x+box.w>1+Number.EPSILON||box.y+box.h>1+Number.EPSILON)return fail('assist_invalid');
 const start=mask?Math.floor:Math.ceil,end=mask?Math.ceil:Math.floor;
 const left=start(width*box.x),top=start(height*box.y);
 const right=Math.min(width,end(width*(box.x+box.w))),bottom=Math.min(height,end(height*(box.y+box.h)));
 if(left>=right||top>=bottom)return fail('assist_invalid');
 return {left,top,right,bottom};
}

/** Crop inward and mask outward. Always generate new opaque pixels and a metadata-free PNG. */
export async function redactAssistFrame(frame:AssistFrame,{crop,masks=[]}:Region,signal?:AbortSignal):Promise<AssistFrame>{
 check(signal);
 const {width,height,png}=frame;
 if(!Array.isArray(masks)||masks.length>32||!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||
    width<=0||height<=0||width>dimension||height>dimension||!Buffer.isBuffer(png)||png.length>6*1024*1024||
    !png.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))return fail('assist_invalid');
 const area=crop===undefined?{left:0,top:0,right:width,bottom:height}:pixels(crop,width,height,false);
 const boxes=masks.map(m=>pixels(m,width,height,true));
 const size={width:area.right-area.left,height:area.bottom-area.top};
 const {default:sharp}=await import('sharp');
 check(signal);
 const image=sharp(png,{limitInputPixels:dimension*dimension,failOn:'error'});
 const meta=await image.metadata().catch(()=>fail());
 if(meta.format!=='png'||meta.width!==width||meta.height!==height||(meta.pages??1)!==1)return fail();
 check(signal);
 const data=await image.extract({...size,left:area.left,top:area.top}).flatten({background:'#fff'}).toColourspace('srgb')
   .raw().toBuffer().catch(()=>fail());
 try{
  if(data.length!==size.width*size.height*3)fail();
  for(const box of boxes){
   const left=Math.max(area.left,box.left)-area.left,right=Math.min(area.right,box.right)-area.left;
   if(left>=right)continue;
   for(let y=Math.max(box.top,area.top);y<Math.min(area.bottom,box.bottom);y++){
    const base=(y-area.top)*size.width;
    data.fill(0,3*(base+left),3*(base+right));
   }
  }
  check(signal);
  const output=await sharp(data,{raw:{...size,channels:3}}).png().toBuffer().catch(()=>fail());
  if(signal?.aborted||output.length>=limit){output.fill(0);check(signal);fail();}
  return {png:output,...size};
 }finally{data.fill(0);}
}

function run(program:string,args:string[],signal:AbortSignal|undefined,input?:Buffer){
 check(signal);
 return new Promise<string>((resolve,reject)=>{
  const child=execFile(program,args,{signal,timeout:input?8000:5000,maxBuffer:512*1024,encoding:'utf8'},(error,out)=>{
   if(error||signal?.aborted)reject(Error(signal?.aborted?'assist_cancelled':'assist_capture'));
   else resolve(out);
  });
  child.stdin?.on('error',()=>reject(Error('assist_capture')));
  child.stdin?.end(input);
 });
}

async function point(helper:string,args:string[],signal?:AbortSignal,input?:Buffer):Promise<Item>{
 if(process.platform!=='darwin'||!helper.startsWith('/'))return fail('assist_unavailable');
 try{
  const reply=JSON.parse(await run(helper,['--assist',...args],signal,input));
  if(!record(reply)||reply.failed)fail();
  return reply;
 }catch{check(signal);return fail(input?'assist_ocr':'assist_capture');}
}

const sensitive=/(?:验证码|驗證碼|动态口令|短信口令|密码|密碼|付款|收款码|支付|轉帳|转账|安全码|银行卡号|安全性与隐私|隐私与安全性|系统授权|请求访问|想要访问|\b(?:passwords?|passcode|passkey|verification code|security code|one[- ]time (?:code|pin|password)|card number|cvv|pay now|payment|confirm transfer|privacy & security|would like to access)\b)/iu;

function sensitiveText(value:unknown){
 if(typeof value!=='string')return false;
 const normalized=value.normalize('NFKC').replace(/\p{Cf}/gu,'').replace(/\s+/gu,' ');
 return sensitive.test(normalized)||sensitive.test(normalized.replace(/(\p{Script=Han}) (?=\p{Script=Han})/gu,'$1'));
}

async function recognized(frame:AssistFrame,signal?:AbortSignal){
 const {text}=await point(pointProgram(),['ocr'],signal,frame.png);
 if(typeof text!=='string')return fail('assist_ocr');
 if(sensitiveText(text))return fail();
 return text.trim();
}
export async function getAssistText(frame:AssistFrame,signal?:AbortSignal):Promise<string>{
 const text=await recognized(frame,signal);
 if(!text)return fail('assist_ocr');
 return text;
}

// Model coordinates are never used. A unique text match in the final, visible preview
// is required even if the original capture had an unambiguous match before masking.
export function matchAssistAnchor(lines:unknown,anchor:string):AssistBox|undefined{
 if(!Array.isArray(lines)||!anchor.trim()||anchor.length>128)return;
 const normalize=(text:string)=>text.normalize('NFC').trim().replace(/\s+/gu,' ');
 const label=normalize(anchor);
 const matches=lines.filter(row=>record(row)&&typeof row.text==='string'&&normalize(row.text)===label);
 if(matches.length!==1)return;
 const {x,y,w,h,confidence}=matches[0];
 if(![x,y,w,h,confidence].every(Number.isFinite)||confidence<0.5||x<0||y<0||w<=0||h<=0||x+w>1||y+h>1)return;
 return {x,y,w,h};
}
export async function getAssistAnchor(frame:AssistFrame,anchor:string,signal?:AbortSignal){
 const result=await point(pointProgram(),['ocr'],signal,frame.png);
 if(typeof result.text!=='string'||sensitiveText(result.text))return;
 return matchAssistAnchor(result.lines,anchor);
}

async function windows(args:string[],signal?:AbortSignal){
 const value=await point(pointProgram(),args,signal);
 if(!Array.isArray(value.windows))return fail();
 return value.windows.filter((row):row is WindowRef=>record(row)&&typeof row.bundle==='string'&&!!row.bundle&&
  typeof row.stamp==='string'&&!!row.stamp&&typeof row.app==='string'&&row.app.length<=128&&!/[\p{C}]/u.test(row.app)&&
  Number.isSafeInteger(row.pid)&&Number(row.pid)>0&&Number.isSafeInteger(row.window)&&Number(row.window)>0&&
  [row.width,row.height,row.x,row.y].every(Number.isFinite)&&Number(row.width)>0&&Number(row.height)>0&&
  (!row.document||typeof row.document==='string'));
}

function sameFrame(bounds:unknown,ref:WindowRef){
 return record(bounds)&&bounds.x===ref.x&&bounds.y===ref.y&&bounds.width===ref.width&&bounds.height===ref.height;
}

async function verify(ref:WindowRef,bind:boolean|'control',signal:AbortSignal){
 const rows=await windows([bind==='control'?'controlCheck':bind?'bind':'check',String(ref.pid),String(ref.window)],signal);
 const row=rows[0];
 if(rows.length!==1||!row||row.pid!==ref.pid||row.window!==ref.window||row.stamp!==ref.stamp||row.bundle!==ref.bundle||
    !sameFrame(row,ref)||(ref.document&&ref.document!==row.document))return fail('assist_changed');
 return row;
}

async function driver(signal:AbortSignal){
 if(process.platform!=='darwin')return fail('assist_unavailable');
 const command=await realpath(findCuaDriver()).catch(()=>fail('assist_unavailable'));
 if(!command.endsWith('/CuaDriver.app/Contents/MacOS/cua-driver'))return fail('assist_unavailable');
 const fingerprint=async()=>{
  const {dev,ino,ctimeNs,size}=await stat(command,{bigint:true}).catch(()=>fail('assist_unavailable'));
  return [dev,ino,ctimeNs,size].join(':');
 };
 const version=await fingerprint();
 await run('/usr/bin/codesign',['--verify','--strict','-R=identifier "com.trycua.driver" and anchor apple generic and certificate leaf[subject.OU] = "YCK386LBJ7"',command],signal);
 const status=parseCuaPermissions(await run(command,['permissions','status','--json'],signal));
 if(!status.accessibility||!status.screenRecording)return fail('assist_permission');
 if(version!==await fingerprint())return fail('assist_changed');
 return {command,version};
}

// Large views may need several seconds to enumerate. The driver can report
// a consistent count even when it stopped midway through the window.
export async function readAssistTree(ref:Pick<WindowRef,'pid'|'window'>,read:(args:Item)=>Promise<Item>){
 const value=await read({pid:ref.pid,window_id:ref.window,tree_format:'elements',max_elements:2000,
  include_screenshot:false,timeout_ms:4100});
 if(value.pid!==ref.pid||value.window_id!==ref.window||value.truncated!==false||value.degraded_reason||
    !Array.isArray(value.elements)||
    value.elements.length!==value.total_element_count||sensitiveText(value.window_title))return fail();
 const nodes=[...value.elements,...(Array.isArray(value.observations)?value.observations:[])];
 for(const node of nodes){
  if(!record(node)||/AX(?:SecureTextField|Sheet|Dialog|SystemDialog|Popover|Drawer)/.test(String(node.role)+' '+String(node.subrole)))return fail();
  if([node.label,node.value_description,node.title,node.placeholder,node.value,node.description,node.help].some(sensitiveText))return fail();
 }
 // macOS can prepend a single, passive help bubble to the window.
 // Validate it and the entire tree before treating it as a separate root.
 const first=value.elements[0],tip=first?.role==='AXHelpTag';
 const root=value.elements[tip?1:0];
 if(root?.role!=='AXWindow'||root.subrole!=='AXStandardWindow'||
    nodes.some(n=>n!==root&&n.role==='AXWindow'||n!==first&&n.role==='AXHelpTag'))return fail();
 if(tip){
  const box=first.frame;
  if(first.depth!==0||first.parent_index!=null||first.element_index!==0||root.depth!==0||
     root.parent_index!=null||root.element_index!==1||!Array.isArray(first.actions)||
     first.actions.some((a:unknown)=>a!=='AXRaise')||!record(box)||
     ![box.x,box.y,box.w,box.h].every(Number.isFinite)||Number(box.w)<=0||Number(box.h)<=0||
     value.elements.some((n,i)=>n.element_index!==i)||
     nodes.some(n=>n.parent_index===0||n.depth===0&&n!==first&&n!==root&&n.role!=='AXMenuBar'))return fail();
 }
 return {title:String(value.window_title??''),nodes:value.elements as unknown[],observations:Array.isArray(value.observations)?value.observations:[]};
}

// The last check must be synchronous. Once the driver has been called, even
// a matching error from the transport is an unknown effect, never a hold.
export async function dispatchVoiceStep(signal:AbortSignal,beforeDispatch:(()=>void)|undefined,
 send:()=>Promise<{isError?:boolean;structuredContent?:unknown}>){
 check(signal);
 beforeDispatch?.();
 check(signal);
 try{
  const result=await send();
  const response=result.structuredContent;
  if(!result.isError&&record(response)&&response.ok===true&&response.executed===1)return;
 }catch{/* A synchronous transport failure can also follow a side effect. */}
 fail('assist_effect_unknown');
}

type Inspect=(surface:VoiceSurface,send:(action:VoiceAction)=>Promise<void>)=>Promise<void>;
async function connectDriver(command:string,signal:AbortSignal){
 const [{Client},{StdioClientTransport}]=await Promise.all([import('@modelcontextprotocol/client'),import('@modelcontextprotocol/client/stdio')]);
 check(signal);
 const client=new Client({name:'kteam-screen-assist',version:'1.0.0'},{capabilities:{}});
 const transport=new StdioClientTransport({command,args:['mcp'],stderr:'ignore',maxBufferSize:10*1024*1024});
 try{
  await client.connect(transport,{signal,timeout:5000});
  return client;
 }catch{
  await client.close().catch(()=>{});
  check(signal);
  return fail();
 }
}

async function sample(ref:WindowRef,client:Client,signal:AbortSignal,inspect?:Inspect,beforeDispatch?:()=>void){
 let png:Buffer|undefined;
 try{
  check(signal);
  const tools=await client.listTools(undefined,{signal,timeout:3000,cacheMode:'refresh'});
  const schema=tools.tools.find(t=>t.name==='get_window_state')?.inputSchema.properties;
  if(!schema||!['display_only','pid','window_id','include_accessibility_tree','include_screenshot','max_dimension'].every(k=>Object.hasOwn(schema,k)))fail();
  const call=async(name:'get_window_state'|'get_recording_state',args:Item)=>{
   check(signal);
   const response=await client.callTool({name,arguments:args},{signal,timeout:name==='get_window_state'?6500:5000});
   const data=response.structuredContent;
   if(response.isError||!record(data)||data.screenshot_file_path)return fail();
   return {data,content:response.content};
  };
  if((await call('get_recording_state',{})).data.enabled!==false)fail();
  const target={pid:ref.pid,window_id:ref.window};
  let nodes:unknown[]=[],observations:unknown[]=[];
  const guard=async()=>{
   const tree=await readAssistTree(ref,async args=>(await call('get_window_state',args)).data);
   nodes=tree.nodes;observations=tree.observations;
   return tree.title;
  };
  const title=await guard();
  await verify(ref,!!ref.document,signal);
  const capturedAt=performance.now();
  const {data,content}=await call('get_window_state',{...target,display_only:true,include_accessibility_tree:false,screenshot_format:'png',max_dimension:dimension});
  if(data.pid!==ref.pid||data.window_id!==ref.window||!sameFrame(data.window_bounds,ref)||data.window_title!==title||
     data.display_only!==true||data.screenshot_frame_valid!==true||data.screenshot_mime_type!=='image/png'||data.capture_id)fail();
  const images=content.filter(block=>block.type==='image');
  const image=images[0];
  if(images.length!==1||!image||image.mimeType!=='image/png'||image.data.length>8*1024*1024)return fail();
  png=Buffer.from(image.data,'base64');
  if(await guard()!==title)fail('assist_changed');
  await verify(ref,!!ref.document,signal);
  const frame=await redactAssistFrame({png,width:Number(data.screenshot_width),height:Number(data.screenshot_height)},{},signal);
  try{
   // Detect visible security prompts even for canvas apps that omit AX labels.
   // The raw OCR result never leaves this check. User OCR runs on the final preview.
   await recognized(frame,signal);
   check(signal);
   if(inspect){
    const {surface}=voiceSurface(ref.app,title,ref,nodes,frame.png,observations);
    await inspect(surface,async action=>{
     // Re-read the exact window for a new driver token after OCR. Never reuse a
     // token from the model's frame, or issue a second attempt on an unknown result.
     if(await guard()!==title)fail('assist_changed');
     const current=voiceSurface(ref.app,title,ref,nodes,frame.png,observations);
     if(surface.revision!==current.surface.revision)fail('assist_changed');
     await verify(ref,'control',signal);
     if((await call('get_recording_state',{})).data.enabled!==false)fail();
     const step=actionStep(current.surface,current.tokens,action);
     // The following iteration takes a fresh, guarded observation for the
     // receipt. Do not request another unused tree during the click.
     await dispatchVoiceStep(signal,beforeDispatch,()=>client.callTool({name:'run_steps',
      arguments:{...target,steps:[step]}},{signal,timeout:5000}));
    });
   }
   return {frame,capturedAt};
  }catch(error){frame.png.fill(0);throw error;}
 }catch(error){
  check(signal);
  if(error instanceof Error&&['assist_changed','assist_effect_unknown','assist_control_blocked','assist_held'].includes(error.message))throw error;
  return fail();
 }finally{png?.fill(0);}
}

// Two identical new images with the original, complete accessibility tree
// can be shown for a new decision. This error never carries a driver token.
export class VoiceSelectionChanged extends Error{
 constructor(readonly surface:VoiceSurface){super('assist_changed');}
}

// A blinking caret may change the image while a confirmation is open. Only a
// read that sent nothing can request one extra sample. Both paths require an
// exact match and dispatch through the fresh sample's own guarded sender.
export async function performWithRecheck(before:VoiceSurface,action:VoiceAction,signal:AbortSignal,read:(inspect:Inspect)=>Promise<AssistFrame>){
 let resample:VoiceSurface|undefined;
 const inspect:Inspect=async(current,send)=>{
  check(signal);
  if(current.revision===before.revision)return send(action);
  if(current.identity!==before.identity||current.axRevision!==before.axRevision||current.image===before.image||
     !describeAction(before,action).confirm)fail('assist_changed');
  if(resample){
   if(resample.revision===current.revision&&action.action==='click'&&
      current.controls.some(c=>c.id===action.id&&c.role==='AXRadioButton'&&c.value==='未选中'))
    throw new VoiceSelectionChanged(current);
   fail('assist_changed');
  }
  resample=current;
 };
 check(signal);
 const frame=await read(inspect);
 frame.png.fill(0);
 if(resample){
  check(signal);
  const next=await read(inspect);
  next.png.fill(0);
 }
}

export function createAssistCapture(){
 const lifetime=new AbortController();
 const refs=new Map<string,WindowRef>();
 const signalFor=(signal?:AbortSignal)=>signal?AbortSignal.any([signal,lifetime.signal]):lifetime.signal;
 let generation=0;
 const selected=(id:string)=>refs.get(id)??fail('assist_changed');
 const controlRefs=new Set<string>();
 const controlDriver=new AssistDriver(connectDriver);
 const controlled=(id:string)=>controlRefs.has(id)?selected(id):fail('assist_changed');
 function readControl(id:string,ref:WindowRef,signal:AbortSignal,inspect:Inspect,beforeDispatch?:()=>void){
  if(ref!==controlled(id))return fail('assist_changed');
  return controlDriver.run(ref,signal,async active=>{
   const fresh=await verify(ref,'control',active);
   if(fresh.document)ref.document=fresh.document;
   return driver(active);
  },(client,active)=>sample(ref,client,active,inspect,beforeDispatch));
 }
 return {
  async controlList(signal?:AbortSignal){
   const active=signalFor(signal),version=++generation;
   refs.clear();controlRefs.clear();void controlDriver.reset();
   const rows=await windows(['controlList'],active);
   check(active);
   if(generation!==version)return fail('assist_changed');
   const counts=new Map<string,number>();
   return rows.filter(row=>!/(?:terminal|iterm|alacritty|wezterm|kitty|ghostty|warp-terminal|keychain|authentication|securityagent|coreauth|loginwindow|controlcenter|systemuiserver)/i.test(row.bundle))
    .slice(0,100).map(row=>{
     const id=randomUUID(),ordinal=(counts.get(row.app)??0)+1;
     counts.set(row.app,ordinal);refs.set(id,row);controlRefs.add(id);
     return {id,app:row.app,label:row.app+' · '+ordinal,frontmost:row.frontmost===true};
    });
  },
  async checkControl(id:string,signal:AbortSignal){
   const ref=controlled(id),active=signalFor(signal);
   try{
    await verify(ref,'control',active);
    check(active);
    if(ref!==controlled(id))fail('assist_changed');
   }catch(error){void controlDriver.reset();throw error;}
  },
  async observe(id:string,signal:AbortSignal):Promise<{app:string;frame:AssistFrame;surface:VoiceSurface;capturedAt?:number}>{
   const ref=controlled(id),active=signalFor(signal);
   let surface:VoiceSurface|undefined;
   const {frame,capturedAt}=await readControl(id,ref,active,async current=>{surface=current;});
   if(!surface||active.aborted||refs.get(id)!==ref){frame.png.fill(0);check(active);return fail('assist_changed');}
   return {app:ref.app,frame,surface:surface as VoiceSurface,capturedAt};
  },
  async perform(id:string,before:VoiceSurface,action:VoiceAction,signal:AbortSignal,beforeDispatch?:()=>void){
   const ref=controlled(id),active=signalFor(signal);
   await performWithRecheck(before,action,active,async inspect=>{
    const {frame}=await readControl(id,ref,active,async(current,send)=>{
     if(ref!==controlled(id))fail('assist_changed');
     await inspect(current,send);
    },beforeDispatch);
    return frame;
   });
  },
  async list(signal?:AbortSignal):Promise<{id:string;app:string;ordinal:number}[]>{
   const active=signalFor(signal);
   const version=++generation;refs.clear();controlRefs.clear();void controlDriver.reset();
   const items=await windows(['list'],active);
   check(active);
   if(version!==generation)return fail('assist_changed');
   const counts=new Map<string,number>();
   return items.slice(0,100).map(ref=>{
    const id=randomUUID(),ordinal=(counts.get(ref.app)??0)+1;
    counts.set(ref.app,ordinal);refs.set(id,ref);
    return {id,app:ref.app,ordinal};
   });
  },
  async stable(id:string,signal?:AbortSignal){
   const ref=selected(id),active=signalFor(signal);
   const row=await verify(ref,true,active);
   check(active);
   if(ref!==selected(id))return fail('assist_changed');
   if(!row.document)return false;
   ref.document=row.document;
   return true;
  },
  async check(id:string,signal?:AbortSignal){
   try{
    const ref=selected(id),active=signalFor(signal);
    await verify(ref,!!ref.document,active);
    return !active.aborted&&refs.get(id)===ref;
   }catch{return false;}
  },
  async capture(id:string,signal?:AbortSignal){
   const ref=selected(id),active=signalFor(signal);
   await verify(ref,!!ref.document,active);
   const {command}=await driver(active);
   const client=await connectDriver(command,active);
   const {frame}=await sample(ref,client,active).finally(()=>client.close().catch(()=>{}));
   if(active.aborted||refs.get(id)!==ref){frame.png.fill(0);check(active);return fail('assist_changed');}
   return frame;
  },
  close(){lifetime.abort();generation++;refs.clear();controlRefs.clear();void controlDriver.reset();},
 };
}
