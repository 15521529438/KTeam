import {contextBridge,ipcRenderer} from 'electron';

async function invoke(method:string,value?:unknown){
 const result=await ipcRenderer.invoke('kteam:point-assist',method,value);
 if(result?.ok===false)throw Error(result.code);
 return result;
}
contextBridge.exposeInMainWorld('kteam',Object.freeze({
 screenAssist:(input:unknown)=>invoke('screenAssist',input),
 integrationSettings:()=>invoke('voice'),
 openComputerPermissionSettings:(input:unknown)=>invoke('permission',input),
}));
contextBridge.exposeInMainWorld('pointAssist',Object.freeze({
 target:()=>invoke('target'),
 voiceBar:(input:unknown)=>invoke('voiceBar',input),
 copyVoiceResult:(result:string)=>invoke('copyVoiceResult',result),
 screenInChat:()=>invoke('screenInChat'),
 onVoiceProgress:(callback:(value:unknown)=>void)=>{
  const accept=(_event:unknown,value:unknown)=>callback(value);
  ipcRenderer.on('kteam:voice-progress',accept);
  return ()=>{ipcRenderer.removeListener('kteam:voice-progress',accept);};
 },
 onToggle:(callback:()=>void)=>{
  const trigger=()=>callback();
  ipcRenderer.on('kteam:voice-toggle',trigger);
  return ()=>{ipcRenderer.removeListener('kteam:voice-toggle',trigger);};
 },
 choose:(roomId:string)=>invoke('choose',roomId),
 fit:(height:number)=>invoke('fit',height),
 finish:(settings:unknown)=>invoke('finish',settings),
}));
