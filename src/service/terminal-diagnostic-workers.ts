const requirement='anchor apple generic and identifier "yzj-cli" and certificate leaf[subject.OU] = "Z7QP8TQ4N6"';
export const yzjDiagnosticRequirement=requirement;

export const configuredModelProbeWorker=String.raw`
const {promises:fs}=require('node:fs');
const {basename,dirname,join}=require('node:path');
const {url,baseUrl,destination,format,timeout,body}=JSON.parse(process.argv[1]);
const signal=AbortSignal.timeout(timeout*1000),started=Date.now(),limit=256*1024;
async function responseBytes(response){
 const parts=[];
 let bytes=0;
 if(Number(response.headers.get('content-length'))>limit)throw Error('模型探测响应超过 256 KiB');
 for await(const chunk of response.body??[]){
  bytes+=chunk.length;
  if(bytes>limit)throw Error('模型探测响应超过 256 KiB');
  parts.push(chunk);
 }
 return Buffer.concat(parts,bytes);
}
async function save(bytes){
 const parent=dirname(destination);
 process.chdir(parent);
 if(process.cwd()!==parent)throw Error('临时目录已变化');
 const stage=await fs.mkdtemp('.kteam-model-probe-');
 const file=join(stage,'response');
 try{
  await fs.writeFile(file,bytes,{mode:0o600,flag:'wx'});
  await fs.link(file,basename(destination));
 }finally{await fs.rm(stage,{recursive:true,force:true});}
}
(async()=>{
 if(destination&&destination!=='/dev/null'){
  try{await fs.lstat(destination);throw Error('探测输出文件已存在');}
  catch(error){if(error.code!=='ENOENT')throw error;}
 }
 const options={signal,redirect:'error'};
 if(body){
  const models=await fetch(baseUrl+'/models',options);
  if(!models.ok){await models.body?.cancel();throw Error('模型列表请求失败，HTTP '+models.status);}
  const list=JSON.parse((await responseBytes(models)).toString()).data;
  if(!Array.isArray(list)||!list.some(model=>model?.id===body.model))throw Error('模型探测未发送，所选模型 ID 不在服务列表中');
 }
 const response=await fetch(url,body?{...options,method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:options);
 if(destination==='/dev/null')await response.body?.cancel();
 else{
  const bytes=await responseBytes(response);
  if(destination)await save(bytes);else process.stdout.write(bytes);
 }
 const values={http_code:response.status,response_code:response.status,time_total:((Date.now()-started)/1000).toFixed(6)};
 process.stdout.write(format.replace(/%\{(\w+)\}|\\n/g,(match,key)=>key?String(values[key]??''):'\n'));
})().catch(error=>{console.error(error.message);process.exitCode=1;});
`;

export const modelProbePreviewWorker=String.raw`
const {constants,promises:fs}=require('node:fs');
const {file,bytes}=JSON.parse(process.argv[1]);
(async()=>{
 const handle=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const info=await handle.stat();
  if(!info.isFile()||info.nlink!==1||info.uid!==process.getuid()||(info.mode&0o777)!==0o600)
   throw Error('探测输出文件已变化');
  const buffer=Buffer.alloc(bytes);
  const {bytesRead}=await handle.read(buffer,0,bytes,0);
  process.stdout.write(buffer.subarray(0,bytesRead));
 }finally{await handle.close();}
})().catch(error=>{console.error(error.message);process.exitCode=1;});
`;

export const signedCliDiagnosticWorker=String.raw`
const {copyFileSync,mkdtempSync,rmSync}=require('node:fs');
const {spawnSync}=require('node:child_process');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {source,requirement,query,home}=JSON.parse(process.argv[1]);
const stage=mkdtempSync(join(tmpdir(),'kteam-cli-diagnostic-'));
try {
 const binary=join(stage,'yzj-cli');
 copyFileSync(source,binary);
 const check=spawnSync('/usr/bin/codesign',['--verify','--strict','-R='+requirement,binary],{stdio:'ignore',timeout:5000});
 if(check.status!==0)throw Error('云之家 CLI 签名核验未通过');
 const result=spawnSync(binary,query,{stdio:['ignore','inherit','inherit'],env:{PATH:'/usr/bin:/bin',HOME:home??stage},cwd:stage,timeout:home?20000:8000});
 process.exitCode=result.status??1;
}catch(error){console.error(error.message);process.exitCode=1;}
finally{rmSync(stage,{recursive:true,force:true});}
`;

