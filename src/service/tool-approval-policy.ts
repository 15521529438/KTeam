import {execFileSync,spawnSync} from 'node:child_process';
import {homedir} from 'node:os';
import {extname,isAbsolute,parse,resolve} from 'node:path';
import {fileTarget,insideDirectory} from './directory-access.js';
import {readOnlyNetworkAllowed} from './read-only-shell.js';
import {readOnlyTerminalCommands} from './terminal-permissions.js';
import {analyzeTerminalCommand,type TerminalAnalysis} from './terminal-diagnostics.js';

export const computerUseTool='kteam_computer_use';
const appHint=(value:unknown)=>typeof value==='string'&&value.trim().length>0&&value.length<=256&&!/[\x00-\x1f\x7f]/.test(value);

export function computerInventoryQuery(input:Record<string,unknown>):boolean{
 const fields=Object.keys(input).filter(field=>process.platform!=='darwin'||field!=='session');
 if(input.action==='list_apps')return fields.length===1;
 return input.action==='list_windows'&&fields.every(field=>field==='action'||
  (field==='pid'&&typeof input.pid==='number'&&Number.isSafeInteger(input.pid)&&input.pid>0)||
  (field==='on_screen_only'&&typeof input.on_screen_only==='boolean')||
  (field==='app'&&appHint(input.app)));
}

/** A workspace PNG is the only file output covered by the application grant. */
export function computerScreenshotDestination(input:Record<string,unknown>,cwd:unknown){
 if(process.platform!=='darwin'||(input.action!=='capture'&&input.action!=='screenshot')||
    typeof cwd!=='string'||!isAbsolute(cwd)||cwd===parse(cwd).root||cwd===resolve(homedir())||
    typeof input.screenshot_out_file!=='string'||input.screenshot_out_file.includes('\0'))return;
 const path=fileTarget('write',{file_path:input.screenshot_out_file},cwd);
 if(path&&path!==cwd&&insideDirectory(cwd,path)&&extname(path).toLowerCase()==='.png')return path;
}

export function computerWindowTarget(input:Record<string,unknown>,cwd?:unknown){
 if(process.platform!=='darwin')return;
 const {action,pid,window_id,query,x,y,direction,pages,scope,capture_after,delivery_mode,button,count,by}=input;
 if(typeof pid!=='number'||!Number.isInteger(pid)||pid<1||pid>0x7fffffff||
    typeof window_id!=='string'||!/^[1-9][0-9]{0,9}$/.test(window_id)||Number(window_id)>0xffffffff)return;
 // Once both IDs are present, the application name is only a hint. It is
 // omitted from the dispatched pointer arguments and cannot select a fallback.
 if(Object.hasOwn(input,'app')&&!appHint(input.app))return;
 // The harness drops the caller's session label before invoking the driver.
 const fields=Object.keys(input).filter(field=>!['action','pid','window_id','app','session'].includes(field));
 const pixel=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=0x7fffffff;
 const point=pixel(x)&&pixel(y);
 const observation=action==='capture'||action==='screenshot';
 const narrowObservation=observation&&fields.every(field=>field==='query'&&typeof query==='string')||
  action==='capture'&&fields.length===1&&typeof input.cursor==='string'&&/^ax-[0-9a-f-]{36}$/.test(input.cursor);
 const windowScope=scope===undefined||scope==='window';
 const pointerFields=(extra:string[])=>fields.every(field=>['x','y','scope','capture_after','delivery_mode',...extra].includes(field))&&
  windowScope&&(capture_after===undefined||typeof capture_after==='boolean')&&
  (delivery_mode===undefined||delivery_mode==='background');
 const click=action==='click'&&point&&(button===undefined||button==='left')&&
  (count===undefined||count===1)&&pointerFields(['button','count']);
 const scroll=action==='scroll'&&point&&
  typeof direction==='string'&&['up','down','left','right'].includes(direction)&&
  (pages===undefined||typeof pages==='number'&&Number.isInteger(pages)&&pages>0&&pages<=50)&&
  (by===undefined||by==='line'||by==='page')&&pointerFields(['direction','pages','by']);
 if(narrowObservation||click||scroll)return {pid,windowId:window_id,forceWindowScope:click||scroll,appOnly:false};

 // The app grant follows the explicit window route. The curated driver
 // contract validates the action and its display options. Alternate routing
 // or scripts stay outside it. Workspace PNGs use the host's file publisher.
 if(!windowScope||(delivery_mode!==undefined&&delivery_mode!=='background'&&delivery_mode!=='foreground')||
    fields.some(field=>['target','javascript','debug_image_out'].includes(field))||
    fields.includes('screenshot_out_file')&&!computerScreenshotDestination(input,cwd))return;
 const {element_index,element_token,snapshot_id,text,key,value,to_x,to_y}=input;
 const locatorFields=['element_index','element_token','snapshot_id'];
 const element=element_token===undefined
  ? typeof element_index==='string'&&/^\d+$/.test(element_index)&&typeof snapshot_id==='string'&&/^s[0-9a-f]{8}$/.test(snapshot_id)
  : typeof element_token==='string'&&/^s[0-9a-f]{8}:\d+$/.test(element_token)&&element_index===undefined&&snapshot_id===undefined;
 const locatorAbsent=locatorFields.every(field=>!Object.hasOwn(input,field));
 const noPixels=!Object.hasOwn(input,'x')&&!Object.hasOwn(input,'y');
 const exactTarget=element?noPixels:locatorAbsent&&point;
 const fieldWrite=action==='set_value'&&element&&noPixels&&typeof value==='string';
 const keyboard=(action==='type'&&typeof text==='string'||action==='key'&&typeof key==='string')&&
  (exactTarget||locatorAbsent&&noPixels);
 const pointerAction=['click','double_click','right_click','middle_click','scroll'].includes(String(action));
 const drag=action==='drag'&&point&&pixel(to_x)&&pixel(to_y)&&locatorAbsent;
 const windowPointer=pointerAction&&exactTarget||drag;
 if(observation||fieldWrite||keyboard||windowPointer)return {
  pid,windowId:window_id,forceWindowScope:keyboard||windowPointer&&action!=='double_click'&&action!=='right_click',appOnly:true,
 };
}

