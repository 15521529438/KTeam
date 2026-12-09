import https from 'node:https';
import { X509Certificate } from 'node:crypto';
import { Readable } from 'node:stream';
import { dirname, join } from 'node:path';
import { privateRead } from './config.js';
import { KTeamError } from '../errors.js';
import { isWindowsPipe, pipeRequestOptions, publishWindowsDescriptor, windowsCertificate, windowsPipe } from './windows-transport.js';

export type ServiceName = 'broker' | 'kswarm';
export type ServiceTransport = {brokerUrl:string;kswarmUrl:string;windowsServiceFile?:string};
type ManagedPipes = {
 version: 1; broker:string; kswarm:string; ca:string; pfx:string; passphrase:string;
};

export function windowsServiceFile(plan:string) {
 return join(dirname(plan),'pipe-endpoints.json');
}

/** Only the service owner can publish a generation. The private ACL protects the client key. */
export async function publishManagedPipes(file:string) {
 const {pfx, ca, passphrase}=windowsCertificate();
 const endpoints:ManagedPipes={version:1,broker:windowsPipe('broker'),kswarm:windowsPipe('kswarm'),ca,pfx:pfx.toString('base64'),passphrase};
 await publishWindowsDescriptor(file,endpoints);
 return endpoints;
}

export function readManagedPipes(file:string):ManagedPipes {
 const data=JSON.parse(privateRead(file));
 if(data?.version!==1||!isWindowsPipe(data.broker,'broker')||!isWindowsPipe(data.kswarm,'kswarm')||
    typeof data.ca!=='string'||typeof data.pfx!=='string'||typeof data.passphrase!=='string'||
    !/^[a-f0-9]{64}$/i.test(data.passphrase)) {
  throw new KTeamError('managed_service_pipe_invalid',503);
 }
 try{if(!new X509Certificate(data.ca).ca)throw new Error('certificate authority required');}
 catch{throw new KTeamError('managed_service_pipe_invalid',503);}
 return data;
}

export function pipeTlsIdentity(pipes:ManagedPipes) {
 return {pfx:Buffer.from(pipes.pfx,'base64'),passphrase:pipes.passphrase,ca:pipes.ca,minVersion:'TLSv1.2' as const,rejectUnauthorized:true};
}

export function managedPipeRequestOptions(pipes:ManagedPipes,service:ServiceName) {
 return {...pipeRequestOptions(pipes[service],pipes.ca),...pipeTlsIdentity(pipes),port:undefined};
}

export function pipeFetch(pipes:ManagedPipes,service:ServiceName,url:URL,init:RequestInit={}) {
 const body=init.body;
 if(body!=null&&typeof body!=='string')throw new KTeamError('managed_service_body_invalid');
 const headers=new Headers(init.headers);
 if(body!=null)headers.set('content-length',String(Buffer.byteLength(body)));
 return new Promise<Response>((resolve,reject)=>{
  const request=https.request({
   ...managedPipeRequestOptions(pipes,service),
   path:url.pathname+url.search, method:init.method, headers:Object.fromEntries(headers.entries()),
   signal:init.signal??AbortSignal.timeout(10_000),
  },response=>{
   const status=response.statusCode??502;
   if([301,302,303,307,308].includes(status)&&response.headers.location){
    response.destroy();
    reject(new KTeamError('managed_service_redirect_refused'));
    return;
   }
   const responseHeaders=new Headers();
   for(let i=0;i<response.rawHeaders.length;i+=2)responseHeaders.append(response.rawHeaders[i]!,response.rawHeaders[i+1]!);
   const noBody=init.method==='HEAD'||[204,205,304].includes(status);
   if(noBody)response.resume();
   resolve(new Response(noBody?null:Readable.toWeb(response) as ReadableStream<Uint8Array>,{status,headers:responseHeaders}));
  });
  request.once('error',reject);
  request.end(body??undefined);
 });
}

export function managedServiceFetch(options:ServiceTransport,service:ServiceName,route:string,init:RequestInit) {
 const base=new URL(service==='broker'?options.brokerUrl:options.kswarmUrl);
 const url=new URL(route,base);
 if(url.origin!==base.origin)throw new KTeamError('managed_service_origin_invalid');
 return options.windowsServiceFile?pipeFetch(readManagedPipes(options.windowsServiceFile),service,url,init):fetch(url,init);
}
