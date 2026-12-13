import {spawn} from 'node:child_process';
import {powershellPath} from '../../src/runtime/platform-process.js';

export async function holdFileWithoutDeleteSharing(path:string){
 const script=String.raw`$ErrorActionPreference='Stop';$path=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()));$f=[IO.FileStream]::new($path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::ReadWrite);try{[Console]::WriteLine('locked');[void][Console]::ReadLine()}finally{$f.Dispose()}`;
 const child=spawn(powershellPath(),['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{stdio:['pipe','pipe','pipe'],windowsHide:true});
 let output='',errors='';child.stdin.on('error',()=>{});child.stderr.on('data',b=>errors+=b);
 const exited=new Promise<void>(resolve=>child.once('close',()=>resolve()));
 try{await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('file_lock_start_timeout:'+errors)),15000);child.once('error',e=>{clearTimeout(timer);reject(e);});child.once('exit',()=>{clearTimeout(timer);if(!output.includes('locked'))reject(Error('file_lock_exited:'+errors));});child.stdout.on('data',b=>{output+=b;if(output.includes('locked')){clearTimeout(timer);resolve();}});child.stdin.write(Buffer.from(path,'utf8').toString('base64')+'\n');});}
 catch(error){child.kill();await exited;throw error;}
 let released:Promise<void>|undefined;return {release:()=>released??=(async()=>{child.stdin.end('\n');await exited;})()};
}
