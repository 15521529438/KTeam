import {setTimeout as delay} from 'node:timers/promises';
import {hasVoiceChoices} from '../src/service/voice-focus.js';
import {canAwaitApprovedRevision,canResampleNavigation,recordBackgroundToolbar,recordControlRegions,sameControlRegion} from './voice-region.js';
import {prepareDisclosure} from './voice-disclosure.js';
import type {PanelStage,PanelReadStage} from './voice-panel.js';
import {AssistGuide} from './assist-guide.js';
import type {Guide} from './voice-guidance.js';
import {WindowOCR,WindowStream,type HardwareVideoFrame,type VideoEncodingCache} from './assist-stream.js';
import {watchVoiceInput,type InputWatch,type PanelBounds} from './voice-takeover.js';
import {actionStep,bindFocusedEditor,needsEditorFocus,sameDirectEntry,directEntrySite,focusSite,webPanelTarget,samePanelLauncher,disclosureControl,localGuideTarget,canVerifyEntry,canVerifyLocally,quickNavigationTarget,verifiedEntryTarget,matchesReceiptTarget,navigationInverse,navigationReceiptTarget,sectionReceiptTarget,verifiedLocalTarget,describeAction,voiceSurface,voiceWindowIdentity,type VoiceAction,type VoiceSurface} from './voice-controls.js';
import {execFile} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {connectDriver as connectTools,driver,guardTools,treeBudget} from './assist-connection.js';
import {AssistDriver} from './assist-driver.js';
import {conversationComposer,conversationOpened,conversationTarget,conversationTitle} from './voice-conversation.js';
import {guidanceBox} from './voice-controls.js';
import {controlPlan} from '../src/protocol/voice-control.js';
import {join} from 'node:path';
import type {AssistBox} from '../src/protocol/screen-assist.js';

export type AssistFrame={png:Buffer;width:number;height:number};
export type VideoSink=((frame:HardwareVideoFrame&{stableHash:string;identity:string;axRevision:string;moving?:true;choiceReady?:true;source:AssistFrame})=>void)&
 {encoding?:VideoEncodingCache;ready?:()=>boolean};
export function videoChoiceHint(frontmost:boolean|undefined,controls:VoiceSurface['controls']):{choiceReady?:true}{
 return frontmost===true&&hasVoiceChoices(controls)?{choiceReady:true}:{};
}
type Region={crop?:AssistBox;masks?:AssistBox[]};
type WindowRef={
 pid:number;window:number;bundle:string;stamp:string;app:string;frontmost?:boolean;frontTitle?:string;
 x:number;y:number;width:number;height:number;document?:string;
};
type Item=Record<string,unknown>;
const limit=4*1024*1024;
const dimension=1152;
const record=(value:unknown):value is Item=>!!value&&typeof value==='object'&&!Array.isArray(value);
const fail=(code='assist_capture'):never=>{throw Object.assign(Error(code),{code});};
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
 }catch{check(signal);return fail(args[0]==='ocr'?'assist_ocr':'assist_capture');}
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
 if(sensitiveText(text))return fail('assist_capture_sensitive');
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
 if(value.permission===false)return fail('assist_permission');
 if(value.sensitive===true)return fail('assist_capture_sensitive');
 if(!Array.isArray(value.windows))return fail();
 return value.windows.filter((row):row is WindowRef&{title?:unknown;focused?:unknown;focusedEditor?:unknown;entryDigest?:unknown;conversationTitle?:unknown}=>record(row)&&typeof row.bundle==='string'&&!!row.bundle&&
  typeof row.stamp==='string'&&!!row.stamp&&typeof row.app==='string'&&row.app.length<=128&&!/[\p{C}]/u.test(row.app)&&
  Number.isSafeInteger(row.pid)&&Number(row.pid)>0&&Number.isSafeInteger(row.window)&&Number(row.window)>0&&
  [row.width,row.height,row.x,row.y].every(Number.isFinite)&&Number(row.width)>0&&Number(row.height)>0&&
  (!row.document||typeof row.document==='string'));
}

const controllable=(row:WindowRef)=>!/(?:terminal|iterm|alacritty|wezterm|kitty|ghostty|warp-terminal|keychain|authentication|securityagent|coreauth|loginwindow|controlcenter|systemuiserver)/i.test(row.bundle);

export function frontControlTarget(rows:(WindowRef&{title?:unknown})[]){
 const row=rows[0];
 if(rows.length!==1||!row||row.frontmost!==true||!controllable(row)||typeof row.title!=='string')return fail('assist_no_window');
 if(sensitiveText(row.title))return fail('assist_capture_sensitive');
 const {title,...window}=row;
 const ref={...window,frontTitle:title};
 const identity=voiceWindowIdentity(row.app,title);
 const windowKey=createHash('sha256').update(JSON.stringify([row.pid,row.stamp,row.bundle,row.window,row.document,identity])).digest('hex');
 return {ref,identity,windowKey};
}

function sameFrame(bounds:unknown,ref:Pick<WindowRef,'x'|'y'|'width'|'height'>){
 return record(bounds)&&bounds.x===ref.x&&bounds.y===ref.y&&bounds.width===ref.width&&bounds.height===ref.height;
}

async function verify(ref:WindowRef,bind:boolean|'control',signal:AbortSignal){
 const rows=await windows(ref.frontTitle!==undefined?['controlFront']:
  [bind==='control'?'controlCheck':bind?'bind':'check',String(ref.pid),String(ref.window)],signal);
 const row=rows[0];
 if(rows.length!==1||!row||row.pid!==ref.pid||row.window!==ref.window||row.stamp!==ref.stamp||row.bundle!==ref.bundle||
    ref.frontTitle!==undefined&&(row.frontmost!==true||row.title!==ref.frontTitle||row.document!==ref.document)||
    !sameFrame(row,ref)||(ref.document&&ref.document!==row.document))return fail('assist_changed');
 return row;
}

// Native evidence is always bound to the same signed process, front
// window, document and editor. A focus probe never asks for its value.
async function editorProof(ref:WindowRef,surface:Pick<VoiceSurface,'identity'>,signal:AbortSignal,command:string,args:string[]=[]){
 const rows=await windows([command,String(ref.pid),String(ref.window),...args],signal);
 check(signal);
 const row=rows[0];
 if(rows.length!==1||!row||row.pid!==ref.pid||row.window!==ref.window||row.stamp!==ref.stamp||row.bundle!==ref.bundle||
    row.frontmost!==true||typeof row.title!=='string'||voiceWindowIdentity(row.app,row.title)!==surface.identity||
    ref.frontTitle!==undefined&&ref.frontTitle!==row.title||
    !sameFrame(row,ref)||ref.document!==row.document)return fail('assist_changed');
 return row;
}

async function readField(ref:WindowRef,surface:VoiceSurface,action:VoiceAction,signal:AbortSignal){
 const entry=action.action==='setText';
 const site=(entry?directEntrySite(surface,action):focusSite(surface,action))??fail('assist_control_blocked');
 const {x,y,w,h}=site.frame;
 return editorProof(ref,surface,signal,entry?'fieldEntry':'fieldFocus',[site.role,...[x,y,w,h].map(String)]);
}

async function fieldFocused(ref:WindowRef,surface:VoiceSurface,action:VoiceAction,signal:AbortSignal){
 const row=await readField(ref,surface,action,signal);
 return typeof row.focused==='boolean'?row.focused:fail('assist_changed');
}

const entryDigest=(text:string)=>createHash('sha256').update(text).digest('base64');

// Tree notifications can precede a redraw. Always check every role and
// token in the fresh response. Only unchanged blocks of AX text can skip
// repeated Unicode normalization and sensitive-text matching.
export class AssistTreeText {
 private previous:string[]=[];
 check(nodes:Item[]){
  const prior=this.previous,next:string[]=[];
  this.previous=[];
  let inspected=0;
  for(let start=0;start<nodes.length;start+=32){
   const text:string[]=[];
   for(let i=start;i<Math.min(start+32,nodes.length);i++){
    const n=nodes[i]!;
    for(const item of [n.label,n.value_description,n.title,n.placeholder,n.value,n.description,n.help])
     if(typeof item==='string'&&item)text.push(item);
   }
   const digest=createHash('sha256').update(JSON.stringify(text)).digest('hex');
   if(digest!==prior[next.length]){
    if(text.some(sensitiveText))return fail('assist_capture_sensitive');
    inspected++;
   }
   next.push(digest);
  }
  this.previous=next;
  return inspected;
 }
}

// Large views may need several seconds to enumerate. The driver can report
// a consistent count even when it stopped midway through the window.
export async function readAssistTree(ref:Pick<WindowRef,'pid'|'window'>,read:(args:Item)=>Promise<Item>,text=new AssistTreeText()){
 const value=await read({pid:ref.pid,window_id:ref.window,tree_format:'elements',max_elements:2000,
  include_screenshot:false,timeout_ms:treeBudget});
 if(value.pid!==ref.pid||value.window_id!==ref.window||value.truncated!==false||value.degraded_reason||
    value.degraded===true||value.observations_truncated===true||
    !Array.isArray(value.elements)||value.observations!=null&&!Array.isArray(value.observations)||
    value.elements.length!==value.total_element_count)return fail();
 if(sensitiveText(value.window_title))return fail('assist_capture_sensitive');
 const nodes=[...value.elements,...(Array.isArray(value.observations)?value.observations:[])];
 for(const node of nodes){
  if(!record(node)||node.is_password===true||/AX(?:SecureTextField|Sheet|Dialog|SystemDialog|Popover|Drawer)/.test(String(node.role)+' '+String(node.subrole)))return fail();
 }
 text.check(nodes);
 // macOS can prepend a single, passive help bubble to the window.
 // Validate it and the entire tree before treating it as a separate root.
 const first=value.elements[0],tip=first?.role==='AXHelpTag';
 // A browser link preview may expose its label as a separate static child.
 const caption=tip&&value.elements[1]?.role==='AXStaticText'?value.elements[1]:undefined;
 const rootIndex=caption?2:tip?1:0;
 const root=value.elements[rootIndex];
 if(root?.role!=='AXWindow'||root.subrole!=='AXStandardWindow'||
    nodes.some(n=>n!==root&&n.role==='AXWindow'||n!==first&&n.role==='AXHelpTag'))return fail();
 if(tip){
  const box=first.frame;
  if(first.depth!==0||first.parent_index!=null||first.element_index!==0||root.depth!==0||
     root.parent_index!=null||root.element_index!==rootIndex||!Array.isArray(first.actions)||
     first.actions.some((a:unknown)=>a!=='AXRaise')||!record(box)||
     ![box.x,box.y,box.w,box.h].every(Number.isFinite)||Number(box.w)<=0||Number(box.h)<=0||
     value.elements.some((n,i)=>n.element_index!==i)||
     nodes.some(n=>n!==caption&&(n.parent_index===0||caption&&n.parent_index===1)||
      n.depth===0&&n!==first&&n!==root&&n.role!=='AXMenuBar'))return fail();
  if(caption){
   const f=caption.frame;
   if(caption.parent_index!==0||caption.depth!==1||!Array.isArray(caption.actions)||
      caption.actions.some((a:unknown)=>a!=='AXShowMenu')||!record(f)||
      ![f.x,f.y,f.w,f.h].every(Number.isFinite)||Number(f.w)<=0||Number(f.h)<=0||
      Number(f.x)<Number(box.x)||Number(f.y)<Number(box.y)||
      Number(f.x)+Number(f.w)>Number(box.x)+Number(box.w)||
      Number(f.y)+Number(f.h)>Number(box.y)+Number(box.h))return fail();
  }
 }
 return {title:String(value.window_title??''),nodes:value.elements as unknown[],observations:Array.isArray(value.observations)?value.observations:[],
  // A direct, unfiltered AX read can still be a projection of controls.
  // Its positive field evidence needs a new snapshot and all rows, and
  // cannot stand in for a complete tree in an inline observation.
  entrySnapshot:receiptSnapshot(value),
  // Only explicitly complete, window-bound snapshots qualify for the
  // optional one-call receipt. Other drivers need an independent read.
  bounds:value.window_bounds,snapshot:value.elements_complete===true?snapshotId(value.snapshot_id):undefined};
}

// Keep a receipt for an already open chat separate from a usable click
// target. A protected history must never authorize an input, be retained
// by the image cache, or become model context. Require an independent
// native title hit even if the remainder of the tree appears unambiguous.
export async function conversationEvidence(ref:Pick<WindowRef,'pid'|'window'>,read:(args:Item)=>Promise<Item>,name:string){
 let receiptOnly=false;
 const tree=await readAssistTree(ref,async args=>{
  const raw=await read(args);
  if(!Array.isArray(raw.elements))return raw;
  const elements=raw.elements;
  const fields=['label','title','value','description','value_description','help','placeholder'];
  return {...raw,elements:elements.map(n=>{
   if(!record(n)||!fields.some(k=>sensitiveText(n[k])))return n;
   const parent=elements[Number(n.parent_index)];
   if(n.role!=='AXGroup'&&!(n.role==='AXStaticText'&&record(parent)&&parent.role==='AXGroup'))return n;
   receiptOnly=true;
   const shape={...n};
   for(const key of fields)delete shape[key];
   return shape;
  })};
 });
 const nodes=tree.nodes as Item[];
 const title=conversationTitle(nodes,name);
 if(receiptOnly&&!title)return fail('assist_capture_sensitive');
 return {title:tree.title,bounds:tree.bounds,snapshot:tree.entrySnapshot,
  candidate:title,opened:conversationOpened(nodes,name),receiptOnly,
  target:receiptOnly?undefined:conversationTarget(nodes,name)};
}

