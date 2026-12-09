import assert from 'node:assert/strict';
import {fork, type ChildProcess} from 'node:child_process';
import {rmSync} from 'node:fs';
import https from 'node:https';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {initStandalone, ownServicesReady} from '../src/runtime/managed-services.js';
import {loadConfig, upstreamOptions} from '../src/service/config.js';
import {readManagedPipes, managedServiceFetch} from '../src/service/windows-service-transport.js';
import {privateTempDir} from './helpers/private-temp.js';

test('Windows bundled services reconnect over authenticated pipes and rotate them when the owner restarts',{
 skip:process.platform!=='win32',timeout:120_000,
},async()=>{
 const root=privateTempDir(join(tmpdir(),'kteam-windows-pipes-'));
 const owners:ChildProcess[]=[];
 const log:string[]=[];
 const stop=async(child:ChildProcess)=>{
  if(child.exitCode!==null||child.signalCode!==null)return;
  const exited=new Promise<void>(done=>child.once('exit',()=>done()));
  if(child.connected)child.disconnect();
  const timer=setTimeout(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();},5000).unref();
  try{await exited;}finally{clearTimeout(timer);}
 };
 try{
  await initStandalone(root);
  const options=upstreamOptions(loadConfig(root));
  const start=()=> {
   const child=fork(resolve('build/service-owner.cjs'),[],{silent:true,execArgv:[],env:{...process.env,KTEAM_DATA_DIR:root}});
   owners.push(child);
   for(const stream of [child.stdout,child.stderr])stream?.on('data',chunk=>{log.push(String(chunk));if(log.length>24)log.shift();});
   return child;
  };
  const ready=async(child:ChildProcess)=>{
   const deadline=Date.now()+30_000;
   while(Date.now()<deadline&&child.exitCode===null&&child.signalCode===null){
    if(await ownServicesReady(options)){
     try{
      const response=await managedServiceFetch(options,'kswarm','/health',{signal:AbortSignal.timeout(2000)});
      const health=await response.json() as {brokerConnected?:boolean};
      if(health.brokerConnected)return readManagedPipes(options.windowsServiceFile!);
     }catch{/* The WebSocket can reconnect after the service is listening. */}
    }
    await delay(200);
   }
   assert.fail('Managed Windows services did not come online: '+log.join('').slice(-4000));
  };
  const first=start();
  const pipes=await ready(first);
  await assert.rejects(new Promise<number>((accept,reject)=>{
   const request=https.get({socketPath:pipes.kswarm,path:'/health',ca:pipes.ca,servername:'localhost',agent:false,signal:AbortSignal.timeout(2000)},response=>{
    response.resume();accept(response.statusCode!);
   });
   request.once('error',reject);
  }),{code:/CERTIFICATE_REQUIRED|CERTIFICATE|ECONNRESET/});
  await stop(first);
  const second=start();
  const replacement=await ready(second);
  assert.notEqual(replacement.broker,pipes.broker);
  assert.notEqual(replacement.kswarm,pipes.kswarm);
  assert.notEqual(replacement.ca,pipes.ca);
 } finally {
  for(const owner of owners)await stop(owner);
  rmSync(root,{recursive:true,force:true,maxRetries:8,retryDelay:250});
 }
});
