import {createHash} from 'node:crypto';
import type {VoiceSurface} from './voice-controls.js';

type Rect={x:number;y:number;width:number;height:number};
type Box={x:number;y:number;w:number;h:number};
type Row=Record<string,unknown>;
const row=(n:unknown):n is Row=>!!n&&typeof n==='object'&&!Array.isArray(n);
type Motion=Box&{clip?:Box;copy?:{x:number;w:number}};
type Snapshot={digest:string;positions:Motion[];width:number;height:number};
const passive=new WeakMap<VoiceSurface,Snapshot>();

// Keep an additional, local-only signature for reversible navigation.
// Include even non-plannable nodes. Omit only per-read handles and the
// position of eligible text leaves. Paired scrolling captions may change
// visible width only inside a fixed link. Keep the link itself exact.
export function recordPassiveText(surface:VoiceSurface,bounds:Rect,elements:unknown[],observations:unknown[]){
 if(elements.length>2000)return;
 const parents=new Set(elements.filter(row).map(n=>n.parent_index));
 const motion=new Map<number,Motion>();
 const children=new Map<number,Row[]>();
 for(const n of elements)if(row(n)&&typeof n.parent_index==='number'){
  const list=children.get(n.parent_index)??[];
  list.push(n);
  children.set(n.parent_index,list);
 }
 const parts=elements.map((n,i)=>{
  if(!row(n))return n;
  const link={...n,element_token:typeof n.element_token==='string'&&n.element_token.length>0};
  if(n.role!=='AXStaticText'||n.element_index!==i||parents.has(i)||n.hidden===true||n.visible===false||
     n.is_password===true||n.focused||n.focusable||n.selected||n.editable||n.url||n.href||n.subrole||
     ![n.label,n.title,n.value].some(v=>typeof v==='string'&&v.trim())||
     !Array.isArray(n.actions)||n.actions.some(v=>v!=='AXShowMenu'&&v!=='AXScrollToVisible')||
     n.custom_actions!=null&&(!Array.isArray(n.custom_actions)||n.custom_actions.length)||
     !row(n.frame))return link;
  const clip=captionClip(elements,children,n,i,bounds);
  if(!clip&&!recordedPage(elements,i))return link;
  const {x,y,w,h}=n.frame;
  if(typeof x!=='number'||typeof y!=='number'||typeof w!=='number'||typeof h!=='number'||
     ![x,y,w,h].every(Number.isFinite)||w<(clip?0:4)||h<4||x<bounds.x||y<bounds.y||
     x+w>bounds.x+bounds.width||y+h>bounds.y+bounds.height)return link;
  const local={x:x-bounds.x,y:y-bounds.y,w,h};
  if(clip&&(local.x<clip.x||local.y<clip.y||local.x+w>clip.x+clip.w||local.y+h>clip.y+clip.h))return link;
  motion.set(i,{...local,clip});
  if(clip){
   // A restored frame may be appended after the other AX attributes.
   // Keep its position in the signature independent of key insertion order.
   const fields:Row={...link};
   delete fields.frame;
   return {...fields,frame:{...n.frame,x:null,w:null}};
  }
  return {...link,frame:{...n.frame,x:null,y:null}};
 });
 if(!motion.size)return;
 const normalized=collapseCaptions(parts,motion);
 if(!normalized)return;
 const positions=[...motion.values()];
 const bytes=JSON.stringify([surface.identity,bounds,normalized,observations,surface.controls,surface.fields]);
 passive.set(surface,{positions,width:bounds.width,height:bounds.height,digest:createHash('sha256').update(bytes).digest('hex')});
}

// When a scrolling copy enters or leaves a clipped link, the browser
// renumbers every subsequent node. Fold only adjacent, identical passive
// leaves and keep the complete parent graph. No tokens used for dispatch
// or stored in the original snapshot are changed.
function collapseCaptions(parts:unknown[],motion:Map<number,Motion>){
 const copies=new Set<number>();
 for(const [i,current] of motion){
  if(!current.clip)continue;
  const visible=parts[i];
  if(!row(visible))return;
  // An entirely clipped copy can have no frame at all. Require every
  // non-geometric attribute (including the parent) to match its sibling.
  for(const j of [i-1,i+1]){
   const hidden=parts[j];
   if(row(hidden)&&hidden.frame===undefined&&hidden.element_index===j&&hidden.parent_index===visible.parent_index&&
      JSON.stringify({...visible,element_index:j,frame:undefined})===JSON.stringify(hidden))copies.add(j);
  }
  const previous=motion.get(i-1),a=parts[i-1],b=parts[i];
  if(!previous?.clip||!row(a)||!row(b)||a.parent_index!==b.parent_index||
     JSON.stringify({...a,element_index:i})!==JSON.stringify(b))continue;
  previous.copy={x:current.x,w:current.w};
  copies.add(i);
  motion.delete(i);
 }
 if(!copies.size)return parts;
 const remap:number[]=[],result:Row[]=[];
 for(const [i,n] of parts.entries()){
  if(!row(n)||n.element_index!==i)return;
  const parent=n.parent_index;
  // The window, a leading help tag and the trailing menu bar are
  // independent roots. Keep their full records in the comparison.
  if(parent==null&&n.depth===0&&(n.role==='AXWindow'||n.role==='AXMenuBar'||i===0&&n.role==='AXHelpTag')){
   remap[i]=result.length;
   result.push({...n,element_index:remap[i]});
   continue;
  }
  if(typeof parent!=='number'||!Number.isInteger(parent)||parent<0||parent>=i||copies.has(parent))return;
  if(copies.has(i))continue;
  remap[i]=result.length;
  result.push({...n,element_index:remap[i],parent_index:remap[parent]});
 }
 return result;
}

