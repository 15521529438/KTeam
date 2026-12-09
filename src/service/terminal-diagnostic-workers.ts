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
async function open(target,signal,headers){
 const addresses=await lookup(target.hostname,{all:true});
 const selected=addresses.find(({address,family})=>family===4?!v4.check(address):family===6&&v6.check(address,'ipv6')&&!specialV6.check(address,'ipv6'))??tunnelAddress(target,addresses);
 if(!selected)throw Error('下载地址不是公开网络地址');
 return new Promise((resolve,reject)=>{
  const request=target.protocol==='https:'?secure:plain;
  request(target,{signal,headers,autoSelectFamily:false,lookup:(_host,_options,callback)=>callback(null,selected.address,selected.family)},resolve).on('error',reject).end();
 });
}
`;

export const publicDownloadWorker=publicHttpRequest+String.raw`
const {createWriteStream,promises:fs}=require('node:fs');
const {dirname,basename,join}=require('node:path');
const {pipeline}=require('node:stream/promises');
const {Transform}=require('node:stream');
const {url,destination,redirect,fail,timeout,format}=JSON.parse(process.argv[1]);
const signal=AbortSignal.timeout(timeout*1000),started=Date.now(),limit=64*1024*1024;
(async()=>{
 const original=new URL(url);
 let target=original,response;
 for(let hop=0;;hop++){
  response=await open(target,signal);
  if(!redirect||![301,302,303,307,308].includes(response.statusCode)||!response.headers.location)break;
  response.destroy();
  const next=new URL(response.headers.location,target);
  if(hop>=4||next.hostname!==original.hostname||next.port||next.username||next.password||!['http:','https:'].includes(next.protocol)||target.protocol==='https:'&&next.protocol!=='https:')throw Error('下载重定向超出允许范围');
  target=next;
 }
 if(fail&&response.statusCode>=400){response.destroy();throw Error('HTTP '+response.statusCode);}
 if(Number(response.headers['content-length'])>limit){response.destroy();throw Error('下载超过 64 MiB');}
 const parent=dirname(destination);
 process.chdir(parent);
 if(process.cwd()!==parent){response.destroy();throw Error('临时目录已变化');}
 const stage=await fs.mkdtemp('.kteam-download-');
 const file=join(stage,'body');
 let bytes=0;
 try{
  const counter=new Transform({transform(chunk,_encoding,done){bytes+=chunk.length;done(bytes>limit?Error('下载超过 64 MiB'):null,chunk);}});
  await pipeline(response,counter,createWriteStream(file,{mode:0o600,flags:'wx'}),{signal});
  await fs.link(file,basename(destination));
  const values={http_code:response.statusCode,response_code:response.statusCode,size_download:bytes,content_type:response.headers['content-type']??'',time_total:((Date.now()-started)/1000).toFixed(6)};
  process.stdout.write(format.replace(/%\{(\w+)\}|\\n|%%/g,(match,key)=>key?String(values[key]??''):match==='%%'?'%':'\n'));
 }finally{await fs.rm(stage,{recursive:true,force:true});}
})().catch(error=>{console.error(error.message);process.exitCode=1;});
`;

export const publicGitHubReadWorker=publicHttpRequest+String.raw`
const {url,timeout,jq,textFilters,head}=JSON.parse(process.argv[1]);
const limit=2*1024*1024;
function truncate(output){
 if(!head)return output;
 if(head.unit==='-c'||head.limit===0)return output.subarray(0,head.limit);
 let index=-1;
 for(let line=0;line<head.limit;line++){
  index=output.indexOf(10,index+1);
  if(index<0)return output;
 }
 return output.subarray(0,index+1);
}
(async()=>{
 const response=await open(new URL(url),AbortSignal.timeout(timeout*1000),{
  'user-agent':'KTeam','accept':'application/vnd.github+json',
 });
 if(response.statusCode<200||response.statusCode>=300){
  response.destroy();
  const reset=Number(response.headers['x-ratelimit-reset']);
  const retry=response.headers['x-ratelimit-remaining']==='0'&&Number.isSafeInteger(reset)&&reset>0&&reset<1e10?
   '，匿名 API 配额已用完，重置时间 '+new Date(reset*1000).toISOString():'';
  throw Error('GitHub API HTTP '+response.statusCode+retry);
 }
 const parts=[];
 let bytes=0;
 try{
  if(Number(response.headers['content-length'])>limit)throw Error('GitHub API 响应超过 2 MiB');
  for await(const chunk of response){
   bytes+=chunk.length;
   if(bytes>limit)throw Error('GitHub API 响应超过 2 MiB');
   parts.push(chunk);
  }
 }finally{response.destroy();}
 let output=Buffer.concat(parts,bytes);
 if(jq){
  const flags=jq.raw?['-r']:[];
  const result=spawnSync('/usr/bin/jq',['-L','/dev/null',...flags,jq.filter],{
   input:output,env:{},maxBuffer:limit,timeout:3000,
  });
  if(result.error?.code==='ENOENT')throw Error('系统 jq 不可用');
  if(result.status!==0||result.error)throw Error('GitHub API JSON 处理失败');
  output=result.stdout;
 }
 for(const {tool,args,allowNoMatches} of textFilters){
  const result=spawnSync(tool,args,{input:output,env:{},maxBuffer:limit,timeout:3000});
  if(result.error||result.status!==0&&!(result.status===1&&allowNoMatches))throw Error('GitHub API 输出筛选失败');
  output=result.stdout;
 }
 process.stdout.write(truncate(output));
})().catch(error=>{console.error(error.message);process.exitCode=1;});
`;