async function verifyConversationTitle(ref:WindowRef,name:string,box:NonNullable<ReturnType<typeof conversationTitle>>,signal:AbortSignal){
 const rows=await windows(['conversationTitle',String(ref.pid),String(ref.window),
  ...[box.x,box.y,box.w,box.h].map(String),createHash('sha256').update(name).digest('hex')],signal);
 const row=rows[0];
 return rows.length===1&&row?.conversationTitle===true&&row.pid===ref.pid&&row.window===ref.window&&row.stamp===ref.stamp&&
  row.bundle===ref.bundle&&row.title===ref.frontTitle&&row.document===ref.document&&sameFrame(row,ref);
}

// A projected snapshot is only eligible for its specific toolbar proof.
// Keep it separate from the unfiltered snapshot used in entry receipts.
function receiptSnapshot(value:Item,depth?:2){
 return value.since==null&&value.query==null&&value.diff==null&&value.since_status==null&&value.tree_diff==null&&
   (value.max_depth==null||depth===2&&value.max_depth===2)&&!value.truncation_reason&&value.ax_host_window_id==null&&typeof value.elements_complete==='boolean'&&
   value.ok!==false&&!value.error&&!value.isError&&!value.screenshot_file_path&&value.tree_format==='elements'&&
   Array.isArray(value.elements)&&value.elements.length<=2000&&value.elements.every((n,i)=>n.element_index===i)&&
   value.element_count===value.elements.length&&value.returned_element_count===value.elements.length?
    snapshotId(value.snapshot_id):undefined;
}

function snapshotId(value:unknown){
 return typeof value==='string'&&value.length>0&&value.length<=256?value:
  typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?String(value):undefined;
}
// Only the single, successful dispatch can supply this receipt.
// Never use a diff, filtered or partial tree, or the preceding snapshot.
export async function verifiedClickObservation(response:Item,ref:Pick<WindowRef,'pid'|'window'|'app'|'x'|'y'|'width'|'height'>,
 before:VoiceSurface,action:VoiceAction,previous:string,treeText:AssistTreeText){
 const packet=response.observation??response.observe??response.window_state??response;
 if(!record(packet)||response.ok!==true||response.executed!==1||response.failed_step!=null||
    response.total!==undefined&&response.total!==1||packet.screenshot_file_path||packet.error||packet.isError)return false;
 // The driver may wrap a post-action read in its own tool result. Only
 // accept an unambiguous, successful read from the requested tool.
 const nested=Object.hasOwn(packet,'state')||Object.hasOwn(packet,'tool');
 if(nested&&(packet.ok!==true||packet.tool!=='get_window_state'||packet.elements!==undefined))return false;
 const raw=nested?packet.state:packet;
 if(!record(raw)||raw.screenshot_file_path||raw.error||raw.isError||raw.ok===false||
    raw.elements_complete!==true||raw.tree_format!==undefined&&raw.tree_format!=='elements'||
    raw.returned_element_count!==undefined&&raw.returned_element_count!==raw.total_element_count||
    !sameFrame(raw.window_bounds,ref)||
    raw.since!=null||raw.query!=null||raw.diff!=null||raw.since_status!=null||raw.truncation_reason||raw.ax_host_window_id!=null||
    !Array.isArray(raw.elements)||raw.elements.length>2000||
    raw.elements.some((element,i)=>!record(element)||element.element_index!==i||typeof element.role!=='string')||
    raw.observations!==undefined&&!Array.isArray(raw.observations)||
    typeof raw.window_title!=='string'||!previous)return false;
 try{
  const tree=await readAssistTree(ref,async()=>raw,treeText);
  if(!tree.snapshot||tree.snapshot===previous)return false;
  const {surface,tokens}=voiceSurface(ref.app,tree.title,ref,tree.nodes,Buffer.alloc(0),tree.observations);
  const target=verifiedLocalTarget(before,action,surface);
  return target!==undefined&&tokens.has(target);
 }catch{return false;}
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
  if(!result.isError&&record(response)&&response.ok===true&&!response.error&&!response.isError&&
     response.executed===1&&response.failed_step==null&&(response.total===undefined||response.total===1)){
   const steps=response.steps;
   if(steps===undefined||Array.isArray(steps)&&steps.length===1&&record(steps[0])&&
      steps[0].ok!==false&&!steps[0].isError&&!steps[0].error)return response;
  }
 }catch{/* A synchronous transport failure can also follow a side effect. */}
 return fail('assist_effect_unknown');
}

type ReceiptStage='driverAck'|'repaintWait'|'axRead'|'receiptCheck';
type ReceiptMetric=(event:ReceiptStage|PanelStage|PanelReadStage|'accepted'|'nativePinned'|'nativeProven'|'webInverse'|'earlyReceipt'|'nativeDispatch',value:number)=>void;

// Concurrent waits overlap. Each span belongs to one action and records no
// text, control identity, coordinates or pixels. Never shift a dispatch mark.
async function measure<T>(report:ReceiptMetric|undefined,event:ReceiptStage,start:()=>Promise<T>){
 if(!report)return start();
 const at=performance.now();
 // The driver span includes failures. Only a validated run_steps reply or
 // a successful native press may signal acceptance, before effect checks.
 let accepted=false;
 try{
  const value=await start();
  accepted=event==='driverAck';
  return value;
 }finally{
  report(event,performance.now()-at);
  if(accepted)report('accepted',1);
 }
}

type Inspect=(surface:VoiceSurface,send:(action:VoiceAction)=>Promise<void>,preceding?:VoiceSurface)=>Promise<void>;
type Review={observe:(surface:VoiceSurface)=>void;previous?:VoiceSurface;video?:VideoSink;clip?:symbol;expectedIdentity?:string;unavailable?:()=>void;settleDisclosure?:boolean;approval?:boolean;beforeRead?:()=>Promise<void>}|
 {inspect:Inspect;before:VoiceSurface;intent:VoiceAction;quick?:boolean;directEntry?:boolean;beforeDispatch?:()=>void;watch?:InputWatch;receipt?:(elapsed:number)=>void;metric?:ReceiptMetric};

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
 // A routing hint only. Retain no driver token or node and always
 // establish the actual receipt site again from the final pre-click tree.
 private readonly toolbars=new WeakMap<VoiceSurface,Set<number>>();
 noteToolbar(ref:ToolbarWindow,tree:ToolbarTree,surface:VoiceSurface,tokens:Map<number,string>,frontmost?:boolean){
  const ids=new Set<number>();
  for(const {id,role,label} of surface.controls){
   if(role==='AXButton'&&navigationInverse(label)&&toolbarReceipt(ref,tree,tokens.get(id)))ids.add(id);
  }
  this.toolbars.set(surface,ids);
  recordBackgroundToolbar(surface,frontmost===false?ids:undefined);
 }
 preferToolbar(supported:boolean,surface:VoiceSurface,action:VoiceAction){
  return supported&&action.action==='click'&&this.toolbars.get(surface)?.has(action.id)===true;
 }
 private last?:string;
 private original?:{digest:string;until:number};
 // A transient redraw may return to the exact approved pixels. Keep only
 // that one digest for this short comparison, never an AX token or grant.
 rechecking(before:VoiceSurface){
  if(this.last===before.image&&this.observed?.revision===before.revision){
   this.original={digest:before.image,until:this.observed.at+1350};
  }else if(this.original?.digest!==before.image)this.original=undefined;
 }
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
   const prior=this.original;
   this.original=undefined;
   const known=this.last===digest||dispatch&&prior?.digest===digest&&prior.until>=performance.now();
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
   if(dispatch&&prior&&prior.until>=performance.now())this.original=prior;
   return result;
  }catch(error){this.last=undefined;throw error;}
 }
}

async function connectDriver(...args:Parameters<typeof connectTools>){
 const driver=await connectTools(...args);
 const ocr=new WindowOCR(pointProgram());
 const images=new AssistImageGuard(async(frame,signal)=>{
  const text=await ocr.recognize(frame.png,signal);
  if(sensitiveText(text))return fail('assist_capture_sensitive');
  return text;
 });
 return {...driver,images,treeText:new AssistTreeText(),command:args[0],version:args[2],close(){ocr.close();return driver.close();}};
}
type Connection=Awaited<ReturnType<typeof connectDriver>>;

// Native capture is bound to a confirmed window. Legacy systems and a lost
// transport can use the original guarded capture, never an unbound screen.
export class ControlStream{
 private stream?:WindowStream;
 private pending?:string;
 private title?:string;
 private document?:string;
 private epoch=randomUUID();
 private transportLost=false;
 private startup=true;
 private renewal?:{clip:symbol;until:number};
 // A new helper's frame counter starts over. A prefetch from the old
 // pipe must fail validation even if both counters happen to be equal.
 evidence(revision?:string,checked=revision){
  // A live frame may have been superseded during OCR. The newer native
  // generation cannot go backwards, so never offer the old PNG for reuse.
  return this.stream&&revision!==undefined&&checked===revision?this.epoch+'/'+revision:undefined;
 }
 endStartup(){
  this.startup=false;
  this.renewal=undefined;
 }
 deferFirstVideo(clip:symbol,title:string,preview?:{expected:string;observed:string}){
  if(!this.startup||!this.transportLost||this.pending!==undefined||this.document!==this.ref.document)return false;
  // The very first native check can lose its transport before learning a
  // title. Only a fully reviewed read matching the confirmed preview may
  // supply that title. The new helper must independently agree with it.
  if(this.title===undefined){
   if(!preview?.expected||preview.expected!==preview.observed)return false;
   this.title=title;
  }else if(title!==this.title)return false;
  this.startup=false;
  this.renewal={clip,until:performance.now()+1350};
  return true;
 }
 // Only the next ordinary, guarded read of this speech segment can
 // reopen a lost transport. Never restart for a revoked or changed target.
 async renewFirstVideo(clip:symbol,title:string,signal:AbortSignal){
  const next=this.renewal;
  this.renewal=undefined;
  if(!next||next.clip!==clip||performance.now()>=next.until||!this.transportLost||this.pending!==undefined)return;
  check(signal);
  if(title!==this.title||this.document!==this.ref.document)fail('assist_changed');
  this.transportLost=false;
  this.epoch=randomUUID();
  this.preparedVideo=false;
  this.stream=this.open();
  await this.check(signal,title);
 }
 frontmost?:boolean;
 webReader=false;
 get boundTitle(){return this.stream?this.title:undefined;}
 private animated=false;
 // A miss is a timing hint and a list of snapshot IDs to reject. No tree,
 // image, input capability or positive result survives the first check.
 private panelMiss?:{plan:string;id:number;sample:PanelMiss};
 missed(plan:VoiceSurface,action:VoiceAction,sample:PanelMiss){
  if(action.action==='click')this.panelMiss={plan:plan.revision,id:action.id,sample};
 }
 consumeMiss(plan:VoiceSurface,action:VoiceAction){
  const miss=this.panelMiss;
  this.panelMiss=undefined;
  return action.action==='click'&&miss?.plan===plan.revision&&miss.id===action.id?miss.sample:undefined;
 }
 dispatched(revision:string|undefined,animated:boolean){
  this.endStartup();
  this.panelMiss=undefined;
  this.pending=revision;
  this.animated=animated;
 }
 async pin(target:Parameters<WindowStream['pin']>[0],signal:AbortSignal){
  try{return !!await this.stream?.pin(target,signal);}
  catch(error){this.fallback(error,signal);return false;}
 }
 private firstSection=true;
 async pinSection(target:Parameters<WindowStream['pinSection']>[0],signal:AbortSignal,revision:string){
  const pipe=this.stream,first=this.firstSection;
  if(!pipe||!this.webReader||this.frontmost!==true||this.title===undefined)return false;
  this.firstSection=false;
  const start=performance.now();
  try{
   check(signal);
   if(await pipe.pinSection(target,signal))return true;
   // The initial whole-window AX walk can spend its entire 125 ms
   // budget materializing a large document. Only a cold, exhausted
   // read on the same unchanged frame gets one more read before input.
   check(signal);
   if(!first||this.stream!==pipe||performance.now()-start<125)return false;
   const current=await this.check(signal,this.title);
   check(signal);
   if(this.stream!==pipe||current.revision!==revision||!this.webReader||this.frontmost!==true)return false;
   return await pipe.pinSection(target,signal);
  }
  catch(error){this.fallback(error,signal);return false;}
 }
 async pinLauncher(target:Parameters<WindowStream['pinLauncher']>[0],signal:AbortSignal){
  try{return !!await this.stream?.pinLauncher(target,signal);}
  catch(error){this.fallback(error,signal);return false;}
 }
 async webInverse(target:Parameters<WindowStream['webInverse']>[0],signal:AbortSignal){
  try{return !!await this.stream?.webInverse(target,signal);}
  catch(error){this.fallback(error,signal);return false;}
 }
 async prove(signal:AbortSignal){
  try{return !!await this.stream?.prove(signal);}
  catch(error){this.fallback(error,signal);return false;}
 }
 async receiptWindow(revision:string,signal:AbortSignal){
  if(!this.stream)return false;
  try{return await this.stream.waitForChange(revision,signal);}
  catch(error){this.fallback(error,signal);return false;}
 }
 async afterDispatch(signal:AbortSignal,receiptOnly=false,settleDisclosure=false){
  const revision=this.pending;
  // A state-only receipt cannot settle the next frame. Keep the revision
  // for the following visual check, including after a failed receipt.
  if(!receiptOnly)this.pending=undefined;
  if(!this.stream||revision===undefined)return;
  try{
   await this.stream.waitForChange(revision,signal);
   // Disclosures can report their new label before finishing the layout.
   // Wait for a quiet interval, bounded even if unrelated content animates.
   if(this.animated&&!receiptOnly){
    // A reversible intermediate disclosure has a stricter two-sample
    // test in VoiceComputer. Start it after one quiet-window probe.
    const end=performance.now()+(settleDisclosure?0:240);
    do{
     const state=await this.stream.check(signal);
     if(!state.revision||!await this.stream.waitForChange(state.revision,signal))break;
    }while(performance.now()<end);
   }
  }
  catch(error){this.fallback(error,signal);}
 }
 constructor(readonly ref:WindowRef,private open=()=>process.platform==='darwin'?new WindowStream(pointProgram(),ref):undefined,
  private validate=verify){
  this.document=ref.document;
  this.stream=open();
 }
 close(){this.stream?.close();this.stream=undefined;this.transportLost=false;this.renewal=undefined;}
 private fallback(error:unknown,signal:AbortSignal){
  this.close();
  check(signal);
  if(!(error instanceof Error)||error.message!=='assist_stream_unavailable')throw error;
  this.transportLost=true;
 }
 async check(signal:AbortSignal,title?:string,target?:Parameters<WindowStream['webInverse']>[0]){
  if(this.stream){
   try{
    const state=await this.stream.check(signal,target);
    if(title!==undefined&&state.title!==title||this.title!==undefined&&(state.title!==this.title||state.document!==this.document))fail('assist_changed');
    this.frontmost=state.frontmost;
    this.webReader=state.webReader===true;
    this.title=state.title;
    this.document=state.document;
    return state;
   }catch(error){this.fallback(error,signal);}
  }
  this.frontmost=undefined;
  const row=await this.validate(this.ref,'control',signal);
  if(row.document!==this.document)this.transportLost=false;
  return {title:undefined,document:row.document,revision:undefined};
 }
 private preparedVideo=false;
 async frame(title:string,signal:AbortSignal,video:boolean|VideoEncodingCache=false,approval=false):Promise<Awaited<ReturnType<WindowStream['frame']>>|undefined>{
  if(!this.stream)return;
  try{
   if(video&&!this.preparedVideo){
    this.preparedVideo=true;
    await this.stream.prewarmVideo(signal);
   }
   return await this.stream.frame(title,signal,video,approval);
  }
  catch(error){
   this.fallback(error,signal);
   const row=await this.validate(this.ref,'control',signal);
   if(row.document!==this.document)this.transportLost=false;
  }
 }
}

