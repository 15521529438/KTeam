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
 choose:(roomId:string)=>invoke('choose',roomId),
 fit:(height:number)=>invoke('fit',height),
 finish:(settings:unknown)=>invoke('finish',settings),
}));