// A clipped link can contain either one or two visible copies.
// The text, parent, link destination and vertical layout all remain bound.
function captionClip(elements:unknown[],children:Map<number,Row[]>,node:Row,i:number,bounds:Rect){
 const parent=node.parent_index;
 if(typeof parent!=='number'||parent<0||parent>=i||!recordedPage(elements,parent))return;
 const link=elements[parent],pair=children.get(parent);
 if(!row(link)||link.role!=='AXLink'||link.element_index!==parent||link.enabled!==true||
    link.hidden===true||link.visible===false||!row(link.frame)||!pair||(pair.length!==1&&pair.length!==2)||
    !Array.isArray(link.actions)||!link.actions.includes('AXPress')||
    typeof node.label!=='string'||!node.label.trim()||!pair.every(n=>n.role==='AXStaticText'&&
     n.label===node.label&&n.value===node.label&&n.in_web_content===true&&
     Array.isArray(n.actions)&&n.actions.every(a=>a==='AXShowMenu'||a==='AXScrollToVisible')))return;
 const {x,y,w,h}=link.frame;
 if(typeof x!=='number'||typeof y!=='number'||typeof w!=='number'||typeof h!=='number'||
    ![x,y,w,h].every(Number.isFinite)||w<4||h<4||x<bounds.x||y<bounds.y||
    x+w>bounds.x+bounds.width||y+h>bounds.y+bounds.height)return;
 // Browsers can expose the glyph clip outside the link's hit box.
 // Two visible copies must bound the clip symmetrically. When the other
 // copy is fully outside, a single long line can slide along either edge.
 // Include the entire padded link in the distance check in both snapshots.
 let margin=0;
 if(pair.length===2){
  const frames=pair.map(n=>n.frame).filter(row);
  let left=x,right=x+w;
  for(const f of frames){
   if(typeof f.x!=='number'||typeof f.w!=='number'||!Number.isFinite(f.x+f.w)||f.w<0)return;
   left=Math.min(left,f.x);
   right=Math.max(right,f.x+f.w);
  }
  margin=Math.max(x-left,right-(x+w));
  if(margin){
   const line=frames[0];
   if(!line||typeof line.h!=='number'||!Number.isFinite(line.h)||line.h<4||
      margin>line.h/2||x-margin<bounds.x||x+w+margin>bounds.x+bounds.width||
      frames.some(f=>f.y!==line.y||f.h!==line.h))return;
   if(frames.length===2?x-left!==right-(x+w):typeof line.w!=='number'||line.w<w-line.h/2)return;
   const signature=(n:Row)=>JSON.stringify({...n,element_index:null,element_token:!!n.element_token,frame:undefined});
   if(signature(pair[0]!)!==signature(pair[1]!))return;
  }
 }
 return {x:x-bounds.x-margin,y:y-bounds.y,w:w+2*margin,h};
}

// Never treat arbitrary text inside a button, field, link or tooltip as passive.
function recordedPage(elements:unknown[],child:number){
 for(let depth=0;depth<12;depth++){
  const node=elements[child];
  if(!row(node)||typeof node.parent_index!=='number'||node.parent_index<0||node.parent_index>=child)return false;
  child=node.parent_index;
  const parent=elements[child];
  if(!row(parent)||parent.element_index!==child)return false;
  if(parent.role==='AXWebArea')return true;
  if(parent.role!=='AXGroup'||parent.hidden===true||parent.visible===false||parent.focusable||
     !Array.isArray(parent.actions)||parent.actions.some(a=>a!=='AXScrollToVisible'&&a!=='AXShowMenu'))return false;
 }
 return false;
}

export function remoteTextMoved(before:VoiceSurface,after:VoiceSurface,box:Box){
 const a=passive.get(before),b=passive.get(after);
 if(!a||!b||a.digest!==b.digest||a.positions.length!==b.positions.length||before.identity!==after.identity||
    before.image===after.image)return false;
 const left=box.x*a.width-32,top=box.y*a.height-32;
 const right=(box.x+box.w)*a.width+32,bottom=(box.y+box.h)*a.height+32;
 let changes=0;
 for(const [index,p] of a.positions.entries()){
  const q=b.positions[index]!;
  const moved=p.x!==q.x||p.y!==q.y||p.w!==q.w;
  const copyMoved=p.copy?.x!==q.copy?.x||p.copy?.w!==q.copy?.w;
  if(!moved&&!copyMoved)continue;
  changes+=Number(moved)+Number(copyMoved);
  if(changes>2||p.h!==q.h||!!p.clip!==!!q.clip)return false;
  if(p.clip&&q.clip){
   if([p.clip,q.clip].some(c=>c.x+c.w>left&&c.x<right&&c.y+c.h>top&&c.y<bottom))return false;
   continue;
  }
  if(p.w!==q.w)return false;
  // Check the entire swept rectangle, including positions between samples.
  if(Math.max(p.x,q.x)+p.w>left&&Math.min(p.x,q.x)<right&&
     Math.max(p.y,q.y)+p.h>top&&Math.min(p.y,q.y)<bottom)return false;
 }
 return changes>0;
}