// A window snapshot can flatten intermediate AX containers. Walk its
// actual parent links rather than assuming that indexes are stable after
// the click. A bounded projection must still contain this entire path.
export function receiptPath(nodes:unknown[],token:string|undefined){
 if(!token)return;
 const matches=nodes.filter((n):n is Item=>record(n)&&n.element_token===token);
 const target=matches[0];
 if(matches.length!==1||!target||target.role!=='AXButton'||target.enabled!==true)return;
 const path:string[]=[];
 let node=target;
 while(path.length<10){
  const index=node.element_index,depth=node.depth;
  if(typeof index!=='number'||!Number.isSafeInteger(index)||index<0||nodes[index]!==node||
     typeof depth!=='number'||!Number.isSafeInteger(depth)||depth<0||depth>9||typeof node.role!=='string')return;
  path.push(depth+'-'+node.role);
  if(node.role==='AXWindow'){
   if(depth!==0||node.subrole!=='AXStandardWindow'||node.parent_index!=null)return;
   // A browser toolbar is at depth 1. Its controls require at least depth 2.
   return {depth:Math.max(2,Number(target.depth)-1),key:JSON.stringify(path)};
  }
  const parent=node.parent_index;
  if(typeof parent!=='number'||!Number.isSafeInteger(parent)||parent<0||parent>=index)return;
  const next=nodes[parent];
  if(!record(next)||typeof next.depth!=='number'||next.depth>=depth)return;
  node=next;
 }
}

// A disclosure may move its button horizontally. For an in-batch read,
// bind the direct native toolbar, its bounds and the full set of child
// roles. Only a new, positive inverse button is evidence. This projection
// supplies no action token and can never establish absence or text entry.
const toolbarPath=JSON.stringify(['2-AXButton','1-AXToolbar','0-AXWindow']);
type ToolbarTree=Awaited<ReturnType<typeof readAssistTree>>;
type ToolbarWindow=Pick<WindowRef,'pid'|'window'|'app'|'x'|'y'|'width'|'height'>;
function toolbarSite(nodes:unknown[],token:string|undefined,snapshot:string,ref:ToolbarWindow){
 if(!token||receiptPath(nodes,token)?.key!==toolbarPath)return;
 const rows=nodes.filter(record);
 const target=rows.find(n=>n.element_token===token);
 const bars=rows.filter(n=>n.role==='AXToolbar');
 const bar=bars[0];
 if(!target||bars.length!==1||!bar||target.parent_index!==bar.element_index||
    token!==snapshot+':'+target.element_index||bar.hidden===true||bar.visible===false||
    !record(bar.frame)||!record(target.frame))return;
 const {x,y,w,h}=bar.frame,b=target.frame;
 if(typeof x!=='number'||typeof y!=='number'||typeof w!=='number'||typeof h!=='number'||
    typeof b.x!=='number'||typeof b.y!=='number'||typeof b.w!=='number'||typeof b.h!=='number'||
    ![x,y,w,h,b.x,b.y,b.w,b.h].every(Number.isFinite)||w<=0||h<=0||b.w<4||b.h<4||
    x<ref.x||y<ref.y||x+w>ref.x+ref.width||y+h>ref.y+ref.height||
    b.x<x||b.y<y||b.x+b.w>x+w||b.y+b.h>y+h)return;
 const siblings=rows.filter(n=>n.parent_index===bar.element_index);
 if(siblings.some(n=>n.depth!==2||typeof n.role!=='string'))return;
 return JSON.stringify([x,y,w,h,bar.identifier,bar.subrole,target.identifier,target.subrole,b.y,b.w,b.h,
  siblings.map(n=>n.role).sort()]);
}

// Embedded web views can expose a navigation button directly on the
// window's only, full-size web area. Unlike a toolbar, its center cannot move,
// and no depth limit, diff, nested view or missing button can prove it.
function webButtonSite(nodes:unknown[],token:string|undefined,snapshot:string,ref:ToolbarWindow){
 if(!token||receiptPath(nodes,token)?.key!==JSON.stringify(['3-AXButton','2-AXWebArea','0-AXWindow']))return;
 const rows=nodes.filter(record);
 const areas=rows.filter(n=>n.role==='AXWebArea');
 const area=areas[0],button=rows.find(n=>n.element_token===token);
 if(areas.length!==1||!area||!button||button.parent_index!==area.element_index||
    token!==snapshot+':'+button.element_index||area.hidden===true||area.visible===false||
    !record(area.frame)||!record(button.frame))return;
 const {x,y,w,h}=button.frame;
 if(area.frame.x!==ref.x||area.frame.y!==ref.y||area.frame.w!==ref.width||area.frame.h!==ref.height||
    typeof x!=='number'||typeof y!=='number'||typeof w!=='number'||typeof h!=='number'||
    ![x,y,w,h].every(Number.isFinite)||w<4||h<4||x<ref.x||y<ref.y||x+w>ref.x+ref.width||y+h>ref.y+ref.height)return;
 const metadata=[area.identifier,area.subrole,button.identifier,button.subrole];
 return {key:JSON.stringify(metadata),anonymous:metadata.every(v=>v==null||v===''),x,y,w,h};
}

type WebButtonSite=NonNullable<ReturnType<typeof webButtonSite>>;
// A pressed web button can scale around its fixed center. This comparison
// is only for the inverse in a fresh post-click snapshot. It never binds a
// target before input or treats an animation as proof of navigation.
function sameWebButton(prior:WebButtonSite,current:WebButtonSite|undefined){
 if(!current||current.key!==prior.key||
    2*prior.x+prior.w!==2*current.x+current.w||2*prior.y+prior.h!==2*current.y+current.h)return false;
 if(prior.w===current.w&&prior.h===current.h)return true;
 // Require uniform scaling, at most two points per edge and one eighth
 // of the larger size. Translation and single-axis layout changes fail.
 return prior.w*current.h===prior.h*current.w&&
  Math.max(Math.abs(prior.w-current.w),Math.abs(prior.h-current.h))<=4&&
  Math.min(prior.w,current.w)*8>=Math.max(prior.w,current.w)*7;
}
export function webButtonReceipt(ref:ToolbarWindow,tree:ToolbarTree,token:string|undefined){
 if(!tree.entrySnapshot||tree.bounds!=null&&!sameFrame(tree.bounds,ref))return;
 const site=webButtonSite(tree.nodes,token,tree.entrySnapshot,ref);
 if(site)return {snapshot:tree.entrySnapshot,site,title:tree.title,web:true as const};
}

export function toolbarReceipt(ref:ToolbarWindow,tree:ToolbarTree,token:string|undefined){
 if(!tree.entrySnapshot||tree.bounds!=null&&!sameFrame(tree.bounds,ref))return;
 const site=toolbarSite(tree.nodes,token,tree.entrySnapshot,ref);
 if(site)return {snapshot:tree.entrySnapshot,site,title:tree.title};
}

// When a newer display tick races a still capture, the helper deliberately
// omits its stamp. Only another complete, identical frame can establish a
// toolbar comparison point. It never supplies a token or an input grant.
export async function resampleToolbar(frame:AssistFrame,signal:AbortSignal,
 read:()=>Promise<(AssistFrame&{revision?:string})|undefined>){
 check(signal);
 const next=await read();
 try{
  check(signal);
  if(next?.revision&&next.width===frame.width&&next.height===frame.height&&next.png.equals(frame.png))
   return next.revision;
 }finally{next?.png.fill(0);}
}

type NavigationSite=NonNullable<ReturnType<typeof toolbarReceipt>|ReturnType<typeof webButtonReceipt>>;

// The stream may have opened while the selected window was still in
// front. A focus hint does not establish or invalidate the inverse. The
// reader rechecks the bound window and the full control path after input.
export function canReadWebInverse(site:NavigationSite|undefined,reader:{webReader:boolean;frontmost?:boolean}|undefined){
 return !!site&&'web' in site&&site.site.anonymous&&reader?.webReader===true;
}

// Embedded web views can publish the pressed button before opening the
// sidebar. Choose the read by control structure, never by the foreground
// app hint (which can lag a window switch).
export function webExpansionAfterAck(site:NavigationSite|undefined,label:string|undefined){
 return !!site&&'web' in site&&!!label&&/^(显示|展开)/u.test(label)&&!!navigationInverse(label);
}

// A read in the same paint as the press often returns the old button.
// Reserve the end of the budget for a fresh tree and window validation.
export function webExpansionDelay(sent:number,at:number,now:number){
 return Math.max(0,Math.min(at+24,sent+275)-now);
}

type DisclosureStamp=string|{full:string;region:string};
const globalRevision=(stamp:DisclosureStamp)=>typeof stamp==='string'?stamp:stamp.full;
function sameDisclosure(a:DisclosureStamp,b:DisclosureStamp|undefined){
 if(typeof a==='string')return a===b;
 // The native region fence is retired by any subscribed window AX event
 // or by a single changed frame at the target, even if it reverts.
 return typeof b==='object'&&a.region===b.region;
}

// A slow click may overlap a read on a separate, read-only channel.
// The first paint could be the pressed state. Require a changed revision,
// fence the result after ACK and authorization, then validate the inverse.
// Keep fast replies on the original path without waiting for a paint.
export async function overlapDisclosureRead<T>(ack:Promise<T>,signal:AbortSignal,
 revision:(claim:boolean,baseline:boolean)=>Promise<DisclosureStamp|undefined>,read:()=>Promise<boolean>,waitMs=165){
 let pending=true;
 const timer=new AbortController();
 const reply=ack.finally(()=>{pending=false;timer.abort();});
 const probe=async()=>{
  // Take a new baseline on this side of the dispatch fence. A change
  // during the pre-click permission checks cannot wake this reader.
  check(signal);
  const baseline=await revision(false,true);
  check(signal);
  if(!pending||baseline===undefined)return;
  // A single late display tick can miss the first probe. Check again
  // without blocking an ACK on a full repaint wait or reading AX twice.
  let current:DisclosureStamp;
  for(let i=0;;i++){
   try{await delay(i?28:waitMs,undefined,{signal:timer.signal});}catch{if(!pending)return;fail();}
   check(signal);
   if(!pending)return;
   const state=await revision(false,false);
   check(signal);
   if(!pending||state===undefined)return;
   if(globalRevision(state)!==globalRevision(baseline)){current=state;break;}
   if(i===1)return;
  }
  const started=performance.now();
  const candidate=await read();
  check(signal);
  if(!candidate)return;
  const observed=await revision(false,false);
  if(sameDisclosure(current,observed))return {candidate,current,started};
 };
 // Drain the reader on failure or cancellation as well. No future request
 // may share a pipe with an unfinished speculative observation.
 const [value,early]=await together(reply,probe());
 check(signal);
 // A quiet stream can keep its last revision indefinitely. A slow reply
 // must not turn an old transient state into proof of the current effect.
 let candidate;
 if(early&&sameDisclosure(early.current,await revision(true,false))){
  const age=performance.now()-early.started;
  if(age>=0&&age<=165)candidate=early.candidate;
 }
 check(signal);
 return {value,candidate};
}

