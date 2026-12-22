import {createHash} from 'node:crypto';
import {dangerousVoiceControl,type VoiceControl} from '../src/protocol/voice-control.js';

type Node=Record<string,unknown>;
type Box={x:number;y:number;w:number;h:number};
type Site={id:number;role:string;name:string;box:Box;key:string;expanded:unknown};
type Heading={key:string;box:Box;button:Site};
type Section={first:Heading;next:Heading;following?:Heading;body:Site[]};
type Panel={
 area:Box;
 scope:string;
 links:Map<string,{box:Box;key:string}|null>;
 groups:Map<string,Box|null>;
 buttons:Map<string,number>;
 sites:Site[];
 sections:Map<number,Section>;
 launcher?:Site;
};
const box=(node:Node)=>{
 const {x,y,w,h}=node.frame as Box;
 return {x,y,w,h};
};
const normal=(s:unknown)=>typeof s==='string'?s.normalize('NFKC').trim().replace(/\s+/gu,' '):'';
const title=(node:Node)=>normal(node.title)||normal(node.label);
const key=(node:Node)=>createHash('sha256').update(JSON.stringify([node.role,node.subrole,
 node.identifier,node.url,node.href,node.title,node.label,node.description])).digest('hex');
const visible=(node:Node)=>node.hidden!==true&&node.visible!==false&&node.enabled===true&&
 node.is_password!==true&&node.in_web_content===true;
const same=(a:Box,b:Box)=>a.x===b.x&&a.y===b.y&&a.w===b.w&&a.h===b.h;
const contains=(a:Box,b:Box)=>a.x<=b.x&&a.y<=b.y&&a.x+a.w>=b.x+b.w&&a.y+a.h>=b.y+b.h;
const inverse=/^(?:收起|隐藏|折叠|collapse|hide|minimi[sz]e)$/iu;
const subject=/^\p{L}[\p{L}\p{M}]{1,23}$/u;
const command=/^(?:展开|显示|打开|隐藏|收起|折叠|停止|取消|不要|(?:stop|cancel|open|expand|show|hide|collapse|pause|back|forward|next|previous)\b)/iu;
const gap=(x:number,w:number,y:number,h:number)=>Math.max(0,x-y-h,y-x-w);

// Without a disclosure state, a coincidentally repeated name is weak evidence.
// Require two separate regions, with a peripheral button remote from the link.
// No side, aspect ratio or absolute size is implied. Never click the link.
function separateEntry(area:Box,a:Box,b:Box){
 const peripheral=Math.min(a.x-area.x,area.x+area.w-a.x-a.w)<=a.w||
  Math.min(a.y-area.y,area.y+area.h-a.y-a.h)<=a.h;
 const separation=Math.hypot(gap(a.x,a.w,b.x,b.w),gap(a.y,a.h,b.y,b.h));
 return peripheral&&separation>Math.hypot(area.w,area.h)/2;
}

