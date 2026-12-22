import {createHash} from 'node:crypto';
import {sensitiveEntry} from '../src/service/spoken-entry.js';

type Node=Record<string,unknown>;
type Box={x:number;y:number;w:number;h:number};
type Result={status:'unique';token:string;key:string}|{status:'missing'|'ambiguous'|'unavailable'};
type Tree={nodes:readonly Node[];children:(parent:Node)=>Node[];window:Node};
type Detail={panel:Node;flat?:Node};
type Match=Detail&{tree:Tree;list:Node;row:Node;token:string};
const lists=new Set(['AXList','AXTable','AXOutline']);
const rows=new Set(['AXLink','AXListItem','AXRow']);
const panelRoles=new Set(['AXWebArea','AXGroup','AXSplitGroup']);
const url=/(?:[a-z][a-z\d+.-]*:\/\/|^(?:mailto:|tel:|javascript:|data:|www\.|\/\/))/iu;

function frame(node:Node){
 const box=node.frame as Box|undefined;
 if(!box)return;
 const {x,y,w,h}=box;
 if([x,y,w,h].every(Number.isFinite)&&Number.isFinite(x+w)&&Number.isFinite(y+h)&&w>0&&h>0)return {x,y,w,h};
}
const inside=(outer:Box,inner:Box)=>inner.x>=outer.x-1&&inner.y>=outer.y-1&&
 inner.x+inner.w<=outer.x+outer.w+1&&inner.y+inner.h<=outer.y+outer.h+1;
const intersects=(a:Box,b:Box)=>a.x<b.x+b.w&&b.x<a.x+a.w&&a.y<b.y+b.h&&b.y<a.y+a.h;
const visible=(n:Node)=>n.hidden!==true&&n.visible!==false&&n.enabled!==false&&n.occluded!==true&&
 n.offscreen!==true&&n.is_password!==true&&n.sensitive!==true;
const linked=(n:Node)=>!!(n.url||n.href||n.link_url);
const navigates=(n:Node,label=n.label)=>linked(n)||
 [n.title,label,n.value,n.description,n.help].some(s=>typeof s==='string'&&url.test(s.trim()));
const press=(n:Node)=>Array.isArray(n.actions)&&n.actions.includes('AXPress');
const passive=(n:Node):n is Node&{label:string}=>n.role==='AXStaticText'&&visible(n)&&!linked(n)&&
 (n.actions==null||Array.isArray(n.actions)&&n.actions.every(a=>a==='AXShowMenu'||a==='AXScrollToVisible'))&&
 typeof n.label==='string'&&!!n.label.trim()&&n.label===n.value;
const staticText=(n:Node)=>passive(n)&&!navigates(n);
const firstName=(tree:Tree,row:Node)=>tree.children(row).find(n=>n.role==='AXStaticText');

function index(nodes:readonly Node[]):Tree|undefined{
 const children=new Map<number,Node[]>();
 let window:Node|undefined;
 for(const [i,node] of nodes.entries()){
  if(!node||node.element_index!==i||typeof node.role!=='string'||node.is_password===true||
    /AX(?:SecureTextField|Sheet|Dialog|SystemDialog|Popover|Drawer)/u.test(node.role+' '+node.subrole))return;
  if(node.role==='AXWindow'){
   if(window||node.parent_index!=null||node.subrole!=='AXStandardWindow'||!visible(node))return;
   window=node;
  }
  const parent=node.parent_index;
  if(parent==null)continue;
  if(typeof parent!=='number'||!Number.isSafeInteger(parent)||parent<0||parent>=i)return;
  const group=children.get(parent)??[];
  group.push(node);children.set(parent,group);
 }
 if(window)return {nodes,window,children:n=>children.get(n.element_index as number)??[]};
}

// Validate the entire path and the clipping bounds, including negative screen coordinates.
function exposed(tree:Tree,node:Node,box:Box,backdrop?:Node,ignoreContents=false){
 const parents=new Set<Node>();
 for(let current:Node|undefined=node;current;current=tree.nodes[current.parent_index as number]){
  const rect=frame(current);
  if(!visible(current)||!rect||!inside(rect,box))return false;
  parents.add(current);
  if(current===tree.window)break;
 }
 if(!parents.has(tree.window))return false;
 const retained=new Set<unknown>();
 for(const n of tree.nodes){
  if(n===backdrop||ignoreContents&&retained.has(n.parent_index)){
   retained.add(n.element_index);
   continue;
  }
  if(parents.has(n)||n.hidden===true||n.visible===false)continue;
  const rect=frame(n);
  if(!rect||!intersects(rect,box))continue;
  // The target's own passive captions and avatar are part of its hit region.
  // Other branches, even a passive overlay, cannot vouch for an exposed row.
  if(n.parent_index===node.element_index&&!press(n)&&(n.role==='AXImage'||n.role==='AXStaticText'))continue;
  return false;
 }
 return true;
}

