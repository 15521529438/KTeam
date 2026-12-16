import {WindowStream} from './assist-stream.js';
import {actionStep,canVerifyLocally,verifyLocalChange,describeAction,voiceSurface,type VoiceAction,type VoiceSurface} from './voice-controls.js';
import {execFile} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {realpath,stat} from 'node:fs/promises';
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
const treeBudget=6000;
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
  include_screenshot:false,timeout_ms:treeBudget});
 if(value.pid!==ref.pid||value.window_id!==ref.window||value.truncated!==false||value.degraded_reason||
    value.degraded===true||value.observations_truncated===true||
    !Array.isArray(value.elements)||
    value.elements.length!==value.total_element_count||sensitiveText(value.window_title))return fail();
 const nodes=[...value.elements,...(Array.isArray(value.observations)?value.observations:[])];
 for(const node of nodes){
  if(!record(node)||node.is_password===true||/AX(?:SecureTextField|Sheet|Dialog|SystemDialog|Popover|Drawer)/.test(String(node.role)+' '+String(node.subrole)))return fail();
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
type Review={observe:(surface:VoiceSurface)=>void}|{inspect:Inspect;before:VoiceSurface;beforeDispatch?:()=>void};

// Keep a failed read serialized until both local tasks are finished. In
// particular, the image cannot be discarded while OCR is using its bytes.
async function together<A,B>(left:Promise<A>,right:Promise<B>){
 const [a,b]=await Promise.allSettled([left,right]);
 if(a.status==='rejected')throw a.reason;
 if(b.status==='rejected')throw b.reason;
 return [a.value,b.value] as const;
}

// One per selected window connection. Remember only the digest of the last
// normalized image that passed both checks. Never retain OCR text or tokens.
export class AssistImageGuard{
 private last?:string;
 private observed?:{revision:string;at:number};
 remember(surface:VoiceSurface,at:number){
  this.observed={revision:surface.revision,at};
 }
 takeBaseline(before?:VoiceSurface){
  const prior=this.observed;
  this.observed=undefined;
  if(!prior||!before||prior.revision!==before.revision||before.image!==this.last)return;
  const age=performance.now()-prior.at;
  return age>=0&&age<1350?before:undefined;
 }
 constructor(private inspect:(image:AssistFrame,signal:AbortSignal)=>Promise<unknown>=recognized){}
 async review<T>(frame:AssistFrame,signal:AbortSignal,dispatch:boolean,verifyTree:()=>Promise<T>){
  try{
   check(signal);
   const digest=createHash('sha256').update(frame.png).digest('hex');
   const known=this.last===digest;
   this.last=undefined;
   let result:T;
   if(known||dispatch){
    if(!known)await this.inspect(frame,signal);
    check(signal);
    result=await verifyTree();
   }else{
    // An observation never issues input. Its full post-capture tree and
    // local image check can run together, with neither visible on failure.
    [,result]=await together(this.inspect(frame,signal),verifyTree());
   }
   check(signal);
   this.last=digest;
   return result;
  }catch(error){this.last=undefined;throw error;}
 }
}

async function connectDriver(command:string,signal:AbortSignal){
 const [{Client},{StdioClientTransport}]=await Promise.all([import('@modelcontextprotocol/client'),import('@modelcontextprotocol/client/stdio')]);
 check(signal);
 const client=new Client({name:'kteam-screen-assist',version:'1.0.0'},{capabilities:{}});
 const transport=new StdioClientTransport({command,args:['mcp'],stderr:'ignore',maxBufferSize:10*1024*1024});
 try{
  await client.connect(transport,{signal,timeout:5000});
  return {client,images:new AssistImageGuard(),close:()=>client.close()};
 }catch{
  await client.close().catch(()=>{});
  check(signal);
  return fail();
 }
}

type Connection=Awaited<ReturnType<typeof connectDriver>>;
async function guardTools(client:Connection['client'],signal:AbortSignal){
  check(signal);
  const tools=await client.listTools(undefined,{signal,timeout:3000,cacheMode:'refresh'});
  const schema=tools.tools.find(t=>t.name==='get_window_state')?.inputSchema.properties;
  if(!schema||!['display_only','pid','window_id','include_accessibility_tree','include_screenshot','max_dimension'].every(k=>Object.hasOwn(schema,k)))fail();
  const call=async(name:'get_window_state'|'get_recording_state',args:Item)=>{
   check(signal);
   const timeout=name==='get_recording_state'?5000:args.include_screenshot===false?treeBudget+2500:6500;
   const response=await client.callTool({name,arguments:args},{signal,timeout});
   const data=response.structuredContent;
   if(response.isError||!record(data)||data.screenshot_file_path)return fail();
   return {data,content:response.content};
  };
  if((await call('get_recording_state',{})).data.enabled!==false)fail();
  return call;
}

// Native capture is bound to a confirmed window. Legacy systems and a lost
// transport can use the original guarded capture, never an unbound screen.
class ControlStream{
 private stream?:WindowStream;
 constructor(readonly ref:WindowRef){
  if(process.platform==='darwin')this.stream=new WindowStream(pointProgram(),ref);
 }
 close(){this.stream?.close();this.stream=undefined;}
 private fallback(error:unknown,signal:AbortSignal){
  this.close();
  check(signal);
  if(!(error instanceof Error)||error.message!=='assist_stream_unavailable')throw error;
 }
 async check(signal:AbortSignal,title?:string){
  if(this.stream){
   try{
    const state=await this.stream.check(signal);
    if(title!==undefined&&state.title!==title)fail('assist_changed');
    return state;
   }catch(error){this.fallback(error,signal);}
  }
  const row=await verify(this.ref,'control',signal);
  return {title:undefined,document:row.document};
 }
 async frame(title:string,signal:AbortSignal){
  if(!this.stream)return;
  try{return await this.stream.frame(title,signal);}
  catch(error){
   this.fallback(error,signal);
   await verify(this.ref,'control',signal);
  }
 }
}

async function sample(ref:WindowRef,{client,images}:Connection,signal:AbortSignal,review?:Review,stream?:ControlStream){
 let png:Buffer|undefined;
 try{
  const call=await guardTools(client,signal);
  const target={pid:ref.pid,window_id:ref.window};
  const guard=()=>readAssistTree(ref,async args=>(await call('get_window_state',args)).data);
  // A recent, fully checked observation can be the first tree. It only
  // supplies a comparison digest. The token always comes from a fresh tree
  // taken after the latest image and OCR, never from this earlier observation.
  const prior=images.takeBaseline(review&&'inspect' in review?review.before:undefined);
  const active=stream&&await stream.check(signal);
  const first=prior&&active?.title!==undefined?undefined:await guard();
  const title=first?.title??active?.title??fail();
  const binding=review?'control':!!ref.document;
  if(!stream)await verify(ref,binding,signal);
  const capturedAt=performance.now();
  let frame:AssistFrame|undefined=await stream?.frame(title,signal);
  const native=!!frame;
  if(!frame){
   const {data,content}=await call('get_window_state',{...target,display_only:true,include_accessibility_tree:false,screenshot_format:'png',max_dimension:dimension});
   if(data.pid!==ref.pid||data.window_id!==ref.window||!sameFrame(data.window_bounds,ref)||data.window_title!==title||
      data.display_only!==true||data.screenshot_frame_valid!==true||data.screenshot_mime_type!=='image/png'||data.capture_id)fail();
   const shots=content.filter(block=>block.type==='image');
   const image=shots[0];
   if(shots.length!==1||!image||image.mimeType!=='image/png'||image.data.length>8*1024*1024)return fail();
   png=Buffer.from(image.data,'base64');
   frame=await redactAssistFrame({png,width:Number(data.screenshot_width),height:Number(data.screenshot_height)},{},signal);
  }
  const normalized=frame.png;
  try{
   const last=await images.review(frame,signal,!!review&&'inspect' in review,async()=>{
    const tree=await guard();
    if(tree.title!==title)fail('assist_changed');
    if(stream)await stream.check(signal,title);
    else await verify(ref,binding,signal);
    return tree;
   });
   if(review){
    const {surface,tokens}=voiceSurface(ref.app,title,ref,last.nodes,frame.png,last.observations);
    if('observe' in review){images.remember(surface,capturedAt);review.observe(surface);}
    else await review.inspect(surface,async action=>{
     // Compare complete trees straddling the image. For actions the second
     // tree is always read after image validation, so only it can issue input.
     if(first){
      const before=voiceSurface(ref.app,title,ref,first.nodes,normalized,first.observations);
      if(before.surface.revision!==surface.revision)fail('assist_changed');
     }else if(!prior||prior.axRevision!==surface.axRevision)fail('assist_changed');
     if((await call('get_recording_state',{})).data.enabled!==false)fail();
     const step=actionStep(surface,tokens,action);
     await dispatchVoiceStep(signal,review.beforeDispatch,()=>client.callTool({name:'run_steps',
      arguments:{...target,steps:[step]}},{signal,timeout:5000}));
    });
   }
   return {frame,capturedAt,native};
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

// Recheck an image-only change once. If two matching reads require a new
// decision, finish the successful read first so the driver keeps its connection.
// Only the newly approved image can authorize a click, even if a caret cycles
// back to the old picture. Never retain a sender or token between samples.
export async function performWithRecheck(before:VoiceSurface,action:VoiceAction,signal:AbortSignal,
 read:(inspect:Inspect)=>Promise<AssistFrame>,supersededImage?:string){
 let alternate:VoiceSurface|undefined;
 for(let pass=0;pass<3;pass++){
  check(signal);
  let changed:VoiceSurface|undefined;
  const frame=await read(async (current,send)=>{
   check(signal);
   if(current.revision===before.revision)return send(action);
   if(current.identity!==before.identity||current.axRevision!==before.axRevision||current.image===before.image||
      !describeAction(before,action).confirm)fail('assist_changed');
   changed=current;
  });
  frame.png.fill(0);
  if(!changed)return;
  check(signal);
  if(!alternate){alternate=changed;continue;}
  if(pass===2||alternate.revision!==changed.revision||action.action!=='click'||
     !changed.controls.some(c=>c.id===action.id&&c.role==='AXRadioButton'&&c.value==='未选中'))return fail('assist_changed');
  // Only an already observed two-image cycle gets one last read. An unknown
  // third picture, a different tree or a second decision change must stop.
  if(supersededImage===changed.image)continue;
  throw new VoiceSelectionChanged(changed);
 }
 return fail('assist_changed');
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
 let feed:ControlStream|undefined;
 function stopFeed(){feed?.close();feed=undefined;}
 function withControl<T extends {frame:AssistFrame|undefined}>(id:string,ref:WindowRef,signal:AbortSignal,
  run:(connection:Connection,active:AbortSignal,stream?:ControlStream)=>Promise<T>){
  if(ref!==controlled(id))return fail('assist_changed');
  const stream=feed;
  if(stream&&stream.ref!==ref)return fail('assist_changed');
  return controlDriver.run(ref,signal,async active=>{
   const [fresh,binary]=await together<{document?:string},Awaited<ReturnType<typeof driver>>>(stream?stream.check(active):verify(ref,'control',active),driver(active));
   if(fresh.document)ref.document=fresh.document;
   return binary;
  },(connection,active)=>run(connection,active,stream)).catch(error=>{
   if(stream&&stream===feed&&!(error instanceof Error&&error.message==='assist_held')){
    stopFeed();
    // A cancelled prefetch must retire the pipe without disabling native
    // capture on the next utterance for this same confirmed window.
    if(signal.aborted&&!lifetime.signal.aborted&&refs.get(id)===ref)feed=new ControlStream(ref);
   }
   throw error;
  });
 }
 function readControl(id:string,ref:WindowRef,signal:AbortSignal,review:Review){
  return withControl(id,ref,signal,(connection,active,stream)=>sample(ref,connection,active,review,stream));
 }
 return {
  async controlList(signal?:AbortSignal){
   const active=signalFor(signal),version=++generation;
   stopFeed();refs.clear();controlRefs.clear();void controlDriver.reset();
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
  startControl(id:string){
   if(lifetime.signal.aborted||feed)fail('assist_stale');
   feed=new ControlStream(controlled(id));
  },
  async localReceipt(id:string,before:VoiceSurface,action:VoiceAction,signal:AbortSignal){
   const ref=controlled(id);
   if(!feed||!canVerifyLocally(before,action))return false;
   const result=await withControl(id,ref,signalFor(signal),async({client,images},active,stream)=>{
    images.takeBaseline();
    const call=await guardTools(client,active);
    const tree=await readAssistTree(ref,async args=>(await call('get_window_state',args)).data);
    if(!stream)return fail('assist_changed');
    await stream.check(active,tree.title);
    check(active);
    const {surface}=voiceSurface(ref.app,tree.title,ref,tree.nodes,Buffer.alloc(0),tree.observations);
    if(surface.identity!==before.identity)fail('assist_changed');
    return {frame:undefined,verified:verifyLocalChange(before,action,surface)};
   });
   return result.verified;
  },
  async checkControl(id:string,signal:AbortSignal){
   const ref=controlled(id),active=signalFor(signal);
   try{
    if(feed&&feed.ref===ref)await feed.check(active);
    else await verify(ref,'control',active);
    check(active);
    if(ref!==controlled(id))fail('assist_changed');
   }catch(error){stopFeed();void controlDriver.reset();throw error;}
  },
  async observe(id:string,signal:AbortSignal):Promise<{app:string;frame:AssistFrame;surface:VoiceSurface;capturedAt?:number;native?:boolean}>{
   const ref=controlled(id),active=signalFor(signal);
   let surface:VoiceSurface|undefined;
   const {frame,capturedAt,native}=await readControl(id,ref,active,{observe:current=>{surface=current;}});
   if(!surface||active.aborted||refs.get(id)!==ref){frame.png.fill(0);check(active);return fail('assist_changed');}
   return {app:ref.app,frame,surface:surface as VoiceSurface,capturedAt,native};
  },
  async perform(id:string,before:VoiceSurface,action:VoiceAction,signal:AbortSignal,beforeDispatch?:()=>void,supersededImage?:string){
   const ref=controlled(id),active=signalFor(signal);
   await performWithRecheck(before,action,active,async inspect=>{
    const {frame}=await readControl(id,ref,active,{before,beforeDispatch,inspect:async(current,send)=>{
     if(ref!==controlled(id))fail('assist_changed');
     await inspect(current,send);
    }});
    return frame;
   },supersededImage);
  },
  async list(signal?:AbortSignal):Promise<{id:string;app:string;ordinal:number}[]>{
   const active=signalFor(signal);
   const version=++generation;stopFeed();refs.clear();controlRefs.clear();void controlDriver.reset();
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
  close(){lifetime.abort();generation++;stopFeed();refs.clear();controlRefs.clear();void controlDriver.reset();},
 };
}