// Local only. Do not retain the source tree, driver tokens, URLs or field values.
// A launcher flag describes a candidate. It never authorizes a click.
export function webPanel(nodes:Node[],controls:VoiceControl[],tokens:Map<number,string>,observedGroups:Node[]=[]):Panel|undefined{
 const pages=nodes.filter(n=>n.role==='AXWebArea');
 const page=pages[0];
 if(!page||pages.length!==1||!visible(page)||!Number.isSafeInteger(page.element_index))return;
 const area=box(page);
 const result:Panel={area,scope:key(page),links:new Map(),groups:new Map(),buttons:new Map(),sites:[],sections:new Map()};
 const {links,groups,buttons,sites}=result;
 const headings=new Map<unknown,Node>(),headingActions=new Map<unknown,Site|null>();
 const ids=new Map<string,number>();
 for(const [id,token] of tokens)ids.set(token,ids.has(token)?0:id);
 const seen=new Set<unknown>(),duplicates=new Set<unknown>();
 for(const n of [...nodes,...observedGroups]){
  if(n.role==='AXHeading'&&n.parent_index===page.element_index&&visible(n)&&
     contains(area,box(n))&&Number.isSafeInteger(n.element_index)){
   if(headings.has(n.element_index))return;
   headings.set(n.element_index,n);
  }
  if(n.role==='AXGroup'){
   const name=title(n);
   if(!name)continue;
   const r=box(n);
   const valid=!groups.has(name)&&n.parent_index===page.element_index&&n.in_web_content===true&&
    n.hidden!==true&&n.visible!==false&&n.enabled!==false&&n.expanded!==false&&contains(area,r)&&!same(area,r);
   groups.set(name,valid?r:null);
   continue;
  }
  if(seen.has(n.element_token))duplicates.add(n.element_token);
  seen.add(n.element_token);
  if(n.role==='AXButton'){
   const name=title(n);
   buttons.set(name,(buttons.get(name)??0)+1);
  }
 }
 let snapshot:string|undefined;
 for(const n of nodes){
  const child=n.parent_index===page.element_index&&visible(n)&&contains(area,box(n));
  const name=title(n);
  if(n.role==='AXLink'){
   if(!name)continue;
   const valid=child&&!links.has(name)&&!dangerousVoiceControl.test([name,n.label,n.description,n.help].map(normal).join(' '))&&
    (!n.label||normal(n.label)===name);
   links.set(name,valid?{box:box(n),key:key(n)}:null);
   continue;
  }
  const header=n.role==='AXButton'&&headings.has(n.parent_index)&&visible(n)&&contains(area,box(n));
  if(!(child||header)||typeof n.element_token!=='string'||duplicates.has(n.element_token)||
     !Number.isSafeInteger(n.element_index))continue;
  const id=ids.get(n.element_token),control=id?controls[id-1]:undefined;
  if(!id||!control||control.id!==id||control.role!==n.role)continue;
  const suffix=':'+n.element_index;
  if(!n.element_token.endsWith(suffix))continue;
  const source=n.element_token.slice(0,-suffix.length);
  if(!source||snapshot&&source!==snapshot)return;
  snapshot=source;
  if(n.role==='AXButton'&&(!name||control.label!==name||buttons.get(name)!==1||
     [n.title,n.label,n.description].some(v=>!!v&&normal(v)!==name)))continue;
  const site={id,role:control.role,name,box:box(n),key:key(n),expanded:n.expanded};
  if(header)headingActions.set(n.parent_index,headingActions.has(n.parent_index)?null:site);
  else sites.push(site);
 }
 if(headings.size>1)recordSections(result,headings,headingActions);
 const closing=[...buttons.keys()].some(name=>inverse.test(name));
 const entries=sites.filter(s=>{
  if(s.role!=='AXButton'||!subject.test(s.name)||command.test(s.name)||dangerousVoiceControl.test(s.name))return false;
  const link=links.get(s.name);
  if(link===null)return false;
  if(s.expanded===false)return true;
  return s.expanded===undefined&&!closing&&!!link&&separateEntry(area,s.box,link.box);
 });
 // A separate disclosure elsewhere on the page has its own AX state.
 // Only the untyped launcher needs the independent link corroboration.
 const implicit=entries.filter(s=>s.expanded===undefined);
 const candidates=implicit.length?implicit:entries;
 if(candidates.length===1)result.launcher=candidates[0];
 return result;
}

const swap=({x,y,w,h}:Box):Box=>({x:y,y:x,w:h,h:w});
const center=(a:Box)=>a.x+a.w/2;
// For flattened trees, prove one connected newly actionable region. Two
// adjacent actions share an axis, the body spans them and lies between the
// inverse and the previous launcher. Both axes and directions are symmetric.
function connected(anchor:Box,back:Box,peer:Box,body:Box){
 if(Math.abs(center(anchor)-center(back))>anchor.w||
    Math.abs(center(swap(back))-center(swap(peer)))>Math.min(back.h,peer.h)/2||
    !(peer.x+peer.w<=back.x||back.x+back.w<=peer.x)||
    gap(back.x,back.w,peer.x,peer.w)>Math.min(back.w,peer.w))return false;
 const between=back.y+back.h<=body.y&&body.y+body.h<=anchor.y||
  anchor.y+anchor.h<=body.y&&body.y+body.h<=back.y;
 return between&&body.x<=Math.min(center(back),center(peer))&&
  body.x+body.w>=Math.max(center(back),center(peer));
}

// This comparison is only a reason to collect a new pre-approval view.
// Both trees must still describe the same unique, actionable launcher and
// its independent link on the same page. Never carry a token across reads.
export function samePanelEntry(before:Panel|undefined,after:Panel|undefined,id:number){
 const a=before?.launcher,b=after?.launcher;
 if(!a||!b||a.id!==id||b.id!==id||a.key!==b.key||a.expanded!==b.expanded||
    !same(a.box,b.box)||before.scope!==after.scope||!same(before.area,after.area))return false;
 const l=before.links.get(a.name),r=after.links.get(b.name);
 return !!l&&!!r&&l.key===r.key&&same(l.box,r.box);
}

