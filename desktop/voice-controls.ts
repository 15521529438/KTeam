import {samePanelEntry,webPanel,openedWebPanel,changedSection,type PanelStage} from './voice-panel.js';
import {recordPassiveText,recordRemoteClock} from './voice-passive-text.js';
import {createHash} from 'node:crypto';
import {sensitiveEntry} from '../src/service/spoken-entry.js';
import {clickLabel,entryLabel,focusLabel,dangerousVoiceControl as danger,type ControlPlan,type VoiceControl} from '../src/protocol/voice-control.js';

export type VoiceAction=Exclude<ControlPlan,{action:'answer'}>;
export type VoiceSurface={
 identity:string;revision:string;axRevision:string;image:string;controls:VoiceControl[];
 fields:{id:number;role:string;label:string;digest:string;blank:boolean;anchor?:string;checked?:boolean;scroll?:{area:string;position:number}}[];
};
type Rect={x:number;y:number;width:number;height:number};
type Data=Record<string,unknown>;
const hash=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
export const voiceWindowIdentity=(app:string,title:string)=>hash(JSON.stringify([app,title]));
const record=(value:unknown):value is Data=>!!value&&typeof value==='object'&&!Array.isArray(value);
const fail=():never=>{throw Error('assist_control_blocked');};
const safeNavigation=/^(?:[上下前后]一?(?:页|張|张|个|条|步|项)|(?:展开|收起|显示|隐藏)(?:详情|明细|更多|详细信息)?|放大|缩小|返回|前进|后退|刷新视图|(?:show|hide)(?: more| details)?|(?:next|previous)(?: page| item)?|back|forward|expand|collapse|zoom in|zoom out)$/iu;
function allowedRole(role:string):VoiceControl['actions'][number]|undefined{
 if(['AXButton','AXRadioButton','AXCheckBox','AXDisclosureTriangle','AXTab'].includes(role))return 'click';
 if(['AXTextField','AXTextArea','AXSearchField'].includes(role))return 'setText';
 if(role==='AXScrollArea')return 'scroll';
}
function inside(frame:unknown,b:Rect){
 if(!record(frame))return false;
 const {x,y,w,h}=frame;
 return typeof x==='number'&&typeof y==='number'&&typeof w==='number'&&typeof h==='number'&&w>=4&&h>=4&&
  x>=b.x-1&&y>=b.y-1&&x+w<=b.x+b.width+1&&y+h<=b.y+b.height+1;
}
function normal(value:unknown){
 return typeof value==='string'?value.normalize('NFKC').replace(/[\p{C}]/gu,'').replace(/\s+/gu,' ').trim():'';
}

type Box={x:number;y:number;w:number;h:number};
// Keep geometry off the serializable surface. Static text is used only for
// exact local matches; the index retains no text, tokens or node references.
type Choice={key:string;index:number;rows:(Box&{selected:boolean})[]};
type State={key:string;kind:'selected'|'expanded';value:boolean;choice?:Choice};
type FocusSite={role:string;frame:Box;key:string;entryCandidate:boolean;pressable:boolean};
type Guides={
 front:boolean;editor?:{id:number;source:'focus'|'bottom'};
 panel?:ReturnType<typeof webPanel>;states:Map<number,State>;inputs:Map<number,FocusSite>;nativeEntries:Set<number>;
 actions:Map<number,Box>;groups:Map<string,Box|null>;anchors:Map<string,Box|null>;send?:Box|null;
};
// Web toggle buttons expose their pressed state in AXValue. Their row
// selection may stay false across both states. Bind that representation
// across reads so a change of state channel cannot count as a click.
function webToggle(node:Data){
 return node.in_web_content===true&&node.role==='AXCheckBox'&&node.subrole==='AXToggleButton';
}
function selected(node:Data){
 const raw=node.value;
 const checked=raw===true||raw===1||raw==='1'||raw==='true'?true:
  raw===false||raw===0||raw==='0'||raw==='false'?false:undefined;
 if(node.selected==null||webToggle(node)&&node.selected===false)return checked;
 // A checkbox must expose its checked value. A selected row alone need
 // not mean the check mark is set. Reject conflicting channels on both.
 if(node.role==='AXCheckBox'&&checked===undefined)return;
 if(typeof node.selected!=='boolean'||raw!=null&&raw!==''&&checked!==node.selected)return;
 return node.selected;
}

// Keep only a digest of the complete sibling set, ancestry and horizontal
// sites. Eligibility requires an independently actionable item for every
// member, including siblings omitted by the visible-control projection.
function recordChoices(tree:Data[],guide:Guides,tokens:Map<number,string>,bounds:Rect){
 const groups=new Map<number,Data[]>(),parents=new Map<unknown,Data|null>();
 for(const node of tree){
  const index=node.element_index;
  parents.set(index,parents.has(index)?null:node);
  if((node.role!=='AXRadioButton'&&node.role!=='AXTab')||typeof node.parent_index!=='number')continue;
  const siblings=groups.get(node.parent_index)??[];
  siblings.push(node);
  groups.set(node.parent_index,siblings);
 }
 const ids=new Map<string,number>();
 for(const [id,token] of tokens)ids.set(token,ids.has(token)?0:id);
 group:for(const [parent,siblings] of groups){
  if(siblings.length<2||siblings.length>tokens.size)continue;
  const path:unknown[]=[],seen=new Set<unknown>();
  let cursor:unknown=parent;
  while(cursor!=null){
   const node=parents.get(cursor);
   if(!node||typeof cursor!=='number'||seen.has(cursor)||node.hidden===true||node.visible===false)continue group;
   seen.add(cursor);
   // Accessibility adapters can flatten decorative containers at any
   // time. Bind the complete chain of parent edges, not its displayed depth.
   path.push([node.role,node.subrole,node.identifier,node.title,node.label,node.url,node.frame]);
   cursor=node.parent_index;
  }
  const rows:Choice['rows']=[],identities:unknown[]=[],states:State[]=[];
  let right=-Infinity,source:string|undefined;
  for(const node of siblings){
   const token=node.element_token,id=typeof token==='string'?ids.get(token):undefined;
   const state=id?guide.states.get(id):undefined;
   if(!id||!state||!guide.actions.has(id)||typeof token!=='string'||!Number.isSafeInteger(node.element_index)||
      parents.get(node.element_index)!==node||node.role!==siblings[0]!.role||node.depth!==siblings[0]!.depth)continue group;
   const snapshot=token.slice(0,-(':'+node.element_index).length);
   if(!snapshot||source&&source!==snapshot)continue group;
   source=snapshot;
   const {x,y,w,h}=node.frame as Box;
   if(x<right)continue group;
   right=x+w;
   identities.push([node.role,node.subrole,node.identifier,node.title,node.label,node.description,
    node.help,node.actions,node.in_web_content,node.url,typeof node.value,typeof node.selected]);
   rows.push({x,y,w,h,selected:state.value});
   states.push(state);
  }
  if(rows.filter(row=>row.selected).length!==1)continue;
  const key=hash(JSON.stringify([bounds,path,identities]));
  states.forEach((state,index)=>{state.choice={key,index,rows};});
 }
}

