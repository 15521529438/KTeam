import {BrowserWindow,session} from 'electron';
import {randomUUID} from 'node:crypto';
import {artifactDownloadIdentity} from '../src/protocol/artifact-download.js';
import {KTeamError} from '../src/errors.js';
import {hostArtifactDownload} from '../src/service/client.js';
import {messageHtmlDocument} from './message-html-document.js';

export function messageHtmlOpener(root:string,getWindow:()=>BrowserWindow|undefined){
 let current:{key:string;window:BrowserWindow}|undefined;
 let opening=false;
 return async(input:unknown)=>{
  const source=artifactDownloadIdentity(input);
  if(!('htmlIndex' in source))throw new KTeamError('invalid_input');
  if(opening)throw new KTeamError('message_html_busy');
  opening=true;
  try{
   // Resolve the message again on every click, including when reusing a window.
   const bytes=await hostArtifactDownload(root,source);
   const parent=getWindow();
   if(!parent||parent.isDestroyed())throw new KTeamError('desktop_window_closed');
   const key=JSON.stringify(source);
   if(current?.key===key&&!current.window.isDestroyed()){
    current.window.show();current.window.focus();
    return {ok:true};
   }
   const url=messageHtmlDocument(bytes);
   const isolated=session.fromPartition('message-html-'+randomUUID(),{cache:false});
   isolated.setPermissionCheckHandler(()=>false);
   isolated.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
   isolated.on('will-download',event=>event.preventDefault());
   isolated.webRequest.onBeforeRequest((details,callback)=>callback({cancel:details.url!==url}));
   const preview=new BrowserWindow({parent,show:false,width:1040,height:760,autoHideMenuBar:true,
    title:'网页产物 · KTeam 离线预览',webPreferences:{session:isolated,sandbox:true,contextIsolation:true,
     nodeIntegration:false,webSecurity:true,webviewTag:false,devTools:false,disableDialogs:true}});
   preview.setMenu(null);
   const web=preview.webContents;
   web.setWindowOpenHandler(()=>({action:'deny'}));
   web.on('will-navigate',event=>event.preventDefault());
   web.on('will-frame-navigate',event=>{if(event.isMainFrame||event.url!=='about:srcdoc')event.preventDefault();});
   web.on('will-attach-webview',event=>event.preventDefault());
   web.on('will-prevent-unload',event=>event.preventDefault());
   web.on('render-process-gone',()=>{if(!preview.isDestroyed())preview.destroy();});
   preview.on('closed',()=>{if(current?.window===preview)current=undefined;});
   try{
    await preview.loadURL(url);
    if(parent.isDestroyed()||preview.isDestroyed())throw Error('closed');
    if(current&&!current.window.isDestroyed())current.window.destroy();
    current={key,window:preview};
    preview.show();
   }catch{
    if(!preview.isDestroyed())preview.destroy();
    throw new KTeamError('message_html_open_failed');
   }
   return {ok:true};
  }finally{opening=false;}
 };
}
