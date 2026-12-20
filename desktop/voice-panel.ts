import {dangerousVoiceControl,type VoiceControl} from '../src/protocol/voice-control.js';

type Node=Record<string,unknown>;
type Box={x:number;y:number;w:number;h:number};
type Panel={
 area:Box;
 links:Map<string,Box>;
 editors:Box[];
 launcher?:{id:number;name:string;box:Box};
 opened?:{id:number;header:Box;editor:Box};
};
const box=(node:Node)=>node.frame as Box;
const title=(node:Node)=>typeof node.label==='string'?node.label:'';
const visible=(node:Node)=>node.hidden!==true&&node.visible!==false&&node.enabled===true&&node.in_web_content===true;
const center=(a:Box)=>a.x+a.w/2;
const same=(a:Box,b:Box)=>a.x===b.x&&a.y===b.y&&a.w===b.w&&a.h===b.h;
const contains=(a:Box,b:Box)=>a.x<=b.x&&a.y<=b.y&&a.x+a.w>=b.x+b.w&&a.y+a.h>=b.y+b.h;

// Some web views name a floating button with just the tool name. Keep
// this evidence local. Neither a nearby link nor an unnamed button is
// actionable. Only an explicit, separately approved click is supported.
export function webPanel(nodes:Node[],controls:VoiceControl[],tokens:Map<number,string>):Panel|undefined{
 const pages=nodes.filter(n=>n.role==='AXWebArea');
 const page=pages[0];
 if(!page||pages.length!==1||!visible(page)||!Number.isSafeInteger(page.element_index))return;
 const area=box(page);
 const children=nodes.filter(n=>n.parent_index===page.element_index&&visible(n)&&contains(area,box(n)));
 const buttons=children.filter(n=>n.role==='AXButton');
 const links=new Map<string,Box>(),duplicates=new Set<string>();
 for(const n of children){
  if(n.role!=='AXLink'||!/^[A-Za-z]{3,24}$/u.test(title(n)))continue;
  if(links.has(title(n)))duplicates.add(title(n));
  else links.set(title(n),box(n));
 }
 for(const key of duplicates)links.delete(key);
 if(!links.size)return;
 const result:Panel={area,links,editors:children.filter(n=>n.role==='AXTextArea').map(box)};
 const idFor=(node:Node)=>controls.find(c=>c.role==='AXButton'&&c.label===title(node)&&
  tokens.has(c.id)&&tokens.get(c.id)===node.element_token)?.id;
 const collapse=nodes.filter(n=>n.role==='AXButton'&&title(n)==='收起');
 if(!collapse.length){
  const entries=buttons.filter(n=>{
   const r=box(n);
   return links.has(title(n))&&!dangerousVoiceControl.test(title(n))&&
    [n.title,n.description].every(t=>!t||t===title(n))&&
    r.w>=24&&r.w<=96&&r.h>=24&&r.h<=96&&Math.abs(r.w-r.h)<=4&&
    r.y>area.y+area.h/2&&area.x+area.w-r.x-r.w<=r.w;
  });
  const entry=entries[0];
  if(entry&&entries.length===1){
   const id=idFor(entry);
   if(id!==undefined)result.launcher={id,name:title(entry),box:box(entry)};
  }
  return result;
 }
 const back=collapse[0]!;
 if(collapse.length!==1||!buttons.includes(back))return;
 const id=idFor(back);
 if(id===undefined)return;
 const header=box(back);
 const neighbours=buttons.filter(n=>/^(新聊天|新对话|新建对话|新建聊天)$/u.test(title(n))&&
  Math.abs(box(n).y-header.y)<=2&&Math.abs(box(n).x+box(n).w-header.x)<=header.w);
 if(neighbours.length!==1)return;
 const editors=children.filter(n=>n.role==='AXTextArea'&&n.is_password!==true&&
  box(n).y>=header.y+header.h&&box(n).w>=3*header.w&&
  Math.abs(box(n).x+box(n).w-header.x-header.w)<=header.w);
 if(editors.length!==1)return;
 result.opened={id,header,editor:box(editors[0]!)};
 return result;
}

export function openedWebPanel(before:Panel|undefined,after:Panel|undefined,target:number){
 const old=before?.launcher,current=after?.opened;
 if(!old||!current||old.id!==target||!same(before.area,after.area))return;
 const link=before.links.get(old.name),updated=after.links.get(old.name);
 if(!link||!updated||!same(link,updated)||before.editors.some(r=>same(r,current.editor)))return;
 const {header,editor}=current;
 if(Math.abs(center(header)-center(old.box))>old.box.w||header.y>=old.box.y||
    editor.y+editor.h>=old.box.y||editor.x>=old.box.x)return;
 return current.id;
}
