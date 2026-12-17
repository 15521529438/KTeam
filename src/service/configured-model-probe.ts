import {BlockList,isIPv4} from 'node:net';

const internal=new BlockList();
for(const [address,prefix] of [['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['172.16.0.0',12],['192.168.0.0',16]] as const)
 internal.addSubnet(address,prefix);

function internalUrl(value:string){
 try{
  const url=new URL(value);
  if(url.href!==value&&url.href!==value+'/'||!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash||
   !isIPv4(url.hostname)||!internal.check(url.hostname))return;
  return url;
 }catch{return;}
}

export function configuredModelProbeBases(config:{providers?:Record<string,{protocol?:string;baseUrl?:string}>}){
 const urls=new Set<string>();
 for(const provider of Object.values(config.providers??{})){
  if(provider.protocol!=='openai_legacy'||typeof provider.baseUrl!=='string')continue;
  const url=internalUrl(provider.baseUrl.replace(/\/$/,''));
  if(url?.pathname==='/v1')urls.add(url.href);
 }
 return urls;
}

type ModelProbeBody={model:string;messages:[{role:'user';content:'hi'|'hello'|'ping'}];max_tokens:number};
type ModelProbe={url:string;baseUrl:string;destination:string;format:string;timeout:number;body?:ModelProbeBody};
const statusFormat=/^(?:[a-zA-Z0-9 _=.,:/+-]|\\n|%\{(?:http_code|response_code|time_total)\}){1,120}$/;
const flags:Record<string,string>={'-o':'output','--output':'output','-w':'format','--write-out':'format','-m':'timeout','--max-time':'timeout',
 '-H':'header','--header':'header','-d':'body','--data':'body'};

function probeBody(value:string){
 try{
  if(value.length>512)return;
  const body=JSON.parse(value);
  if(!body||Object.keys(body).sort().join(',')!=='max_tokens,messages,model'||typeof body.model!=='string'||
   !/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/.test(body.model)||!Number.isInteger(body.max_tokens)||
   body.max_tokens<1||body.max_tokens>8||!Array.isArray(body.messages)||body.messages.length!==1)return;
  const [message]=body.messages;
  if(!message||Object.keys(message).sort().join(',')!=='content,role'||message.role!=='user'||
   !['hi','hello','ping'].includes(message.content))return;
  return body as ModelProbeBody;
 }catch{return;}
}

export function configuredModelProbe(args:readonly string[]):ModelProbe|undefined{
 const seen=new Set<string>();
 let url:URL|undefined, destination='',format='',timeout=0,json=false,body:ModelProbeBody|undefined;
 for(let index=0;index<args.length;index++){
  const arg=args[index]!;
  if(['-q','-s','-S','-sS','--silent','--show-error'].includes(arg))continue;
  const key=Object.hasOwn(flags,arg)?flags[arg]:undefined;
  if(!key){if(url)return;url=internalUrl(arg);if(!url)return;continue;}
  if(seen.has(key))return;
  seen.add(key);
  const value=args[++index];if(!value)return;
  switch(key){
   case 'output':if(value!=='/dev/null'&&!/^\/tmp\/[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value))return;destination=value;break;
   case 'format':if(!statusFormat.test(value))return;format=value;break;
   case 'timeout':if(!/^(?:[1-9]|[12]\d|30)$/.test(value))return;timeout=Number(value);break;
   case 'header':if(!/^Content-Type:[ \t]*application\/json$/i.test(value))return;json=true;break;
   case 'body':body=probeBody(value);if(!body)return;break;
  }
 }
 if(!url||!timeout)return;
 if(body?(!json||url.pathname!=='/v1/chat/completions'):(json||!['/v1/models','/health'].includes(url.pathname)))return;
 return {url:url.href,baseUrl:url.origin+'/v1',destination,format,timeout,body};
}