export async function verifiedNavigationObservation(response:Item,ref:ToolbarWindow,before:VoiceSurface,action:VoiceAction,
 prior:NavigationSite,refresh?:(args:Item)=>Promise<Item>,afterAck?:{sent:number;at:number;signal:AbortSignal;webInverse?:()=>Promise<boolean>;toolbar?:true;toolbarInverse?:()=>Promise<boolean>}){
 const packet=response.observation;
 if(response.ok!==true||response.executed!==1||response.failed_step!=null||response.total!==undefined&&response.total!==1||
    response.observe!=null||response.window_state!=null||response.error||response.isError||response.screenshot_file_path)return false;
 const read=refresh&&(()=>refresh({pid:ref.pid,window_id:ref.window,tree_format:'elements',max_elements:2000,
  include_screenshot:false,timeout_ms:treeBudget,...('web' in prior?{}:{max_depth:2})}));
 if(afterAck){
  const target=navigationReceiptTarget(before,action,ref);
  if(packet!=null||!read||!target)return false;
  const {signal,sent,at,webInverse,toolbar,toolbarInverse}=afterAck;
  check(signal);
  if(!('web' in prior)){
   if(!toolbar||webInverse)return false;
   // An individually pinned toolbar is read only after a successful
   // driver reply. An inconclusive proof needs the usual two-level read.
   if(toolbarInverse){
    const proven=await toolbarInverse();
    check(signal);
    if(proven)return true;
   }
   const fresh=await read();
   check(signal);
   return verifySnapshot(fresh);
  }
  if(toolbar||toolbarInverse)return false;
  if(webInverse&&prior.site.anonymous){
   const proven=await webInverse();
   check(signal);
   return proven||verifySnapshot(await read());
  }
  if(!webExpansionAfterAck(prior,target.label))return false;
  const remaining=webExpansionDelay(sent,at,performance.now());
  if(remaining>0){
   try{await delay(remaining,undefined,{signal});}catch(error){check(signal);throw error;}
  }
  check(signal);
  return verifySnapshot(await read());
 }
 if(!record(packet)||packet.ok!==true||packet.tool!=='get_window_state'||
    packet.error||packet.isError||packet.screenshot_file_path||packet.elements!=null||!record(packet.state))return false;
 return verifySnapshot(packet.state);
 async function verifySnapshot(raw:Item,previous?:string):Promise<boolean>{
  const web='web' in prior;
  if(raw.window_title!==prior.title||raw.window_bounds!=null&&!sameFrame(raw.window_bounds,ref)||
     raw.max_depth!=null&&(web||raw.max_depth!==2)||!Array.isArray(raw.elements)||raw.elements.length>2000||
     raw.elements.some(n=>!record(n)||typeof n.role!=='string'||!Number.isInteger(n.depth)||Number(n.depth)<0||!web&&Number(n.depth)>2))return false;
  const tree=await readAssistTree(ref,async()=>raw);
  const id=receiptSnapshot(raw,web?undefined:2);
  if(!id||id===prior.snapshot||id===previous)return false;
  const {surface,tokens}=voiceSurface(ref.app,tree.title,ref,tree.nodes,Buffer.alloc(0),tree.observations);
  const target=verifiedLocalTarget(before,action,surface);
  const original=navigationReceiptTarget(before,action,ref);
  if(!original)return false;
  if(target===undefined){
   // A web view can acknowledge the press before replacing its label. Only
   // the same enabled button in a fresh snapshot permits one read-only
   // follow-up. Neither unchanged state nor an animation proves success.
   if(!read||previous||!('web' in prior)||surface.identity!==before.identity)return false;
   const rows=surface.controls.filter(c=>c.role==='AXButton'&&c.label===original.label);
   const current=rows[0];
   if(rows.length!==1||!current||!navigationReceiptTarget(surface,{action:'click',id:current.id},ref)||
      !sameWebButton(prior.site,webButtonSite(tree.nodes,tokens.get(current.id),id,ref)))return false;
   return verifySnapshot(await read(),id);
  }
  const inverse=navigationReceiptTarget(surface,{action:'click',id:target},ref);
  if(!inverse||inverse.label!==original.inverse||inverse.inverse!==original.label)return false;
  const token=tokens.get(target);
  return 'web' in prior?sameWebButton(prior.site,webButtonSite(tree.nodes,token,id,ref)):
   toolbarSite(tree.nodes,token,id,ref)===prior.site;
 }
}

// An older driver may not support observing a toolbar in the issuing
// batch. Use its unfiltered primary read after ACK rather than treating a
// press animation on an independent connection as a finished disclosure.
export async function receiptReadStart(ack:Promise<unknown>,wake:Promise<boolean>,path?:ReturnType<typeof receiptPath>,frontmost?:boolean){
 // In a background window the first redraw is often only a press. Read
 // the complete tree on the issuing connection once the click is acknowledged.
 if(frontmost===false||path?.depth===2&&path.key===toolbarPath){
  await ack;
  return 'primary';
 }
 await Promise.race([ack,wake.then(async changed=>{if(!changed)await ack;})]);
 return 'isolated';
}

// Only the issuing connection may supply this fresh unfiltered read. Compare
// the real string as well as its digest. Coercion, an ambiguous token, a
// matching string elsewhere and the driver's own ACK are never evidence.
export function verifiedEntryObservation(ref:Pick<WindowRef,'app'|'x'|'y'|'width'|'height'>,
 before:VoiceSurface,action:VoiceAction,previous:string,tree:Awaited<ReturnType<typeof readAssistTree>>){
 if(action.action!=='setText'||!previous||!tree.entrySnapshot||tree.entrySnapshot===previous||
    tree.bounds!=null&&!sameFrame(tree.bounds,ref))return false;
 const {surface,tokens}=voiceSurface(ref.app,tree.title,ref,tree.nodes,Buffer.alloc(0),tree.observations);
 const id=verifiedEntryTarget(before,action,surface);
 const token=id!==undefined&&tokens.get(id);
 if(!token)return false;
 const rows=tree.nodes.filter((node):node is Item=>record(node)&&node.element_token===token);
 return rows.length===1&&token===tree.entrySnapshot+':'+rows[0]!.element_index&&rows[0]!.value===action.text;
}

// The same issuing connection can observe an approved final text entry
// in the same batch. Only its new unfiltered snapshot can prove the exact
// field value. A missing observation needs a fresh read, never another write.
export async function verifiedBatchEntry(response:Item,ref:ToolbarWindow,before:VoiceSurface,
 action:VoiceAction,previous:string,treeText:AssistTreeText){
 const packet=response.observation;
 if(response.ok!==true||response.executed!==1||response.failed_step!=null||
    response.total!==undefined&&response.total!==1||response.error||response.isError||
    response.observe!=null||response.window_state!=null||response.screenshot_file_path||
    !record(packet)||packet.ok!==true||packet.tool!=='get_window_state'||!record(packet.state)||
    packet.error||packet.isError||packet.elements!=null||packet.screenshot_file_path)return false;
 const tree=await readAssistTree(ref,async()=>packet.state as Item,treeText);
 return verifiedEntryObservation(ref,before,action,previous,tree);
}

// A mouse-down highlight can change the window before the disclosure
// changes in either direction. Only use an acknowledged revision to wake
// the original structural check. The wait itself never proves a result.
export function sectionReadAfterAck(surface:VoiceSurface,action:VoiceAction){
 return sectionReceiptTarget(surface,action)!==undefined;
}

export function opensNamedPanel(before:VoiceSurface,action:VoiceAction){
 return action.action==='click'&&canVerifyLocally(before,action)&&!quickNavigationTarget(before,action)&&
  (webPanelTarget(before,action)||before.controls.some(c=>c.id===action.id&&c.role==='AXButton'&&/^(展开|显示)/u.test(c.label)));
}
// Some projections omit AXExpanded. Only the same untyped, uniquely
// named launcher with its independent link is eligible for a native read.
// The helper must actually see false before, and true after, on the same
// live element and document. A missing launcher still needs the full panel.
export function nativePanelTarget(before:VoiceSurface,action:VoiceAction,
 ref:Pick<WindowRef,'x'|'y'|'width'|'height'>,current=before){
 if(action.action!=='click'||!samePanelLauncher(before,action,current)||disclosureControl(before,action)||
    !opensNamedPanel(before,action))return;
 const box=localGuideTarget(current,action),label=current.controls.find(c=>c.id===action.id)?.label;
 if(!box||!label)return;
 const x=ref.x+box.x*ref.width,y=ref.y+box.y*ref.height,w=box.w*ref.width,h=box.h*ref.height;
 if(![x,y,w,h].every(Number.isFinite)||w<4||h<4||w>1024||h>1024)return;
 return {x,y,w,h,label,expanded:false};
}
// Repainting and the AX tree can advance independently. Start the
// first full read on paint or after a short head start, whichever comes
// first. The acknowledgement is mandatory, and the original repaint
// must drain before the next query on the same native stream.
export async function panelReadStart(ack:Promise<unknown>,paint:Promise<unknown>,signal:AbortSignal){
 await Promise.all([ack,Promise.race([paint,delay(16,undefined,{signal})])]);
 check(signal);
 return 'primary';
}

function panelToken(tree:ToolbarTree,token:string|undefined){
 if(!tree.entrySnapshot||!token)return false;
 const rows=tree.nodes.filter((node):node is Item=>record(node)&&node.element_token===token);
 return rows.length===1&&token===tree.entrySnapshot+':'+rows[0]!.element_index;
}

type PanelTiming={start:number;seen:Set<PanelStage>;priorRead?:number};
type PanelMiss={source:string;observed:string;paint:string;timing?:PanelTiming};
type PanelWalk={start:number;end:number};
function panelProgress(timing?:PanelTiming,metric?:ReceiptMetric,walk?:PanelWalk){
 if(!timing)return;
 const previous=timing.priorRead;
 if(walk)timing.priorRead=walk.start;
 return (event:PanelStage)=>{
  if(timing.seen.has(event))return;
  timing.seen.add(event);
  // A full walk is not instantaneous. Bound the first read containing a
  // body separately from the later same-tree proof and the action clock.
  if(event==='panelBody'&&walk){
   if(previous!==undefined)metric?.('panelPriorRead',previous-timing.start);
   metric?.('panelBodyReadStart',walk.start-timing.start);
   metric?.('panelBodyReadEnd',walk.end-timing.start);
  }
  metric?.(event,performance.now()-timing.start);
 };
}

// A lazy disclosure can publish its group and inverse in separate paints.
// After the first miss, follow the bound window for a short time. Only a
// fresh semantic match proves the result. Never redispatch the input here.
export async function verifyOpeningPanel(ref:ToolbarWindow,before:VoiceSurface,action:VoiceAction,signal:AbortSignal,
 read:()=>Promise<{tree:ToolbarTree;revision?:string;walk?:PanelWalk}>,wait:(revision:string)=>Promise<boolean>,miss?:PanelMiss,metric?:ReceiptMetric){
 if(!opensNamedPanel(before,action))return false;
 const seen=new Set<string>(miss?[miss.source,miss.observed]:[]),end=performance.now()+550,maxReads=6;
 // A launcher can disappear just as the web view starts mounting.
 // Permit one final bounded AX walk instead of immediately switching to
 // a much more expensive full capture. Never extend a stalled old state.
 const mounting=()=>miss?.timing?.seen.has('panelLauncherGone')===true;
 let lastTree=before.axRevision,lastPaint=miss?.paint;
 for(let attempt=1;attempt<=maxReads+1;attempt++){
  check(signal);
  const start=performance.now();
  const {tree,revision,walk}=await read();
  check(signal);
  if(tree.bounds!=null&&!sameFrame(tree.bounds,ref))fail('assist_changed');
  const {surface,tokens}=voiceSurface(ref.app,tree.title,ref,tree.nodes,Buffer.alloc(0),tree.observations);
  if(surface.identity!==before.identity)fail('assist_changed');
  const id=tree.entrySnapshot;
  if(!id||seen.has(id))return false;
  seen.add(id);
  const timing=miss?.timing,seenBefore=timing?.seen.size;
  const note=panelProgress(timing,metric,walk),current=new Set<PanelStage>();
  const target=verifiedLocalTarget(before,action,surface,note?stage=>{
   current.add(stage);
   note(stage);
  }:undefined);
  if(target!==undefined)return panelToken(tree,tokens.get(target));
  if(!revision||attempt>maxReads)return false;
  const repeated=surface.axRevision===lastTree;
  const advancingHeader=!repeated&&current.has('panelToolbar')&&current.has('panelInverse')&&!current.has('panelBody');
  if(attempt===maxReads){
   // The inverse and the editor can appear on the final scheduled read
   // before their geometry settles. Spend at most one more read, only on
   // fresh progress, under the same time cap. Never join the two trees.
   if(start>=end||!timing||!mounting()||(!advancingHeader&&timing.seen.size===seenBefore)||
      !(timing.seen.has('panelInverse')||timing.seen.has('panelBody'))||performance.now()>=end+160)return false;
   continue;
  }
  if(performance.now()>=end){
   if(!mounting()||start>=end||performance.now()>=end+160)return false;
   continue;
  }
  // A lazy page may remove the launcher long before the panel arrives.
  // Back off on a repeated intermediate tree too. If a new frame already
  // arrived during a slow walk, sample it now without waiting for another.
  const previous=lastPaint,changedPaint=previous!==undefined&&previous!==revision;
  lastTree=surface.axRevision;
  lastPaint=revision;
  const slow=performance.now()-start>=60;
  if(slow&&(advancingHeader||changedPaint)){
   // An incomplete toolbar can still be sliding into the viewport. The
   // previous walk already spanned a frame. Don't block on another paint.
   continue;
  }
  if(mounting()&&timing?.seen.size===1){
   await wait(revision);
  }else if(repeated){
   if(!changedPaint||!slow){
    const painted=await wait(revision);
    check(signal);
    if(!painted&&attempt>1&&end-performance.now()>160)await wait(revision);
   }
  }else if(!slow||attempt>2&&!changedPaint)await wait(revision);
  check(signal);
  if(performance.now()>=end&&!mounting())return false;
 }
 return false;
}

