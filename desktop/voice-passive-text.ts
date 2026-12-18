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
  if(clip)return {...link,frame:{...n.frame,x:null,w:null}};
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
  if(i&&(typeof parent!=='number'||!Number.isInteger(parent)||parent<0||parent>=i||copies.has(parent)))return;
  if(copies.has(i))continue;
  remap[i]=result.length;
  result.push(i===0?n:{...n,element_index:remap[i],parent_index:remap[parent as number]});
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
 return {x:x-bounds.x,y:y-bounds.y,w,h};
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
  if(p.clip){
   const c=p.clip;
   if(c.x+c.w>left&&c.x<right&&c.y+c.h>top&&c.y<bottom)return false;
   continue;
  }
  if(p.w!==q.w)return false;
  // Check the entire swept rectangle, including positions between samples.
  if(Math.max(p.x,q.x)+p.w>left&&Math.min(p.x,q.x)<right&&
     Math.max(p.y,q.y)+p.h>top&&Math.min(p.y,q.y)<bottom)return false;
 }
 return changes>0;
}