// A selected tab can grow into its own top padding. Accept only a reciprocal
// exchange of selection and geometry with the previous item on the same row.
function exchangedChoice(start:Choice|undefined,end:Choice|undefined){
 if(!start||!end||start.key!==end.key||start.index!==end.index)return false;
 const target=start.index,prior=start.rows.findIndex(row=>row.selected);
 const a=start.rows[target]!,b=end.rows[target]!,c=start.rows[prior]!,d=end.rows[prior]!;
 if(prior===target||!b.selected||d.selected)return false;
 // Native layouts can snap fractional points to display pixels. Only
 // allow that rounding when the complete, uniquely selected group agrees.
 const drift=b.x-a.x;
 const sameRow=Math.abs(drift)<1&&start.rows.every((r,i)=>{
  const next=end.rows[i]!;
  return r.w===next.w&&next.x-r.x===drift;
 });
 if(!sameRow)return false;
 if(start.rows.every((r,i)=>r.h===end.rows[i]!.h&&r.y===end.rows[i]!.y))return true;
 const dh=b.h-a.h,dy=b.y-a.y;
 const limit=Math.min(a.h,b.h,c.h,d.h)/4;
 if(dh*dy>=0||dh!==c.h-d.h||dy!==c.y-d.y||Math.max(Math.abs(dh),Math.abs(dy))>limit||
    Math.abs(dh+dy)>Math.abs(dh)/4||Math.abs(a.y+a.h-c.y-c.h)>limit||Math.abs(b.y+b.h-d.y-d.h)>limit)return false;
 return start.rows.every((row,i)=>i===target||i===prior||
  row.selected===end.rows[i]!.selected&&row.y===end.rows[i]!.y&&row.h===end.rows[i]!.h);
}
// A live number can appear both in a link's accessible name and in a
// read-only caption. Only those two fields may vary, outside the target.
// These records contain no label, URL, image or driver token.
type Counter={signature:string;text:string;width:number;link:Box};
const counters=new WeakMap<VoiceSurface,Counter[]>();
export function remoteCounterChanged(before:VoiceSurface,id:number,after:VoiceSurface){
 const box=localGuideTarget(after,{id});
 if(!box||before.identity!==after.identity||before.image===after.image)return false;
 const previous=counters.get(before);
 return !!previous&&!!counters.get(after)?.some(b=>previous.some(a=>a.signature===b.signature&&
  a.text!==b.text&&Math.abs(a.width-b.width)<=4&&
  (a.link.x+a.link.w<=box.x||a.link.y+a.link.h<=box.y||
   a.link.x>=box.x+box.w||a.link.y>=box.y+box.h)));
}

const guides=new WeakMap<VoiceSurface,Guides>();
export function localGuideTarget(surface:VoiceSurface,target:{id:number}|{phrase:string}|{send:true}){
 const index=guides.get(surface);
 if(!index)return;
 if('id' in target)return index.actions.get(target.id);
 if('send' in target)return index.send;
 return index.anchors.get(hash(normal(target.phrase)));
}

export function guidanceBox(box:Box,b:Rect,tip?:Box){
 const {x,y,w,h}=box;
 if(![x,y,w,h,b.x,b.y,b.width,b.height].every(Number.isFinite)||b.width<=0||b.height<=0||w<4||h<4||
    x<b.x||y<b.y||x+w>b.x+b.width||y+h>b.y+b.height||
    tip&&x+w>tip.x&&y+h>tip.y&&x<tip.x+tip.w&&y<tip.y+tip.h)return;
 const left=(x-b.x)/b.width,top=(y-b.y)/b.height;
 return {x:left,y:top,w:Math.min(1-left,w/b.width),h:Math.min(1-top,h/b.height)};
}
function anchor(index:Guides,label:string,box:Box){
 if(!label||label.length>128||danger.test(label))return;
 const key=hash(label);
 index.anchors.set(key,index.anchors.has(key)?null:box);
}