const publicHttpRequest=String.raw`
const {lookup}=require('node:dns/promises');
const {spawnSync}=require('node:child_process');
const {request:plain}=require('node:http');
const {request:secure}=require('node:https');
const {BlockList}=require('node:net');
const v4=new BlockList(),v6=new BlockList(),specialV6=new BlockList(),tunnelRange=new BlockList();
for(const [address,bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.168.0.0',16],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',3]])v4.addSubnet(address,bits);
v6.addSubnet('2000::',3,'ipv6');
tunnelRange.addSubnet('198.18.0.0',15);
for(const [address,bits] of [['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20]])specialV6.addSubnet(address,bits,'ipv6');
// A macOS tunnel can supply a synthetic address for public sites. Admit it only
// when routed through a tunnel, keeping HTTPS hostname validation enabled.
function tunnelAddress(target,addresses){
 if(process.platform!=='darwin'||target.protocol!=='https:'&&target.hostname!=='res.yunzhijia.com')return;
 const candidate=addresses.find(({address,family})=>family===4&&tunnelRange.check(address));
 if(!candidate)return;
 const route=spawnSync('/sbin/route',['-n','get',candidate.address],{encoding:'utf8',timeout:750});
 if(route.status===0&&/^\s*interface:\s*utun\d+\s*$/m.test(route.stdout))return candidate;
}
async function open(target,signal,headers,spaceRead=false){
 const addresses=await lookup(target.hostname,{all:true});
 const selected=addresses.find(({address,family})=>family===4?!v4.check(address)&&
  (!spaceRead||!address.startsWith('192.88.99.')&&address!=='168.63.129.16'):family===6&&v6.check(address,'ipv6')&&!specialV6.check(address,'ipv6'))??
  tunnelAddress(target,addresses);
 if(!selected)throw Error('下载地址不是公开网络地址');
 return new Promise((resolve,reject)=>{
  const request=target.protocol==='https:'?secure:plain;
  request(target,{signal,headers,...(spaceRead?{agent:false}:{}),autoSelectFamily:false,lookup:(_host,_options,callback)=>callback(null,selected.address,selected.family)},resolve).on('error',reject).end();
 });
}
`;


