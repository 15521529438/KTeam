import {scheduleVoiceStartup} from './voice-startup.js';
import {installPointAssistPanel} from './point-assist-panel.js';
import {ScreenAssist} from './screen-assist.js';
import {installPointAsk} from './point-ask.js';
import {TelegramConnector,TelegramStore} from '../src/service/telegram/telegram-connector.js';
import {confirmTelegramSend} from './telegram-approval.js';
import {desktopGitHubConnector,startGitHubMemberBridge} from './github-connector.js';
import {macPersonalDesktop,startMacPersonalMemberBridge} from './mac-personal-connector.js';
import {imessageDesktop,startIMessageMemberBridge} from './imessage-connector.js';
import {SplashService} from './splash-service.js';
import {SPLASH_SHA256} from './splash-runtime-identity.js';
import {desktopGeneration} from './host-generation.js';
import {initStandalone} from '../src/runtime/managed-services.js';
import {app,BrowserWindow,ipcMain,Menu,Notification,powerMonitor,protocol,safeStorage,shell} from 'electron';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {existsSync,openSync,closeSync,readFileSync,appendFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {desktopObsidianConnector,startObsidianMemberReads} from './obsidian-connector.js';
import {htmlPreviews} from './html-preview.js';
import {nativeActions} from './native-actions.js';
import {dataRoot,initConfig} from '../src/service/config.js';
import {hostRequest} from '../src/service/client.js';
import {createDesktopAPI,dispatchDesktop,trustedFrame} from './semantic-api.js';
import {NotificationDelivery} from './notification-delivery.js';
import {createNotificationActivationRouter,KTEAM_APP_ID,nativeNotificationOptions} from './notification-activation.js';
import {hostConnection} from './host-connection.js';
import {KTEAM_RELEASES_URL} from './update-ui.js';
import {defaultDeps} from '../src/runtime/platform-process.js';
import {WINDOWS_SYSTEM_ENV} from '../src/runtime/local-agents.js';
import {captureWindowsHostIdentity,stopWindowsHostTree,type WindowsHostIdentity} from './windows-host-shutdown.js';
import {autoUpdateEnabledForChannel,createKTeamUpdater,defaultUpdaterEnvironment,redactUpdaterDiagnostic,type KTeamUpdater} from './updater.js';
import {quitWindowsDesktop} from './windows-desktop-quit.js';

app.setName('KTeam');
if(process.platform==='win32')app.setAppUserModelId(KTEAM_APP_ID);
const locked=app.requestSingleInstanceLock();
if(!locked)app.quit();
let window:BrowserWindow|undefined;let pendingNotificationNavigation:any;let notificationDelivery:NotificationDelivery|undefined;let notificationTimer:NodeJS.Timeout|undefined;
const notificationActivations=createNotificationActivationRouter(process.platform);
const root=dataRoot();
const previews=htmlPreviews(root);
let assist:ScreenAssist|undefined;
let floating:ReturnType<typeof installPointAssistPanel>|undefined;
protocol.registerSchemesAsPrivileged([{scheme:'kteam-preview',privileges:{standard:true}}]);
const telegram=new TelegramConnector(new TelegramStore(root,safeStorage),approval=>confirmTelegramSend(window,approval,owner=>window===owner));
const github=desktopGitHubConnector(root,()=>window);
const obsidian=desktopObsidianConnector(root,()=>window);
const splash=new SplashService({runtime:join(resources(),'build','splash-runtime.cjs'),sha256:SPLASH_SHA256,dataDir:join(root,'splash'),openExternal:url=>shell.openExternal(url)});
app.on('before-quit',()=>{telegram.stop();assist?.close();previews.clear();github.close();obsidian.cancel();void splash.close();});
const environment=()=>Object.fromEntries(Object.entries(process.env).filter(([name,value])=>value!==undefined&&(['PATH','HOME','USER','LOGNAME','SHELL','TMPDIR','TEMP','TMP','TZ','LANG','LANGUAGE','SystemRoot','APPDATA','LOCALAPPDATA','USERPROFILE',...(process.platform==='win32'?WINDOWS_SYSTEM_ENV:[]),'NODE_EXTRA_CA_CERTS','SSL_CERT_FILE','SSL_CERT_DIR','HTTP_PROXY','HTTPS_PROXY','NO_PROXY','KTEAM_STAGED_DELIVERY_ROOMS','CODEX_HOME','KIMI_HOME','KIMI_CODE_HOME','ZCODE_HOME','XIAOK_HOME','http_proxy','https_proxy','no_proxy'].includes(name)||name.startsWith('LC_'))));
// Auto-update: KTeam's own GitHub Releases only (see desktop/updater.ts). Log lives in KTeam's data dir.
function logUpdater(event:string,diagnostic?:string){try{appendFileSync(join(root,'updater.log'),`${new Date().toISOString()} ${event}${diagnostic?' '+redactUpdaterDiagnostic(diagnostic):''}\n`,{mode:0o600});}catch{}}
const updater=createKTeamUpdater(defaultUpdaterEnvironment({isPackaged:app.isPackaged}));
const updaterHandoff=updater.createHandoff();
let windowsHost:WindowsHostIdentity|undefined;
let windowsHostStop:Promise<void>|undefined;
let windowsHostQuitStarted=false;
function windowsHostLayer(){const deps=defaultDeps();return {platform:process.platform,env:process.env,exec:deps.exec,spawnSync:deps.spawnSync,log:logUpdater,now:Date.now,wait:(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms))};}
async function stopWindowsHostIfNeeded(){
 if(process.platform!=='win32')return;
 if(!windowsHost)return;
 if(!windowsHostStop){
  const identity=windowsHost;
  windowsHostStop=(async()=>{try{await hostRequest(root,'kteam-main','/v1/stop',{});}catch(error){logUpdater('host-graceful-stop-unconfirmed',String(error));}return process.platform==='win32'?stopWindowsHostTree(identity,windowsHostLayer()):{ok:true,killed:[],skipped:[],error:undefined};})().then(result=>{if(!result.ok)logUpdater('host-stop-failed',result.error);windowsHost=undefined;}).catch(error=>{logUpdater('host-stop-failed',String(error));windowsHost=undefined;});
 }
 try{await windowsHostStop;}finally{windowsHostStop=undefined;}
}
let windowsDesktopQuitStarted=false;
async function quitWindowsOnLastWindow(){
 if(process.platform!=='win32')return;
 if(windowsDesktopQuitStarted)return;
 windowsDesktopQuitStarted=true;
 stopNotificationPolling();
 telegram.stop();
 try{await quitWindowsDesktop({stopPolling:()=>updater.stopPolling(),stopHostTree:stopWindowsHostIfNeeded,quit:()=>app.quit(),exit:code=>app.exit(code),log:logUpdater,canForceExit:()=>!updaterHandoff.hasPendingIntent});}catch(error){logUpdater('windows-quit-failed',String(error));}
}


