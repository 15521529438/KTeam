import {constants} from 'node:fs';
import {lstat,open} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {setImmediate} from 'node:timers/promises';
import {findLocalAgent,LOCAL_AGENTS,localAgentConfigPaths,type LocalAgentId} from '../runtime/local-agents.js';
import {modelImportPaths,modelsFromDocument,parseModelDocument,type ModelImportSource} from './model-import.js';

export interface LocalDiscoveryCatalog {
 ok:true;
 agents:{id:LocalAgentId;label:string;models:string[]}[];
 modelSources:{id:ModelImportSource;models:string[]}[];
}

const maxConfigBytes=1024*1024;
const cacheDuration=30_000;
const object=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};

function modelNames(values:unknown[]){
 return [...new Set(values.filter((value):value is string=>typeof value==='string'&&/^[\w.-][\w./:-]{0,159}$/.test(value)&&!value.includes('://')&&!/^(?:sk-|gh[pousr]_)/i.test(value)))].slice(0,32);
}

function configuredNames(config:Record<string,unknown>){
 const wireName=(value:unknown)=>typeof value==='string'?value:object(value).model??object(value).id;
 const aliases=object(config.models);
 const defaultName=config.default_model??config.defaultModel;
 const selected=typeof defaultName==='string'&&Object.hasOwn(aliases,defaultName)?wireName(aliases[defaultName]):defaultName;
 return modelNames([
  selected,wireName(config.model),config.review_model,
  ...Object.values(aliases).map(wireName),
  ...Object.values(object(config.profiles)).map(profile=>object(profile).model),
  ...(Array.isArray(config.models)?config.models.map(wireName):[]),
  ...(Array.isArray(config.modelList)?config.modelList.map(wireName):[]),
 ]);
}

async function readModelDocument(paths:string[]){
 for(const path of paths){
  try{
   const entry=await lstat(path);
   if(!entry.isFile()||entry.size>maxConfigBytes||process.platform!=='win32'&&entry.uid!==process.getuid?.())return;
   const handle=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
   try{
    const file=await handle.stat();
    if(!file.isFile()||file.dev!==entry.dev||file.ino!==entry.ino||file.size!==entry.size)return;
    const bytes=Buffer.alloc(file.size+1);
    let offset=0;
    while(offset<bytes.length){
     const result=await handle.read(bytes,offset,bytes.length-offset,offset);
     if(!result.bytesRead)break;
     offset+=result.bytesRead;
    }
    if(offset!==file.size)return;
    return parseModelDocument(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,offset)));
   }finally{await handle.close();}
  }catch(error){
   if((error as NodeJS.ErrnoException).code!=='ENOENT')return;
  }
 }
}

async function scan():Promise<LocalDiscoveryCatalog>{
 await setImmediate();
 // File discovery is cheap and never launches the executable. A real call is
 // still verified by the existing, user-initiated onboarding action.
 const installed=LOCAL_AGENTS.filter(({id})=>{
  try{findLocalAgent(id);return true;}catch{return false;}
 });
 const sourcePaths=Object.entries(modelImportPaths()) as [ModelImportSource,string[]][];
 const candidates=new Map<string,string[]>(sourcePaths);
 if(installed.some(agent=>agent.id==='codex')){
  const config=localAgentConfigPaths('codex');
  candidates.set('codex',config);
  candidates.set('codex-cache',[join(dirname(config[0]!),'models_cache.json')]);
 }
 const documents=new Map(await Promise.all([...candidates].map(async ([id,paths])=>[id,await readModelDocument(paths)] as const)));
 const agentNames=new Map<string,string[]>();
 const modelSources=sourcePaths.flatMap(([id])=>{
  const config=documents.get(id);
  if(!config)return [];
  try{
   const {models}=modelsFromDocument(config);
   const names=modelNames(models.map(model=>model.model));
   agentNames.set(id,names);
   return names.length?[{id,models:names}]:[];
  }catch{return [];}
 });
 const agents=await Promise.all(installed.map(async ({id,label})=>{
  const config=documents.get(id);
  let names=config?configuredNames(config):[];
  if(!names.length&&(id==='kimi'||id==='zcode')){
   const alternate=await readModelDocument(localAgentConfigPaths(id).slice(1));
   if(alternate)names=configuredNames(alternate);
  }
  const cached=id==='codex'?documents.get('codex-cache')?.models:undefined;
  const cachedNames=Array.isArray(cached)?cached.map(object).filter(model=>model.visibility==='list').map(model=>model.slug):[];
  return {id,label,models:modelNames([...names,...(agentNames.get(id)??[]),...cachedNames])};
 }));
 return {ok:true,agents,modelSources};
}

/** One background pass per host startup. Concurrent views share the same scan. */
export class LocalDiscovery {
 private result?:Promise<LocalDiscoveryCatalog>;
 private expires=0;

 catalog(){
  if(!this.result||this.expires<=Date.now()){
   this.expires=Infinity;
   this.result=scan().then(result=>{
    this.expires=Date.now()+cacheDuration;
    return result;
   },error=>{
    this.result=undefined;
    throw error;
   });
  }
  return this.result;
 }
}