export const publicDownloadWorker=publicHttpRequest+String.raw`
const {createWriteStream,promises:fs}=require('node:fs');
const {dirname,basename,join}=require('node:path');
const {pipeline}=require('node:stream/promises');
const {Transform}=require('node:stream');
async function download({url,destination,redirect,fail,timeout,format,userAgent,accept,report,directoryId,filters}){
 const signal=AbortSignal.timeout(timeout*1000),started=Date.now(),limit=(report||filters?2:64)*1024*1024;
 const headers={};
 if(userAgent)headers['user-agent']=userAgent;
 if(accept)headers.accept=accept;
 const parent=dirname(destination);
 process.chdir(parent);
 if(process.cwd()!==parent)throw Error('临时目录已变化');
 if(directoryId){
  const current=await fs.stat('.',{bigint:true});
  if(String(current.dev)!==directoryId.dev||String(current.ino)!==directoryId.ino)throw Error('成员工作目录已变化');
 }
 const original=new URL(url);
 let target=original,response;
 for(let hop=0;;hop++){
  response=await open(target,signal,headers);
  if(!redirect||![301,302,303,307,308].includes(response.statusCode)||!response.headers.location)break;
  response.destroy();
  const next=new URL(response.headers.location,target);
  if(hop>=4||next.hostname!==original.hostname||next.port||next.username||next.password||!['http:','https:'].includes(next.protocol)||target.protocol==='https:'&&next.protocol!=='https:')throw Error('下载重定向超出允许范围');
  target=next;
 }
 if(fail&&response.statusCode>=400){response.destroy();throw Error('HTTP '+response.statusCode);}
 if(Number(response.headers['content-length'])>limit){response.destroy();throw Error('下载超过 '+limit/1048576+' MiB');}
 const stage=await fs.mkdtemp('.kteam-download-');
 const file=join(stage,'body');
 let bytes=0;
 try{
  const parts=[];
  const counter=new Transform({transform(chunk,_encoding,done){
   bytes+=chunk.length;
   if(bytes>limit){done(Error('下载超过 '+limit/1048576+' MiB'));return;}
   if(report||filters)parts.push(chunk);
   done(null,chunk);
  }});
  await pipeline(response,counter,createWriteStream(file,{mode:0o600,flags:'wx'}),{signal});
  await fs.link(file,basename(destination));
  const values={http_code:response.statusCode,response_code:response.statusCode,size_download:bytes,content_type:response.headers['content-type']??'',time_total:((Date.now()-started)/1000).toFixed(6)};
  const status=format.replace(/%\{(\w+)\}|\\n|%%/g,(match,key)=>key?String(values[key]??''):match==='%%'?'%':'\n');
  if(!report){
   process.stdout.write(status);
   if(filters){
    let output=Buffer.concat(parts,bytes);
    for(const [index,{tool,args}] of filters.entries()){
     const result=spawnSync(tool,args,{input:output,env:{},timeout:3000,maxBuffer:limit});
     if(result.error)throw result.error;
     if(result.status!==0&&!(tool==='/usr/bin/grep'&&result.status===1))throw Error('下载内容筛选失败');
     if(index===filters.length-1)process.exitCode=result.status;
     output=result.stdout;
    }
    process.stdout.write(output);
   }
   return;
  }
  console.log(report.statusPrefix+status);
  console.log(report.caption);
  // Project the response bytes, never reopen a workspace pathname after publication.
  const jq=spawnSync('/usr/bin/jq',['-L','/dev/null','-c',report.filter],{
   input:Buffer.concat(parts,bytes),env:{},timeout:3000,maxBuffer:limit,encoding:'utf8',
  });
  if(jq.error)throw jq.error;
  const preview=(jq.stdout+jq.stderr).trimEnd().split('\n').slice(0,report.lines).join('\n');
  if(preview)console.log(preview);
  if(jq.status!==0)throw Error('JSON 解析失败');
 }finally{await fs.rm(stage,{recursive:true,force:true});}
}
(async()=>{
 const input=JSON.parse(process.argv[1]);
 if(!Array.isArray(input))return download(input);
 for(const row of input){
  console.log(row.report.title);
  try{await download(row);}
  catch(error){console.error(row.report.errorPrefix+error.message);process.exitCode=1;}
 }
})().catch(error=>{console.error(error.message);process.exitCode=1;});
`;

// Keep this function self-contained. The worker applies the same grammar to every redirect.
export function spacePublicUrl(raw:string){
 if(raw.length>256||!/^https:\/\/(?:[a-z](?:[a-z0-9-]{0,30}[a-z0-9])?\.){1,5}[a-z]{2,16}(?:\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}(?:\.(?:html?|json|txt|xml|md|csv|rss))?){0,8}\/?$/.test(raw))return;
 let url:URL;
 try{url=new URL(raw);}catch{return;}
 if(url.href!==raw&&url.href!==raw+'/'||url.hostname.includes('xn--')||
    /\.(?:test|invalid|example|onion|arpa)$/.test(url.hostname)||
    /(?:^|\.)(?:localhost|localdomain|local|internal|intranet|lan|home|corp|private|metadata|nip\.io|sslip\.io|xip\.io|lvh\.me)(?:\.|$)/.test(url.hostname))return;
 // Dedicated API routes must still satisfy their own global policy.
 if(['api.github.com','api.fxtwitter.com','publish.x.com'].includes(url.hostname))return;
 if(/(?:admin|token|secret|passwd|password|credential|private|auth|signin|login|logout|signout|magic|invite|register|activate|redirect|subscribe|callback|webhook|payment|session|key|cookie|verify|reset|confirm|send|delete|remove|update|create|edit|upload|revoke|approve)/i.test(raw))return;
 return url.href;
}

