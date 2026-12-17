import {execFile} from 'node:child_process';
import {accessSync,constants,realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {delimiter,join} from 'node:path';
import {promisify} from 'node:util';
import {assessAssistWrite} from './assist-write-capability.js';

export type CuaControlAction = 'inspect' | 'enable' | 'disable' | 'install';
export type CuaReadiness = 'ready' | 'driver-missing' | 'permissions-missing' | 'unverified' | 'driver-unavailable';
export interface CuaStatus {
 readiness:CuaReadiness;
 accessibility:boolean|null;
 screenRecording:boolean|null;
}

export interface CuaDriverVersions {
 currentVersion:string|null;
 updateVersion:string|null;
 updateChecked:boolean;
}

const exec=promisify(execFile);
const unknownPermissions={accessibility:null,screenRecording:null};
const pathDirectories=()=>(process.env.PATH??'').split(delimiter).filter(Boolean);

function driverIn(directories:string[]){
 for(const dir of directories){
  const candidate=join(dir,'cua-driver');
  try{accessSync(candidate,constants.X_OK);return candidate;}catch{}
 }
 return '';
}

export function findCuaDriver(){
 return process.platform==='darwin'?driverIn([join(homedir(),'.local/bin'),'/usr/local/bin','/opt/homebrew/bin',...pathDirectories()]):'';
}

const driverVersionPattern=/^v?(\d+\.\d+\.\d+(?:-[0-9a-z.-]+)?(?:\+[0-9a-z.-]+)?)$/i;
const parseDriverVersion=(value:unknown)=>typeof value==='string'&&value.length<=80?driverVersionPattern.exec(value)?.[1]??null:null;

export async function readCuaDriverVersions(driver:string,refresh=false):Promise<CuaDriverVersions>{
 const unavailable={currentVersion:null,updateVersion:null,updateChecked:false};
 if(!driver)return unavailable;
 const checkArgs=['check-update','--json'];
 if(refresh)checkArgs.push('--no-cache');
 const run=(args:string[],timeout:number)=>{
  const js=/\.(?:[cm]?js)$/i.test(driver);
  return exec(js?process.execPath:driver,js?[driver,...args]:args,{timeout,maxBuffer:64*1024}).then(result=>result.stdout.trim()).catch(()=>null);
 };
 const [versionOutput,updateOutput]=await Promise.all([run(['--version'],2000),run(checkArgs,8000)]);
 const currentVersion=parseDriverVersion(versionOutput?.replace(/^cua-driver(?:-rs)?[ \t]+/i,''));
 const current={...unavailable,currentVersion};
 if(!currentVersion||!updateOutput)return current;
 try{
  const report=JSON.parse(updateOutput);
  const latest=parseDriverVersion(report?.latest_version);
  if(report?.error!=null||parseDriverVersion(report?.current_version)!==currentVersion||!latest||typeof report.update_available!=='boolean')return current;
  if(report.update_available&&latest===currentVersion)return current;
  return {currentVersion,updateVersion:report.update_available?latest:null,updateChecked:true};
 }catch{return current;}
}

export function parseCuaPermissions(output:string){
 try{
  const report=JSON.parse(output);
  if(report?.source?.bundle_id!=='com.trycua.driver'||report.source.disclaim_env!==false)return unknownPermissions;
  return {
   accessibility:typeof report.accessibility==='boolean'?report.accessibility:null,
   screenRecording:typeof report.screen_recording==='boolean'?report.screen_recording:null,
  };
 }catch{return unknownPermissions;}
}

export async function inspectCuaDriver(driver:string,config:{command:string;args:string[]}):Promise<CuaStatus>{
 if(!driver)return {readiness:'driver-missing',...unknownPermissions};
 // Only probe the discovered driver. A saved custom launch command can be a wrapper.
 const command=config.command==='cua-driver'?driverIn(pathDirectories()):config.command||driver;
 let permissions;
 try{
  if(config.args.length!==1||config.args[0]!=='mcp'||realpathSync(command)!==realpathSync(driver))return {readiness:'unverified',...unknownPermissions};
  const result=await exec(driver,['permissions','status','--json'],{timeout:5000,maxBuffer:64*1024});
  permissions=parseCuaPermissions(result.stdout);
 }catch{return {readiness:'unverified',...unknownPermissions};}
 if(permissions.accessibility===false||permissions.screenRecording===false)return {readiness:'permissions-missing',...permissions};
 if(permissions.accessibility!==true||permissions.screenRecording!==true)return {readiness:'unverified',...permissions};

 try{
  await inspectCuaCatalog(command);
  return {readiness:'ready',...permissions};
 }catch{return {readiness:'driver-unavailable',...permissions};}
}

async function inspectCuaCatalog(command:string){
 const {sharedRuntime}=await import('../runtime/native.js');
 const core=await sharedRuntime();
 const connection=await core.createMcpClientConnection('kteam-cua-readiness',{type:'stdio',command,args:['mcp']},{startupSignal:AbortSignal.timeout(6000)});
 try{
  const catalog=await connection.client.listTools(undefined,{timeout:5000});
  core.selectMacosCuaAbiProfile(core.macosCuaCatalog(catalog.tools));
  return assessAssistWrite(catalog.tools);
 }finally{await connection.close();}
}

// Probe only the driver tool descriptions, without enumerating windows or reading content.
export async function probeAssistWrite(){
 const command=findCuaDriver();
 if(command)try{return await inspectCuaCatalog(command);}catch{}
 return assessAssistWrite([]);
}