// A native scroll view may be observation-only. Its scrollbar page segments
// carry fresh driver tokens, even when the scroll view itself has none.
// Only a unique vertical track contained in this view may receive a wheel.
function wheelTarget(area:Data,nodes:Data[]){
 const box=area.frame as Box;
 const right=box.x+box.w;
 const within=nodes.filter(n=>{
  const r=n.frame as Box;
  return r.w<=32&&r.x>=box.x&&r.x+r.w<=right+1&&right-r.x-r.w<=12&&
   r.y>=box.y-1&&r.y+r.h<=box.y+box.h+1&&n.hidden!==true&&n.visible!==false&&n.enabled!==false;
 });
 const areaKey=hash(JSON.stringify([box.x,box.y,box.w,box.h]));
 const bars=within.filter(n=>n.role==='AXScrollBar'&&n.value!=null&&n.value!==''&&Number.isFinite(Number(n.value)));
 if(bars.length===1&&typeof area.element_token==='string'&&area.enabled===true){
  return {token:area.element_token,scroll:{area:areaKey,position:Number(bars[0]!.value)}};
 }
 const page=within.filter(n=>n.role==='AXButton'&&(n.subrole==='AXIncrementPage'||n.subrole==='AXDecrementPage')&&
  typeof n.element_token==='string'&&Array.isArray(n.actions)&&n.actions.includes('AXPress'));
 const up=page.filter(n=>n.subrole==='AXDecrementPage'),down=page.filter(n=>n.subrole==='AXIncrementPage');
 if(up.length>1||down.length>1||!page.length)return;
 const top=up[0]?.frame as Box|undefined,bottom=down[0]?.frame as Box|undefined;
 if(top&&bottom&&(top.x!==bottom.x||top.y+top.h>=bottom.y))return;
 const anchor=top&&(!bottom||top.h>bottom.h)?up[0]!:down[0]!;
 const position=top?top.y+top.h-box.y:0;
 return {token:anchor.element_token as string,scroll:{area:areaKey,position}};
}