// A toolbar toggle cannot corroborate the content of its own panel.
// Follow actual adjacent siblings in either direction on either axis.
function toolbarChoices(back:Site,sites:Site[]){
 const choices=new Set<Site>();
 for(const axis of [(r:Box)=>r,swap]){
  const origin=axis(back.box);
  const line=sites.filter(s=>{
   if(!['AXButton','AXCheckBox','AXRadioButton'].includes(s.role))return false;
   const b=axis(s.box);
   return near(origin.y,b.y)&&near(origin.h,b.h);
  }).sort((a,b)=>axis(a.box).x-axis(b.box).x);
  const start=line.indexOf(back);
  for(const direction of [-1,1]){
   let last=origin;
   for(let i=start+direction;line[i];i+=direction){
    const item=line[i]!,box=axis(item.box);
    const [left,right]=direction===1?[last,box]:[box,last];
    if(!near(left.x+left.w,right.x))break;
    if(item.role!=='AXButton')choices.add(item);
    last=box;
   }
  }
 }
 return choices;
}

export type PanelStage='panelLauncherGone'|'panelInverse'|'panelToolbar'|'panelBody';
export type PanelReadStage='panelPriorRead'|'panelBodyReadStart'|'panelBodyReadEnd';
export function openedWebPanel(before:Panel|undefined,after:Panel|undefined,target:number,progress?:(stage:PanelStage)=>void){
 const old=before?.launcher;
 if(!old||!after||old.id!==target||before.scope!==after.scope||!same(before.area,after.area))return;
 const link=before.links.get(old.name),updated=after.links.get(old.name);
 if(link?(!updated||link.key!==updated.key||!same(link.box,updated.box)):updated!==undefined)return;
 if(old.expanded===false){
  return after.sites.find(s=>s.key===old.key&&same(old.box,s.box)&&s.expanded===true)?.id;
 }
 if(!link||after.buttons.has(old.name))return;
 // Intermediate signals are diagnostics, never proof. They can arrive
 // in different frames and must not be combined across snapshots.
 progress?.('panelLauncherGone');
 const inverses=[...after.buttons.keys()].filter(name=>inverse.test(name));
 if(inverses.length!==1&&!progress)return;
 const moved=new Set(before.sites.filter(b=>!after.sites.some(a=>a.key===b.key&&same(a.box,b.box))).map(b=>b.key));
 const fresh=after.sites.filter(s=>!moved.has(s.key)&&!before.sites.some(b=>same(b.box,s.box)));
 const back=inverses.length===1?fresh.find(s=>s.role==='AXButton'&&s.name===inverses[0]):undefined;
 const toggles=back&&back.expanded!==false?toolbarChoices(back,fresh):undefined;
 if(toggles?.size)progress?.('panelToolbar');
 const bodies=fresh.filter(s=>!toggles?.has(s)&&['AXTextArea','AXTextField','AXSearchField','AXCheckBox','AXRadioButton'].includes(s.role));
 if(bodies.length)progress?.('panelBody');
 if(!back||back.expanded===false)return;
 progress?.('panelInverse');
 // Prefer an explicit, newly named scope when present. Conflicting group
 // evidence cannot fall back to a geometric match in a flattened tree.
 if(after.groups.has(old.name)||before.groups.has(old.name)){
  const group=after.groups.get(old.name);
  if(group&&!before.groups.has(old.name)&&contains(group,old.box)&&contains(group,back.box)&&
     bodies.some(s=>contains(group,s.box)))return back.id;
  return;
 }
 // Several adjacent toolbar buttons may corroborate the same body. Count
 // distinct bodies, not button/body pairs. Never join separate toolbars.
 let content:Site|undefined,axis:'x'|'y'|undefined;
 const peers:Box[]=[];
 for(const peer of fresh){
  if(peer.role!=='AXButton'||peer===back)continue;
  for(const body of bodies){
   const horizontal=connected(old.box,back.box,peer.box,body.box);
   if(!horizontal&&!connected(swap(old.box),swap(back.box),swap(peer.box),swap(body.box)))continue;
   const direction=horizontal?'x':'y';
   if(content&&(content!==body||axis!==direction))return;
   content=body;
   axis=direction;
   peers.push(axis==='y'?swap(peer.box):peer.box);
  }
 }
 if(!content)return;
 if(peers.length>1){
  const edge=axis==='y'?swap(back.box):back.box;
  const row=[edge,...peers].sort((a,b)=>a.x-b.x);
  if(row[0]!==edge&&row.at(-1)!==edge)return;
  for(const [i,box] of row.entries()){
   const prev=row[i-1];
   if(!near(box.y,edge.y)||!near(box.h,edge.h))return;
   if(prev&&(box.x<prev.x+prev.w||!near(box.x,prev.x+prev.w)))return;
  }
 }
 return back.id;
}