type Clock={digest:string;seconds:number;at:number};
const clocks=new WeakMap<VoiceSurface,Clock>();
const clockNode=(n:Row)=>n.in_web_content===true&&n.enabled===true&&!n.hidden&&n.visible!==false&&
 !n.is_password&&!n.focused&&!n.focusable&&!n.editable&&!n.selected&&!n.url&&!n.href&&
 (n.custom_actions==null||Array.isArray(n.custom_actions)&&!n.custom_actions.length)&&
 Array.isArray(n.actions)&&n.actions.every(a=>a==='AXShowMenu'||a==='AXScrollToVisible'||a==='AXPress'&&n.role==='AXGroup');

// A passive clock is sometimes echoed verbatim in its containing group's
// accessible name. Mask only that mirrored value, never a control's own name.
// This proof is local to the approved launcher, not a receipt for its effect.
export function recordRemoteClock(surface:VoiceSurface,bounds:Rect,target:Box,elements:unknown[],observations:unknown[]){
 if(elements.length>2000)return;
 const candidates=elements.filter((n):n is Row=>row(n)&&n.role==='AXStaticText'&&
  typeof n.label==='string'&&/^\d{1,3}:[0-5]\d$/u.test(n.label)&&n.label===n.value);
 const leaf=candidates[0];
 if(!leaf||candidates.length!==1||!clockNode(leaf)||leaf.title!=null||leaf.subrole||
    typeof leaf.element_index!=='number'||typeof leaf.parent_index!=='number')return;
 const nodes=new Map<number,Row>();
 for(const n of elements){
  if(!row(n)||n.parent_index===leaf.element_index)return;
  if(typeof n.element_index!=='number')continue;
  if(nodes.has(n.element_index))return;
  nodes.set(n.element_index,n);
 }
 const group=nodes.get(leaf.parent_index);
 if(!group||group.role!=='AXGroup'||!clockNode(group)||typeof group.label!=='string'||group.title!==group.label)return;
 let ancestor:Row|undefined=group;
 for(let depth=0;depth<12&&ancestor&&ancestor.role!=='AXWebArea';depth++){
  if(typeof ancestor.parent_index!=='number'||ancestor.hidden||ancestor.visible===false)return;
  ancestor=nodes.get(ancestor.parent_index);
 }
 if(ancestor?.role!=='AXWebArea')return;
 const name=leaf.label as string;
 const parts=group.label.split(name);
 if(parts.length!==2||!/(?:^|\s)$/u.test(parts[0]!)||!/^(?:\s|$)/u.test(parts[1]!))return;
 const a=group.frame as Box,b=leaf.frame as Box;
 if(!a||!b||![a.x,a.y,a.w,a.h,b.x,b.y,b.w,b.h].every(Number.isFinite)||b.w<4||b.h<4||
    b.x<a.x||b.y<a.y||b.x+b.w>a.x+a.w||b.y+b.h>a.y+a.h||a.x<bounds.x||a.y<bounds.y||
    a.x+a.w>bounds.x+bounds.width||a.y+a.h>bounds.y+bounds.height)return;
 const x=bounds.x+target.x*bounds.width,y=bounds.y+target.y*bounds.height;
 if(a.x+a.w+32>x&&a.y+a.h+32>y&&a.x<x+target.w*bounds.width+32&&a.y<y+target.h*bounds.height+32)return;
 const masked=elements.map(n=>n===group?{...group,title:parts,label:parts}:n===leaf?{...leaf,label:null,value:null}:n);
 const {width,height}=bounds;
 const bytes=JSON.stringify([surface.identity,bounds.x,bounds.y,width,height,target,masked,observations,surface.controls,surface.fields],
  (key,value)=>key==='element_token'?typeof value==='string'&&!!value:value);
 const seconds=60*Number(name.slice(0,-3))+Number(name.slice(-2));
 clocks.set(surface,{seconds,digest:createHash('sha256').update(bytes).digest('hex'),at:performance.now()});
}

export function remoteClockTicked(before:VoiceSurface,after:VoiceSurface){
 const a=clocks.get(before),b=clocks.get(after);
 if(!a||!b||a.digest!==b.digest||before.image===after.image)return false;
 const elapsed=b.at-a.at;
 return elapsed>=0&&elapsed<=3000&&a.seconds>b.seconds&&a.seconds-b.seconds<=Math.min(3,1+Math.floor(elapsed/1000));
}
