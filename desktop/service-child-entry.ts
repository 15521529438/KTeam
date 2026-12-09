import{Server}from'node:net';import{dirname,join}from'node:path';import{pathToFileURL}from'node:url';
import{useManagedServicePipes}from'./windows-managed-service-io.js';
process.once('disconnect',()=>process.kill(process.pid,'SIGTERM'));
const name=process.env.KTEAM_SERVICE_NAME,entry=name==='broker'?'intent-broker/src/runtime/start-broker-app.js':name==='kswarm'?'kswarm/src/server/index.js':undefined;if(!entry)throw Error('managed_service_unknown');
const pipeFile=process.env.KTEAM_MANAGED_PIPE_FILE;
const pipe=process.platform==='win32'&&pipeFile?useManagedServicePipes(pipeFile,name as 'broker'|'kswarm'):undefined;
const servicePort=Number(process.env[name==='broker'?'PORT':'KSWARM_PORT']);
// Installations that use pipes must not silently fall back to a TCP listener.
const listen=Server.prototype.listen;
Server.prototype.listen=function(...args:any[]){
 if(pipe){
  const requestedPort=typeof args[0]==='number'?args[0]:args[0]?.port;
  if(requestedPort!==servicePort)throw Error('managed_service_unexpected_bind');
  this.once('listening',()=>process.stdout.write(JSON.stringify({event:'managed_service_listening',service:name,transport:'named-pipe'})+'\n'));
  args=[pipe,...args.slice(1).filter(value=>typeof value!=='string')];
 }
 else if(typeof args[0]==='number')args=[{port:args[0],host:'127.0.0.1'},...args.slice(1)];
 return Reflect.apply(listen,this,args);
};
const target=join(dirname(process.argv[1]!),'services',entry);
// KTeam talks to the broker over loopback HTTP. The extra local socket is a unix-socket path; Windows cannot listen on it.
function brokerSocket(){return process.platform==='win32'?null:process.env.INTENT_BROKER_SOCKET_PATH??null;}process.argv[1]=target;
void (async()=>{const module=await import(pathToFileURL(target).href);if(name==='broker'){const app=await module.startBrokerApp({socketPath:brokerSocket(),syncAgentBridges:async()=>[],refreshPersistedAgentSessions:async()=>{},persistedSessionRefreshIntervalMs:0,createCodexResumeDiscoveryRuntime:()=>({async start(){},async stop(){}})});let stopping=false;const close=()=>{if(stopping)return;stopping=true;void app.close().then(()=>process.disconnect?.());};process.once('SIGTERM',close);process.once('SIGINT',close);}})().catch(()=>{process.stderr.write('managed_service_failed\n');process.exitCode=1;process.disconnect?.();});