// Some web trees flatten the contents of a disclosure into siblings of
// its heading. Require real parent edges for the heading and its button.
// Adjacent rows may round their common CSS boundary to opposite pixels.
const near=(a:number,b:number)=>Math.abs(a-b)<=1;
const aligned=(a:Box,b:Box)=>near(a.x,b.x)&&near(a.w,b.w);
const overlap=(a:Box,b:Box)=>a.x<b.x+b.w&&b.x<a.x+a.w&&a.y<b.y+b.h&&b.y<a.y+a.h;
const bottom=(b:Box)=>b.y+b.h;
function recordSections(panel:Panel,headings:Map<unknown,Node>,actions:Map<unknown,Site|null>){
 const rows=[...headings.values()].sort((a,b)=>box(a).y-box(b).y);
 const proof=(row:Node|undefined):Heading|undefined=>{
  if(!row)return;
  const button=actions.get(row.element_index),area=box(row);
  if(!button||!title(row)||title(row)!==button.name||button.expanded!=null||
     (row.label&&normal(row.label)!==button.name)||!aligned(area,button.box)||
     !near(area.y,button.box.y)||!near(bottom(area),bottom(button.box)))return;
  return {key:key(row),box:area,button};
 };
 const verified=rows.map(proof);
 for(let i=0;i<rows.length-1;i++){
  const first=verified[i];
  if(!first)continue;
  // A separate column may have a heading at the same height. Only
  // headings intersecting this column can delimit or invalidate its body.
  const nextInColumn=(start:number)=>{
   let j=start;
   for(;j<rows.length;j++){
    const rect=box(rows[j]!);
    if(rect.x<first.box.x+first.box.w&&first.box.x<rect.x+rect.w)break;
   }
   return j;
  };
  const j=nextInColumn(i+1),next=verified[j];
  if(!next||!aligned(first.box,next.box)||next.box.y<bottom(first.box)-1)continue;
  const k=nextInColumn(j+1),following=verified[k];
  if(rows[k]&&(!following||!aligned(next.box,following.box)||following.box.y<bottom(next.box)-1))continue;
  const band={...first.box,y:bottom(first.box),h:Math.max(0,next.box.y-bottom(first.box))};
  const body=panel.sites.filter(s=>s.role!=='AXScrollArea'&&overlap(s.box,band));
  if(body.some((s,j)=>!contains(band,s.box)||body.some((other,k)=>k<j&&overlap(s.box,other.box))))continue;
  panel.sections.set(first.button.id,{first,next,following,body});
 }
}

function shifted(a:Heading,b:Heading,dy:number){
 return a.key===b.key&&a.button.key===b.button.key&&aligned(a.box,b.box)&&near(a.box.h,b.box.h)&&
  near(a.box.y+dy,b.box.y)&&near(a.button.box.y+dy,b.button.box.y);
}

// This is evidence only for an already authorized click. Hold the leading
// heading and its button fixed. The trailing boundary must translate by the
// whole expanded interval, as must the next heading when it is observable.
export function changedSection(before:Panel|undefined,after:Panel|undefined,target:number,current:number){
 if(!before||!after)return false;
 const old=before.sections.get(target),now=after.sections.get(current);
 if(!old||!now||before.scope!==after.scope||!same(before.area,after.area)||
    !same(old.first.box,now.first.box)||!same(old.first.button.box,now.first.button.box)||
    !shifted(old.first,now.first,0))return false;
 const [open,closed,compact]=old.next.box.y>now.next.box.y?[old,now,after]:[now,old,before];
 const shift=closed.next.box.y-open.next.box.y;
 if(open.body.length<2||closed.body.length||!near(bottom(closed.first.box),closed.next.box.y)||
    !shifted(open.next,closed.next,shift))return false;
 if(open.following){
  if(!closed.following||!shifted(open.following,closed.following,shift))return false;
 }else if(closed.following&&bottom(closed.following.box)-shift<=bottom(before.area))return false;
 // Do not mistake a moved boundary, or only a partial loss of controls,
 // for a group transition. Anonymous fields use their actual sites.
 return !open.body.some(item=>compact.sites.some(other=>item.role===other.role&&
  (same(item.box,other.box)||!!item.name&&item.key===other.key)));
}
