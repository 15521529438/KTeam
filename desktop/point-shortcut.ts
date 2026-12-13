import {randomUUID} from 'node:crypto';
import {readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';

export const pointShortcuts = [
 ['Command+Shift+Space','⇧⌘ 空格'],
 ['Alt+Space','⌥ 空格'],
 ['off','关闭全局快捷键'],
] as const;
export type PointShortcut = typeof pointShortcuts[number][0];
export type PointPermission = 'accessibility'|'screen-recording';
export type PointPermissions = Record<PointPermission,'granted'|'denied'|'not-determined'|'restricted'|'unknown'>;
export type PointAskSettings = {supported:boolean;shortcut:PointShortcut;revision:number;conflict?:boolean;permissions?:PointPermissions};
type Registry = {register(key:string,action:()=>void):boolean;unregister(key:string):void};
const isShortcut=(key:unknown):key is PointShortcut=>pointShortcuts.some(([value])=>key===value);
function fail(code:string):never {throw Object.assign(Error(code),{code});}

// The native menu and Settings share the same live registration and on-disk preference.
export function pointShortcutSettings(file:string,registry:Registry,toggle:()=>void) {
 function register(key:PointShortcut){
  try{return key==='off'||registry.register(key,toggle);}catch{return false;}
 }
 let preferred:PointShortcut='Command+Shift+Space';
 try{
  const saved=readFileSync(file,'utf8');
  if(isShortcut(saved))preferred=saved;
 }catch{/* First launch uses the default shortcut. */}
 const alternate=preferred==='Alt+Space'?'Command+Shift+Space':'Alt+Space';
 let active:PointShortcut=register(preferred)?preferred:register(alternate)?alternate:'off';
 let revision=1;
 function read():PointAskSettings{
  return {supported:true,shortcut:active,revision,...(preferred!==active?{conflict:true}:{})};
 }
 function save(input:unknown):PointAskSettings{
  if(!input||typeof input!=='object'||!Object.hasOwn(input,'shortcut')||!Object.hasOwn(input,'expectedRevision')||
    Object.keys(input).length!==2)fail('point_settings_invalid');
  const {shortcut,expectedRevision}=input as {shortcut:unknown;expectedRevision:unknown};
  if(!isShortcut(shortcut))fail('point_settings_invalid');
  if(expectedRevision!==revision)fail('point_settings_changed');
  if(shortcut===active&&shortcut===preferred)return read();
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
  return read();
 }
 function close(){if(active!=='off')registry.unregister(active);}
 return {read,save,close};
}