async function independentReceipt(ref:WindowRef,stream:ControlStream,signal:AbortSignal,
 before:VoiceSurface,action:VoiceAction,treeText:AssistTreeText,metric:ReceiptMetric|undefined,
 ready:Promise<Awaited<ReturnType<typeof guardTools>>|undefined>,
 repaint:Promise<unknown>=Promise.resolve(),isolated?:()=>Promise<Item|undefined>|undefined,
 remember?:(revision?:string)=>void,path?:ReturnType<typeof receiptPath>,entrySnapshot?:string,panel?:{snapshot:string;plan:VoiceSurface;timing:PanelTiming;native:boolean}){
 let projection=false,walk:PanelWalk|undefined;
 const [tree]=await together(ready.then(call=>measure(metric,'axRead',async()=>{
  const pending=isolated?.();
  if(!pending){
   const start=performance.now();
   const tree=call&&await readAssistTree(ref,async args=>(await call('get_window_state',args)).data,treeText);
   if(panel)walk={start,end:performance.now()};
   return tree;
  }
  const value=await pending;
  if(value){
   projection=value.elements_complete!==true;
   return readAssistTree(ref,async()=>value,treeText);
  }
 })),repaint);
 if(!tree)return false;
 const current=await measure(metric,'receiptCheck',()=>stream.check(signal,tree.title));
 remember?.(current.revision);
 check(signal);
 if(action.action==='setText'){
  return !projection&&current.revision!==undefined&&entrySnapshot!==undefined&&
   verifiedEntryObservation(ref,before,action,entrySnapshot,tree);
 }
 const {surface,tokens}=voiceSurface(ref.app,tree.title,ref,tree.nodes,Buffer.alloc(0),tree.observations);
 if(surface.identity!==before.identity)fail('assist_changed');
 if(panel){
  if(projection||!current.revision||!tree.entrySnapshot||tree.entrySnapshot===panel.snapshot||
     tree.bounds!=null&&!sameFrame(tree.bounds,ref))return false;
  const target=verifiedLocalTarget(before,action,surface,panelProgress(panel.timing,metric,walk));
  if(target!==undefined)return panelToken(tree,tokens.get(target));
  if(panel.native&&action.action==='click'&&stream.frontmost===true&&stream.webReader&&
     nativePanelTarget(before,action,ref,surface)&&panelToken(tree,tokens.get(action.id))&&
     await measure(metric,'axRead',()=>stream.prove(signal))){
   const latest=await measure(metric,'receiptCheck',()=>stream.check(signal,tree.title));
   check(signal);
   if(latest.revision===current.revision&&stream.frontmost===true&&stream.webReader){
    metric?.('nativeProven',1);
    return true;
   }
  }
  stream.missed(panel.plan,action,{source:panel.snapshot,observed:tree.entrySnapshot,paint:current.revision,timing:panel.timing});
  return false;
 }
 const target=verifiedLocalTarget(before,action,surface);
 if(target===undefined||!tokens.has(target))return false;
 if(!projection)return true;
 if(current.revision===undefined||path&&receiptPath(tree.nodes,tokens.get(target))?.key!==path.key)return false;
 // The standalone projection cannot establish absence or panel creation.
 // Require the inverse on the same button site; a new action still needs a
 // fresh guarded observation. Discard the isolated token with this snapshot.
 const location=navigationReceiptTarget(before,action,ref);
 return !!location&&matchesReceiptTarget({...location,label:location.inverse,inverse:location.label},
  surface,{action:'click',id:target},ref);
}

// Live video is an observation only. A moving window can repaint while
// its exact captured pixels are being checked by OCR. Require two fresh,
// unfiltered reads of the bound window around that frame in this case.
// This rule must never be used to claim a warm frame or authorize input.
export function checkedMotionFrame(ref:Pick<WindowRef,'app'|'x'|'y'|'width'|'height'>,
 before:Awaited<ReturnType<typeof readAssistTree>>,after:Awaited<ReturnType<typeof readAssistTree>>,
 current:VoiceSurface,elapsed:number){
 if(!(elapsed>=0&&elapsed<1350)||before.title!==after.title||
    !before.entrySnapshot||!after.entrySnapshot||before.entrySnapshot===after.entrySnapshot||
    before.bounds!=null&&!sameFrame(before.bounds,ref)||after.bounds!=null&&!sameFrame(after.bounds,ref))return false;
 const prior=voiceSurface(ref.app,before.title,ref,before.nodes,Buffer.alloc(0),before.observations).surface;
 return prior.identity===current.identity&&prior.axRevision===current.axRevision;
}

type TreeWindow=Pick<WindowRef,'pid'|'window'|'x'|'y'|'width'|'height'>;
type ReadTreeData=(args:Item)=>Promise<Item>;
type ReviewTree=(get:()=>ReturnType<typeof readAssistTree>,active:AbortSignal)=>ReturnType<typeof readAssistTree>;

// Only the selected window's explicit, temporary AX failure qualifies.
// Never retry a generic transport error or treat the partial rows as proof.
function interruptedTree(data:Item,ref:TreeWindow,title:string){
 const timeout=(reason:unknown)=>reason==='timeout'||reason==='ax_timeout'||reason==='time_budget'||reason==='over_budget';
 const cut=data.truncated===true&&(data.truncation_reason==null||timeout(data.truncation_reason))&&
  data.degraded!==true&&data.degraded_reason==null;
 const missing=timeout(data.degraded_reason)&&data.truncation_reason==null&&
  (data.elements==null||Array.isArray(data.elements)&&data.elements.length===0);
 if(!cut&&!missing||data.pid!==ref.pid||data.window_id!==ref.window||data.window_title!==title||
    data.window_bounds!=null&&!sameFrame(data.window_bounds,ref)||data.ax_host_window_id!=null||
    data.ok===false||data.error||data.isError||data.observations_truncated===true||data.screenshot_file_path||
    data.query!=null||data.since!=null||data.diff!=null||data.tree_diff!=null||data.max_depth!=null||
    data.elements!=null&&!Array.isArray(data.elements)||data.observations!=null&&!Array.isArray(data.observations))return false;
 const nodes=[...(Array.isArray(data.elements)?data.elements:[]),...(Array.isArray(data.observations)?data.observations:[])];
 if(nodes.some(n=>!record(n)||n.is_password===true||/AX(?:SecureTextField|Sheet|Dialog|SystemDialog|Popover|Drawer)/.test(String(n.role)+' '+String(n.subrole))))return false;
 if(nodes.length&&(nodes[0].role!=='AXWindow'||nodes[0].subrole!=='AXStandardWindow'||
    nodes.some((n,i)=>i>0&&n.role==='AXWindow')))return false;
 if(sensitiveText(title))fail('assist_capture_sensitive');
 new AssistTreeText().check(nodes);
 return true;
}

// One extra read across BOTH sides of an intermediate observation. Wait for
// the image check to finish: an OCR failure must outrank an incomplete tree.
export function disclosureTreeReader(ref:TreeWindow,signal:AbortSignal,text:AssistTreeText,read:ReadTreeData,
 recovery?:{title:string;renew:(active:AbortSignal)=>Promise<ReadTreeData>}){
 return async (review:ReviewTree=get=>get())=>{
  if(!recovery)return review(()=>readAssistTree(ref,read,text),signal);
  const interrupted=Error('assist_capture');
  try{
   return await review(()=>readAssistTree(ref,async args=>{
    const data=await read(args);
    if(recovery&&interruptedTree(data,ref,recovery.title))throw interrupted;
    return data;
   },text),signal);
  }catch(error){
   if(error!==interrupted||!recovery)throw error;
   const {title,renew}=recovery;
   recovery=undefined;
   check(signal);
   const active=AbortSignal.any([signal,AbortSignal.timeout(1200)]);
   const fresh=await renew(active);
   check(active);
   return review(()=>readAssistTree(ref,async args=>{
    check(active);
    const data=await fresh({...args,timeout_ms:900});
    check(active);
    if(data.window_title!==title||data.window_bounds!=null&&!sameFrame(data.window_bounds,ref))fail('assist_changed');
    if(data.ok===false||data.error||data.isError||data.ax_host_window_id!=null||data.truncation_reason||
       data.query!=null||data.since!=null||data.diff!=null||data.tree_diff!=null||data.max_depth!=null)fail();
    return data;
   },text),active);
  }
 };
}

