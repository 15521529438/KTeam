import {createHash} from 'node:crypto';
import {sensitiveEntry} from '../src/service/spoken-entry.js';

type Node=Record<string,unknown>;
type Box={x:number;y:number;w:number;h:number};
type Result={status:'unique';token:string;key:string}|{status:'missing'|'ambiguous'|'unavailable'};
type Tree={nodes:readonly Node[];children:(parent:Node)=>Node[];window:Node};
type Match={tree:Tree;list:Node;row:Node;token:string};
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
const navigates=(n:Node)=>!!(n.url||n.href||n.link_url)||
 [n.title,n.label,n.value,n.description].some(s=>typeof s==='string'&&url.test(s.trim()));
const press=(n:Node)=>Array.isArray(n.actions)&&n.actions.includes('AXPress');
const staticText=(n:Node)=>n.role==='AXStaticText'&&visible(n)&&!press(n)&&!navigates(n)&&
 typeof n.label==='string'&&!!n.label.trim()&&n.label===n.value;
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
function exposed(tree:Tree,node:Node,box:Box){
 const parents=new Set<Node>();
 for(let current:Node|undefined=node;current;current=tree.nodes[current.parent_index as number]){
  const rect=frame(current);
  if(!visible(current)||!rect||!inside(rect,box))return false;
  parents.add(current);
  if(current===tree.window)break;
 }
 if(!parents.has(tree.window))return false;
 for(const n of tree.nodes){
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
    row.enabled!==true||!press(row)||navigates(row)||
    typeof row.label!=='string'||!(row.label===name||row.label.startsWith(name+' '))||
    [row.title,row.description,row.help,row.label].some(v=>typeof v==='string'&&sensitiveEntry(v)))return;
 const title=frame(label);
 if(!title||!inside(box,title)||!exposed(tree,row,box))return;
 const children=tree.children(row);
 let preview=false,context=false;
 for(const child of children){
  if(!visible(child))continue;
  const b=frame(child);
  if(!b||!inside(box,b))continue;
  if(child.role==='AXImage'&&b.x+b.w<=title.x&&b.y<title.y+title.h&&b.y+b.h>title.y)context=true;
  if(child===label||!staticText(child))continue;
  if(b.x>=title.x+title.w&&b.y<title.y+title.h&&b.y+b.h>title.y)context=true;
  if(b.y>=title.y+title.h-1&&Math.abs(b.x-title.x)<=title.h)preview=true;
 }
 const token=row.element_token;
 if(!preview||!context||typeof token!=='string'||!/^\S{1,256}:\d+$/u.test(token)||
    !token.endsWith(':'+row.element_index)||tree.nodes.some(n=>n!==row&&n.element_token===token))return;
 const snapshot=token.slice(0,token.lastIndexOf(':'));
 if(tree.children(list).some(n=>rows.has(String(n.role))&&n.element_token!=null&&
    n.element_token!==snapshot+':'+n.element_index))return;
 return token;
}

function find(nodes:readonly Node[],name:string):Match|'missing'|'ambiguous'|'unavailable'{
 if(!name||name.trim()!==name||name.length>128||/[\p{C}\p{Zl}\p{Zp}]/u.test(name)||url.test(name)||sensitiveEntry(name))return 'unavailable';
 const tree=index(nodes);
 if(!tree)return 'unavailable';
 const candidates=nodes.filter(n=>lists.has(String(n.role)));
 let hit:{row:Node;list:Node}|undefined;
 for(const list of candidates){
  for(const row of tree.children(list)){
   if(!rows.has(String(row.role)))continue;
   const first=firstName(tree,row);
   if(!first||first.label!==name&&first.value!==name)continue;
   // A namesake with missing credentials or a hidden row still rules out guessing.
   if(hit)return 'ambiguous';
   hit={list,row};
  }
 }
 if(!hit)return candidates.length?'missing':'unavailable';
 const token=rowToken(tree,hit.list,hit.row,name);
 return token?{tree,...hit,token}:'unavailable';
}

export function conversationTarget(nodes:readonly Node[],name:string):Result{
 const target=find(nodes,name);
 if(typeof target==='string')return {status:target};
 const {tree,list,row,token}=target;
 const site=(n:Node)=>[n.role,n.subrole,frame(n)];
 const items=tree.children(list);
 // Snapshot tokens rotate. Do not bind the receipt to timestamps, unread
 // counters, preview text, or the composite accessibility label.
 const key=createHash('sha256').update(JSON.stringify([site(tree.window),site(list),items.indexOf(row),
  items.map(n=>[site(n),firstName(tree,n)?.label])])).digest('hex');
 return {status:'unique',token,key};
}

export function conversationOpened(nodes:readonly Node[],name:string):boolean{
 const target=find(nodes,name);
 if(typeof target==='string')return false;
 const {tree,list,row}=target,sidebar=frame(list)!;
 if(tree.children(list).some(n=>n!==row&&rows.has(String(n.role))&&n.selected===true))return false;
 const titles:Node[]=[];
 for(const panel of nodes){
  if(!panelRoles.has(String(panel.role))||panel.parent_index!==list.parent_index||!visible(panel))continue;
  const area=frame(panel);
  if(!area||area.x<sidebar.x+sidebar.w-1||area.h<sidebar.h/2||area.w<sidebar.w/2)continue;
  // Require the first top-level title in the other pane. Quoted messages,
  // nested senders, menu text and the sidebar's selection alone do not count.
  const title=tree.children(panel).find(n=>n.role==='AXStaticText'||n.role==='AXHeading');
  if(!title)continue;
  const caption=title.role==='AXHeading'?firstName(tree,title):title;
  if(!caption||!staticText(caption))return false;
  const b=frame(caption);
  if(!b||b.y-area.y>Math.min(area.h*0.15,b.h*2))continue;
  if(!exposed(tree,caption,b))return false;
  titles.push(caption);
 }
 return titles.length===1&&titles[0]?.label===name;
}
