import {randomUUID} from 'node:crypto';
import {blockReason,type BlockCode} from '../protocol/block-codes.js';

type Data=Record<string,unknown>;
const record=(v:unknown):v is Data=>!!v&&typeof v==='object'&&!Array.isArray(v);
const pointer=new Set(['click','double_click','right_click','middle_click','scroll']);
export const pointerAction=(action:unknown)=>typeof action==='string'&&pointer.has(action);
const blocked=(code:BlockCode)=>({ok:false,effect:'blocked',...blockReason(code)});
const expired=()=>JSON.stringify({...blocked('cursor_expired'),action:'capture'});
const number=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0?v:
 typeof v==='string'&&/^[1-9]\d{0,9}$/.test(v)?Number(v):undefined;
const sameWindow=(a:Data,b:Data)=>!!number(a.pid)&&!!number(a.window_id)&&
 number(a.pid)===number(b.pid)&&number(a.window_id)===number(b.window_id);

type Snapshot={expires:number;tree:Data;pages:Map<string,Data>;size:number};
const MAX_ROWS=64,MAX_CHARS=16*1024;
const snapshots=new Map<string,Snapshot>();
const lifetime=120_000;
const current=new Map<string,symbol>();

// Keep at most one snapshot per authenticated harness owner. The owner is not
// the session label supplied by the caller. Neither the tree nor a cursor is durable.
function keep(owner:string,snapshot:Snapshot){
 let bytes=snapshot.size;
 for(const item of snapshots.values())bytes+=item.size;
 for(const [key,item] of snapshots){
  if(bytes<=16*1024*1024&&snapshots.size<32)break;
  snapshots.delete(key);
  bytes-=item.size;
 }
 snapshots.set(owner,snapshot);
 const deadline=snapshot.expires;
 setTimeout(()=>{
  if(snapshots.get(owner)?.expires===deadline)snapshots.delete(owner);
 },lifetime).unref();
}

function pageTree(tree:Data,initial:Data) {
 const lines=typeof tree.tree_markdown==='string'?tree.tree_markdown.split(/(?<=\n)/):[];
 const elements=Array.isArray(tree.elements)?tree.elements:[];
 const observations=Array.isArray(tree.observations)?tree.observations:[];
 const length=Math.max(lines.length,elements.length,observations.length);
 if(length>10000)return;
 const cuts=[0];
 let budget=0;
 for(let i=0;i<length;i++){
  const cost=JSON.stringify([elements[i],lines[i],observations[i]]).length;
  if(cost>64*1024)return;
  if(i>cuts.at(-1)!&&(i-cuts.at(-1)!>=MAX_ROWS||budget+cost>MAX_CHARS)){
   cuts.push(i);budget=0;
  }
  budget+=cost;
 }
 const pages=new Map<string,Data>();
 if(cuts.length===1)return {first:initial,pages};
 let next:Data|undefined;
 for(let i=cuts.length-1;i>=0;i--){
  const start=cuts[i]!,end=cuts[i+1]??length;
  const cursor=next?'ax-'+randomUUID():undefined;
  if(cursor&&next)pages.set(cursor,next);
  const rows=elements.slice(start,end),markdown=lines.slice(start,end).join('');
  const structuredContent:Data={
   pid:tree.pid,window_id:tree.window_id,snapshot_id:tree.snapshot_id,tree_format:tree.tree_format,
   element_count:tree.element_count,total_element_count:tree.total_element_count,
   returned_element_count:elements.length?rows.length:lines.slice(start,end).length,
   elements_complete:false,truncated:!!cursor,pageOffset:start,cursor,
   ...(Array.isArray(tree.elements)?{elements:rows}:{}),
   ...(Array.isArray(tree.observations)?{observations:observations.slice(start,end)}:{}),
   ...(lines.length?{tree_markdown:markdown}:{})
  };
  // Driver text/summary often repeats the entire tree. Never expose a tail
  // from another page in a second rendering of the original snapshot.
  next={text:markdown,summary:'AX '+(start+1)+'–'+end+' / '+length,images:i===0?initial.images:[],structuredContent};
 }
 return {first:next!,pages};
}

function matches(tree:Data,previous:Data){
 const rows=tree.elements;
 if(!Array.isArray(rows)||!previous.label||!previous.role||!record(previous.frame))return;
 const same=rows.filter(row=>record(row)&&row.role===previous.role&&row.label===previous.label&&
  row.parent_index===previous.parent_index&&record(row.frame)&&row.frame.w===(previous.frame as Data).w&&row.frame.h===(previous.frame as Data).h);
 return same.length===1?same[0] as Data:undefined;
}