// Driver tokens are single-snapshot capabilities. Only the opaque indices and
// visible descriptions go to the planner. Field contents stay in the image.
export function voiceSurface(app:string,title:string,bounds:Rect&{frontTitle?:string},elements:unknown[],png:Buffer,observations:unknown[]=[]){
 const controls:VoiceControl[]=[],fields:VoiceSurface['fields']=[],tokens=new Map<number,string>();
 const guide:Guides={front:bounds.frontTitle===title,states:new Map(),inputs:new Map(),nativeEntries:new Set(),actions:new Map(),anchors:new Map(),groups:new Map()};
 const stable:unknown[]=[];
 const links=new Map<number,{row:number;node:Data}>();
 const variants:{parent:number;child:number;name:string;link:Box;width:number}[]=[];
 const targets=new Map<string,number>();
 const nodes:Data[]=[],tree:Data[]=[];
 // readAssistTree validated the leading tooltip and checked all of its text.
 // Shift only the indexes used for comparison. Driver tokens stay untouched.
 const first=elements[0];
 const tip=record(first)&&first.role==='AXHelpTag'?first.frame as Box:undefined;
 const caption=elements[1];
 const offset=tip?(record(caption)&&caption.role==='AXStaticText'&&caption.parent_index===0?2:1):0;
 const index=(v:unknown)=>offset&&typeof v==='number'?v-offset:v;
 for(const item of elements.slice(offset)){
  if(!record(item))continue;
  if(item.role==='AXMenuBar')break;
  tree.push(item);
  if(inside(item.frame,bounds))nodes.push(item);
 }
 const staticText=(node:Data)=>{
  if(node.role!=='AXStaticText'||node.hidden===true||node.visible===false||node.is_password===true)return;
  const box=guidanceBox(node.frame as Box,bounds,tip);
  if(box)anchor(guide,normal(node.value)||normal(node.title)||normal(node.label),box);
 };
 const panelGroups:Data[]=[];
 for(const item of observations)if(record(item)&&inside(item.frame,bounds)){
  staticText(item);
  if(item.role!=='AXGroup'||item.hidden===true||item.visible===false)continue;
  const name=normal(item.title)||normal(item.label);
  if(!name||name.length>160)continue;
  const box=guidanceBox(item.frame as Box,bounds,tip);
  if(box)panelGroups.push(item);
  const key=hash(name);
  stable.push([item.role,key,box,item.identifier,item.expanded]);
  guide.groups.set(key,guide.groups.has(key)?null:box??null);
 }
 const regions=observations.filter((o):o is Data=>record(o)&&o.role==='AXScrollArea'&&inside(o.frame,bounds));
 const parents=new Map<unknown,Data>();
 const seen=new Set<string>(),duplicates=new Set<string>();
 for(const node of nodes){
  if(typeof node.element_index==='number')parents.set(node.element_index,node);
  const token=node.element_token;
  if(typeof token!=='string')continue;
  if(seen.has(token))duplicates.add(token);
  seen.add(token);
 }
 const candidates:{node:Data;role:string;subrole:unknown;label:string;value:string;token:string;
  action:VoiceControl['actions'][number];wheel:ReturnType<typeof wheelTarget>}[]=[];
 let visibleInputs=0,remainingInputs=0;
 for(const node of [...nodes,...regions]){
  const {role,subrole}=node;
  if(typeof role!=='string')continue;
  const label=normal(node.title)||normal(node.label)||normal(node.placeholder)||normal(node.description);
  const value=String(node.value??'');
  const frame=node.frame as Data;
  const row=stable.length;
  stable.push({index:index(node.element_index),parent:index(node.parent_index),role,subrole,
   x:frame.x,y:frame.y,w:frame.w,h:frame.h,label,value,enabled:node.enabled,selected:node.selected,
   expanded:node.expanded,actions:node.actions,hidden:node.hidden,visible:node.visible,help:node.help,identifier:node.identifier,
   password:node.is_password,web:node.in_web_content,
   title:node.title,rawLabel:node.label,description:node.description,valueDescription:node.value_description,
   url:node.url,href:node.href,placeholder:node.placeholder,depth:node.depth});
  if(role==='AXLink'&&typeof node.element_index==='number')links.set(node.element_index,{row,node});
  if(role==='AXStaticText'&&typeof node.parent_index==='number'&&variants.length<6&&
     label.length<=48&&/[0-9]/u.test(label)&&!/[/:@]/u.test(label)&&
     node.label===label&&value===label&&Array.isArray(node.actions)&&
     node.actions.every(a=>a==='AXShowMenu'||a==='AXScrollToVisible')){
   const parent=links.get(node.parent_index),name=parent?.node.label;
   if(parent&&typeof name==='string'&&name.includes(label)&&!name.includes('://')){
    const outer=parent.node.frame as Box,child=node.frame as Box;
    if(child.x>=outer.x&&child.y>=outer.y&&child.x+child.w<=outer.x+outer.w&&child.y+child.h<=outer.y+outer.h){
     const link={x:(outer.x-bounds.x-32)/bounds.width,y:(outer.y-bounds.y-32)/bounds.height,
      w:(outer.w+64)/bounds.width,h:(outer.h+64)/bounds.height};
     variants.push({parent:parent.row,child:row,name:label,link,width:child.w});
    }
   }
  }
  if(role==='AXStaticText')staticText(node);
  if(role==='AXButton'&&/^(?:发送|send)$/iu.test(normal(node.title)||normal(node.label)||normal(node.description))&&
     node.enabled===true&&node.hidden!==true&&node.visible!==false&&node.is_password!==true&&
     Array.isArray(node.actions)&&node.actions.includes('AXPress')&&
     !/(?:Close|Zoom|Minimize|FullScreen|Secure|Toolbar|Window|Menu)/i.test(String(subrole))&&
     !danger.test([node.title,node.label,node.description,node.help].map(normal).join(' ').replace(/发送|\bsend\b/giu,''))){
   const box=guidanceBox(node.frame as Box,bounds,tip);
   if(box)guide.send=guide.send===undefined?box:null;
  }
  const action=allowedRole(role);
  if(action==='setText'&&node.enabled!==false&&node.hidden!==true&&node.visible!==false)visibleInputs++;
  const wheel=action==='scroll'?wheelTarget(node,nodes):undefined;
  const token=wheel?.token??node.element_token;
  // Some editable native documents have no AXEnabled attribute. Offer
  // them only in a front-bound window and only for native-verified entry.
  const nativeEditor=action==='setText'&&bounds.frontTitle===title&&node.enabled===undefined;
  if(!action||(action==='scroll'?(!wheel||node.enabled===false):!nativeEditor&&node.enabled!==true)||node.hidden===true||node.visible===false||node.is_password===true||
     typeof token!=='string'||!token||label.length>160||
     (action==='click'&&(!label||!Array.isArray(node.actions)||!node.actions.includes('AXPress')))||
     /(?:Close|Zoom|Minimize|FullScreen|Secure|Toolbar|Window|Menu)/i.test(String(subrole))||
     danger.test([label,node.title,node.description,node.placeholder,node.help].map(normal).join(' ')))continue;
  if(action==='setText')remainingInputs++;
  candidates.push({node,role,subrole,label,value,action,wheel,token});
 }
 // Preserve reading order, reserving room for editors near the end of
 // a long window. A partial set of fields cannot establish uniqueness.
 const completeInputs=visibleInputs===remainingInputs&&remainingInputs<=100&&
  !observations.some(n=>record(n)&&typeof n.role==='string'&&allowedRole(n.role)==='setText'&&inside(n.frame,bounds));
 for(const {node,role,subrole,label,value,action,wheel,token} of candidates){
  if(action==='setText')remainingInputs--;
  const include=controls.length<100&&(action==='setText'||controls.length+remainingInputs<100);
  // Keep checking uniqueness after the planner's 100-control limit.
  let duplicate=false;
  if(action==='click'||action==='setText'&&label){
   const key=action+':'+label.toLowerCase().replace(/\s+/gu,'');
   const prior=targets.get(key);
   if(prior!==undefined){
    guide.actions.delete(prior);
    tokens.delete(prior);
    duplicate=true;
   }else if(include)targets.set(key,controls.length+1);
  }
  if(!include)continue;
  const id=controls.length+1;
  if(action==='setText'&&node.enabled!==true)guide.nativeEntries.add(id);
  const checked=role==='AXCheckBox'||role==='AXRadioButton'?selected(node):undefined;
  const blank=node.value===''&&role!=='AXTextArea';
  const display=action==='setText'?(blank?'空白':'需确认填写'):checked===undefined?undefined:checked?'已选中':'未选中';
  const controlRole=action==='setText'&&subrole==='AXSearchField'?'AXSearchField':role;
  controls.push({id,role:controlRole,label:label||(action==='scroll'?'滚动区':'文本框'),actions:[action],...(display?{value:display}:{})});
  // Keep the full inventory so an overlay never looks like a successful
  // navigation. Withhold the token if the target might be obscured.
  const box=node.frame as Box;
  if(!duplicate&&
     (!tip||box.x+box.w<=tip.x||box.y+box.h<=tip.y||box.x>=tip.x+tip.w||box.y>=tip.y+tip.h))
   tokens.set(id,token);
  const location=tokens.has(id)&&guidanceBox(box,bounds,tip);
  if(location){
   guide.actions.set(id,location);
   // Only pressable fields are focus targets. Editing requires a
   // separate writable-value check, independent of the press action.
   if(completeInputs&&action==='setText'&&
      node.editable!==false&&node.read_only!==true&&node.focusable!==false&&
      !duplicates.has(token)&&
      Number.isSafeInteger(node.element_index)&&token.endsWith(':'+node.element_index)){
    const {x,y,w,h}=box;
    const key=hash(JSON.stringify([role,subrole,node.identifier,index(node.parent_index),x,y,w,h,label,value,
     node.help,node.description,node.title,node.placeholder,node.actions,node.in_web_content,node.value_description]));
    // A web editor can expose its empty paragraph as a single newline.
    // Only the native reader may verify that structure before dispatch.
    const paragraph=guide.front&&role==='AXTextArea'&&node.in_web_content===true&&node.value==='\n';
    const entryCandidate=(node.value==null||node.value===''||paragraph)&&
     (node.value_description==null||node.value_description==='')&&
     !/(?:secure|password|passcode|secret|token|credential|otp)/iu.test(normal(node.identifier))&&
     ![node.identifier,node.title,node.label,node.placeholder,node.description,node.help].map(normal)
      .some(text=>sensitiveEntry(text)||sensitiveEntry(text.replace(/([a-z])([A-Z])/gu,'$1 $2').replace(/[_-]/gu,' ')));
    const pressable=node.enabled===true&&Array.isArray(node.actions)&&node.actions.includes('AXPress');
    guide.inputs.set(id,{role,frame:{x,y,w,h},key,entryCandidate,pressable});
   }
   if(action==='click')anchor(guide,label,location);
   if(role==='AXButton'||role==='AXRadioButton'||role==='AXCheckBox'||role==='AXTab'||role==='AXDisclosureTriangle'){
    const kind=role==='AXDisclosureTriangle'||role==='AXButton'&&node.expanded!=null?'expanded':'selected';
    const state=role==='AXTab'?selected(node):role==='AXButton'||role==='AXDisclosureTriangle'?node[kind]:checked;
    if(typeof state==='boolean'&&(node.element_index==null||
       !duplicates.has(token)&&Number.isSafeInteger(node.element_index)&&token.endsWith(':'+node.element_index))){
     const parent=typeof node.parent_index==='number'?parents.get(node.parent_index):undefined;
     const key=hash(JSON.stringify([role,subrole,node.identifier,node.description,label,box.x,box.y,box.w,box.h,
      webToggle(node)?node.selected:role==='AXCheckBox'&&node.selected!=null,
      node.in_web_content,index(node.parent_index),parent?.role,parent?.identifier,parent?.title,parent?.label,parent?.url]));
     guide.states.set(id,{key,kind,value:state});
    }
   }
  }
  const anchorKey=action==='setText'?hash(JSON.stringify([role,subrole,node.identifier,box.x,box.y])):undefined;
  fields.push({id,role:controlRole,label,digest:hash(value),blank,checked,scroll:wheel?.scroll,anchor:anchorKey});
 }
 // Duplicates found past the inventory limit also invalidate the receipt.
 for(const field of fields)if(field.anchor&&!tokens.has(field.id))delete field.anchor;
 for(const [id,site] of guide.inputs){
  if(site.pressable&&tokens.has(id))controls[id-1]!.actions.push('focus');
 }
 if(controls.length<100){
  if(controls.some(c=>c.role==='AXRadioButton'||c.role==='AXTab'))recordChoices(tree,guide,tokens,bounds);
  guide.panel=webPanel(nodes,controls,tokens,panelGroups);
  const launcher=guide.panel?.launcher;
  if(launcher&&guide.actions.has(launcher.id)&&!safeNavigation.test(launcher.name)){
   controls[launcher.id-1]!.panelLauncher=true;
  }
 }
 const identity=voiceWindowIdentity(app,title);
 const image=hash(png);
 const axRevision=hash(JSON.stringify([identity,stable,controls,fields]));
 const revision=hash(JSON.stringify([axRevision,image]));
 const surface={identity,image,axRevision,revision,controls,fields};
 if(variants.length){
  const rows=stable.map(row=>hash(JSON.stringify(row)));
  counters.set(surface,variants.map(({parent,child,name,link,width})=>{
   const masked=rows.slice();
   const parts=name.split(/[0-9]+/u);
   for(const i of [parent,child]){
    const entry={...stable[i] as Data};
    // Width can follow the number. Keep absolute position, URL, actions,
    // identifiers, selection, all other nodes and all other text exact.
    if(i===child)entry.w=null;
    for(const k of i===parent?['label','title','rawLabel','description']:['label','value','rawLabel']){
     const v=entry[k];
     if(typeof v==='string'&&v.includes(name))entry[k]=[v.split(name),parts];
    }
    masked[i]=hash(JSON.stringify(entry));
   }
   const signature=hash(JSON.stringify([identity,parent,child,masked,controls,fields]));
   return {signature,text:hash(name),width,link};
  }));
 }
 if(png.length&&controls.some(c=>c.role==='AXButton'&&navigationInverse(c.label))){
  recordPassiveText(surface,bounds,elements,observations);
 }
 const launcher=controls.find(c=>c.panelLauncher);
 const target=launcher&&guide.actions.get(launcher.id);
 if(png.length&&target)recordRemoteClock(surface,bounds,target,elements,observations);
 guides.set(surface,guide);
 return {surface,tokens};
}
function find(surface:VoiceSurface,plan:VoiceAction,direct=false){
 const field=surface.fields.find(f=>f.id===plan.id)??fail();
 const control=surface.controls.find(c=>c.id===plan.id)??fail();
 const selected=direct&&plan.action==='setText'&&guides.get(surface)?.editor?.id===plan.id;
 if(!control.actions.includes(plan.action)||!selected&&surface.fields.filter(f=>f.role===field.role&&f.label===field.label).length!==1)fail();
 return {field,control};
}
export function describeAction(surface:VoiceSurface,plan:VoiceAction,direct=false){
 const {field,control}=find(surface,plan,direct);
 const label='「'+control.label+'」';
 if(plan.action==='focus'){
  if(!focusSite(surface,plan))return fail();
  return {label:focusLabel(control.label),confirm:false};
 }
 if(plan.action==='scroll')return {label:'向'+(plan.direction==='down'?'下':'上')+'滚动'+label,confirm:false};
 if(plan.action==='setText'){
  if(!direct&&guides.get(surface)?.nativeEntries.has(plan.id))return fail();
  if(!plan.text.trim()||/[\p{C}]/u.test(plan.text)||field.digest===hash(plan.text))return fail();
  return {label:entryLabel(control.label,plan.text),confirm:true};
 }
 const toggle=['AXDisclosureTriangle','AXTab'].includes(control.role);
 return {label:clickLabel(control.label),confirm:!toggle&&(control.role!=='AXButton'||!safeNavigation.test(control.label))};
}
function fieldSite(surface:VoiceSurface,id:number,direct=false){
 const field=surface.fields.find(f=>f.id===id);
 const selected=direct&&guides.get(surface)?.editor?.id===id;
 if(!field?.anchor||surface.fields.filter(f=>f.anchor===field.anchor||!selected&&f.role===field.role&&f.label===field.label).length!==1)return;
 return guides.get(surface)?.inputs.get(id);
}
export function focusSite(surface:VoiceSurface,plan:VoiceAction){
 if(plan.action!=='focus'||!surface.controls.some(c=>c.id===plan.id&&c.actions.includes('focus')))return;
 return fieldSite(surface,plan.id);
}
// Bind the user's spatial phrase or the native caret to one editor. The
// binding lives on this host snapshot only. Do not rank by emptiness.
function chooseEditor(surface:VoiceSurface,source:'focus'|'bottom',matches:(site:FocusSite,id:number,guide:Guides)=>boolean){
 const guide=guides.get(surface);
 if(!guide?.front||!guide.inputs.size)return;
 const fields=surface.controls.filter(c=>c.actions.includes('setText'));
 if(fields.length!==guide.inputs.size)return;
 const candidates=[...guide.inputs].filter(([id,site])=>matches(site,id,guide));
 if(candidates.length!==1)return;
 const [id,site]=candidates[0]!;
 const control=fields.find(c=>c.id===id);
 if(!control||control.role==='AXSearchField'||/搜\s*索|查\s*找|\b(?:search|find)\b/iu.test(control.label.normalize('NFKC'))||
    !site.entryCandidate||guide.editor&&(guide.editor.id!==id||guide.editor.source!==source))return;
 const {x,y,w,h}=site.frame;
 for(const [otherId,{frame:b}] of guide.inputs){
  if(otherId!==id&&x<b.x+b.w&&y<b.y+b.h&&x+w>b.x&&y+h>b.y)return;
 }
 guide.editor={id,source};
 return id;
}
export function bottomEditor(surface:VoiceSurface){
 return chooseEditor(surface,'bottom',({frame},id,guide)=>{
  const box=guide.actions.get(id);
  return !!box&&box.y>=0.5&&[...guide.inputs].every(([otherId,{frame:b}])=>otherId===id||b.y+b.h<=frame.y);
 });
}
export function bindFocusedEditor(surface:VoiceSurface,proof:unknown){
 if(!record(proof))return;
 return chooseEditor(surface,'focus',({role,frame:{x,y,w,h}})=>
  role===proof.role&&x===proof.x&&y===proof.y&&w===proof.w&&h===proof.h);
}
export function needsEditorFocus(surface:VoiceSurface){
 return guides.get(surface)?.editor?.source==='focus';
}
export function sameDirectEntry(before:VoiceSurface,plan:VoiceAction,current:VoiceSurface){
 const site=directEntrySite(before,plan),a=guides.get(before),b=guides.get(current);
 if(!site||!a||!b||before.identity!==current.identity||before.axRevision!==current.axRevision||
    a.front!==b.front||a.inputs.size!==b.inputs.size)return false;
 for(const [id,field] of a.inputs)if(b.inputs.get(id)?.key!==field.key)return false;
 if(a.editor){
  const id=a.editor.source==='bottom'?bottomEditor(current):bindFocusedEditor(current,{role:site.role,...site.frame});
  if(id!==plan.id)return false;
 }
 return directEntrySite(current,plan)?.key===site.key;
}
// The complete editor inventory, token uniqueness, visibility and
// sensitivity checks that gate focus also gate direct entry. The native
// reader must still prove that this exact editor is empty before dispatch.
export function directEntrySite(surface:VoiceSurface,plan:VoiceAction){
 if(plan.action!=='setText')return;
 const guide=guides.get(surface);
 if(!guide||guide.editor&&guide.editor.id!==plan.id)return;
 const site=fieldSite(surface,plan.id,true);
 if(!site?.entryCandidate||!canVerifyEntry(surface,plan,true))return;
 // The native reader resolves the centre of this rectangle. A different
 // editor under that point could otherwise satisfy the empty-value check.
 const {x,y,w,h}=site.frame;
 for(const field of surface.fields){
  if(field.id===plan.id||!field.anchor)continue;
  const other=guide.inputs.get(field.id)?.frame;
  if(!other||x+w/2>=other.x&&x+w/2<=other.x+other.w&&y+h/2>=other.y&&y+h/2<=other.y+other.h)return;
 }
 return site;
}
// A caret can blink without changing the tree, and a repaint cannot
// establish focus. The caller must also obtain the foreground AX proof.
export function sameFocusSite(before:VoiceSurface,plan:VoiceAction,after:VoiceSurface){
 const site=focusSite(before,plan);
 return !!site&&before.identity===after.identity&&site.key===focusSite(after,plan)?.key;
}
export function actionStep(surface:VoiceSurface,tokens:Map<number,string>,plan:VoiceAction,direct=false){
 if(direct&&!directEntrySite(surface,plan))return fail();
 describeAction(surface,plan,direct);
 const element_token=tokens.get(plan.id)??fail();
 if(plan.action==='setText')return {tool:'set_value',args:{element_token,value:plan.text}};
 if(plan.action==='scroll')return {tool:'scroll',args:{element_token,direction:plan.direction,amount:4,delivery_mode:'background'}};
 return {tool:'click',args:{element_token,delivery_mode:'background'}};
}
export function verifyAction(before:VoiceSurface,plan:VoiceAction,after:VoiceSurface){
 if(plan.action==='focus')return false;
 if(before.identity!==after.identity||before.revision===after.revision)return false;
 const {field,control}=find(before,plan);
 const matches=after.fields.filter(f=>f.role===field.role&&f.label===field.label);
 if(plan.action==='setText')return !!field.anchor&&matches.length===1&&matches[0]?.anchor===field.anchor&&matches[0].digest===hash(plan.text);
 if(plan.action==='click'){
  if(control.panelLauncher)return webPanelTarget(before,plan)&&verifyLocalChange(before,plan,after);
  if(field.role==='AXRadioButton'||field.role==='AXCheckBox'||guides.get(before)?.states.has(plan.id)||
     guides.get(before)?.panel?.sections.has(plan.id))return verifyLocalChange(before,plan,after);
  if(field.role==='AXButton'&&verifyLocalChange(before,plan,after))return true;
 }
 if(before.image===after.image)return false;
 // Only a target-specific state change or navigation through a different
 // set of controls is observable. Animations alone prove nothing.
 if(plan.action==='scroll'){
  const start=field.scroll,end=matches.length===1?matches[0]?.scroll:undefined;
  if(!start||!end||start.area!==end.area)return false;
  return plan.direction==='down'?end.position>start.position:end.position<start.position;
 }
 if(field.role!=='AXButton')return false;
 if(matches.length>1||!safeNavigation.test(field.label))return false;
 // A disappearing control, reordering and an unrelated repaint do not
 // prove navigation. Require a newly actionable destination as well.
 const site=localGuideTarget(before,plan);
 return !!site&&after.controls.some(c=>{
  if(c.role!==field.role||!c.actions.includes('click')||before.controls.some(b=>b.role===c.role&&b.label===c.label))return false;
  const destination=localGuideTarget(after,c);
  return !!destination&&(matches.length===1||site.x===destination.x&&site.y===destination.y);
 });
}

