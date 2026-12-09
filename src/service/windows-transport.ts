import https from 'node:https';
import {checkServerIdentity} from 'node:tls';
import http from 'node:http';
import {join} from 'node:path';
import {writeFileSync,renameSync,unlinkSync,lstatSync,existsSync} from 'node:fs';
import {randomUUID,X509Certificate} from 'node:crypto';
import {privateRead,socketPath} from './config.js';
import {KTeamError} from '../errors.js';
import {parseDataJson} from '../protocol/json.js';
import {windowsPowerShell} from './windows-security.js';

// This ephemeral, per-host trust anchor is never installed in an OS certificate store.
// BoringSSL (Electron) requires CA basic constraints and certificate-signing key usage,
// even though Node/OpenSSL also accepts the old self-signed leaf as an explicit CA.
const certificateScript=String.raw`
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$rsa=[System.Security.Cryptography.RSACryptoServiceProvider]::new(2048)
$rsa.PersistKeyInCsp=$false
try {
 $request=[System.Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=localhost',$rsa,[System.Security.Cryptography.HashAlgorithmName]::SHA256,[System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
 $request.CertificateExtensions.Add(([System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($true,$true,0,$true)))
 $request.CertificateExtensions.Add(([System.Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new(([System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::KeyCertSign -bor [System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::DigitalSignature -bor [System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::KeyEncipherment),$true)))
 $eku=[System.Security.Cryptography.OidCollection]::new()
 [void]$eku.Add(([System.Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.1')))
 [void]$eku.Add(([System.Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.2')))
 $request.CertificateExtensions.Add(([System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($eku,$false)))
 [byte[]]$san=0x30,0x11,0x82,0x09,0x6c,0x6f,0x63,0x61,0x6c,0x68,0x6f,0x73,0x74,0x87,0x04,0x7f,0,0,1
 $request.CertificateExtensions.Add(([System.Security.Cryptography.X509Certificates.X509Extension]::new('2.5.29.17',$san,$false)))
 $cert=$request.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-5),[DateTimeOffset]::UtcNow.AddDays(30))
 try {
  $password=[Guid]::NewGuid().ToString('N')+[Guid]::NewGuid().ToString('N')
  $pfx=[Convert]::ToBase64String($cert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Pfx,$password))
  $der=[Convert]::ToBase64String($cert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Cert))
  [Console]::Write(('{{"pfx":"{0}","password":"{1}","certificate":"{2}"}}' -f $pfx,$password,$der))
 } finally {$cert.Dispose()}
} finally {$rsa.Dispose()}
`;
export const windowsEndpointPath=(root:string)=>join(root,'host-endpoint.json');
type PipeRole='host'|'broker'|'kswarm';
const pipePrefix=(role:PipeRole)=>'\\\\.\\pipe\\kteam-'+role+'-';
export const windowsPipe=(role:PipeRole)=>pipePrefix(role)+randomUUID().replace(/-/g,'');
export function isWindowsPipe(value:unknown,role:PipeRole):value is string{
 const prefix=pipePrefix(role);
 return typeof value==='string'&&value.startsWith(prefix)&&/^[a-f0-9]{32}$/.test(value.slice(prefix.length));
}
export function windowsCertificate(){
 try{const data=JSON.parse(windowsPowerShell(certificateScript));const cert=new X509Certificate(Buffer.from(data.certificate,'base64'));return {pfx:Buffer.from(data.pfx,'base64'),passphrase:String(data.password),ca:cert.toString()};}catch{throw new KTeamError('windows_tls_unavailable',503);}
}
export async function publishWindowsDescriptor(path:string,value:unknown){
 const temporary=path+'.'+randomUUID();
 try{
  writeFileSync(temporary,JSON.stringify(value),{flag:'wx',mode:0o600});
  // Windows ACL readers may briefly open the old descriptor without FILE_SHARE_DELETE.
  // Retry only a known failed atomic rename; never unlink the old endpoint as a fallback.
  const deadline=Date.now()+1500;
  for(;;){
   if(existsSync(path)&&!lstatSync(path).isFile())throw new KTeamError('host_endpoint_occupied');
   try{renameSync(temporary,path);return;}catch(error){
    const code=(error as NodeJS.ErrnoException).code;
    if(process.platform!=='win32'||!['EPERM','EACCES','EBUSY'].includes(code??'')||Date.now()>=deadline)throw error;
    await new Promise(resolve=>setTimeout(resolve,25));
   }
  }
 }finally{if(existsSync(temporary))unlinkSync(temporary);}
}
export async function publishWindowsEndpoint(root:string,pipe:string,ca:string,epoch:number){
 if(!isWindowsPipe(pipe,'host'))throw new KTeamError('host_endpoint_invalid');
 await publishWindowsDescriptor(windowsEndpointPath(root),{version:2,pipe,ca,epoch});
}
export function readWindowsEndpoint(root:string){
 const value=parseDataJson(privateRead(windowsEndpointPath(root)),64*1024) as any;
 if(value?.version===1)throw Object.assign(new Error('Previous Windows TCP endpoint'),{code:'ENOENT'});
 if(!value||Object.keys(value).some(key=>!['version','pipe','ca','epoch'].includes(key))||value.version!==2||!isWindowsPipe(value.pipe,'host')||!Number.isSafeInteger(value.epoch)||value.epoch<1||typeof value.ca!=='string'||Buffer.byteLength(value.ca)>16384)throw new KTeamError('host_endpoint_invalid');
 try{new X509Certificate(value.ca);}catch{throw new KTeamError('host_endpoint_invalid');}
 return value as {version:2;pipe:string;ca:string;epoch:number};
}
export function pipeRequestOptions(socketPath:string,ca:string){
 return {socketPath,ca,host:'localhost',hostname:'localhost',servername:'localhost',checkServerIdentity,rejectUnauthorized:true,minVersion:'TLSv1.2' as const,agent:false as const,createConnection:undefined};
}
/** Authenticate the IPC listener before sending any token. */
export function localRequest(root:string,options:http.RequestOptions,callback:(response:http.IncomingMessage)=>void){
 if(process.platform==='win32'){const endpoint=readWindowsEndpoint(root);return https.request({...options,...pipeRequestOptions(endpoint.pipe,endpoint.ca),port:undefined},callback);}
 return http.request({...options,socketPath:socketPath(root),agent:false},callback);
}