// Compact AX trees omit display-only rows even for a complete walk. Projected
// data can prove a positive change to a present control, never its absence.
function completeWalk(tree:Data){
 return !tree.degraded&&!tree.truncation_reason&&!tree.query&&Array.isArray(tree.elements)&&
  tree.elements.length===tree.returned_element_count&&tree.returned_element_count===tree.total_element_count;
}

// Only compare the exact, freshly addressed control. A different snapshot id,
// a new title or an unrelated change never constitutes evidence for an action.
function observed(input:Data,before:Data,after:Data){
 if(!sameWindow(before,input)||!sameWindow(before,after)||before.snapshot_id===after.snapshot_id||
    !before.snapshot_id||!after.snapshot_id||!completeWalk(before)||!completeWalk(after)||
    before.truncated!==false||after.truncated!==false||!Array.isArray(before.elements))return;
 const token=input.element_token??(input.snapshot_id===before.snapshot_id&&input.element_index!==undefined?
  String(before.snapshot_id)+':'+String(input.element_index):undefined);
 if(typeof token!=='string'||!token.startsWith(String(before.snapshot_id)+':'))return;
 const origin=before.elements.find(row=>record(row)&&row.element_token===token);
 if(!record(origin)||origin.enabled===false||!record(origin.frame)||matches(before,origin)!==origin)return;
 const target=matches(after,origin);
 if(!target||!record(target.frame))return;
 if(input.action==='click'&&(input.button??'left')==='left'&&(input.count??1)===1&&
    ['AXCheckBox','AXRadioButton'].includes(String(origin.role))&&
    origin.frame.x===target.frame.x&&origin.frame.y===target.frame.y&&
    typeof origin.selected==='boolean'&&target.selected===!origin.selected)return 'selection_changed';
 if(input.action!=='scroll')return;
 const direction=input.direction;
 const axis=direction==='up'||direction==='down'?'y':direction==='left'||direction==='right'?'x':undefined;
 if(!axis)return;
 const root=before.elements[0],next=Array.isArray(after.elements)?after.elements[0]:undefined;
 if(!record(root)||!record(next)||root.role!=='AXWindow'||next.role!==root.role||!record(root.frame)||!record(next.frame)||
    !['x','y','w','h'].every(k=>(root.frame as Data)[k]===(next.frame as Data)[k]))return;
 const delta=Number(target.frame[axis])-Number(origin.frame[axis]);
 if(!Number.isFinite(delta)||!(direction==='up'||direction==='left'?delta>0:delta<0))return;
 // A second stable, named peer must move the same distance. A disappearing
 // target, a moving window or a single animated control is inconclusive.
 for(const peer of before.elements){
  if(peer===origin||!record(peer)||peer.parent_index!==origin.parent_index||!record(peer.frame))continue;
  const other=matches(after,peer);
  if(other&&record(other.frame)&&Number(other.frame[axis])-Number(peer.frame[axis])===delta&&matches(before,peer)===peer)
   return 'scroll_displacement';
 }
}

function pointerReceipt(input:Data,reply:Data,before?:Data,after?:Data){
 const result=record(reply.result)?reply.result:undefined;
 const raw=result&&record(result.structuredContent)?result.structuredContent:undefined;
 const effect=raw?.effect??reply.effect;
 const code=raw?.code??reply.code;
 const failed=reply.ok!==true||raw?.ok===false||raw?.success===false||!!raw?.error;
 const mismatch=raw&&['pid','window_id'].some(field=>raw[field]!==undefined&&input[field]!==undefined&&
   number(raw[field])!==number(input[field]));
 const proof=!failed&&!mismatch&&input.capture_after===true&&before&&after&&(effect===undefined||effect==='unverifiable')?observed(input,before,after):undefined;
 const applied=!failed&&!mismatch&&(effect==='applied'||effect==='confirmed'||proof);
 const unchanged=!mismatch&&effect==='not_applied';
 const verdict=applied?{ok:true,effect:'applied'}:unchanged?{ok:false,effect:'not_applied'}:
  blocked(mismatch||/target|snapshot|element|window|reobserve/i.test(String(code??reply.message))?'ax_target_unresolved':
   effect==='refused'||effect==='blocked'?'computer_action_refused':'computer_effect_unknown');
 const {code:_code,ok:_ok,action:_action,retryable,nextStep,effect:_effect,...evidence}=reply;
 if(raw&&effect!==undefined)raw.effect=verdict.effect;
 return {action:input.action,...verdict,...(proof?{verification:proof}:{}),
  ...(code!==undefined?{nativeCode:code}:{}),...(effect!==undefined?{nativeEffect:effect}:{}),
  ...(retryable!==undefined?{nativeRetryable:retryable}:{}),...(nextStep!==undefined?{nativeNextStep:nextStep}:{}),...evidence};
}

