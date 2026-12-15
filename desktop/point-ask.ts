import {pointShortcuts,pointShortcutSettings,type PointAskSettings} from './point-shortcut.js';
import {app,globalShortcut,dialog,Menu,systemPreferences,type MenuItemConstructorOptions} from 'electron';
import {join} from 'node:path';
import {pointHelper,pointPermissions} from './point-helper.js';
import {PointSession} from './point-session.js';
import type {createDesktopAPI} from './semantic-api.js';

type PointInstall={
 menu:MenuItemConstructorOptions[];
 nativeActions:{
  pointAskSettings?:()=>Promise<PointAskSettings>;
  savePointAskSettings?:(input:unknown)=>Promise<PointAskSettings>;
  openPointAskPermission?:(input:unknown)=>Promise<{ok:true}>;
 };
};
export function installPointAsk(getAPI:()=>ReturnType<typeof createDesktopAPI>,navigate:(room?:string,member?:{botId:string;name:string})=>void,changed:()=>void):PointInstall{
 if(process.platform!=='darwin'||!app.isPackaged)return {menu:[],nativeActions:{}};
 const {toggle,openPermission,close}=pointHelper({
  program:join(process.resourcesPath,'..','Helpers','KTeamPoint'),home:app.getPath('home'),changed,
  session:post=>new PointSession(getAPI(),post,navigate),
  failed:()=>dialog.showErrorBox('随处问暂不可用','请重新打开 KTeam 后再试。已发送的问题可以在会话中查看。')
 });
 const settings=pointShortcutSettings(join(app.getPath('userData'),'point-shortcut'),globalShortcut,toggle);
 app.once('before-quit',()=>{
  settings.close();
  close();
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
   pointAskSettings:async()=>({...settings.read(),permissions:pointPermissions(systemPreferences)}),
   savePointAskSettings:async input=>{const result=settings.save(input);syncMenu();return {...result,permissions:pointPermissions(systemPreferences)};},
   openPointAskPermission:openPermission,
  }
 };
}
