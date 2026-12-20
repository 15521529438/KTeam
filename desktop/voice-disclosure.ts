import {createRequire} from 'node:module';
import {isAbsolute,join} from 'node:path';
import {navigationInverse} from './voice-controls.js';

type Selected={pid:number;window:number;stamp:string;bundle:string;app:string;document?:string;
 x:number;y:number;width:number;height:number};
type Target={x:number;y:number;w:number;h:number;label:string;inverse:string};
type Press=(input:string)=>boolean;
type Native={eligible:Press;press:Press};
type Grant={quick:boolean;front?:boolean;reader:boolean;authorized?:()=>void;signal:AbortSignal};

// No renderer API, helper command or writable connection. Loading is
// optional, but once the action starts it cannot fall back to a click.
function binding():Native|undefined{
 const host=process as NodeJS.Process&{resourcesPath?:string;type?:string};
 const root=host.resourcesPath;
 if(host.platform!=='darwin'||!root||!isAbsolute(root)||host.type&&host.type!=='browser'||
    host.execPath!==join(root,'..','MacOS','KTeam'))return;
 try{
  const path=join(root,'voice-disclosure.node');
  const module=createRequire(path)(path);
  if(typeof module?.press==='function'&&typeof module?.eligible==='function')return module;
 }catch{/* Older packages continue to use the checked driver. */}
}

// The caller already holds the latest full tree, a matching driver token,
// a validated local navigation plan and an active input watch. Never
// forward a tool argument, an arbitrary property or editable text.
export function prepareDisclosure(ref:Selected,title:string,target:Target,grant:Grant,load:()=>Native|undefined=binding){
 const {pid,window,stamp,bundle,app,document,x,y,width,height}=ref;
 const {label,inverse,w,h}=target;
 const {signal,authorized}=grant;
 if(!grant.quick||grant.front!==false||!grant.reader||!authorized||signal.aborted||
    !/^(显示|隐藏)(侧边栏|边栏)$/u.test(label)||navigationInverse(label)!==inverse||
    !Number.isSafeInteger(pid)||pid<=0||!Number.isSafeInteger(window)||window<=0||
    !stamp||!bundle||!app||!title||![x,y,width,height,target.x,target.y,w,h].every(Number.isFinite)||
    w<4||h<4||w>1024||h>1024||target.x<x||target.y<y||
    target.x+w>x+width+1e-6||target.y+h>y+height+1e-6)return;
 const body=JSON.stringify({pid,window,stamp,bundle,app,x,y,width,height,title,document,
  target:{x:target.x,y:target.y,w,h,label,inverse}});
 if(Buffer.byteLength(body)>16383)return;
 const native=load();
 // A multi-window app or unsupported tree keeps the established driver.
 // Only this read-only probe can decline before dispatch.
 if(!native||native.eligible(body)!==true)return;
 let used=false;
 return ()=>{
  if(used||signal.aborted)throw Error('assist_cancelled');
  used=true;
  authorized();
  if(signal.aborted)throw Error('assist_cancelled');
  try{if(native.press(body)===true)return;}catch{/* An IPC or AX failure never permits replay. */}
  throw Object.assign(Error('assist_effect_unknown'),{code:'assist_effect_unknown'});
 };
}