/** The existing permission, workspace and cancellation guards run for every page. */
export function computerReceipts(owner:string=randomUUID()){
 return async(input:Data,execute:()=>Promise<string>,signal?:AbortSignal)=>{
  signal?.throwIfAborted();
  const now=Date.now();
  for(const [key,value] of snapshots)if(now>=value.expires)snapshots.delete(key);
  const prior=snapshots.get(owner);
  const {action,cursor}=input;
  if(Object.hasOwn(input,'cursor')){
   if(action!=='capture'||typeof cursor!=='string'||Object.keys(input).some(k=>!['pid','window_id','action','cursor'].includes(k))||
      !prior||!sameWindow(input,prior.tree))return expired();
   const page=prior.pages.get(cursor);
   if(!page)return expired();
   return JSON.stringify({ok:true,action,cursor:(page.structuredContent as Data).cursor,result:page});
  }
  if(action==='list_apps'||action==='list_windows')return execute();
  snapshots.delete(owner);
  current.delete(owner);
  const pointer=pointerAction(action);
  if(!pointer&&action!=='capture'&&action!=='screenshot')return execute();
  const turn=Symbol();
  current.set(owner,turn);
  let text:string,latest=false;
  try{text=await execute();}
  catch(error){
   signal?.throwIfAborted();
   if(!pointer||!(error instanceof Error)||error.name==='AbortError'||'status' in error)throw error;
   return JSON.stringify(pointerReceipt(input,{ok:false,message:error.message,code:(error as NodeJS.ErrnoException).code}));
  }finally{
   latest=current.get(owner)===turn;
   if(latest)current.delete(owner);
  }
  signal?.throwIfAborted();
  let reply:Data;
  try{reply=JSON.parse(text);}catch{
   return pointer?JSON.stringify(pointerReceipt(input,{ok:false,message:text})):text;
  }
  const field=pointer?'captureAfter':'result',result=reply[field];
  const tree=record(result)&&record(result.structuredContent)?result.structuredContent:undefined;
  if(pointer)reply=pointerReceipt(input,reply,latest?prior?.tree:undefined,record(result)&&result.error?undefined:tree);
  if(!latest&&tree)return JSON.stringify(pointer?{...reply,captureAfter:blocked('cursor_expired')}:{...blocked('cursor_expired'),action});
  if(tree&&!sameWindow(input,tree)&&input.pid!==undefined&&input.window_id!==undefined){
   const issue=blocked('ax_target_unresolved');
   return JSON.stringify(pointer?{...reply,captureAfter:issue}:{...issue,action});
  }
  if(pointer&&record(result)&&result.error)return JSON.stringify({...reply,captureAfter:{...blocked('ax_snapshot_incomplete'),error:result.error}});
  if(!tree||!record(result)||!tree.snapshot_id||(!tree.tree_markdown&&!Array.isArray(tree.elements)))return JSON.stringify(reply);
  const size=Buffer.byteLength(JSON.stringify(tree));
  const incomplete=tree.truncated===true||tree.truncation_reason||tree.observations_truncated===true||tree.degraded===true||
   tree.returned_element_count!==undefined&&tree.total_element_count!==undefined&&tree.returned_element_count!==tree.total_element_count;
  const paged=!incomplete&&size<=4*1024*1024?pageTree(tree,result):undefined;
  if(!paged){
   const issue=blocked('ax_snapshot_incomplete');
   return JSON.stringify(pointer?{...reply,captureAfter:{...issue,result}}:{...issue,action,result});
  }
  const cursorValue=(paged.first.structuredContent as Data).cursor;
  keep(owner,{tree,expires:Date.now()+lifetime,pages:paged.pages,size});
  return JSON.stringify({cursor:cursorValue,...reply,[field]:paged.first});
 };
}
