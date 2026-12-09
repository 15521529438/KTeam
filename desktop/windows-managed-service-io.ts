import http from 'node:http';
import https from 'node:https';
import {syncBuiltinESMExports} from 'node:module';
import {managedPipeRequestOptions, pipeFetch, pipeTlsIdentity, readManagedPipes, type ServiceName} from '../src/service/windows-service-transport.js';

/** Use the pinned servers' existing HTTP/WS protocols over the owner-authenticated local pipe.
 * This adapter runs only in a dedicated managed service child, before the upstream entry is imported. */
export function useManagedServicePipes(file:string, service:ServiceName) {
 const pipes=readManagedPipes(file);
 const tls=pipeTlsIdentity(pipes);
 // Keep the upstream's request and upgrade handlers verbatim.
 const createServer:typeof http.createServer=(...args:any[])=>{
  const [options,listener]=typeof args[0]==='function'?[{},args[0]]:args;
  return https.createServer({...options,...tls,requestCert:true},listener);
 };
 http.createServer=createServer;

 if(service==='kswarm'){
  const broker=new URL(process.env.BROKER_URL!);
  const fetchOutside=globalThis.fetch;
  globalThis.fetch=async(input,init)=>{
   const url=input instanceof Request?new URL(input.url):new URL(input);
   if(url.origin!==broker.origin)return fetchOutside(input,init);
   if(input instanceof Request)throw new Error('managed_broker_request_invalid');
   return pipeFetch(pipes,'broker',url,init);
  };
  const requestOutside=http.request;
  // The pinned Broker client constructs WS with the logical origin and delegates to node:http.
  http.request=((...args:any[])=>{
   const opts=args[0] as http.RequestOptions|undefined;
   const route=opts?.path;
   if(opts&&opts.host===broker.hostname&&String(opts.port)===broker.port&&
      (route==='/ws'||route?.startsWith('/ws?'))&&
      String((opts.headers as http.OutgoingHttpHeaders|undefined)?.Upgrade??'').toLowerCase()==='websocket'){
    return https.request({...opts,...managedPipeRequestOptions(pipes,'broker'),protocol:'https:'},args[1]);
   }
   return Reflect.apply(requestOutside,http,args);
  }) as typeof http.request;
 }
 syncBuiltinESMExports();
 return pipes[service];
}