// These predicates require a positive OS state change, not just a redraw or
// the disappearance of a button. They cannot authorize a following step.
const reversedButton=/^(收起|展开|显示|隐藏)(.+)$/u;
export function canVerifyLocally(before:VoiceSurface,plan:VoiceAction){
 if(plan.action!=='click')return false;
 const {field}=find(before,plan);
 const state=guides.get(before)?.states.get(plan.id);
 return (field.role==='AXRadioButton'&&field.checked===false&&!!state)||
  (field.role==='AXCheckBox'&&field.checked!==undefined&&!!state)||
  field.role==='AXButton'&&(reversedButton.test(field.label)||webPanelTarget(before,plan)||!!state||
   !!guides.get(before)?.panel?.sections.has(plan.id));
}

// This only classifies a disclosure for observation before its first prompt.
// Neither a verb in a label nor a generic clickable role establishes one.
export function disclosureControl(surface:VoiceSurface,action:VoiceAction){
 if(action.action!=='click')return false;
 const guide=guides.get(surface);
 return !!guide&&surface.controls.some(c=>c.id===action.id&&c.role==='AXButton')&&
  (guide.states.get(action.id)?.kind==='expanded'||!!guide.panel?.sections.has(action.id));
}

export function samePanelLauncher(before:VoiceSurface,plan:VoiceAction,after:VoiceSurface){
 return plan.action==='click'&&before.identity===after.identity&&webPanelTarget(before,plan)&&webPanelTarget(after,plan)&&
  samePanelEntry(guides.get(before)?.panel,guides.get(after)?.panel,plan.id);
}

