import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import type {SystemPreferences} from 'electron';
import type {PointSession} from './point-session.js';
import type {PointPermission,PointPermissions} from './point-shortcut.js';

export function pointPermissions(system:Pick<SystemPreferences,'isTrustedAccessibilityClient'|'getMediaAccessStatus'>):PointPermissions {
 const state:PointPermissions={accessibility:'unknown','screen-recording':'unknown'};
 try{state.accessibility=system.isTrustedAccessibilityClient(false)?'granted':'denied';}catch{}
 try{state['screen-recording']=system.getMediaAccessStatus('screen');}catch{}
 return state;
}

function permissionOf(input:unknown):PointPermission{
 if(input&&typeof input==='object'&&!Array.isArray(input)&&Object.hasOwn(input,'permission')&&Object.keys(input).length===1){
  const {permission}=input as {permission:unknown};
  if(permission==='accessibility'||permission==='screen-recording')return permission;
 }
 throw Error('point_permission_invalid');
}

type Session=Pick<PointSession,'receive'|'close'>;
type HelperOptions={
 program:string;home:string;changed:()=>void;failed:()=>void;
 session:(post:(event:unknown)=>void)=>Session;
};

export function pointHelper(options:HelperOptions){
 let current:ChildProcessWithoutNullStreams|undefined;
 let starting:{permission:PointPermission;ready:Promise<unknown>}|undefined;
 let guideOnly=false;
 let askAfterGuide=false;
 let stopping=false;
 function launch(permission?:PointPermission){
  const child=spawn(options.program,permission?['--permission',permission]:[],{
   stdio:'pipe',env:{HOME:options.home,LANG:'zh_CN.UTF-8',PATH:'/usr/bin:/bin'}
  });
  current=child;
  guideOnly=!!permission;
  askAfterGuide=false;
  // A standalone permission guide has no member list, navigation or chat channel.
  const session=permission?undefined:options.session(event=>{
   if(current===child&&child.stdin.writable)child.stdin.write(JSON.stringify(event)+'\n');
  });
  const reader=session?createInterface({input:child.stdout}):undefined;
  if(!reader)child.stdout.resume();
  reader?.on('line',line=>{
   if(current!==child||line.length>12*1024*1024)return;
   try{
    const value=JSON.parse(line);
    if(value?.type==='permissionChanged')options.changed();
    else if(typeof value?.type==='string')void session?.receive(value);
   }catch{/* Incomplete frame when the panel closes. */}
  });
  child.stderr.resume();
  child.stdin.on('error',()=>session?.close());
  function finish(failed:boolean){
   if(current!==child)return;
   current=undefined;
   const startComposer=!failed&&permission&&askAfterGuide;
   askAfterGuide=false;
   session?.close();
   reader?.close();
   if(stopping)return;
   if(permission)options.changed();
   if(startComposer){launch();return;}
   if(failed&&(!permission||child.pid))options.failed();
  }
  child.once('error',()=>finish(true));
  child.once('close',code=>finish(code!==0));
  return child;
 }
 function toggle(){
  if(stopping)return;
  if(current){
   // The settings guide can be hidden behind another app. The first
   // shortcut should take the user straight to an actual composer.
   if(askAfterGuide)return;
   askAfterGuide=guideOnly;
   if(current.stdin.writable)current.stdin.write('{"type":"dismiss"}\n');
   return;
  }
  launch();
 }
 async function openPermission(input:unknown){
  const permission=permissionOf(input);
  if(stopping||askAfterGuide)throw Error('point_settings_unavailable');
  if(starting?.permission===permission){
   await starting.ready;
  }else if(current){
   const {stdin}=current;
   if(!stdin.writable)throw Error('point_settings_unavailable');
   await new Promise<void>((resolve,reject)=>stdin.write(JSON.stringify({type:'permission',permission})+'\n',
    error=>error?reject(error):resolve()));
  }else{
   starting={permission,ready:once(launch(permission),'spawn')};
   try{await starting.ready;}finally{starting=undefined;}
  }
  return {ok:true as const};
 }
 function close(){stopping=true;current?.kill();}
 return {toggle,openPermission,close};
}
