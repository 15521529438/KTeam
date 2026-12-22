import {VoicePerformance} from './voice-performance.js';
import {app,BrowserWindow,clipboard,ipcMain,Menu,screen} from 'electron';
import {join} from 'node:path';
import {VoiceBar} from './voice-bar.js';
import {voicePanelInput} from './voice-takeover.js';
import {VoiceWindowPreferences} from './voice-window-preferences.js';
import {ScreenAssist} from './screen-assist.js';
import {trustedFrame,type createDesktopAPI} from './semantic-api.js';
import {MainMicrophone,panelRequest,panelVoice,sameTarget,voiceAssistChoices,assistSettingsPage,type AssistSettingsPage,type PointAssistTarget} from './point-assist-access.js';

type Panel={window:BrowserWindow;shown:Promise<void>;session:ScreenAssist;voice:VoiceBar;fromChat:boolean;target?:PointAssistTarget;choices?:PointAssistTarget[];result?:string};
type Dependencies={
 root:string;
 controller:ScreenAssist;
 call:(route:string,input:unknown)=>Promise<any>;
 main:()=>BrowserWindow|undefined;
 api:()=>Pick<ReturnType<typeof createDesktopAPI>,'openComputerPermissionSettings'|'integrationSettings'|'bots'|'teams'>;
 screenInChat:(roomId:string)=>void;
 settings:(page:AssistSettingsPage)=>void;
};