export function webPanelTarget(before:VoiceSurface,plan:VoiceAction){
 const entry=guides.get(before)?.panel?.launcher;
 return plan.action==='click'&&entry?.id===plan.id&&before.controls.some(c=>
  c.id===entry.id&&c.panelLauncher===true&&c.role==='AXButton'&&c.label===entry.name);
}

// A text receipt is a terminal read after explicit approval. Keep this
// separate from click eligibility, which also controls image rechecks.
export function canVerifyEntry(before:VoiceSurface,plan:VoiceAction,direct=false){
 if(plan.action!=='setText')return false;
 const {field}=find(before,plan,direct);
 return !!field.anchor&&!!localGuideTarget(before,plan)&&field.digest!==hash(plan.text)&&
  before.fields.filter(f=>f.anchor===field.anchor).length===1;
}

export function verifiedEntryTarget(before:VoiceSurface,plan:VoiceAction,after:VoiceSurface){
 if(!canVerifyEntry(before,plan)||before.axRevision===after.axRevision||!verifyAction(before,plan,after))return;
 const {field}=find(before,plan);
 const matches=after.fields.filter(f=>f.anchor===field.anchor);
 if(matches.length!==1)return;
 const a=localGuideTarget(before,plan),b=localGuideTarget(after,matches[0]!);
 if(a&&b&&a.x===b.x&&a.y===b.y&&a.w===b.w&&a.h===b.h)return matches[0]!.id;
}

