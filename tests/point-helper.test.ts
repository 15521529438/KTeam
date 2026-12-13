import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {pointHelper,pointPermissions} from '../desktop/point-helper.js';
import {createDesktopAPI,dispatchDesktop} from '../desktop/semantic-api.js';

test('读取随处问权限不会请求授权，状态异常可独立恢复',()=>{
 const prompts:boolean[]=[];
 const system={
  isTrustedAccessibilityClient:(prompt:boolean)=>{prompts.push(prompt);return false;},
  getMediaAccessStatus:(type:string)=>{assert.equal(type,'screen');return 'restricted' as const;}
 };
 const unavailable=():never=>{throw Error('unavailable');};
 assert.deepEqual(pointPermissions({...system,getMediaAccessStatus:unavailable}),{accessibility:'denied','screen-recording':'unknown'});
 assert.deepEqual(pointPermissions({...system,isTrustedAccessibilityClient:unavailable}),{accessibility:'unknown','screen-recording':'restricted'});
 assert.deepEqual(pointPermissions(system),{accessibility:'denied','screen-recording':'restricted'});
 assert.deepEqual(prompts,[false,false]);
 assert.deepEqual(pointPermissions({isTrustedAccessibilityClient:()=>true,getMediaAccessStatus:()=>'granted'}),
  {accessibility:'granted','screen-recording':'granted'});
});

test('随处问权限只接受两种预设，拒绝注入路径、启动参数和其他权限',async()=>{
 const helper=pointHelper({program:'',home:'',session:()=>assert.fail(),changed:()=>assert.fail(),failed:()=>assert.fail()});
 const noHost=async()=>assert.fail('no host request');
 const api=createDesktopAPI(noHost,{nativeActions:{openPointAskPermission:helper.openPermission}});
 for(const value of [null,'accessibility',{},[],{permission:'automation'},{permission:'__proto__'},
   {permission:'accessibility',path:'/Applications/Other.app'},{permission:'screen-recording',args:[]},
   {permission:'screen-recording',url:'https://example.org'},Object.create({permission:'accessibility'})]){
  await assert.rejects(dispatchDesktop(api,'openPointAskPermission',[value]),/point_permission_invalid/);
 }
 await assert.rejects(dispatchDesktop(createDesktopAPI(noHost),'openPointAskPermission',[{permission:'accessibility'}]),/point_settings_unavailable/);
});

test('独立引导隔离会话，重复打开复用进程，已有会话原地授权后仍能收发',
 {skip:process.platform==='win32',timeout:20000},async t=>{
 const home=mkdtempSync(join(tmpdir(),'kteam-point-guide-'));
 const program=join(home,'point.cjs'),log=join(home,'events');
 let changes=0,sessions=0,closed=0,failed=0;
 const received:string[]=[];
 const helper=pointHelper({
  program,home,changed:()=>{changes++;},failed:()=>{failed++;},
  session:post=>{
   sessions++;
   return {close(){closed++;},async receive(event){received.push(event.type);post({type:'ack'});}};
  }
 });
 t.after(()=>{helper.close();rmSync(home,{force:true,recursive:true});});
 const api=createDesktopAPI(async()=>assert.fail('no host request'),{nativeActions:{openPointAskPermission:helper.openPermission}});
 const open=(permission:string)=>dispatchDesktop(api,'openPointAskPermission',[{permission}]);
 async function until(done:()=>boolean){
  for(let i=0;i<400;i++){if(done())return;await delay(10);}
  assert.fail('permission helper timeout');
 }
 await assert.rejects(open('accessibility'),{code:'ENOENT'});
 writeFileSync(program,`#!${process.execPath}
const fs=require('node:fs');
const log=entry=>fs.appendFileSync(process.env.HOME+'/events',JSON.stringify(entry)+'\\n');
log(process.argv.slice(2));
console.log(JSON.stringify({type:process.argv.length>2?'ask':'list'}));
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const event=JSON.parse(line);
 log(event);
 if(event.type==='dismiss')process.exit(0);
 if(event.type==='permission'){
  console.log(JSON.stringify({type:'permissionChanged'}));
  console.log(JSON.stringify({type:'open'}));
 }
});
`,{mode:0o700});
 const read=()=>readFileSync(log,'utf8').trim().split('\n').map(line=>JSON.parse(line));
 const initial=changes;
 await Promise.all([open('accessibility'),open('accessibility')]);
 await open('screen-recording');
 await until(()=>{try{return read().length>=2;}catch{return false;}});
 assert.equal(sessions,0);
 assert.deepEqual(received,[]);
 // The guide has no chat channel. A shortcut switches to exactly one
 // normal helper, even with a second key event before the first exit.
 helper.toggle();
 helper.toggle();
 await until(()=>received.length===1);
 assert.ok(changes>initial);
 assert.deepEqual(read().slice(0,3),[['--permission','accessibility'],{type:'permission',permission:'screen-recording'},{type:'dismiss'}]);
 const before=changes;
 await open('accessibility');
 await until(()=>received.length===2);
 assert.equal(changes,before+1);
 assert.deepEqual(received,['list','open']);
 assert.equal(sessions,1);
 assert.equal(closed,0);
 helper.toggle();
 await until(()=>closed===1);
 assert.deepEqual(read().slice(3),[[],{type:'ack'},{type:'permission',permission:'accessibility'},{type:'ack'},{type:'dismiss'}]);
 assert.equal(failed,0);
 helper.close();
 await assert.rejects(open('screen-recording'),/point_settings_unavailable/);
});