/** Approval buttons and system permission panels cannot be operated by a task-wide grant. */
export function computerWindowApplication(pid:number){
 try{
  const args=['info','-only','name','-only','bundleID','-app',String(pid)];
  const info=execFileSync('/usr/bin/lsappinfo',args,{encoding:'utf8',timeout:2000,stdio:['ignore','pipe','ignore']});
  const bundleId=/^\s*bundleID="([^"\r\n]+)"/m.exec(info)?.[1];
  if(bundleId&&/^(?:com\.kteam\.desktop(?:\..+)?|com\.apple\.(?:systempreferences|SecurityAgent|UserNotificationCenter))$/i.test(bundleId))return;
  return {bundleId,name:/^"([^"\r\n]+)"\s+ASN:/m.exec(info)?.[1]};
 }catch{return;}
}

export type ApplicationSigningIdentity={bundleId:string;signer:string};

/** Persistent consent follows a verified publisher and bundle, across relaunches. */
export function computerApplicationSigning(pid:number,bundleId:string,expectedSigner?:string):ApplicationSigningIdentity|undefined{
 if(process.platform!=='darwin'||!Number.isSafeInteger(pid)||pid<=0||!/^[a-z0-9][a-z0-9.-]{0,199}$/i.test(bundleId))return;
 try{
  const options={encoding:'utf8' as const,timeout:2000};
  const processId='+'+pid;
  const details=spawnSync('/usr/bin/codesign',['-d','--verbose=4',processId],options);
  if(details.status!==0||!details.stderr)return;
  const executable=/^Executable=(.+)$/m.exec(details.stderr)?.[1];
  const digest=/^CDHash=([a-f0-9]{40})$/im.exec(details.stderr)?.[1];
  if(!executable||!digest||!isAbsolute(executable)||!/\.app\/Contents\/MacOS\/[^/]+$/i.test(executable))return;
  if(spawnSync('/usr/bin/codesign',['--verify',processId],{...options,stdio:'ignore'}).status!==0)return;
  const signer=/^TeamIdentifier=([A-Z0-9]{10})$/m.exec(details.stderr)?.[1]??'apple';
  if(expectedSigner&&expectedSigner!==signer)return;
  if(signer!=='apple'&&!/^[A-Z0-9]{10}$/.test(signer))return;
  const requirement=`cdhash H"${digest}" and identifier "${bundleId}" and ${signer==='apple'?'anchor apple':`anchor apple generic and certificate leaf[subject.OU] = "${signer}"`}`;
  // Code-directory hashes are per slice in a universal binary. Match the
  // running slice without requiring both slices to have its digest.
  const architectures=process.arch==='arm64'?['arm64','x86_64']:['x86_64','arm64'];
  for(const arch of architectures)
   if(spawnSync('/usr/bin/codesign',['--verify','--architecture',arch,'-R='+requirement,executable],{...options,stdio:'ignore'}).status===0)return {bundleId,signer};
 }catch{/* Signing could not be verified. */}
}

// The driver accepts a row index only with its exact snapshot and window.
const indexedActions=['click','double_click','right_click','middle_click','scroll','type','key','set_value'];
const indexedTargetFields=['snapshot_id','window_id'] as const;
const indexedTargetCondition={required:['action','element_index'],properties:{action:{enum:indexedActions}}};

export function invalidIndexedComputerTarget(input:Record<string,unknown>){
 return process.platform==='darwin'&&typeof input.action==='string'&&indexedActions.includes(input.action)&&
  Object.hasOwn(input,'element_index')&&indexedTargetFields.some(field=>!Object.hasOwn(input,field));
}

export function computerUseInputSchema(schema:Record<string,unknown>){
 if(process.platform!=='darwin')return schema;
 return {...schema,properties:{
  ...((schema.properties??{}) as Record<string,unknown>),
  snapshot_id:{type:'string',description:'Snapshot identity returned by capture of the same window. Required with element_index.'},
  element_token:{type:'string',description:'Element handle from the latest capture of this window. Use instead of element_index and snapshot_id.'},
 },allOf:[
  ...(Array.isArray(schema.allOf)?schema.allOf:[]),
  {if:indexedTargetCondition,then:{required:indexedTargetFields}},
 ]};
}

/** Eligibility for policy review. The current Host must still authorize the actual call. */
export function verifiableApprovalQuery(core:any,name:string,input:Record<string,unknown>,probeUrls:readonly string[]=[],terminal?:TerminalAnalysis){
 if(name===computerUseTool)return computerInventoryQuery(input);
 if(name!=='bash'||typeof input.command!=='string')return false;
 const analysis=terminal??analyzeTerminalCommand(input.command);
 if(analysis.kind!=='other')return analysis.kind==='execute';
 if(!!readOnlyTerminalCommands(core,input.command,analysis)&&readOnlyNetworkAllowed(input.command,probeUrls))return true;
 const diagnostic=analysis.diagnostic;
 // A held probe may be reconsidered before any execution. The current harness
 // revalidates the configured service and the exact request before it can run.
 return !!diagnostic?.modelProbeBase&&!diagnostic.download&&diagnostic.stages.every(stage=>
  ['curl','echo','head'].includes(stage.words[0]!.value));
}