// Only a two-line row with an independent preview and a leading avatar or
// trailing metadata column qualifies. Body text can never select a row.
function rowToken(tree:Tree,list:Node,row:Node,name:string){
 const label=firstName(tree,row),box=frame(row),area=frame(list),window=frame(tree.window);
 if(!label||!staticText(label)||label.label!==name||!box||!area||!window||
    area.x+area.w>=window.x+window.w||box.w<area.w/2||!inside(area,box)||
    row.enabled!==true||!press(row)||typeof row.label!=='string'||
    !(row.label===name||row.label.startsWith(name+' ')))return;
 const title=frame(label);
 if(!title||!inside(box,title)||!exposed(tree,row,box))return;
 const children=tree.children(row);
 let preview:string|undefined,context=false;
 for(const child of children){
  if(!visible(child))continue;
  const b=frame(child);
  if(!b||!inside(box,b))continue;
  if(child.role==='AXImage'&&b.x+b.w<=title.x&&b.y<title.y+title.h&&b.y+b.h>title.y)context=true;
  if(child===label||!passive(child))continue;
  if(b.x>=title.x+title.w&&b.y<title.y+title.h&&b.y+b.h>title.y&&!navigates(child))context=true;
  if(b.y>=title.y+title.h-1&&Math.abs(b.x-title.x)<=title.h){
   if(preview!==undefined)return;
   preview=child.label;
  }
 }
 if(!preview||!context)return;
 // A passive preview may quote an action or URL. Exempt only that exact
 // suffix, never a link attribute, action description or intervening text.
 const prefix=row.label.endsWith(' '+preview)?row.label.slice(0,-preview.length-1):row.label;
 if(navigates(row,prefix)||[row.title,row.description,row.help,row.value,prefix].some(v=>typeof v==='string'&&sensitiveEntry(v)))return;
 const token=row.element_token;
 if(typeof token!=='string'||!/^\S{1,256}:\d+$/u.test(token)||
    !token.endsWith(':'+row.element_index)||tree.nodes.some(n=>n!==row&&n.element_token===token))return;
 const snapshot=token.slice(0,token.lastIndexOf(':'));
 if(tree.children(list).some(n=>rows.has(String(n.role))&&n.element_token!=null&&
    n.element_token!==snapshot+':'+n.element_index))return;
 return token;
}

// Some split views keep an entire older web document mounted under the
// new header, message history and composer. These siblings must describe
// separate bands in the same column. Never infer the title from the history.
function flatHeader(tree:Tree,peers:Node[],panel:Node,body:Node){
 const area=frame(panel)!,history=frame(body)!;
 const aligned=(b:Box)=>inside(area,b)&&b.w>=area.w*0.8;
 // The history group may itself support presses. Only its bounds are
 // evidence here. The sole dispatch token always belongs to the left row.
 if(!aligned(history)||history.y<=area.y||history.y-area.y>area.h/4)return;
 const siblings=peers.filter(n=>visible(n)&&frame(n)&&inside(area,frame(n)!));
 const editors=siblings.filter(n=>n.role==='AXTextArea'&&aligned(frame(n)!));
 const editor=editors[0]&&frame(editors[0]);
 if(editors.length!==1||!editor||editor.y<history.y+history.h-1||editor.y+editor.h<area.y+area.h*0.75)return;
 const titles=siblings.filter(n=>(n.role==='AXStaticText'||n.role==='AXHeading')&&frame(n)!.y<history.y);
 const title=titles[0];
 if(titles.length!==1||!title||!staticText(title))return;
 const b=frame(title)!;
 if(b.y+b.h>history.y||b.y-area.y>b.h*2||b.x>area.x+area.w/3||editor.h<b.h)return;
 const tools=siblings.some(n=>{
  if(n.role!=='AXLink'&&n.role!=='AXButton')return false;
  const r=frame(n)!;
  return r.x>=area.x+area.w/2&&r.x>=b.x+b.w&&r.y<b.y+b.h&&r.y+r.h>b.y&&r.y+r.h<=history.y;
 });
 // Only a native hit test may later disambiguate the old document's
 // contents. Any overlapping sibling outside that document is a veto.
 if(tools&&exposed(tree,title,b,panel,true))return title;
}

