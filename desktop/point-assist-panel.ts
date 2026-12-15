import {app,BrowserWindow,ipcMain,screen} from 'electron';
import {join} from 'node:path';
import {ScreenAssist} from './screen-assist.js';
import {trustedFrame,type createDesktopAPI} from './semantic-api.js';
import {MainMicrophone,panelRequest,panelVoice,sameTarget,type PointAssistTarget} from './point-assist-access.js';

type Panel={window:BrowserWindow;session:ScreenAssist;target:PointAssistTarget};
type Dependencies={
 controller:ScreenAssist;
 call:(route:string,input:unknown)=>Promise<any>;
 main:()=>BrowserWindow|undefined;
 api:()=>Pick<ReturnType<typeof createDesktopAPI>,'openComputerPermissionSettings'|'integrationSettings'>;
 settings:()=>void;
};

export function installPointAssistPanel(options:Dependencies){
 let panel:Panel|undefined;
 const microphone=new MainMicrophone();
 const deny={ok:false,code:'desktop_sender_forbidden'};
 ipcMain.handle('kteam:main-microphone',(event,token)=>{
  if(!trustedFrame(event.senderFrame,options.main()?.webContents.mainFrame))return;
  if(token===undefined)return microphone.acquire(!!panel);
  microphone.release(token);
 });
 const close=()=>{
  const active=panel;
  if(!active)return;
  panel=undefined;
  active.session.close();
  if(!active.window.isDestroyed())active.window.destroy();
 };
 ipcMain.handle('kteam:point-assist',async(event,method,input)=>{
  const active=panel;
  if(!active||!trustedFrame(event.senderFrame,active.window.webContents.mainFrame))return deny;
  const {window,target,session}=active;
  try{
   switch(method){
    case 'target':return target;
    case 'voice':return panelVoice(await options.api().integrationSettings());
    case 'screenAssist':return await session.invoke(panelRequest(target,input));
    case 'permission':
     if(input?.permission!=='screen-recording'&&input?.permission!=='accessibility')return deny;
     return await options.api().openComputerPermissionSettings({permission:input.permission});
    case 'finish':
     close();
     if(input===true)options.settings();
     return {ok:true};
    case 'fit':{
     if(!Number.isSafeInteger(input)||input<1)return deny;
     const bounds=window.getBounds(),area=screen.getDisplayMatching(bounds).workArea;
     const height=Math.min(Math.max(input,175),area.height-24,790);
     const y=Math.max(area.y,Math.min(bounds.y,area.y+area.height-height-8));
     if(bounds.height!==height||bounds.y!==y)window.setBounds({...bounds,height,y});
     return {ok:true};
    }
    default:return deny;
   }
  }catch(error){
   return {ok:false,code:(error as {code?:string}).code??'assist_unavailable'};
  }
 });
 function open(target:PointAssistTarget){
  if(panel){
   if(!sameTarget(panel.target,target))throw Error('assist_busy');
   panel.window.showInactive();return;
  }
  if(microphone.active)throw Error('voice_busy');
  if(options.controller.occupied)throw Error('assist_busy');
  const area=screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const width=Math.min(432,area.width-24);
  const window=new BrowserWindow({
   type:'panel',frame:false,show:false,alwaysOnTop:true,skipTaskbar:true,resizable:false,
   maximizable:false,minimizable:false,fullscreenable:false,title:'KTeam · 窗口协作',
   width,height:328,x:area.x+area.width-width-12,y:area.y+12,
   webPreferences:{preload:join(app.getAppPath(),'build','point-assist-preload.cjs'),
    sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,devTools:false},
  });
  panel={window,target,session:new ScreenAssist(options.call)};
  const release=()=>{if(panel?.window===window)close();};
  const contents=window.webContents;
  window.setContentProtection(true);
  window.setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true,skipTransformProcessType:true});
  contents.setWindowOpenHandler(()=>({action:'deny'}));
  contents.on('will-navigate',event=>event.preventDefault());
  contents.on('will-frame-navigate',event=>event.preventDefault());
  contents.on('before-input-event',(event,input)=>{
   if(input.type==='keyDown'&&input.key==='Escape'&&!input.isComposing){event.preventDefault();release();}
  });
  contents.once('render-process-gone',release);
  contents.once('did-finish-load',()=>contents.once('did-start-navigation',release));
  window.once('closed',release);
  window.once('hide',release);
  window.once('unresponsive',release);
  window.once('ready-to-show',()=>{if(panel?.window===window)window.showInactive();});
  void window.loadFile(join(app.getAppPath(),'build','renderer','point-assist.html')).catch(release);
 }
 return {open,close,resetMain:()=>microphone.clear(),get active(){return !!panel;}};
}
