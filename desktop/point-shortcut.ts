import {randomUUID} from 'node:crypto';
import {readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {voiceShortcuts,type VoiceShortcut} from './voice-shortcut.js';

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
 function register(key:Shortcut){
  try{return key==='off'||registry.register(key,open);}catch{return false;}
 }
 let preferred:Shortcut=choices[0][0];
 try{
  const saved=readFileSync(file,'utf8');
  if(valid(saved))preferred=saved;
 }catch{/* First launch uses the default shortcut. */}
 function fallback():Shortcut{
  // A combination chosen by the user must never silently become a single tap.
  for(const [key] of choices)if(key!==preferred&&key!=='OptionTap'&&register(key))return key;
  return 'off';
 }
 let active:Shortcut=register(preferred)?preferred:fallback();
 function unavailable(key:Shortcut){
  if(active!==key||key==='off')return false;
  registry.unregister(key);
  active=fallback();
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
  if(shortcut!==active&&!register(shortcut))fail('point_shortcut_taken');
  const temp=file+'.'+randomUUID();
  try{
   writeFileSync(temp,shortcut,{flag:'wx',mode:0o600});
   renameSync(temp,file);
  }catch{
   try{unlinkSync(temp);}catch{}
   if(shortcut!==active&&shortcut!=='off')registry.unregister(shortcut);
   fail('point_settings_save_failed');
  }
  if(shortcut!==active&&active!=='off')registry.unregister(active);
  active=preferred=shortcut;
  revision++;
 }
 function close(){if(active!=='off')registry.unregister(active);active='off';}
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