// Session opt-in only covers reversible changes to the window's chrome.
// A radio item can have arbitrary business meaning, even if unselected.
const oppositeVerb:Record<string,string>={显示:'隐藏',隐藏:'显示',展开:'收起',收起:'展开'};
export function navigationInverse(label:string){
 const match=/^(显示|隐藏|展开|收起)( ?(?:(?:侧边|边|工具|标签|书签|状态|路径|导航|搜索|地址|收藏|预览|目录)栏|侧边面板|预览面板|检查器|缩略图))$/u.exec(label);
 if(match)return oppositeVerb[match[1]!]!+match[2]!;
}
function navigationButton(surface:VoiceSurface,plan:VoiceAction){
 if(plan.action!=='click'||webPanelTarget(surface,plan))return;
 const box=localGuideTarget(surface,plan);
 if(!box)return;
 const {field}=find(surface,plan);
 if(field.role!=='AXButton'||danger.test(field.label))return;
 const inverse=navigationInverse(field.label);
 if(!inverse||surface.controls.some(c=>c.label.replace(/\s+/gu,'')===inverse.replace(' ','')))return;
 return {label:field.label,inverse,box};
}
export function quickNavigationTarget(surface:VoiceSurface,plan:VoiceAction){
 return !!navigationButton(surface,plan);
}