// A list inside the conversation itself can also contain sender names,
// avatars and snippets. Require an independent detail pane to its right.
function detail(tree:Tree,list:Node):Detail|undefined{
 const sidebar=frame(list),window=frame(tree.window),parent=tree.nodes[list.parent_index as number];
 if(!sidebar||!window||!parent)return;
 const peers=tree.children(parent);
 const panes=peers.filter(n=>{
  if(!panelRoles.has(String(n.role))||!visible(n))return false;
  const b=frame(n);
  return b&&inside(window,b)&&b.x>=sidebar.x+sidebar.w-1&&b.w>=sidebar.w/2&&
   Math.min(b.y+b.h,sidebar.y+sidebar.h)-Math.max(b.y,sidebar.y)>=sidebar.h/2;
 });
 if(panes.length===1){
  const panel=panes[0]!,area=frame(panel)!;
  // A partially rendered replacement must not expose the previous title.
  if(peers.some(n=>visible(n)&&(n.role==='AXTextArea'||n.role==='AXStaticText'||n.role==='AXHeading')&&
     frame(n)&&inside(area,frame(n)!)))return;
  return {panel};
 }
 const panel=panes.find(n=>n.role==='AXWebArea'),body=panes.find(n=>n.role==='AXGroup');
 if(panes.length!==2||!panel||!body)return;
 const flat=flatHeader(tree,peers,panel,body);
 if(flat)return {panel,flat};
}

function find(nodes:readonly Node[],name:string):Match|'missing'|'ambiguous'|'unavailable'{
 if(!name||name.trim()!==name||name.length>128||/[\p{C}\p{Zl}\p{Zp}]/u.test(name)||url.test(name)||sensitiveEntry(name))return 'unavailable';
 const tree=index(nodes);
 if(!tree)return 'unavailable';
 const candidates=nodes.filter(n=>lists.has(String(n.role)));
 let hit:(Detail&{row:Node;list:Node})|undefined;
 for(const list of candidates){
  const pane=detail(tree,list);
  if(!pane)continue;
  for(const row of tree.children(list)){
   if(!rows.has(String(row.role)))continue;
   const first=firstName(tree,row);
   if(!first||first.label!==name&&first.value!==name)continue;
   // A namesake with missing credentials or a hidden row still rules out guessing.
   if(hit)return 'ambiguous';
   hit={list,row,...pane};
  }
 }
 if(!hit)return candidates.length?'missing':'unavailable';
 const token=rowToken(tree,hit.list,hit.row,name);
 return token?{tree,...hit,token}:'unavailable';
}

export function conversationTarget(nodes:readonly Node[],name:string):Result{
 const target=find(nodes,name);
 if(typeof target==='string')return {status:target};
 const {tree,list,panel,row,token}=target;
 const site=(n:Node)=>[n.role,n.subrole,frame(n)];
 const items=tree.children(list);
 // Snapshot tokens rotate. Do not bind the receipt to timestamps, unread
 // counters, preview text, or the composite accessibility label.
 const key=createHash('sha256').update(JSON.stringify([site(tree.window),site(list),site(panel),items.indexOf(row),
  items.map(n=>[site(n),firstName(tree,n)?.label])])).digest('hex');
 return {status:'unique',token,key};
}

function selectedDetail(nodes:readonly Node[],name:string){
 const target=find(nodes,name);
 if(typeof target==='string')return;
 const {tree,list,row}=target;
 if(!tree.children(list).some(n=>n!==row&&rows.has(String(n.role))&&n.selected===true))return target;
}

// Candidate geometry only. The caller verifies the same name, native
// static-text role and foreground window independently before returning a hit.
export function conversationTitle(nodes:readonly Node[],name:string):Box|undefined{
 const title=selectedDetail(nodes,name)?.flat;
 if(title?.label===name)return frame(title);
}

export function conversationOpened(nodes:readonly Node[],name:string,hit?:Box):boolean{
 const target=selectedDetail(nodes,name);
 if(!target)return false;
 const {tree,panel,flat}=target,area=frame(panel)!;
 if(flat){
  if(flat.label!==name)return false;
  const b=frame(flat)!;
  if(hit)return b.x===hit.x&&b.y===hit.y&&b.w===hit.w&&b.h===hit.h;
  return exposed(tree,flat,b,panel);
 }
 if(hit)return false;
 // AX order need not match visual order. A heading takes precedence over
 // nearby body text. Without one, require a single top-level caption.
 const top=tree.children(panel).filter(n=>{
  if((n.role!=='AXHeading'&&n.role!=='AXStaticText')||!visible(n))return false;
  const b=frame(n);
  return b&&inside(area,b)&&b.y-area.y<=Math.min(area.h*0.15,b.h*2);
 });
 const headings=top.filter(n=>n.role==='AXHeading');
 const candidates=headings.length?headings:top;
 const title=candidates[0];
 if(candidates.length!==1||!title||press(title)||navigates(title))return false;
 if(title.label&&title.label!==name)return false;
 const caption=title.role==='AXHeading'?firstName(tree,title):title;
 if(!caption||!staticText(caption)||caption.label!==name)return false;
 const b=frame(caption);
 return !!b&&b.y-area.y<=Math.min(area.h*0.15,b.h*2)&&exposed(tree,caption,b);
}