async function sample(ref:WindowRef,{client,images,treeText,command,version}:Connection,signal:AbortSignal,review?:Review,stream?:ControlStream){
 let png:Buffer|undefined;
 try{
  const settle=review&&'observe' in review&&review.settleDisclosure;
  // The driver and tool catalog can be checked during a settling delay.
  // Permission, recording status and both fresh reads stay after the gate.
  const gate=review&&'observe' in review?review.beforeRead?.():undefined;
  const repaint=Promise.resolve(stream?.afterDispatch(signal,false,settle));
  const [call]=await together(guardTools(client,signal,gate),together(Promise.resolve(gate),repaint));
  const target={pid:ref.pid,window_id:ref.window};
  const boundTitle=stream?.boundTitle;
  const guard=disclosureTreeReader(ref,signal,treeText,async args=>(await call('get_window_state',args)).data,
   settle&&stream&&boundTitle!==undefined?{title:boundTitle,async renew(active){
    const fresh=await guardTools(client,active);
    if((await stream.check(active,boundTitle)).title!==boundTitle)fail('assist_changed');
    return async args=>(await fresh('get_window_state',args)).data;
   }}:undefined);
  // A recent, fully checked observation can be the first tree. It only
  // supplies a comparison digest. The token always comes from a fresh tree
  // taken after the latest image and OCR, never from this earlier observation.
  if(review&&'inspect' in review)images.rechecking(review.before);
  // Consecutive observations may reuse region hashes for identical pixels
  // only. A fresh frame, full tree, OCR guard and stream binding still run.
  const prior=images.takeBaseline(review&&'inspect' in review?review.before:review?.previous);
  // A bound, read-only observation never issues input. Inspect its entire
  // tree alongside the local OCR pass. Actions still compare both revisions.
  const observed=review&&'observe' in review;
  const candidateSink=review&&'observe' in review?review.video:undefined;
  const sink=candidateSink?.ready?.()===false?undefined:candidateSink;
  const clip=review&&'observe' in review?review.clip:undefined;
  const first=!sink&&(prior||observed)&&boundTitle!==undefined?undefined:await guard();
  if(sink&&boundTitle!==undefined&&first?.title!==boundTitle)fail('assist_changed');
  const title=first?.title??boundTitle??fail();
  const binding=review?'control':!!ref.document;
  if(!stream)await verify(ref,binding,signal);
  if(clip&&sink?.ready?.())await stream?.renewFirstVideo(clip,title,signal);
  const requestVideo=!!sink&&sink.ready?.()!==false;
  const capturedAt=performance.now();
  const approval=!!review&&('inspect' in review?disclosureControl(review.before,review.intent)&&
   !quickNavigationTarget(review.before,review.intent)&&!webPanelTarget(review.before,review.intent):review.approval===true);
  const shot=await stream?.frame(title,signal,requestVideo?sink.encoding??true:false,approval&&!requestVideo);
  let frame:AssistFrame|undefined=shot&&{png:shot.png,width:shot.width,height:shot.height};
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
  const frameReadyAt=shot?.revision!==undefined?performance.now():undefined;
  const checkedFrame=frame,normalized=frame.png;
  let revision:string|undefined;
  try{
   // Pinning is read-only. Do it before the authoritative post-image tree,
   // so the button and its token are always checked after that extra IPC.
   // Animation ticks alone neither invalidate a button nor authorize it.
   const candidate=review&&'inspect' in review&&review.receipt&&stream&&shot?.revision!==undefined?
    navigationReceiptTarget(review.before,review.intent,ref):undefined;
   const toolbarHint=review&&'inspect' in review&&images.preferToolbar(call.toolbarObservation,review.before,review.intent);
   const racedBar=toolbarHint&&review&&'inspect' in review&&review.receipt&&shot&&shot.revision===undefined&&stream?.frontmost===false?
    navigationReceiptTarget(review.before,review.intent,ref):undefined;
   const barRevision=racedBar&&stream&&await resampleToolbar(checkedFrame,signal,()=>stream.frame(title,signal));
   const bound=candidate&&stream&&stream.frontmost===true&&!toolbarHint&&await stream.pin(candidate,signal)?candidate:undefined;
   const pinnedBar=candidate&&toolbarHint&&stream?.webReader&&stream.frontmost===false&&await stream.pin(candidate,signal);
   const section=!candidate&&review&&'inspect' in review&&review.receipt&&stream?.webReader&&
    stream.frontmost===true?sectionReceiptTarget(review.before,review.intent):undefined;
   const pinnedSection=section&&stream&&shot?.revision!==undefined&&await stream.pinSection(section,signal,shot.revision);
   const launcher=!candidate&&!section&&review&&'inspect' in review&&review.receipt&&stream?.webReader&&
    stream.frontmost===true&&shot?.revision!==undefined?nativePanelTarget(review.before,review.intent,ref):undefined;
   const pinnedLauncher=launcher&&stream&&await stream.pinLauncher(launcher,signal);
   const last=await guard((get,active)=>images.review(checkedFrame,active,!!review&&'inspect' in review,async()=>{
    const tree=await get();
    if(tree.title!==title)fail('assist_changed');
    if(!stream)await verify(ref,binding,active);
    else if(!sink)revision=(await stream.check(active,title)).revision;
    return tree;
   }));
   if(review){
    const {surface,tokens}=voiceSurface(ref.app,title,ref,last.nodes,frame.png,last.observations);
    await recordControlRegions(surface,frame,ref,signal,prior);
    // For live images, bind the PID, window number, title and geometry
    // after OCR and region checks. Only the signed stream can supply this
    // evidence. A driver's controls list alone cannot establish ownership.
    if(sink&&stream)revision=(await stream.check(signal,title)).revision;
    check(signal);
    images.remember(surface,capturedAt);
    if(call.toolbarObservation)images.noteToolbar(ref,last,surface,tokens,stream?.frontmost);
    if('observe' in review){
     if(review.expectedIdentity!==undefined&&surface.identity!==review.expectedIdentity)fail('assist_changed');
     review.observe(surface);
     try{
      if(requestVideo&&sink.ready?.()!==false){
       if(!shot?.video||revision===undefined){
        const preview=review.expectedIdentity?{expected:review.expectedIdentity,observed:surface.identity}:undefined;
        if(shot?.videoUnavailable||!clip||!stream?.deferFirstVideo(clip,title,preview))review.unavailable?.();
       }else if(shot.revision!==undefined){
        const moving=revision!==shot.revision;
        if(!moving||first&&checkedMotionFrame(ref,first,last,surface,performance.now()-capturedAt)){
         stream?.endStartup();
         sink({...shot.video,stableHash:surface.image,identity:surface.identity,
          axRevision:surface.axRevision,source:frame,...(moving?{moving:true}:{}),
          ...videoChoiceHint(stream?.frontmost,surface.controls)});
        }
       }
      }
     }catch{/* Optional transport failure keeps the verified PNG path. */}
     return {frame,capturedAt,frameReadyAt,native,revision:stream?.evidence(shot?.revision,sink?revision:undefined)};
    }
    // Never expose a sender for an inconsistent sample. Discard its
    // baseline so a second read obtains two fresh trees around the image.
    const earlier=first?voiceSurface(ref.app,title,ref,first.nodes,normalized,first.observations).surface:prior;
    if(!earlier)return fail('assist_changed');
    if(earlier.axRevision!==surface.axRevision&&
       (first||prior!==review.before||!sameControlRegion(prior,review.intent,surface))){
     images.takeBaseline();
     if(first)await recordControlRegions(earlier,frame,ref,signal);
     await review.inspect(surface,async()=>fail('assist_changed'),earlier);
     return {frame,capturedAt,frameReadyAt,native,revision:shot?.revision};
    }
    await review.inspect(surface,async action=>{
     if((await call('get_recording_state',{})).data.enabled!==false)fail();
     const step=actionStep(surface,tokens,action,review.directEntry);
     // Only verified navigation and a terminal, explicitly approved entry
     // have their own window-specific result check instead of a generic delay.
     const entrySnapshot=!review.directEntry&&review.receipt&&step.tool==='set_value'&&stream&&revision!==undefined&&
      (last.bounds==null||sameFrame(last.bounds,ref))&&canVerifyEntry(surface,action)?last.entrySnapshot:undefined;
     if(call.fastClick&&(stream||review.receipt)&&step.tool==='click'&&canVerifyLocally(surface,action)||call.fastEntry&&entrySnapshot){
      Object.assign(step.args,{post_action_wait:'none'});
     }
     const snapshot=sameFrame(last.bounds,ref)?last.snapshot:undefined;
     // The native reader is read-only. This binding never supplies an
     // input token and only survives an identical, fresh pre-click tree.
     const sectionBound=!!pinnedSection&&revision!==undefined&&stream?.webReader&&stream.frontmost===true&&
      action.action==='click'&&review.intent.action==='click'&&review.intent.id===action.id&&
      surface.axRevision===review.before.axRevision&&surface.identity===review.before.identity&&
      sectionReceiptTarget(surface,action)!==undefined;
     const launcherBound=!!pinnedLauncher&&revision!==undefined&&stream?.webReader===true&&stream.frontmost===true&&
      !!last.entrySnapshot&&action.action==='click'&&review.intent.action==='click'&&review.intent.id===action.id&&
      surface.axRevision===review.before.axRevision&&nativePanelTarget(review.before,action,ref,surface)!==undefined;
     const pinned=sectionBound||bound!==undefined&&revision!==undefined&&matchesReceiptTarget(bound,surface,action,ref);
     const reversible=!pinned&&review.receipt&&stream&&revision!==undefined&&candidate&&call.fullObservation&&
      step.tool==='click'&&matchesReceiptTarget(candidate,surface,action,ref);
     // A replacement stamp is confined to the post-ACK toolbar proof.
     // Both the post-image tree and the original command must still agree.
     const resampled=!pinned&&barRevision!==undefined&&revision===barRevision&&racedBar&&stream?.frontmost===false&&
      step.tool==='click'&&review.intent.action==='click'&&review.intent.id===action.id&&surface.identity===review.before.identity&&
      surface.axRevision===review.before.axRevision&&matchesReceiptTarget(racedBar,surface,action,ref);
     const toolbar=(reversible||resampled)&&call.toolbarObservation?toolbarReceipt(ref,last,step.args.element_token):undefined;
     const site=toolbar??(reversible?webButtonReceipt(ref,last,step.args.element_token):undefined);
     const direct=canReadWebInverse(site,stream)?candidate:undefined;
     const backgroundToolbar=!!toolbar&&stream?.frontmost===false;
     const barBound=backgroundToolbar&&pinnedBar&&stream.webReader&&surface.axRevision===review.before.axRevision&&
      surface.identity===review.before.identity&&review.intent.action==='click'&&review.intent.id===action.id;
     const afterAck=!!direct||backgroundToolbar||webExpansionAfterAck(site,candidate?.label);
     const inlineEntry=!!entrySnapshot&&call.fastEntry&&call.fullObservation;
     const observe=(site?!afterAck:inlineEntry||!pinned&&!launcherBound&&review.receipt&&stream&&snapshot&&call.fullObservation&&step.tool==='click'&&canVerifyLocally(surface,action))?
      {since:null,tree_format:'elements',include_screenshot:false,max_elements:2000,timeout_ms:treeBudget,...(toolbar?{max_depth:2}:{})}:undefined;
     const isolated=candidate&&!pinned&&!site&&!observe&&stream&&review.receipt&&revision!==undefined&&step.tool==='click'&&canVerifyLocally(surface,action)?
      client.receiptReader:undefined;
     const path=isolated&&candidate&&matchesReceiptTarget(candidate,surface,action,ref)?
      receiptPath(last.nodes,step.args.element_token):undefined;
     const press=direct&&review.watch&&review.receipt&&stream&&revision!==undefined?
      prepareDisclosure(ref,title,direct,{quick:review.quick===true,front:stream.frontmost,reader:stream.webReader,
       authorized:review.beforeDispatch,signal}):undefined;
     const baseline=(isolated||ref.frontTitle!==undefined)&&stream?(await stream.check(signal,title)).revision:undefined;
     if(review.directEntry){
      if(ref.frontTitle!==title||!stream||!review.watch||!review.beforeDispatch||!review.receipt||
         action.action!=='setText'||action!==review.intent||step.tool!=='set_value'||!last.entrySnapshot||
         !step.args.element_token.startsWith(last.entrySnapshot+':'))return fail('assist_changed');
      const proof=await readField(ref,surface,action,signal);
      if(needsEditorFocus(surface)&&proof.focused!==true)return fail('assist_changed');
      if(proof.entryDigest!==entryDigest(''))return fail('assist_entry_not_empty');
     }
     await review.watch?.check();
     const started=performance.now();
     let submitted=false;
     const metric=review.metric;
     if(press&&direct&&stream&&revision!==undefined&&review.receipt&&review.watch){
      // Use the same synchronous one-use authorization fence and the
      // same post-action checks. A successful press is never an effect.
      await measure(metric,'driverAck',async()=>press());
      metric?.('nativeDispatch',1);
      const priorRevision=revision;
      stream.dispatched(priorRevision,true);
      images.takeBaseline();
      const at=performance.now();
      const [verified]=await together(measure(metric,'axRead',async()=>{
       // The inverse must be found in a new whole-window walk. Allow
       // one delayed read when the application is still painting.
       if(await stream.webInverse(direct,signal))return true;
       await stream.receiptWindow(priorRevision,signal);
       return stream.webInverse(direct,signal);
      }),together(guardTools(client,signal),driver(signal)).then(([,current])=>{
       if(current.command!==command||current.version!==version)fail('assist_changed');
      }));
      await review.watch.check();
      check(signal);
      metric?.('webInverse',Number(verified));
      if(verified){
       metric?.('nativeProven',1);
       review.receipt(performance.now()-at);
      }
      return;
     }
     const dispatch=measure(metric,'driverAck',()=>dispatchVoiceStep(signal,review.beforeDispatch,()=>{
      const result=client.callTool({name:'run_steps',
       arguments:{...target,steps:[step],...(observe?{observe}:{})}},{signal,timeout:observe?treeBudget+5000:5000});
      submitted=true;
      return result;
     }));
     if(submitted)stream?.dispatched(revision,surface.controls.some(c=>c.id===action.id&&c.role==='AXButton'));
     if(review.directEntry&&action.action==='setText'){
      // The ACK is never evidence of a write. Verify the same foreground
      // editor after dispatch, even when the driver omits AXValue.
      await dispatch;
      const at=performance.now();
      images.takeBaseline();
      const [,current]=await together(guardTools(client,signal),driver(signal));
      if(current.command!==command||current.version!==version)fail('assist_changed');
      const proof=await measure(metric,'axRead',()=>readField(ref,surface,action,signal));
      if(proof.entryDigest!==entryDigest(action.text))fail('assist_effect_unknown');
      await review.watch?.check();
      check(signal);
      review.receipt?.(performance.now()-at);
      return;
     }
     // A successful driver reply is mandatory even when the native reader
     // has a reference to the control. Missing proof falls back to a guarded
     // read in VoiceComputer. Never resubmit a click to obtain its receipt.
     if(submitted&&site&&stream&&review.receipt){
      images.takeBaseline();
      const ack=dispatch.then(response=>({response,at:performance.now()}));
      const permission=together(guardTools(client,signal,ack),ack.then(()=>driver(signal))).then(([read,current])=>{
       if(current.command!==command||current.version!==version)fail('assist_changed');
       return read;
      });
      const front=stream.frontmost;
      // Only an inverse at a fixed site has a local fence. A moving
      // toolbar would invalidate its own speculative read every frame.
      const received=direct&&revision!==undefined?
       overlapDisclosureRead(ack,signal,async(claim,baseline)=>{
        if(claim){
         // Do the final revision comparison *after* the post-ACK checks.
         // A change during a slow permission check invalidates the pre-read.
         await permission;
         await review.watch?.check();
         check(signal);
        }
        const state=await measure(metric,'receiptCheck',()=>stream.check(signal,title,baseline?undefined:direct));
        if(front===undefined||stream.frontmost!==front||!state.revision||direct&&!stream.webReader)return;
        return direct&&state.regionRevision?{full:state.revision,region:state.regionRevision}:state.revision;
       },
        async()=>{
         await review.watch?.check();
         check(signal);
         return measure(metric,'axRead',()=>stream.webInverse(direct,signal));
        }):ack.then(value=>({value,candidate:undefined}));
      const proof=received.then(async({value:{response,at},candidate:early})=>{
       let refreshed=false;
       const refresh=async(args:Item)=>{
        const read=await (refreshed?guardTools(client,signal):permission);
        refreshed=true;
        await review.watch?.check();
        check(signal);
        return (await read('get_window_state',args)).data;
       };
       let native=false;
       const toolbarInverse=barBound?async()=>{
        metric?.('nativePinned',1);
        native=await stream.prove(signal);
        return native;
       }:undefined;
       const webInverse=direct?async()=>{
        native=early===true||await stream.webInverse(direct,signal);
        metric?.('webInverse',Number(native));
        return native;
       }:undefined;
       const verified=await measure(metric,'axRead',
        ()=>verifiedNavigationObservation(response,ref,surface,action,site,refresh,
         afterAck?{sent:started,at,signal,webInverse,toolbar:backgroundToolbar?true:undefined,toolbarInverse}:undefined));
       if(!verified)return;
       // Only a successfully consumed pre-read already passed the last
       // fence. A replacement snapshot has its own window and input checks.
       if(early&&!refreshed){
        metric?.('earlyReceipt',1);
        return {at,native,checked:true};
       }
       if(!native||barBound){
        const state=await measure(metric,'receiptCheck',()=>stream.check(signal,title));
        if(state.revision===undefined||native&&barBound&&(stream.frontmost!==false||!stream.webReader))return;
       }
       return {at,native,checked:false};
      });
      const [result]=await together(proof,permission);
      if(result){
       if(!result.checked)await review.watch?.check();
       check(signal);
       if(result.native)metric?.('nativeProven',1);
       review.receipt(performance.now()-result.at);
      }
      return;
     }
     if(submitted&&pinned&&stream&&review.receipt){
      metric?.('nativePinned',1);
      images.takeBaseline();
      const ack=dispatch.then(()=>performance.now());
      const proof=ack.then(async sentAt=>{
       // AXExpanded can lag the short driver ACK. A paint only wakes
       // the native re-read. A miss still needs full structural evidence.
       if(sectionBound)await measure(metric,'repaintWait',()=>stream.afterDispatch(signal,true));
       const [proven,current]=await together(measure(metric,'axRead',()=>stream.prove(signal)),driver(signal));
       if(current.command!==command||current.version!==version)fail('assist_changed');
       return {proven,sentAt};
      });
      const [{proven,sentAt}]=await together(proof,guardTools(client,signal,ack));
      if(proven){
       const state=await measure(metric,'receiptCheck',()=>stream.check(signal,title));
       if(state.revision===undefined||sectionBound&&(stream.frontmost!==true||!stream.webReader))return;
       metric?.('nativeProven',1);
       await review.watch?.check();
       check(signal);
       review.receipt(performance.now()-sentAt);
      }
      return;
     }
     if(submitted&&inlineEntry&&entrySnapshot&&stream&&review.receipt){
      images.takeBaseline();
      const ack=dispatch.then(response=>({response,at:performance.now()}));
      const proof=ack.then(async({response,at})=>{
       const [verified,current]=await together(measure(metric,'axRead',
        ()=>verifiedBatchEntry(response,ref,surface,action,entrySnapshot,treeText)),driver(signal));
       if(current.command!==command||current.version!==version)fail('assist_changed');
       if(verified&&(await measure(metric,'receiptCheck',()=>stream.check(signal,title))).revision!==undefined)return at;
      });
      const [at]=await together(proof,guardTools(client,signal,ack));
      if(at!==undefined){
       await review.watch?.check();
       check(signal);
       review.receipt(performance.now()-at);
      }
      return;
     }
     // Only an isolated, read-only connection can observe a confirmed
     // window before acknowledgement. The action queue must still pass
     // its own permission and recording checks after the click succeeds.
     if(submitted&&!observe&&review.receipt&&stream&&revision!==undefined&&
        (step.tool==='click'&&canVerifyLocally(surface,action)||entrySnapshot)){
      let pending=true;
      const ack=dispatch.then(()=>performance.now()).finally(()=>{pending=false;});
      // A timeout alone is not evidence. Always drain the native
      // wait before checking the same pipe again.
      const wake=isolated&&baseline!==undefined?
       measure(metric,'repaintWait',()=>stream.receiptWindow(baseline,signal)):undefined;
      const disclosure=!wake&&step.tool==='click'&&sectionReadAfterAck(surface,action);
      const redraw:Promise<unknown>=wake??(disclosure?ack.then(()=>measure(metric,'repaintWait',async()=>{
       check(signal);
       const current=await stream.check(signal,title);
       check(signal);
       if(current.revision!==undefined)await stream.receiptWindow(current.revision,signal);
      })):measure(metric,'repaintWait',()=>stream.afterDispatch(signal,true)));
      // Text is read only after a successful write and fresh permissions.
      // Its native repaint may overlap the read but must finish before proof.
      const panel=!wake&&last.entrySnapshot&&opensNamedPanel(surface,action)?
       {snapshot:last.entrySnapshot,plan:review.before,native:launcherBound,timing:{start:started,seen:new Set<PanelStage>()}}:undefined;
      if(panel?.native)metric?.('nativePinned',1);
      const gate:Promise<unknown>=wake?receiptReadStart(ack,wake,path,stream.frontmost):
       panel?panelReadStart(ack,redraw,signal):entrySnapshot?ack:together(ack,redraw);
      const bind=async()=>{
       const [window,current]=await measure(metric,'receiptCheck',()=>together(stream.check(signal,title),driver(signal)));
       if(current.command!==command||current.version!==version)fail('assist_changed');
       return window.revision;
      };
      const primary=guardTools(client,signal,ack);
      let separate=false;
      const ready=gate.then(reader=>{
       separate=reader==='isolated'&&!!wake&&pending;
       return separate?undefined:primary;
      });
      // The panel path always checks the bound window after the full
      // tree and repaint. Check the driver in parallel with that tree.
      const binding=panel?together(redraw,ack.then(()=>driver(signal))).then(([,current])=>{
       if(current.command!==command||current.version!==version)fail('assist_changed');
      }):together(gate,redraw).then(bind);
      images.takeBaseline();
      let observed:string|undefined,concurrent=false;
      const proof=independentReceipt(ref,stream,signal,surface,action,treeText,metric,ready,binding,
       ()=>{
        if(!separate||!isolated)return;
        return Promise.resolve(review.watch?.check()).then(()=>{
         // An ACK can arrive during the permission and input checks.
         // Only reads actually started before it need the extra fence.
         concurrent=pending;
         return isolated(ref.pid,ref.window,signal,path?.depth);
        });
       },
       value=>{observed=value;},path,entrySnapshot,panel);
      // As soon as the driver acknowledges the click we can recheck its
      // privileges while the isolated reader finishes. Keep the final
      // version comparison after both reads, never before the reply.
      const authorized=together(ack,primary).then(([at])=>at);
      const [sentAt,verified]=await together(authorized,proof);
      if(verified){
       if(concurrent&&(observed===undefined||observed===baseline||await bind()!==observed))return;
       await review.watch?.check();
       check(signal);
       review.receipt(performance.now()-sentAt);
      }
      return;
     }
     const response=await dispatch;
     if(observe&&stream&&snapshot&&await measure(metric,'axRead',
      ()=>verifiedClickObservation(response,ref,surface,action,snapshot,treeText))){
      await measure(metric,'receiptCheck',()=>together(guardTools(client,signal),stream.check(signal,title)));
      await review.watch?.check();
      check(signal);
      review.receipt?.(performance.now()-started);
     }
    });
   }
   return {frame,capturedAt,frameReadyAt,native,revision:shot?.revision};
  }catch(error){frame.png.fill(0);throw error;}
  finally{shot?.video?.data.fill(0);shot?.video?.rgb?.fill(0);}
 }catch(error){
  check(signal);
  if(error instanceof Error&&['assist_changed','assist_effect_unknown','assist_entry_not_empty','assist_control_blocked','assist_held','assist_permission','assist_taken_over','assist_capture_sensitive'].includes(error.message))throw error;
  return fail();
 }finally{png?.fill(0);}
}