// A flattened heading can omit AXExpanded even when the native button
// exposes it. Infer only the state to expect on the first native read.
// The inference can neither authorize a click nor establish its result.
export function sectionReceiptTarget(surface:VoiceSurface,plan:VoiceAction){
 if(plan.action!=='click'||!localGuideTarget(surface,plan))return;
 const section=guides.get(surface)?.panel?.sections.get(plan.id);
 if(!section)return;
 const {first,next,body}=section,{box,name:label}=first.button;
 const gap=next.box.y-first.box.y-first.box.h;
 if(!label||label.length>160||danger.test(label)||box.w>1024||box.h>1024||
    (body.length<2?body.length!==0||Math.abs(gap)>1:gap<=1))return;
 return {...box,label,expanded:body.length>=2};
}

// Only the same unique, unobscured button that provided the driver token
// is eligible. The OS reader receives coordinates, never an input token.
export function navigationReceiptTarget(surface:VoiceSurface,plan:VoiceAction,ref:Rect){
 const button=navigationButton(surface,plan);
 if(!button)return;
 const {box,label,inverse}=button;
 const x=ref.x+box.x*ref.width,y=ref.y+box.y*ref.height,w=box.w*ref.width,h=box.h*ref.height;
 if(![x,y,w,h].every(Number.isFinite)||w<4||h<4||w>1024||h>1024)return;
 return {x,y,w,h,label,inverse};
}
export function matchesReceiptTarget(bound:NonNullable<ReturnType<typeof navigationReceiptTarget>>,
 surface:VoiceSurface,plan:VoiceAction,ref:Rect){
 const current=navigationReceiptTarget(surface,plan,ref);
 return !!current&&bound.label===current.label&&bound.inverse===current.inverse&&
  bound.x===current.x&&bound.y===current.y&&bound.w===current.w&&bound.h===current.h;
}
export function verifyLocalChange(before:VoiceSurface,plan:VoiceAction,after:VoiceSurface){
 return verifiedLocalTarget(before,plan,after)!==undefined;
}

// The inverse control is identified in the NEW tree. The original button's
// index can now belong to an unrelated item inserted by the disclosure.
export function verifiedLocalTarget(before:VoiceSurface,plan:VoiceAction,after:VoiceSurface,
 progress?:(stage:PanelStage)=>void):number|undefined{
 if(plan.action!=='click'||before.identity!==after.identity||before.axRevision===after.axRevision)return;
 const {field}=find(before,plan);
 const matching=(s:VoiceSurface,label:string)=>s.fields.filter(f=>f.label===label&&f.role===field.role);
 if(webPanelTarget(before,plan))return openedWebPanel(guides.get(before)?.panel,guides.get(after)?.panel,plan.id,progress);
 if(!localGuideTarget(before,plan))return;
 const current=matching(after,field.label);
 if(current.length){
  const id=current.length===1?current[0]?.id:undefined;
  if(!id||!localGuideTarget(after,{id})||field.role==='AXRadioButton'&&field.checked!==false)return;
  const panel=guides.get(before)?.panel;
  if(panel?.sections.has(plan.id))return changedSection(panel,guides.get(after)?.panel,plan.id,id)?id:undefined;
  const start=guides.get(before)?.states.get(plan.id),end=guides.get(after)?.states.get(id);
  if(!start||!end||start.kind!==end.kind||start.value===end.value||field.role==='AXTab'&&!end.value)return;
  if(start.key!==end.key)return exchangedChoice(start.choice,end.choice)?id:undefined;
  const verb=field.role==='AXButton'?reversedButton.exec(field.label)?.[1]:undefined;
  if(verb&&(end.kind!=='expanded'||end.value!==(verb==='展开'||verb==='显示')))return;
  return id;
 }
 if(field.role!=='AXButton')return;
 const change=reversedButton.exec(field.label);
 if(!change)return;
 const verb:Record<string,string>={收起:'展开',展开:'收起',显示:'隐藏',隐藏:'显示'};
 const inverse=verb[change[1]!]!+change[2]!;
 if(matching(before,inverse).length)return;
 const exact=matching(after,inverse);
 if(exact.length)return exact.length===1&&localGuideTarget(after,exact[0]!)?exact[0]!.id:undefined;
 // Some panels move the subject into the group name and expose only a
 // bare collapse button. Require a new panel containing both control sites.
 if(change[1]!=='展开'&&change[1]!=='显示')return;
 const key=hash(change[2]!.trim()),group=guides.get(after)?.groups.get(key);
 if(!group||guides.get(before)?.groups.has(key))return;
 const back=verb[change[1]!]!;
 const controls=matching(after,back);
 if(matching(before,back).length||controls.length!==1)return;
 const contains=(b?:Box|null)=>!!b&&group.x<=b.x&&group.y<=b.y&&
  b.x+b.w<=group.x+group.w+Number.EPSILON&&b.y+b.h<=group.y+group.h+Number.EPSILON;
 if(contains(localGuideTarget(before,plan))&&contains(localGuideTarget(after,controls[0]!)))return controls[0]!.id;
}
