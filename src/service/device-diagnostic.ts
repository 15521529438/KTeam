import {basename,isAbsolute,join} from 'node:path';

const cli='iphone-control';
const isDeviceCli=(name:string)=>name===cli||isAbsolute(name)&&basename(name)===cli;

/** The supported release's default CLI only sends inventory requests for these arguments. */
export function deviceDiagnosticArguments(name:string,args:readonly string[]){
 if(process.platform!=='darwin'||process.arch!=='arm64'||!isDeviceCli(name))return;
 switch(args.join(' ')){
  case '--version': if(args.length===1)return ['--version']; break;
  case '--help': if(args.length===1)return ['--help']; break;
  case 'devices': if(args.length===1)return ['devices']; break;
  case 'wifi': if(args.length===1)return ['wifi','list']; break;
  case 'wifi list':
  case 'wifi status': if(args.length===2&&args[0]==='wifi')return ['wifi','list']; break;
  case 'wifi --help': if(args.length===2&&args[0]==='wifi')return ['wifi','--help']; break;
 }
}

export function deviceWifiChange(name:string,args:readonly string[]){
 const [area,action,target,...extra]=args;
 if(!isDeviceCli(name)||area!=='wifi'||(action!=='on'&&action!=='off'))return;
 return {action,target:target&&extra.length===0&&/^(?:[a-f0-9]{8}-[a-f0-9]{16}|[a-f0-9]{40})$/i.test(target)?target:undefined};
}

export function deviceDiagnosticPath(name:string,home:string){
 const expected=join(home,'.local','bin',cli);
 return name===cli||name===expected?expected:undefined;
}

export const deviceDiagnosticWorker=String.raw`
const {createHash}=require('node:crypto');
const {closeSync,constants,fstatSync,lstatSync,mkdtempSync,openSync,readSync,realpathSync,rmSync,writeFileSync}=require('node:fs');
const {spawnSync}=require('node:child_process');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {source,home,query}=JSON.parse(process.argv[1]);
// SHA-256 of the executable from the reviewed macOS arm64 release, v0.3.8.
const expected='a68efe6095ec4d370062dacb86046b9074e92cd9fdca17c7a1799cd65fb11ba1';
const size=27713120;
let stage;
try{
 const fd=openSync(source,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 let bytes;
 try{
  const info=fstatSync(fd);
  if(!info.isFile()||info.uid!==process.getuid()||info.nlink!==1||(info.mode&0o022)!==0||info.size!==size)
   throw Error('本机设备工具未经核验');
  bytes=Buffer.alloc(size);
  for(let offset=0;offset<size;){
   const length=readSync(fd,bytes,offset,size-offset,null);
   if(!length)throw Error('本机设备工具已变化');
   offset+=length;
  }
 }finally{closeSync(fd);}
 if(createHash('sha256').update(bytes).digest('hex')!==expected)
  throw Error('本机设备工具的版本未通过只读核验');
 stage=mkdtempSync(join(tmpdir(),'kteam-device-diagnostic-'));
 const binary=join(stage,'iphone-control');
 writeFileSync(binary,bytes,{flag:'wx',mode:0o700});
 const dataDir=join(home,'.local','share','iphone-control'),socket=join(dataDir,'ctl.sock');
 if(query[0]==='devices'||query[1]==='list'){
  const info=lstatSync(socket);
  if(!info.isSocket()||info.uid!==process.getuid()||realpathSync(dataDir)!==dataDir)
   throw Error('本机设备服务的身份未通过核验');
 }
 const result=spawnSync(binary,['--data-dir',dataDir,'--socket',socket,...query],{
  cwd:stage,env:{HOME:home,PATH:'/usr/bin:/bin'},stdio:['ignore','pipe','pipe'],
  maxBuffer:64*1024,timeout:8000,killSignal:'SIGKILL',
 });
 if(result.error)throw Error('本机设备状态查询超时或响应超过限制');
 if(query[1]==='list'&&result.status===0)
  process.stdout.write('下列设备已启用无线控制，连接状态 offline 表示该设备当前离线。\n');
 process.stdout.write(result.stdout??'');
 process.stderr.write(result.stderr??'');
 process.exitCode=result.status??1;
}catch(error){console.error(error.message);process.exitCode=1;}
finally{if(stage)rmSync(stage,{recursive:true,force:true});}
`;
