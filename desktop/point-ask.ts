import {pointShortcuts,pointShortcutSettings,type PointAskSettings} from './point-shortcut.js';
import {app,globalShortcut,dialog,Menu,type MenuItemConstructorOptions} from 'electron';
import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {PointSession} from './point-session.js';
import type {createDesktopAPI} from './semantic-api.js';

type PointInstall={
 menu:MenuItemConstructorOptions[];
 nativeActions:{pointAskSettings?:()=>Promise<PointAskSettings>;savePointAskSettings?:(input:unknown)=>Promise<PointAskSettings>};
};
export function installPointAsk(getAPI:()=>ReturnType<typeof createDesktopAPI>,navigate:(room?:string)=>void,changed:()=>void):PointInstall{
 if(process.platform!=='darwin'||!app.isPackaged)return {menu:[],nativeActions:{}};
 const program=join(process.resourcesPath,'..','Helpers','KTeamPoint');
 let current:ChildProcessWithoutNullStreams|undefined;
 let stopping=false;
 function toggle(){
  if(current){current.stdin.write('{"type":"dismiss"}\n');return;}
  const child=spawn(program,[],{stdio:'pipe',env:{HOME:app.getPath('home'),LANG:'zh_CN.UTF-8',PATH:'/usr/bin:/bin'}});
  current=child;
  const session=new PointSession(getAPI(),event=>{
   if(current===child&&child.stdin.writable)child.stdin.write(JSON.stringify(event)+'\n');
  },room=>navigate(room));
  const reader=createInterface({input:child.stdout});
  reader.on('line',line=>{
   if(current!==child||line.length>12*1024*1024)return;
   try{
    const value=JSON.parse(line);
    if(value&&typeof value.type==='string')void session.receive(value);
   }catch{/* Incomplete frame when the panel closes. */}
  });
  child.stderr.resume();
  child.stdin.on('error',()=>session.close());
  function finish(failed:boolean){
   session.close();
   reader.close();
   if(current!==child)return;
   current=undefined;
   if(failed&&!stopping)dialog.showErrorBox('随处问暂不可用','请重新打开 KTeam 后再试。已发送的问题可以在会话中查看。');
  }
  child.once('error',()=>finish(true));
  child.once('close',code=>finish(code!==0));
 }
 const settings=pointShortcutSettings(join(app.getPath('userData'),'point-shortcut'),globalShortcut,toggle);
 app.once('before-quit',()=>{
  stopping=true;
  settings.close();
  current?.kill();
 });
 function label(){
  const {shortcut}=settings.read();
  return shortcut==='off'?'随处问…':'随处问    '+pointShortcuts.find(([key])=>key===shortcut)?.[1];
 }
 function syncMenu(){
  const menu=Menu.getApplicationMenu();
  const checked=menu?.getMenuItemById('point-'+settings.read().shortcut);
  if(checked)checked.checked=true;
  const open=menu?.getMenuItemById('point-open');
  if(open)open.label=label();
 }
 const submenu:MenuItemConstructorOptions[]=pointShortcuts.map(([shortcut,title])=>({
  id:'point-'+shortcut,label:title,type:'radio',checked:shortcut===settings.read().shortcut,click:()=>{
   try{
    settings.save({shortcut,expectedRevision:settings.read().revision});
   }catch(error){
    syncMenu();
    if(error instanceof Error&&error.message==='point_shortcut_taken')
     dialog.showErrorBox('快捷键已占用','请换一个组合，或直接从 KTeam 菜单打开随处问。');
    else dialog.showErrorBox('快捷键保存失败','已保留原来的设置，请重试。');
    return;
   }
   syncMenu();
   changed();
  }
 }));
 return {
  menu:[{id:'point-open',label:label(),click:toggle},{label:'随处问快捷键',submenu},{type:'separator'}],
  nativeActions:{
   pointAskSettings:async()=>settings.read(),
   savePointAskSettings:async input=>{const result=settings.save(input);syncMenu();return result;},
  }
 };
}
