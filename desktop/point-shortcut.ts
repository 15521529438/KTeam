import {randomUUID} from 'node:crypto';
import {readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {shortcutKeys,voiceShortcuts,type VoiceShortcut} from './voice-shortcut.js';

export const pointShortcuts = [
 ['Command+Shift+Space','⇧⌘ 空格'],
 ['Alt+Space','⌥ 空格'],
 ['off','关闭全局快捷键'],
] as const;
export type PointShortcut = typeof pointShortcuts[number][0];
export type PointPermission = 'accessibility'|'screen-recording';
export type PointPermissions = Record<PointPermission,'granted'|'denied'|'not-determined'|'restricted'|'unknown'>;
type ShortcutState<K extends string> = {shortcut:K;revision:number;conflict?:boolean};
export type PointAskSettings = ShortcutState<PointShortcut>&{
 supported:boolean;permissions?:PointPermissions;voice?:ShortcutState<VoiceShortcut>;
};
export type PointShortcutChange = {shortcut:PointShortcut;expectedRevision:number}|{voiceShortcut:VoiceShortcut;expectedRevision:number};
type Registry = {register(key:string,action:()=>void):boolean;unregister(key:string):void};
function fail(code:string):never {throw Object.assign(Error(code),{code});}

function registration<Key extends string>(file:string,registry:Registry,open:()=>void,
  choices:readonly [readonly [Key,string],...ReadonlyArray<readonly [Key,string]>]) {
 type Shortcut=Key|'off';
 const valid=(key:unknown):key is Shortcut=>choices.some(([value])=>key===value);
 // Register additions first. A failed registration or write must leave every
 // previously active binding intact, including a shared key in two presets.
 function difference(from:Shortcut,keep:Shortcut){
  const retained=shortcutKeys(keep);
  return shortcutKeys(from).filter(key=>!retained.includes(key));
 }
 function release(from:Shortcut,keep:Shortcut='off'){
  for(const key of difference(from,keep))registry.unregister(key);
 }
 function register(next:Shortcut,from:Shortcut='off'){
  const added:string[]=[];
  for(const key of difference(next,from)){
   let ok=false;
   try{ok=registry.register(key,open);}catch{/* Treat unavailable accelerators as occupied. */}
   if(!ok){
    for(const registered of added)registry.unregister(registered);
    return false;
   }
   added.push(key);
  }
  return true;
 }
 let preferred:Shortcut=choices[0][0];
 try{
  const saved=readFileSync(file,'utf8');
  if(valid(saved))preferred=saved;
 }catch{/* First launch uses the default shortcut. */}
 function fallback(failed?:Shortcut):Shortcut{
  // A dual preset may keep its available half. Never claim the input
  // source shortcut or a single modifier as an unsolicited fallback.
  if(preferred==='OptionTapOrControlSpace'){
   for(const key of shortcutKeys(preferred))if(key!==failed&&valid(key)&&register(key))return key;
  }
  for(const [key] of choices){
   if(key===preferred||shortcutKeys(key).some(k=>k==='OptionTap'||k==='Control+Space'))continue;
   if(register(key))return key;
  }
  return 'off';
 }
 let active:Shortcut=register(preferred)?preferred:fallback();
 function unavailable(key:Shortcut){
  const keys=shortcutKeys(active);
  if(!keys.includes(key))return false;
  registry.unregister(key);
  const remaining=keys.find(k=>k!==key);
  active=valid(remaining)?remaining:fallback(key);
  revision++;
  return true;
 }
 let revision=1;
 function read():ShortcutState<Shortcut>{
  return {shortcut:active,revision,...(preferred!==active?{conflict:true}:{})};
 }
 function save(shortcut:unknown,expectedRevision:unknown){
  if(!valid(shortcut))fail('point_settings_invalid');
  if(expectedRevision!==revision)fail('point_settings_changed');
  if(shortcut===active&&shortcut===preferred)return;
  if(!register(shortcut,active))fail('point_shortcut_taken');
  const temp=file+'.'+randomUUID();
  try{
   writeFileSync(temp,shortcut,{flag:'wx',mode:0o600});
   renameSync(temp,file);
  }catch{
   try{unlinkSync(temp);}catch{}
   release(shortcut,active);
   fail('point_settings_save_failed');
  }
  release(active,shortcut);
  active=preferred=shortcut;
  revision++;
 }
 function close(){release(active);active='off';}
 return {read,save,close,unavailable};
}

// Each shortcut keeps its own file, registration and revision. Older clients can
// still change the original shortcut without reading or overwriting the voice one.
export function pointShortcutSettings(file:string,registry:Registry,toggle:()=>void,voice?:{file:string;open:()=>void}){
 const point=registration(file,registry,toggle,pointShortcuts);
 const assist=voice&&registration(voice.file,registry,voice.open,voiceShortcuts);
 function read():PointAskSettings{
  return {supported:true,...point.read(),...(assist?{voice:assist.read()}:{})};
 }
 function save(input:unknown):PointAskSettings{
  if(!input||typeof input!=='object'||Array.isArray(input)||!Object.hasOwn(input,'expectedRevision')||
    Object.keys(input).length!==2)fail('point_settings_invalid');
  const patch=input as Record<string,unknown>;
  if(Object.hasOwn(input,'shortcut'))point.save(patch.shortcut,patch.expectedRevision);
  else if(assist&&Object.hasOwn(input,'voiceShortcut'))assist.save(patch.voiceShortcut,patch.expectedRevision);
  else fail('point_settings_invalid');
  return read();
 }
 return {read,save,optionFailed:()=>assist?.unavailable('OptionTap')??false,close(){point.close();assist?.close();}};
}
