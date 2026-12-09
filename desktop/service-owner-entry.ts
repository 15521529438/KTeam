import{fork,type ChildProcess}from'node:child_process';import{join,dirname}from'node:path';import{dataRoot,loadConfig,upstreamOptions,ensurePrivateRoot}from'../src/service/config.js';import{acquireOwner}from'../src/service/owner.js';import{readServicePlan,portOccupied}from'../src/runtime/managed-services.js';
import{managedServiceFetch,publishManagedPipes}from'../src/service/windows-service-transport.js';
import{setTimeout as delay}from'node:timers/promises';

async function waitForBroker(options:ReturnType<typeof upstreamOptions>,child:ChildProcess){
 const deadline=Date.now()+8000;
 while(Date.now()<deadline&&child.exitCode===null&&child.signalCode===null){
  try{
   const response=await managedServiceFetch(options,'broker','/rooms/workspace-protocol',{
    headers:{'x-intent-broker-room-token':options.brokerToken!},signal:AbortSignal.timeout(800),
   });
   await response.body?.cancel();
   if(response.ok)return;
  }catch{/* The Broker can still be opening its database. */}
  await delay(100);
 }
 throw Object.assign(Error('Broker pipe failed to become ready'),{code:'managed_broker_pipe_unavailable'});
}

async function main(){const root=dataRoot(),config=loadConfig(root),plan=readServicePlan(config.managedServiceConfig!),lockRoot=join(root,'services','owner');ensurePrivateRoot(lockRoot);const owner=acquireOwner(lockRoot),children:ChildProcess[]=[];let stopping=false;
 const stop=()=>{if(stopping)return;stopping=true;for(const child of children)if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');const timer=setTimeout(()=>{for(const child of children)if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');owner.release();},2500);timer.unref();};process.once('SIGTERM',stop);process.once('SIGINT',stop);process.once('disconnect',stop);
 const options=upstreamOptions(config);
 if(options.windowsServiceFile)await publishManagedPipes(options.windowsServiceFile);
 try{
  for(const name of ['broker','kswarm'] as const){
   const url=name==='broker'?options.brokerUrl:options.kswarmUrl;
   if(!options.windowsServiceFile&&await portOccupied(url))continue;
   const part=plan[name];
   const env:NodeJS.ProcessEnv={...process.env,...part.env,ELECTRON_RUN_AS_NODE:'1',KTEAM_SERVICE_NAME:name,KTEAM_MANAGED_PIPE_FILE:options.windowsServiceFile};
   delete env.NODE_OPTIONS;
   if(name==='broker')env.INTENT_BROKER_REPO_ROOT=join(dirname(process.argv[1]!),'services','intent-broker');
   const child=fork(join(dirname(process.argv[1]!),'service-child.cjs'),[],{cwd:part.cwd,execArgv:[],env,stdio:['ignore','inherit','inherit','ipc']});
   children.push(child);
   child.once('error',stop);
   child.once('exit',()=>{if(!stopping)stop();if(children.every(c=>c.exitCode!==null||c.signalCode!==null)){owner.release();process.exitCode=stopping?0:1;}});
   if(name==='broker'&&options.windowsServiceFile)await waitForBroker(options,child);
  }
 }catch(error){stop();throw error;}
 if(!children.length)owner.release();}
void main().catch(error=>{if(error?.code!=='host_already_running')process.stderr.write(JSON.stringify({event:'managed_services_failed',code:error?.code??'startup_failed'})+'\n');process.exitCode=error?.code==='host_already_running'?0:1;});