function projectUpdate(subject:KTeamUpdater){
 const channel=subject.getChannel();
 return {ok:true as const,channel,autoUpdateEnabled:autoUpdateEnabledForChannel(channel),currentVersion:app.getVersion(),status:subject.getStatus(),checked:subject.hasCompletedCheck()};
}
async function openKTeamReleases(){await shell.openExternal(KTEAM_RELEASES_URL);return {ok:true as const};}
async function checkForUpdatesFromMenu(){
 window?.show();
 await updater.checkForUpdates({requestSource:'user'});
}
function stopNotificationPolling(){if(notificationTimer)clearInterval(notificationTimer);notificationTimer=undefined;notificationActivations.close();notificationDelivery?.close();}
function resources(){return app.getAppPath().endsWith('.asar')?app.getAppPath()+'.unpacked':app.getAppPath();}
let ensuringHost:Promise<void>|undefined;
let hostReady=false;
let desktopBuildInfo:Record<string,any>={version:app.getVersion()};
function assertHostCanStart(){if(process.platform==='win32'&&(windowsDesktopQuitStarted||windowsHostQuitStarted||windowsHostStop))throw Object.assign(Error('desktop_stopping'),{code:'desktop_stopping'});}
function ensureHost(){assertHostCanStart();return ensuringHost??=(ensureHostBody().then(()=>{hostReady=true;},error=>{hostReady=false;throw error;}).finally(()=>{ensuringHost=undefined;}));}
async function ensureHostBody(){
 let generation:Awaited<ReturnType<typeof desktopGeneration>>|undefined;
 try{
 assertHostCanStart();
 await initStandalone(root);
 assertHostCanStart();
 if(process.platform==='darwin'&&app.isPackaged){
  const revision=desktopBuildInfo.revision;if(typeof revision!=='string'||!/^[a-f0-9]{40}$/.test(revision))throw Object.assign(Error('desktop_generation_unconfirmed'),{code:'desktop_generation_unconfirmed'});
  generation=await desktopGeneration({root,executable:process.execPath,buildDirectory:join(resources(),'build'),revision:revision+':'+(desktopBuildInfo.dirty?'dirty':'clean'),request:(route,value)=>hostRequest(root,'kteam-main',route,value)});
  if(generation.reuse)return;
 }else try{await hostRequest(root,'kteam-main','/v1/handshake');return;}catch(error){
  const code=(error as NodeJS.ErrnoException).code;
  if(!['ENOENT','ECONNREFUSED','ECONNRESET'].includes(code??''))throw error;
 }
 assertHostCanStart();
 const output=openSync(join(root,'host.log'),'a',0o600);
 let child;
 try{child=spawn(process.execPath,[join(resources(),'build','host.cjs')],{detached:true,windowsHide:true,stdio:['ignore',output,output],env:{...environment(),ELECTRON_RUN_AS_NODE:'1',KTEAM_DATA_DIR:root,KTEAM_DESKTOP_RESOURCES:process.resourcesPath,KTEAM_SKILLS_ROOT:join(process.resourcesPath,'skills'),KTEAM_NATIVE_CHILD:join(resources(),'build','native-child.cjs'),KTEAM_RUNTIME_ENTRY:join(resources(),'build','shared','kteam-runtime.mjs')}});}finally{closeSync(output);}
 child.unref();
 if(process.platform==='win32'&&child.pid)windowsHost=captureWindowsHostIdentity(child.pid,windowsHostLayer());
 const deadline=Date.now()+15000;
 let failed:Error|undefined;child.once('error',error=>{failed=error;});
 while(Date.now()<deadline){if(failed)throw failed;try{await hostRequest(root,'kteam-main','/v1/handshake');if(generation){if(!child.pid)throw Error('host_start_timeout');await generation.commit(child.pid);}return;}catch{}await new Promise(resolve=>setTimeout(resolve,100));}
 throw Error('host_start_timeout');
 }finally{generation?.close();}
}
async function show(){
 if(window&&!window.isDestroyed()){window.show();window.focus();return;}
 window=new BrowserWindow({width:1440,height:960,minWidth:950,minHeight:650,title:'KTeam',backgroundColor:'#ffffff',titleBarStyle:'hiddenInset',trafficLightPosition:{x:16,y:18},show:false,
  webPreferences:{preload:join(app.getAppPath(),'build','preload.cjs'),additionalArguments:floating?['--kteam-point-assist']:[],sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true}});
 window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
 window.webContents.on('will-navigate',(event,url)=>{if(url!==window?.webContents.getURL())event.preventDefault();});
 window.webContents.on('will-frame-navigate',event=>{
  if(!event.isMainFrame&&event.url!=='about:srcdoc'&&event.url!=='about:blank'&&!previews.permits(event.url))event.preventDefault();
 });
 window.once('ready-to-show',()=>window?.show());
 if(!app.isPackaged&&process.env.KTEAM_DEV_URL)await window.loadURL(process.env.KTEAM_DEV_URL);
 else await window.loadFile(join(app.getAppPath(),'build','renderer','index.html'));
 window.webContents.on('before-input-event',(_event,input)=>{
  if(input.type==='keyDown'&&input.key==='Escape'&&!input.isComposing)assist?.close();
 });
 window.on('hide',()=>assist?.close());
 window.on('minimize',()=>assist?.close());
 window.webContents.on('did-start-navigation',event=>{if(event.isMainFrame&&!event.isSameDocument){floating?.resetMain();assist?.close();previews.clear();github.close();obsidian.cancel();}});
 window.webContents.on('render-process-gone',()=>{floating?.resetMain();assist?.close();previews.clear();github.close();obsidian.cancel();});
 window.once('closed',()=>{floating?.resetMain();assist?.close();previews.clear();github.close();obsidian.cancel();window=undefined;});
}
if(locked){
 app.once('ready',(_event,launchInfo)=>{if(process.platform==='darwin')void notificationActivations.receive(launchInfo);});
 app.on('second-instance',()=>void show());
 app.whenReady().then(async()=>{
  protocol.handle('kteam-preview',request=>previews.respond(request));
  try{desktopBuildInfo=JSON.parse(readFileSync(join(app.getAppPath(),'build','build-info.json'),'utf8'));}catch{}
  try{await ensureHost();}catch(error){console.error('KTeam host unavailable:',(error as {code?:string}).code??'startup_failed');}
  const buildInfo=desktopBuildInfo;
  const connectedRequest=hostConnection({request:(route,value)=>hostRequest(root,'kteam-main',route,value),ensureHost});
  const stopGitHubBridge=startGitHubMemberBridge(github,()=>!!window&&!window.isDestroyed()&&!window.webContents.isCrashed(),
   input=>connectedRequest('/v1/app/github-member/bridge',input));
  app.once('before-quit',stopGitHubBridge);
  startObsidianMemberReads(obsidian,()=>!!window&&!window.isDestroyed()&&!window.webContents.isCrashed(),
   input=>connectedRequest('/v1/app/obsidian-member/bridge',input));
  app.once('before-quit',()=>obsidian.cancel());
  const macPersonal=macPersonalDesktop(root,()=>window);
  app.once('before-quit',startMacPersonalMemberBridge(macPersonal,
   ()=>!!window&&!window.isDestroyed()&&!window.webContents.isCrashed(),
   input=>connectedRequest('/v1/app/mac-personal/bridge',input)));
  const imessage=imessageDesktop(root);
  app.once('before-quit',startIMessageMemberBridge(imessage,
   ()=>!!window&&!window.isDestroyed()&&!window.webContents.isCrashed(),
   input=>connectedRequest('/v1/app/imessage/bridge',input)));
  notificationDelivery=new NotificationDelivery({request:connectedRequest,supported:()=>Notification.isSupported(),foreground:()=>!!window&&!window.isDestroyed()&&window.isVisible()&&window.isFocused(),create:options=>new Notification(nativeNotificationOptions(process.platform,options)),navigate:async navigation=>{pendingNotificationNavigation=navigation;await show();window?.webContents.send('kteam:notification-open');}});
  if(process.platform==='win32')Notification.handleActivation(details=>void notificationActivations.receive(details));
  notificationTimer=setInterval(()=>void notificationDelivery?.poll(),2000);notificationTimer.unref();
  app.once('before-quit',stopNotificationPolling);
  const packagedMac=app.isPackaged&&process.platform==='darwin';
  const agentLauncher=packagedMac?[join(process.resourcesPath,'bin','kteam')]:[
   process.execPath,
   join(app.isPackaged?join(process.resourcesPath,'app.asar.unpacked'):app.getAppPath(),'build','agent-cli.cjs'),
  ];
  if(packagedMac){
   assist=new ScreenAssist(connectedRequest);
   floating=installPointAssistPanel({root,controller:assist,call:connectedRequest,main:()=>window,api:()=>api,screenInChat:roomId=>{
    pendingNotificationNavigation={roomId,screenAssist:true};
    void show().then(()=>window?.webContents.send('kteam:notification-open'));
   },settings:page=>{
    pendingNotificationNavigation={settings:page};
    void show().then(()=>window?.webContents.send('kteam:notification-open'));
   }});
   const stopAssist=()=>{assist?.close();floating?.close();};
   powerMonitor.on('suspend',stopAssist);
   powerMonitor.on('lock-screen',stopAssist);
   powerMonitor.on('shutdown',stopAssist);
   app.once('before-quit',stopAssist);
  }
  const pointAsk=installPointAsk(()=>api,(roomId,member)=>{
   if(roomId&&member){
    if(!floating)throw Error('assist_unavailable');
    floating.open({roomId,...member});return;
   }
   if(roomId)pendingNotificationNavigation={roomId};
   void show().then(()=>{if(roomId)window?.webContents.send('kteam:notification-open');});
  },()=>window?.webContents.send('kteam:point-settings-changed'),shortcut=>{
   try{if(shortcut)floating?.shortcut();else floating?.open();}
   catch(error){
    if(error instanceof Error&&error.message==='assist_busy'){void show();return;}
    pendingNotificationNavigation={voiceAssistError:error instanceof Error&&error.message==='voice_busy'?'voice_busy':'assist_unavailable'};
    void show().then(()=>window?.webContents.send('kteam:notification-open'));
   }
  });
  const api=createDesktopAPI(async(route,value)=>{if(!hostReady)await ensureHost();const result=await connectedRequest(route,value);return route==='/v1/status'?{...result,desktop:buildInfo}:result;},{nativeActions:{...nativeActions(root,()=>window),prepareHtmlPreview:previews.prepare,...pointAsk.nativeActions,screenAssist:input=>floating?.active?Promise.reject({code:'assist_busy'}):assist?.invoke(input)??Promise.reject({code:'assist_unavailable'}),telegramConnector:input=>telegram.control(input,'user'),githubConnector:async()=>github.view(),controlGitHubConnector:input=>github.control(input,'user'),obsidianVault:async()=>obsidian.view(),controlObsidianVault:input=>obsidian.control(input,'user'),macPersonalSettings:()=>macPersonal.view(),controlMacPersonal:input=>macPersonal.control(input,'user'),imessageSettings:async()=>imessage.view(),controlIMessage:input=>imessage.control(input,'user'),openSplash:input=>splash.open(input,'user'),updateStatus:async()=>projectUpdate(updater),checkForUpdates:async()=>{await updater.checkForUpdates({requestSource:'user'});return projectUpdate(updater);},downloadUpdate:async()=>{await updater.downloadUpdate({requestSource:'user'});return projectUpdate(updater);},installUpdate:async()=>{if(process.platform==='win32')await stopWindowsHostIfNeeded();const outcome=updaterHandoff.begin({requestSource:'user'});logUpdater('install-requested',outcome.status);return {...projectUpdate(updater),outcome};},openKTeamReleases,takeNotificationNavigation:async()=>{const navigation=pendingNotificationNavigation;pendingNotificationNavigation=undefined;return {ok:true,navigation};},testDesktopNotification:async()=>notificationDelivery!.test(),notificationDeliveryState:async()=>{const state=notificationDelivery!.status();let testInSystemCenter:boolean|undefined;if(process.platform==='darwin'&&state.lastTestId)try{testInSystemCenter=(await Notification.getHistory()).some(notice=>notice.id===state.lastTestId);}catch{}return {ok:true,...state,testInSystemCenter};}},agentLauncher,agentLauncherShell:packagedMac?undefined:process.platform==='win32'?'powershell':'electron-posix'});
  ipcMain.handle('kteam:semantic',async(event,method,args)=>{
   if(!window||!trustedFrame(event.senderFrame,window.webContents.mainFrame))return {ok:false,code:'desktop_sender_forbidden'};
   if(floating?.active&&method==='voiceDuplex'&&args?.[0]?.action==='start')return {ok:false,code:'voice_panel_busy'};
   try{return await dispatchDesktop(api,method,args);}catch(error){return {ok:false,code:(error as {code?:string}).code??'desktop_request_failed'};}
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate([{label:'KTeam',submenu:[...pointAsk.menu,{label:'关于 KTeam',role:'about'},{label:'检查更新…',click:()=>void checkForUpdatesFromMenu()},{type:'separator'},{label:'隐藏 KTeam',role:'hide'},{type:'separator'},{label:'退出 KTeam（后台继续工作）',accelerator:'Command+Q',click:()=>app.quit()}]},{label:'编辑',submenu:[{role:'undo'},{role:'redo'},{type:'separator'},{role:'cut'},{role:'copy'},{role:'paste'},{role:'selectAll'}]},{label:'窗口',submenu:[{role:'minimize'},{role:'zoom'}]}]));
  await show();
  if(packagedMac){
   // No recovery or host launch for an optional background probe.
   const stopPreparation=scheduleVoiceStartup((route,value)=>hostRequest(root,'kteam-main',route,value),
    ()=>hostReady&&!!window&&!window.isDestroyed()&&!window.webContents.isCrashed()&&!floating?.active&&!assist?.occupied);
   powerMonitor.once('suspend',stopPreparation);
   powerMonitor.once('lock-screen',stopPreparation);
   powerMonitor.once('shutdown',stopPreparation);
   app.once('before-quit',stopPreparation);
  }
  telegram.start();
  await notificationActivations.connect(id=>notificationDelivery!.activate(id));
  if(process.platform==='darwin')void Notification.getHistory().then(history=>{for(const notice of history.slice(-100))notificationDelivery?.retain(notice.id,notice);}).catch(()=>{});
  app.on('activate',()=>void show());
  void updater.setup(logUpdater,{requestSource:'scheduler'}).catch(error=>logUpdater('setup-failed',String(error)));
 });
 // The only place an install handoff is committed: the real before-quit (see desktop/updater-handoff.ts).
 app.on('before-quit',(event)=>{
  if(process.platform==='win32'&&windowsHost&&!windowsHostQuitStarted){
   event.preventDefault();
   windowsHostQuitStarted=true;
   void stopWindowsHostIfNeeded().finally(()=>{if(updaterHandoff.commitHandoffOnBeforeQuit().committed)updater.completeHandoff();app.quit();});
   return;
  }
  if(updaterHandoff.commitHandoffOnBeforeQuit().committed)updater.completeHandoff();
 });
 app.on('window-all-closed',()=>{if(process.platform==='win32'){void quitWindowsOnLastWindow();return;}if(process.platform!=='darwin')app.quit();});
}