export const publicApiReadWorker=publicHttpRequest+String.raw`
const spaceUrl=${spacePublicUrl.toString()};
const {url,timeout,filters,userAgent,accept,format,fail,openApiPaths,spaceRead,redirect,destination}=JSON.parse(process.argv[1]);
const fromShell=typeof fail==='boolean',started=Date.now();
const github=new URL(url).hostname==='api.github.com',service=github?'GitHub API':'公开 API';
const limit=2*1024*1024;
(async()=>{
 const original=new URL(url),signal=AbortSignal.timeout(timeout*1000);
 const headers={'user-agent':userAgent||'KTeam','accept':accept||(spaceRead?'*/*':github?'application/vnd.github+json':'application/json')};
 let target=original,response;
 for(let hop=0;;hop++){
  if(spaceRead&&(!spaceUrl(target.href)||target.origin!==original.origin))throw Error('公开读取地址超出允许范围');
  response=await open(target,signal,headers,spaceRead);
  if(!spaceRead||!redirect||![301,302,303,307,308].includes(response.statusCode)||!response.headers.location)break;
  response.destroy();
  const location=response.headers.location;
  if(hop>=4||!(location.startsWith('https://')?spaceUrl(location):/^\/(?!\/)/.test(location)&&spaceUrl(original.origin+location)))
   throw Error('公开读取重定向超出允许范围');
  target=new URL(location,target);
 }
 if(openApiPaths&&response.statusCode!==200){response.destroy();throw Error('OpenAPI HTTP '+response.statusCode);}
 if((github||!fromShell||fail)&&(response.statusCode<200||response.statusCode>=300)){
  response.destroy();
  const reset=Number(response.headers['x-ratelimit-reset']);
  const retry=response.headers['x-ratelimit-remaining']==='0'&&Number.isSafeInteger(reset)&&reset>0&&reset<1e10?
   '，匿名 API 配额已用完，重置时间 '+new Date(reset*1000).toISOString():'';
  throw Error(service+' HTTP '+response.statusCode+retry);
 }
 const parts=[];
 let bytes=0;
 try{
  if(Number(response.headers['content-length'])>limit)throw Error(service+' 响应超过 2 MiB');
  for await(const chunk of response){
   bytes+=chunk.length;
   if(bytes>limit)throw Error(service+' 响应超过 2 MiB');
   if(!spaceRead||destination!=='/dev/null')parts.push(chunk);
  }
 }finally{response.destroy();}
 let output=Buffer.concat(parts);
 if(openApiPaths){
  const paths=JSON.parse(output.toString('utf8')).paths;
  if(!paths||typeof paths!=='object'||Array.isArray(paths))throw Error('OpenAPI paths 无效');
  output=Buffer.from(Object.keys(paths).map(path=>path+'\n').join(''));
 }else if(!github&&!fromShell){try{JSON.parse(output.toString('utf8'));}catch{throw Error('公开 API 未返回有效 JSON');}}
 if(format){
  const values={http_code:response.statusCode,response_code:response.statusCode,size_download:bytes,content_type:response.headers['content-type']??'',time_total:((Date.now()-started)/1000).toFixed(6)};
  const status=format.replace(/%\{(\w+)\}|\\n|%%/g,(match,key)=>key?String(values[key]??''):match==='%%'?'%':'\n');
  output=Buffer.concat([output,Buffer.from(status)]);
 }
 for(const [i,{tool,args,mergeError}] of filters.entries()){
  // Duplicate stderr only when requested. The fixed command and all arguments remain separate argv.
  const argv=mergeError?['-c','exec "$@" 2>&1','filter',tool,...args]:args;
  const result=spawnSync(mergeError?'/bin/sh':tool,argv,{input:output,env:{},maxBuffer:limit,timeout:3000});
  if(result.error)throw result.error;
  if(result.status!==0&&!(tool==='/usr/bin/grep'&&result.status===1)&&!(mergeError&&i<filters.length-1))
   throw Error(service+' 输出筛选失败');
  output=result.stdout;
 }
 process.stdout.write(output);
})().catch(error=>{console.error(error.message);process.exitCode=1;});
`;