export function installPointAssistPanel(options:Dependencies){
 let panel:Panel|undefined;
 const microphone=new MainMicrophone();
 const preferences=new VoiceWindowPreferences(options.root);
 const newVoice=(window:BrowserWindow)=>{
  const input=voicePanelInput(window,()=>panel?.window===window?panel.voice.pendingApproval:undefined);
  return new VoiceBar(options.call,undefined,undefined,{
   preferences,
   panelBounds:input.panelBounds,
   notify:(id,progress)=>{
    if(panel?.window!==window||window.isDestroyed()||window.webContents.isDestroyed())return;
    if(progress.approval){
     // A transcript can be selectable, but clicking the approval must not
     // take key-window status away from the application being controlled.
     if(process.platform==='darwin'&&window.isFocusable())window.setFocusable(false);
     input.approval(progress.approval.id);
    }
    window.webContents.send('kteam:voice-progress',{id,progress});
   },
   performance:new VoicePerformance(options.root)
  });
 };
 let mainVisible=false;
 ipcMain.on('kteam:assist-visible',(event,visible)=>{
  if(trustedFrame(event.senderFrame,options.main()?.webContents.mainFrame)&&typeof visible==='boolean')mainVisible=visible;
 });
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
  active.voice.close();active.session.close();
  if(!active.window.isDestroyed())active.window.destroy();
 };
 ipcMain.handle('kteam:point-assist',async(event,method,input)=>{
  const active=panel;
  if(!active||!trustedFrame(event.senderFrame,active.window.webContents.mainFrame))return deny;
  const {window,target,session,voice}=active;
  try{
   if(method==='target'||method==='voiceBar'||method==='voice'||method==='copyVoiceResult'){
    await active.shown;
    if(active!==panel||voice!==active.voice||window.isDestroyed()||!window.isVisible())return deny;
   }
   switch(method){
    case 'target':{
     if(target)return {target,choices:active.choices,fromChat:active.fromChat};
     const api=options.api();
     const [{rooms},{bots}]=await Promise.all([api.teams(),api.bots()]);
     if(panel!==active||active.target)return deny;
     const choices=voiceAssistChoices(rooms,bots);
     active.choices=choices;
     active.target=choices[0];
     return {target:active.target,choices};
    }
    case 'choose':{
     const chosen=active.choices?.find(choice=>choice.roomId===input);
     if(!chosen||session.occupied||voice.occupied)return deny;
     if(chosen!==target){
      voice.close();active.voice=newVoice(window);active.result=undefined;
      session.close();
      active.session=new ScreenAssist(options.call);
      active.target=chosen;
     }
     return chosen;
    }
    case 'voice':return panelVoice(await options.api().integrationSettings());
    case 'copyVoiceResult':{
     // Only the last accepted result can be copied, even after the mic stops.
     if(!active.result||active.result!==input||session.occupied)return deny;
     clipboard.writeText(active.result);
     return {ok:true};
    }
    case 'voiceBar':{
     if(!target||session.occupied)return deny;
     const reply=await voice.invoke(target,input);
     if(active===panel&&voice===active.voice&&!window.isDestroyed()){
      if(input.action==='accept')active.result=voice.acceptedText;
      // Allow selection of interim transcripts as well as accepted results.
      // Never explicitly focus the panel or reset keyboard handling on heartbeat.
      if(process.platform==='darwin'&&!voice.pendingApproval&&(active.result||input.action==='audio'&&'text' in reply&&reply.text)&&
         !window.isFocusable())window.setFocusable(true);
     }
     return reply;
    }
    case 'screenInChat':
     if(!target||!active.fromChat||voice.occupied||session.occupied)return deny;
     close();options.screenInChat(target.roomId);
     return {ok:true};
    case 'screenAssist':
     if(!target||voice.occupied)return deny;
     active.result=undefined;
     // The separate, manual screen editor has text fields and needs keyboard focus.
     if(!window.isFocusable())window.setFocusable(true);
     return await session.invoke(panelRequest(target,input));
    case 'permission':
     if(input?.permission!=='screen-recording'&&input?.permission!=='accessibility')return deny;
     return await options.api().openComputerPermissionSettings({permission:input.permission});
    case 'finish':{
     const page=assistSettingsPage(input);
     if(input!==false&&!page)return deny;
     close();
     if(page)options.settings(page);
     return {ok:true};
    }
    case 'fit':{
     if(!Number.isSafeInteger(input)||input<1)return deny;
     const bounds=window.getBounds(),area=screen.getDisplayMatching(bounds).workArea;
     const height=Math.min(Math.max(input,54),area.height-24,790);
     const y=Math.max(area.y,Math.min(bounds.y,area.y+area.height-height-8));
     if(bounds.height!==height||bounds.y!==y)window.setBounds({...bounds,height,y});
     return {ok:true};
    }
    default:return deny;
   }
  }catch(error){
   const code=(error as {code?:unknown}|null)?.code;
   if(typeof code==='string'&&/^[a-z][a-z0-9_]{1,79}$/.test(code))return {ok:false,code};
   const message=error instanceof Error?error.message:'';
   return {ok:false,code:/^(?:assist_|voice_|team_)[a-z0-9_]{1,64}$/.test(message)?message:'assist_unavailable'};
  }
 });
 function currentDisplay(){
  return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
 }
 function showAndStart(active:Panel){
  const {window,session,voice,target}=active;
  const wasVisible=window.isVisible();
  window.showInactive();
  // A new strip starts itself when the renderer receives its initial target.
  if(wasVisible&&target&&!session.occupied&&!voice.occupied)window.webContents.send('kteam:voice-toggle');
 }
 function open(target?:PointAssistTarget,fromChat=false){
  if(panel){
   if(target&&(!panel.target||!sameTarget(panel.target,target)))throw Error('assist_busy');
   showAndStart(panel);return;
  }
  if(microphone.active)throw Error('voice_busy');
  if(mainVisible||options.controller.occupied)throw Error('assist_busy');
  const area=currentDisplay().workArea;
  const width=Math.min(384,area.width-24);
  const window=new BrowserWindow({
   type:'panel',frame:false,show:false,focusable:false,acceptFirstMouse:true,alwaysOnTop:true,skipTaskbar:true,resizable:false,
   maximizable:false,minimizable:false,fullscreenable:false,title:'KTeam · 语音协作',
   width,height:54,x:area.x+Math.round((area.width-width)/2),y:area.y+12,
   webPreferences:{preload:join(app.getAppPath(),'build','point-assist-preload.cjs'),
    sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,devTools:false},
  });
  let reveal!:()=>void;
  const shown=new Promise<void>(resolve=>{reveal=resolve;});
  panel={window,shown,target,fromChat,voice:newVoice(window),session:new ScreenAssist(options.call)};
  const release=()=>{reveal();if(panel?.window===window)close();};
  const contents=window.webContents;
  window.setContentProtection(true);
  window.setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true,skipTransformProcessType:true});
  contents.setWindowOpenHandler(()=>({action:'deny'}));
  contents.on('will-navigate',event=>event.preventDefault());
  contents.on('will-frame-navigate',event=>event.preventDefault());
  contents.on('context-menu',(_event,params)=>{
   if(!params.selectionText||params.isEditable||panel?.window!==window)return;
   Menu.buildFromTemplate([{label:'复制',click:()=>{
    if(panel?.window===window&&window.isVisible())contents.copy();
   }}]).popup({window});
  });
  contents.on('before-input-event',(event,input)=>{
   if(input.type==='keyDown'&&!input.isComposing&&input.key.toLowerCase()==='c'&&
      (process.platform==='darwin'?input.meta:input.control)&&!input.alt&&!input.shift){
    event.preventDefault();contents.copy();return;
   }
   if(input.type!=='keyDown'||input.key!=='Escape'||input.isComposing)return;
   event.preventDefault();
   if(input.isAutoRepeat)return;
   if(panel?.window===window&&panel.voice.occupied)contents.send('kteam:voice-toggle');
   else release();
  });
  contents.once('render-process-gone',release);
  contents.once('did-finish-load',()=>contents.once('did-start-navigation',release));
  window.once('closed',release);
  window.once('hide',release);
  window.once('unresponsive',release);
  // Keep the user's working app in front when Option opens the floating panel.
  window.once('ready-to-show',()=>{if(panel?.window===window)window.showInactive();reveal();});
  void window.loadFile(join(app.getAppPath(),'build','renderer','point-assist.html')).catch(release);
 }
 ipcMain.handle('kteam:open-voice-assist',async(event,roomId)=>{
  if(!trustedFrame(event.senderFrame,options.main()?.webContents.mainFrame))return deny;
  try{
   if(roomId===undefined)open();
   else{
    if(typeof roomId!=='string'||!roomId||roomId.length>256)return deny;
    const api=options.api();
    const [{rooms},{bots}]=await Promise.all([api.teams(),api.bots()]);
    if(!trustedFrame(event.senderFrame,options.main()?.webContents.mainFrame))return deny;
    const choice=voiceAssistChoices(rooms.filter((room:{roomId:string})=>room.roomId===roomId),bots)[0];
    if(!choice)return {ok:false,code:'assist_unsupported'};
    open(choice,true);
   }
   return {ok:true};
  }catch(error){return {ok:false,code:error instanceof Error?error.message:'assist_unavailable'};}
 });
 function shortcut(){
  if(!panel){open();return;}
  const {window,session,voice}=panel;
  // A floating panel can stay visible while another app has keyboard focus.
  // Never turn an interrupt into a show-only operation.
  if(voice.occupied){window.webContents.send('kteam:voice-toggle');return;}
  const display=currentDisplay(),bounds=window.getBounds();
  if(screen.getDisplayMatching(bounds).id!==display.id){
   const area=display.workArea;
   window.setBounds({...bounds,x:area.x+Math.round((area.width-bounds.width)/2),y:area.y+12});
   showAndStart(panel);
   return;
  }
  if(window.isVisible()&&!session.occupied){
   window.webContents.send('kteam:voice-toggle');
   return;
  }
  open();
 }
 return {open,shortcut,close,resetMain:()=>{microphone.clear();mainVisible=false;},get active(){return !!panel;}};
}
