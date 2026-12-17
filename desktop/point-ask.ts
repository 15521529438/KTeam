import {pointShortcuts,pointShortcutSettings,type PointAskSettings} from './point-shortcut.js';
import {inputSourceHint,shortcutKeys,voiceShortcuts,voiceShortcutLabel} from './voice-shortcut.js';
import {voiceOption} from './voice-option.js';
import {app,globalShortcut,powerMonitor,dialog,Menu,systemPreferences,type MenuItemConstructorOptions} from 'electron';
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
export function installPointAsk(getAPI:()=>ReturnType<typeof createDesktopAPI>,navigate:(room?:string,member?:{botId:string;name:string})=>void,
 changed:()=>void,openVoiceAssist?:(shortcut:boolean)=>void):PointInstall{
 if(process.platform!=='darwin'||!app.isPackaged)return {menu:[],nativeActions:{}};
 const program=join(process.resourcesPath,'..','Helpers','KTeamPoint');
 const {toggle,openPermission,close}=pointHelper({
  program,home:app.getPath('home'),changed,
  session:post=>new PointSession(getAPI(),post,navigate),
  failed:()=>dialog.showErrorBox('随处问暂不可用','请重新打开 KTeam 后再试。已发送的问题可以在会话中查看。')
 });
 const directory=app.getPath('userData');
 const option=voiceOption(program,()=>{
  if(settings.optionFailed()){syncMenu();changed();}
 });
 const pause=()=>option.pause();
 const resume=()=>{if(powerMonitor.getSystemIdleState(1)!=='locked')option.resume();};
 if(powerMonitor.getSystemIdleState(1)==='locked')pause();
 powerMonitor.on('lock-screen',pause);
 powerMonitor.on('suspend',pause);
 powerMonitor.on('unlock-screen',option.resume);
 powerMonitor.on('resume',resume);
 const settings=pointShortcutSettings(join(directory,'point-shortcut'),{
  register:(key,action)=>key==='OptionTap'?option.register(action):globalShortcut.register(key,action),
  unregister:key=>key==='OptionTap'?option.unregister():globalShortcut.unregister(key)
 },toggle,
  openVoiceAssist&&{file:join(directory,'voice-assist-shortcut'),open:()=>openVoiceAssist(true)});
 app.once('before-quit',()=>{
  powerMonitor.off('lock-screen',pause);
  powerMonitor.off('suspend',pause);
  powerMonitor.off('unlock-screen',option.resume);
  powerMonitor.off('resume',resume);
  settings.close();
  close();
 });
 function label(kind:'point'|'voice'){
  const {shortcut,voice}=settings.read();
  if(kind==='voice'){
   const keys=voice&&voiceShortcutLabel(voice.shortcut);
   return '打开语音协作…'+(keys?'    '+keys:'');
  }
  return shortcut==='off'?'随处问…':'随处问    '+pointShortcuts.find(([key])=>key===shortcut)?.[1];
 }
 function syncMenu(){
  const menu=Menu.getApplicationMenu();
  const current=settings.read();
  for(const kind of ['point','voice'] as const){
   const state=kind==='point'?current:current.voice;
   if(!state)continue;
   const checked=menu?.getMenuItemById(kind+'-'+state.shortcut);
   if(checked)checked.checked=true;
   const open=menu?.getMenuItemById(kind+'-open');
   if(open)open.label=label(kind);
  }
 }
 function submenu(kind:'point'|'voice'):MenuItemConstructorOptions[]{
  const voice=kind==='voice',choices=voice?voiceShortcuts:pointShortcuts;
  const current=()=>voice?settings.read().voice!:settings.read();
  return choices.map(([shortcut,title])=>({
   id:kind+'-'+shortcut,label:title,type:'radio',checked:shortcut===current().shortcut,click:()=>{
    try{
     settings.save({[voice?'voiceShortcut':'shortcut']:shortcut,expectedRevision:current().revision});
    }catch(error){
     syncMenu();
     if(error instanceof Error&&error.message==='point_shortcut_taken')
      dialog.showErrorBox('快捷键已占用',shortcutKeys(shortcut).includes('Control+Space')?
       inputSourceHint:'请换一个组合，或直接从 KTeam 菜单打开'+(voice?'语音协作':'随处问')+'。');
     else dialog.showErrorBox('快捷键保存失败','已保留原来的设置，请重试。');
     return;
    }
    syncMenu();
    changed();
   }
  }));
 }
 const menu:MenuItemConstructorOptions[]=[
  {id:'point-open',label:label('point'),click:toggle},{label:'随处问快捷键',submenu:submenu('point')},
 ];
 if(openVoiceAssist)menu.push({id:'voice-open',label:label('voice'),click:()=>openVoiceAssist(false)},
  {label:'语音协作快捷键',submenu:submenu('voice')});
 menu.push({type:'separator'});
 return {
  menu,
  nativeActions:{
   pointAskSettings:async()=>({...settings.read(),permissions:pointPermissions(systemPreferences)}),
   savePointAskSettings:async input=>{const result=settings.save(input);syncMenu();changed();return {...result,permissions:pointPermissions(systemPreferences)};},
   openPointAskPermission:openPermission,
  }
 };
}