// Two identical new images with the original, complete accessibility tree
// can be shown for a new decision. This error never carries a driver token.
export class VoiceSelectionChanged extends Error{
 constructor(readonly surface:VoiceSurface){super('assist_changed');}
}

// A background toolbar can repaint for a second with an identical control
// tree. Never broaden the pixel match. Require two fresh copies of the
// approved revision, or let a settled replacement request its own decision.
async function waitForRepaint(before:VoiceSurface,first:VoiceSurface,action:VoiceAction,signal:AbortSignal,
 read:(inspect:Inspect)=>Promise<AssistFrame>,renewed:boolean){
 const start=performance.now(),deadline=start+2400;
 let prior=first;
 for(let i=0;i<8&&performance.now()<deadline;i++){
  check(signal);
  try{await delay(175,undefined,{signal});}catch(error){check(signal);throw error;}
  check(signal);
  if(performance.now()>=deadline)break;
  let next:VoiceSurface|undefined;
  const frame=await read(async (surface,send,preceding)=>{
   check(signal);
   if(preceding||performance.now()>=deadline||!canAwaitApprovedRevision(before,action,surface,renewed))fail('assist_changed');
   if(surface.revision===before.revision&&prior.revision===before.revision)return send(action);
   next=surface;
  });
  frame.png.fill(0);
  if(!next)return;
  check(signal);
  if(!renewed&&performance.now()-start>=1300&&next.revision===prior.revision&&next.revision!==before.revision)
   throw new VoiceSelectionChanged(next);
  prior=next;
 }
 return fail('assist_changed');
}

// Recheck an image-only change once. If two matching reads require a new
// decision, finish the successful read first so the driver keeps its connection.
// Only the newly approved image can authorize a click, even if a caret cycles
// back to the old picture. Never retain a sender or token between samples.
export async function performWithRecheck(before:VoiceSurface,action:VoiceAction,signal:AbortSignal,
 read:(inspect:Inspect)=>Promise<AssistFrame>,supersededImage?:string,focused?:(current:VoiceSurface)=>Promise<boolean>,directEntry=false){
 let alternate:VoiceSurface|undefined,settling=false,resampled=false;
 for(let pass=0;pass<3;){
  check(signal);
  let changed:VoiceSurface|undefined,unstable=false;
  const frame=await read(async (current,send,preceding)=>{
   check(signal);
   if(directEntry){
    // A blinking caret can change the image. Require the same complete
    // control tree and field binding. The fresh native hit test and empty
    // value check run inside send(), immediately before the single dispatch.
    if(preceding||!sameDirectEntry(before,action,current))return fail('assist_changed');
    return send(action);
   }
   if(action.action==='focus'){
    // A blinking caret may change the image of an already focused
    // field. Never click it again and collapse the user's selection.
    if(!focused)return fail('assist_changed');
    // A changing status elsewhere in the window can invalidate the first
    // tree. Require another complete, consistent read before any press.
    const basis=alternate??before;
    if(preceding||current.axRevision!==basis.axRevision){
     if(resampled||!canResampleNavigation(before,action,current)||
        preceding&&!canResampleNavigation(before,action,preceding))return fail('assist_changed');
     alternate=current;unstable=true;return;
    }
    if(await focused(current))return;
    check(signal);
    if(current.revision!==basis.revision&&!sameControlRegion(basis,action,current))return fail('assist_changed');
    return send(action);
   }
   if(preceding||current.image===before.image&&current.axRevision!==before.axRevision){
    if(pass!==0||resampled||supersededImage!==undefined||!canResampleNavigation(before,action,current)||
       preceding&&!canResampleNavigation(before,action,preceding))fail('assist_changed');
    unstable=true;
    return;
   }
   if(current.revision===before.revision&&!settling)return send(action);
   if(current.identity!==before.identity||current.image===before.image||!describeAction(before,action).confirm)fail('assist_changed');
   // Only the first approval can follow a stable target through an unrelated repaint.
   // A replacement approval remains bound to its exact image.
   if(pass===0&&supersededImage===undefined&&sameControlRegion(before,action,current))return send(action);
   if(resampled||current.axRevision!==before.axRevision)fail('assist_changed');
   changed=current;
  });
  frame.png.fill(0);
  if(unstable){resampled=true;continue;}
  if(!changed)return;
  check(signal);
  if(pass===0&&canAwaitApprovedRevision(before,action,changed,supersededImage!==undefined))
   return waitForRepaint(before,changed,action,signal,read,supersededImage!==undefined);
  if(!alternate){alternate=changed;pass++;continue;}
  if(action.action!=='click'||!canVerifyLocally(changed,action))return fail('assist_changed');
  if(alternate.revision!==changed.revision){
   // Layout transitions can produce more than one intermediate image. The
   // final read is strictly read-only and may only request a NEW decision
   // on two identical consecutive samples with the original complete tree.
   if(pass!==1||supersededImage!==undefined)return fail('assist_changed');
   settling=true;
   alternate=changed;
   pass++;
   continue;
  }
  if(pass===2&&!settling)return fail('assist_changed');
  // A renewed decision may encounter the superseded image. Only an exact
  // return to the approved revision can dispatch, never a third image.
  if(supersededImage===changed.image){pass++;continue;}
  throw new VoiceSelectionChanged(changed);
 }
 return fail('assist_changed');
}

export function keepPrefetchStream(prefetch:boolean,error:unknown){
 return prefetch&&error instanceof Error&&error.message==='assist_capture';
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
 let overlay:AssistGuide|undefined;
 let guideOnly:{id:string;ref:WindowRef}|undefined;
 let videoSink:VideoSink|undefined;
 let videoClip:symbol|undefined;
 let videoUnavailable:(()=>void)|undefined;
 function stopFeed(){guideOnly=undefined;overlay?.close();overlay=undefined;feed?.close();feed=undefined;}
 function withControl<T extends {frame:AssistFrame|undefined}>(id:string,ref:WindowRef,signal:AbortSignal,
  run:(connection:Connection,active:AbortSignal,stream?:ControlStream)=>Promise<T>,prefetch=false){
  if(ref!==controlled(id)||ref.frontTitle!==undefined&&!feed)return fail('assist_changed');
  // Resolve the pipe only when this read owns the queue. An interrupt
  // may retire the preceding turn's pipe while a correction is waiting.
  let stream:ControlStream|undefined;
  const controlling=!!feed;
  return controlDriver.run(ref,signal,async active=>{
   if(ref!==controlled(id)||feed&&feed.ref!==ref||controlling&&!feed)fail('assist_changed');
   stream=feed;
   const [fresh,binary]=await together<{document?:string},Awaited<ReturnType<typeof driver>>>(stream?stream.check(active):verify(ref,'control',active),driver(active));
   if(fresh.document)ref.document=fresh.document;
   return binary;
  },(connection,active)=>run(connection,active,stream)).catch(error=>{
   if(stream&&stream===feed&&!(error instanceof Error&&error.message==='assist_held')){
    // A speculative read can fail on a transient, incomplete tree. Keep
    // the original binding (never rebind or retry input). The next read
    // must validate that exact stream, window and driver again.
    if(!signal.aborted&&keepPrefetchStream(prefetch,error))throw error;
    stopFeed();
    // A cancelled prefetch must retire the pipe without disabling native
    // capture on the next utterance for this same confirmed window.
    if(signal.aborted&&!lifetime.signal.aborted&&refs.get(id)===ref)feed=new ControlStream(ref);
   }
   throw error;
  });
 }
 function readControl(id:string,ref:WindowRef,signal:AbortSignal,review:Review,prefetch=false){
  return withControl(id,ref,signal,(connection,active,stream)=>sample(ref,connection,active,review,stream),prefetch&&'observe' in review);
 }
 // Check the original binding directly. A missing app record can be
 // re-read natively only when every observable identity field still matches.
 // This check never acquires a new foreground window or dispatches an action.
 async function verifyBoundSource(id:string,ref:WindowRef,active:AbortSignal,report?:(code:number)=>void){
  if(ref.frontTitle===undefined||ref!==controlled(id))return fail('assist_changed');
  const {pid,window,stamp,bundle,app,frontTitle:title,x,y,width,height,document}=ref;
  // The title and document stay off argv and out of diagnostics.
  const binding=Buffer.from(JSON.stringify({pid,window,stamp,bundle,app,title,x,y,width,height,document}));
  const proof=await point(pointProgram(),['controlSource'],active,binding).finally(()=>binding.fill(0));
  check(active);
  const reasons=['verified','foreground','owner','title','document','geometry','appMissing','appMetadata',
   'secureInput','screenAccess','offscreen','sharing','appearance','app','appExited','appPolicy','processIdentity','target'];
  report?.(typeof proof.source==='string'?reasons.indexOf(proof.source)+1:0);
  if(proof.source==='secureInput')return fail('assist_capture_sensitive');
  if(proof.source==='screenAccess')return fail('assist_permission');
  if(proof.source!=='verified'||ref!==controlled(id)||ref.document!==document)return fail('assist_changed');
  return {pid,window,stamp};
 }
 return {
  async writeConversation(id:string,name:string|undefined,text:string,signal:AbortSignal,watch:InputWatch,revalidate:()=>Promise<void>,beforeDispatch:()=>void,report?:(code:number)=>void){
   const ref=controlled(id);
   if(ref.frontTitle===undefined||!controlPlan.safeParse({action:'setText',id:1,text}).success||sensitiveText(text))return fail('assist_control_blocked');
   const surface={identity:voiceWindowIdentity(ref.app,ref.frontTitle)};
   const result=await controlDriver.run(ref,signalFor(signal),async live=>{
    await verifyBoundSource(id,ref,live,report);
    return driver(live);
   },async ({client,command,version},live)=>{
    // No image or planner. The receipt-only projection for opening a
    // conversation must never supply a writable editor.
    const read=async(phase:'initial'|'dispatch'|'receipt')=>{
     const call=await guardTools(client,live);
     const tree=await readAssistTree(ref,async args=>(await call('get_window_state',args)).data);
     const snapshot=tree.entrySnapshot;
     if(!snapshot||tree.title!==ref.frontTitle||tree.bounds!=null&&!sameFrame(tree.bounds,ref))return fail('assist_changed');
     const site=conversationComposer(tree.nodes as Item[],name,phase==='receipt'?text:undefined);
     if(!site)return;
     if(!site.token.startsWith(snapshot+':')||!await verifyConversationTitle(ref,site.name,site.title,live))return fail('assist_changed');
     const {x,y,w,h}=site.editor;
     const proof=await editorProof(ref,surface,live,'conversationEntry',['AXTextArea',...[x,y,w,h].map(String)]);
     if(phase==='dispatch'){
      await revalidate();
      if((await call('get_recording_state',{})).data.enabled!==false)return fail();
     }
     const [,binary]=await Promise.all([verifyBoundSource(id,ref,live,report),driver(live)]);
     if(command!==binary.command||version!==binary.version||ref!==controlled(id))return fail('assist_changed');
     await watch.check();
     check(live);
     return {site,snapshot,key:JSON.stringify([site.name,site.title,site.editor]),digest:proof.entryDigest};
    };
    const first=await read('initial');
    if(!first)return {frame:undefined,draft:undefined};
    if(first.digest!==entryDigest(''))return fail('assist_entry_not_empty');
    const current=await read('dispatch');
    if(!current||current.key!==first.key||first.snapshot===current.snapshot)return fail('assist_changed');
    if(current.digest!==entryDigest(''))return fail('assist_entry_not_empty');
    const args={element_token:current.site.token,value:text};
    await dispatchVoiceStep(live,beforeDispatch,()=>client.callTool({name:'run_steps',
     arguments:{pid:ref.pid,window_id:ref.window,steps:[{tool:'set_value',args}]}},{signal:live,timeout:5000}));
    // No retry, no send token. Read back the same native editor and
    // resolve the optional pointer from the post-write snapshot only.
    const after=await read('receipt');
    if(!after||after.key!==current.key||after.snapshot===current.snapshot||after.snapshot===first.snapshot||
       after.digest!==entryDigest(text))return fail('assist_effect_unknown');
    return {frame:undefined,draft:{name:after.site.name,send:after.site.send&&guidanceBox(after.site.send,ref)}};
   });
   return result.draft;
  },
  async openConversation(id:string,name:string,signal:AbortSignal,watch:InputWatch,revalidate:()=>Promise<void>,beforeDispatch:()=>void,report?:(code:number)=>void){
   const ref=controlled(id);
   if(ref.frontTitle===undefined)return fail('assist_changed');
   // Look up the visible row locally. Never pass the sidebar, message
   // previews, or the target token to the planner or to the renderer.
   const result=await controlDriver.run(ref,signalFor(signal),async live=>{
    await verifyBoundSource(id,ref,live,report);
    return driver(live);
   },async ({client,command,version},live)=>{
    const read=async(beforeClick=false)=>{
     const call=await guardTools(client,live);
     const tree=await conversationEvidence(ref,async args=>(await call('get_window_state',args)).data,name);
     const confirmed=tree.candidate?await verifyConversationTitle(ref,name,tree.candidate,live):tree.opened;
     if(beforeClick){
      // The AX read can outlive a grant. Revalidate both the host and
      // the driver's permissions and recording state before dispatch.
      await revalidate();
      if((await call('get_recording_state',{})).data.enabled!==false)return fail();
     }
     const [,binary]=await Promise.all([verifyBoundSource(id,ref,live,report),driver(live)]);
     if(command!==binary.command||version!==binary.version||ref!==controlled(id)||tree.title!==ref.frontTitle||
        !tree.snapshot||tree.bounds!=null&&!sameFrame(tree.bounds,ref))return fail('assist_changed');
     await watch.check();
     check(live);
     return {target:tree.target,snapshot:tree.snapshot,confirmed,uncertain:!!tree.candidate&&!confirmed};
    };
    const first=await read();
    const target=first.target;
    if(target&&target.status!=='unique')return {frame:undefined,status:target.status};
    const current=await read(true);
    if(first.snapshot===current.snapshot)return fail('assist_changed');
    if(first.confirmed&&current.confirmed)return {frame:undefined,status:'already' as const};
    const fresh=current.target;
    if(!target||!fresh)return fail('assist_capture_sensitive');
    if(first.confirmed||current.confirmed||first.uncertain||current.uncertain||
       fresh.status!=='unique'||fresh.key!==target.key||
       !target.token.startsWith(first.snapshot+':')||!fresh.token.startsWith(current.snapshot+':'))return fail('assist_changed');
    const args={element_token:fresh.token,delivery_mode:'background'};
    await dispatchVoiceStep(live,beforeDispatch,()=>client.callTool({name:'run_steps',
     arguments:{pid:ref.pid,window_id:ref.window,steps:[{tool:'click',args}]}},{signal:live,timeout:5000}));
    // An acknowledged click is never a receipt. Only read after this point.
    const deadline=performance.now()+2000;
    try{
     do{
      const next=await read();
      if(next.snapshot!==current.snapshot&&next.snapshot!==first.snapshot&&next.confirmed)
       return {frame:undefined,status:'opened' as const};
      await delay(60,undefined,{signal:live});
     }while(performance.now()<deadline);
    }catch{check(live);}
    return fail('assist_effect_unknown');
   });
   return result.status;
  },
  async applicationSource(id:string,signal:AbortSignal,report?:(code:number)=>void){
   return verifyBoundSource(id,controlled(id),signalFor(signal),report);
  },
  async frontControl(signal:AbortSignal){
   const active=signalFor(signal),version=++generation;
   stopFeed();refs.clear();controlRefs.clear();void controlDriver.reset();
   const rows=await windows(['controlFront'],active);
   check(active);
   if(generation!==version)return fail('assist_changed');
   const {ref,identity,windowKey}=frontControlTarget(rows);
   const id:string=randomUUID();
   refs.set(id,ref);controlRefs.add(id);
   return {id,app:ref.app,label:ref.app,identity,windowKey};
  },
  releaseControl(id:string,keepGuide=false){
   const ref=refs.get(id);
   if(ref?.frontTitle===undefined||!controlRefs.delete(id))return;
   refs.delete(id);
   stopFeed();void controlDriver.reset();
   // A completed answer may still draw a single pointer, without keeping
   // the window ID in any set that authorizes a read or an action.
   if(keepGuide)guideOnly={id,ref};
  },
  setVideoSink(sink?:VideoSink,unavailable?:()=>void){videoSink=sink;videoClip=sink?Symbol():undefined;videoUnavailable=unavailable;},
  watchInput(panel:PanelBounds|undefined,stop:()=>void){
   if(process.platform!=='darwin'||lifetime.signal.aborted)return;
   return watchVoiceInput(pointProgram(),panel,stop);
  },
  async controlList(signal?:AbortSignal){
   const active=signalFor(signal),version=++generation;
   stopFeed();refs.clear();controlRefs.clear();void controlDriver.reset();
   const rows=await windows(['controlList'],active);
   check(active);
   if(generation!==version)return fail('assist_changed');
   const counts=new Map<string,number>();
   return rows.filter(controllable)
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
  guide(id:string,value?:Guide){
   if(!value){overlay?.close();guideOnly=undefined;return;}
   const retired=guideOnly?.id===id&&!feed?guideOnly.ref:undefined;
   const ref=retired??refs.get(id);
   if(!ref||!retired&&(feed?.ref!==ref||feed.frontmost===false||!controlRefs.has(id))||lifetime.signal.aborted||process.platform!=='darwin')return;
   guideOnly=undefined;
   overlay??=new AssistGuide(pointProgram(),ref);
   overlay.show(value);
  },
  async localReceipt(id:string,before:VoiceSurface,action:VoiceAction,signal:AbortSignal,metric?:ReceiptMetric){
   const ref=controlled(id);
   if(!feed||!canVerifyLocally(before,action))return false;
   const result=await withControl(id,ref,signalFor(signal),async({client,images,treeText},active,stream)=>{
    images.takeBaseline();
    if(!stream)return fail('assist_changed');
    if(opensNamedPanel(before,action)){
     const verified=await verifyOpeningPanel(ref,before,action,active,async()=>{
      const call=await guardTools(client,active);
      const start=performance.now();
      const tree=await measure(metric,'axRead',()=>readAssistTree(ref,
       async args=>(await call('get_window_state',args)).data,treeText));
      const walk={start,end:performance.now()};
      const {revision}=await measure(metric,'receiptCheck',()=>stream.check(active,tree.title));
      return {tree,revision,walk};
     },revision=>measure(metric,'repaintWait',()=>stream.receiptWindow(revision,active)),stream.consumeMiss(before,action),metric);
     return {frame:undefined,verified};
    }
    const repaint=measure(metric,'repaintWait',()=>stream.afterDispatch(active,true));
    const verified=await independentReceipt(ref,stream,active,before,action,treeText,metric,
     guardTools(client,active),repaint);
    return {frame:undefined,verified};
   });
   return result.verified;
  },
  async checkControl(id:string,signal:AbortSignal,revision?:string){
   const ref=controlled(id),active=signalFor(signal);
   const result=await withControl(id,ref,active,async({client},live,stream)=>{
    await guardTools(client,live);
    const observed=await stream?.check(live);
    check(live);
    if(ref!==controlled(id))fail('assist_changed');
    return {frame:undefined,current:revision!==undefined&&stream?.evidence(observed?.revision)===revision};
   });
   return result.current;

  },
  async focusedEditor(id:string,surface:VoiceSurface,signal:AbortSignal){
   const ref=controlled(id);
   if(ref.frontTitle===undefined)return fail('assist_changed');
   const row=await editorProof(ref,surface,signalFor(signal),'focusedEditor');
   if(ref!==controlled(id))return fail('assist_changed');
   return bindFocusedEditor(surface,row.focusedEditor);
  },
  async fieldFocused(id:string,surface:VoiceSurface,action:VoiceAction,signal:AbortSignal){
   const ref=controlled(id);
   const focused=await fieldFocused(ref,surface,action,signalFor(signal));
   if(ref!==controlled(id))return fail('assist_changed');
   return focused;
  },
  reviewAfter(id:string,signal:AbortSignal,previous:VoiceSurface,beforeRead:()=>Promise<void>){
   return this.observe(id,signal,false,false,previous,undefined,beforeRead);
  },
  async observe(id:string,signal:AbortSignal,settleDisclosure=false,prefetch=false,previous?:VoiceSurface,expectedIdentity?:string,beforeRead?:()=>Promise<void>,approval=false):Promise<{app:string;frame:AssistFrame;surface:VoiceSurface;capturedAt?:number;frameReadyAt?:number;native?:boolean;revision?:string}>{
   const ref=controlled(id),active=signalFor(signal);
   let surface:VoiceSurface|undefined;
   const sink=videoSink?.ready?.()===false?undefined:videoSink,clip=videoClip;
   const activeFeed=feed;
   const ready=()=>!active.aborted&&videoSink===sink&&videoClip===clip&&refs.get(id)===ref&&feed===activeFeed&&sink?.ready?.()!==false;
   const {frame,capturedAt,frameReadyAt,native,revision}=await readControl(id,ref,active,{settleDisclosure,beforeRead,approval,previous:sink?undefined:previous,
    clip:prefetch?clip:undefined,expectedIdentity,observe:current=>{surface=current;},
    video:sink&&activeFeed?.ref===ref?Object.assign((video:Parameters<VideoSink>[0])=>{
     if(ready())sink(video);
    },{encoding:sink.encoding,ready}):undefined,
    unavailable:()=>{if(sink&&ready())videoUnavailable?.();}
   },prefetch);
   if(!surface||active.aborted||refs.get(id)!==ref){frame.png.fill(0);check(active);return fail('assist_changed');}
   return {app:ref.app,frame,surface:surface as VoiceSurface,capturedAt,frameReadyAt,native,revision};
  },
  async perform(id:string,before:VoiceSurface,action:VoiceAction,signal:AbortSignal,beforeDispatch?:()=>void,supersededImage?:string,watch?:InputWatch,
   receipt?: (elapsed:number)=>void,metric?:ReceiptMetric,quick=false,directEntry=false){
   const ref=controlled(id),active=signalFor(signal);
   await performWithRecheck(before,action,active,async inspect=>{
    const {frame}=await readControl(id,ref,active,{before,intent:action,beforeDispatch,watch,receipt,metric,quick,directEntry,inspect:async(current,send,preceding)=>{
     if(ref!==controlled(id))fail('assist_changed');
     await inspect(current,send,preceding);
    }});
    return frame;
   },supersededImage,current=>fieldFocused(ref,current,action,active),directEntry);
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
   const {command,version}=await driver(active);
   const client=await connectDriver(command,active,version,false);
   const {frame}=await sample(ref,client,active).finally(()=>client.close().catch(()=>{}));
   if(active.aborted||refs.get(id)!==ref){frame.png.fill(0);check(active);return fail('assist_changed');}
   return frame;
  },
  close(){lifetime.abort();generation++;videoSink=undefined;videoUnavailable=undefined;stopFeed();refs.clear();controlRefs.clear();void controlDriver.reset();},
 };
}
