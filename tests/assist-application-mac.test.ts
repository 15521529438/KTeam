import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {applicationSession,voiceApplication} from '../desktop/voice-application.js';

const source={pid:21,window:32,stamp:'100.23-'+Buffer.alloc(20).toString('base64')};
const binding='f'.repeat(64);
const switchSource={...source,stamp:'switch1-'+binding};
const signal=new AbortController().signal;

test('切换应用拒绝 URL、路径、无效窗口身份和过期指令，无原生宿主时不启动进程',async()=>{
 for(const invalid of ['--help','https://example.org','/Applications/Example.app','app;cmd','app\0name']){
  assert.deepEqual(await voiceApplication.check(invalid,signal),{status:'blocked'});
  assert.equal(await voiceApplication.perform(invalid,source,binding,signal),'blocked');
 }
 assert.equal(await voiceApplication.perform('Example',{...source,pid:0},binding,signal),'blocked');
 assert.deepEqual(await voiceApplication.check('Example',AbortSignal.abort()),{status:'blocked'});
 assert.equal(await voiceApplication.source(AbortSignal.abort()),undefined);
});

test('原生应用识别与切换分流覆盖运行、冷启动、重名、接管、退出重启和回执丢失，独立探针没有执行权限',
 {skip:process.platform!=='darwin',timeout:120_000},async()=>{
 const folder=mkdtempSync(join(tmpdir(),'kteam-app-switch-'));
 const prior=Object.getOwnPropertyDescriptor(process,'resourcesPath');
 try{
  for(const path of ['Helpers','Resources'])mkdirSync(join(folder,path));
  Object.defineProperty(process,'resourcesPath',{value:join(folder,'Resources'),configurable:true});
  const helper=join(folder,'Helpers','KTeamPoint');
  execFileSync('xcrun',['--sdk','macosx','swiftc','-swift-version','5','-target',
   (process.arch==='arm64'?'arm64':'x86_64')+'-apple-macos12.0',
   'desktop/point-ask/AssistCapture.swift','desktop/point-ask/AssistApplication.swift',
   'tests/fixtures/assist-application/main.swift','-o',helper],{timeout:90_000});
  assert.equal(execFileSync(helper,[],{encoding:'utf8',timeout:5_000}).trim(),'passed');
  assert.deepEqual(await voiceApplication.check('MissingApp'+process.pid,signal),{status:'notFound'});
  assert.equal(await voiceApplication.source(signal),undefined);
  if(existsSync('/System/Applications/Calculator.app')){
   const found=await voiceApplication.check('Calculator',signal);
   assert.ok('binding' in found);
   assert.match(found.binding,/^[a-f0-9]{64}$/);
   assert.equal(await voiceApplication.perform('Calculator',source,found.binding,signal),'blocked');
   const session=applicationSession();
   try{
    session.prepare();
    assert.deepEqual(await session.check('Calculator',signal),found);
    assert.deepEqual(await session.check('MissingApp'+process.pid,signal),{status:'notFound'});
    assert.deepEqual(await session.check('Calculator',signal),found);
   }finally{session.close();}
   assert.deepEqual(await session.check('Calculator',signal),{status:'blocked'});
  }
  // Check the subprocess wire format using an isolated file, without access
  // to an installed host or any operation that can activate an application.
  const log=join(folder,'requests.jsonl');
  rmSync(helper);
  writeFileSync(helper,'#!/usr/bin/env node\n'+
   'const args=process.argv.slice(2);\n'+
   'require("node:fs").appendFileSync('+JSON.stringify(log)+',JSON.stringify(args)+"\\n");\n'+
   'if(args[1]==="Malformed")console.log(JSON.stringify({status:"already",binding:"f".repeat(64),extra:true}));\n'+
   'else if(args[1]==="Slow")setTimeout(()=>{},30000);\n'+
   'else console.log(JSON.stringify({status:"activated"}));\n',{mode:0o700});
  for(const invalid of ['--help','https://example.org','/Applications/Example.app','app;cmd','app\0name']){
   assert.deepEqual(await voiceApplication.check(invalid,signal),{status:'blocked'});
   assert.equal(await voiceApplication.perform(invalid,source,binding,signal),'blocked');
  }
  for(const ref of [{...source,window:0},{...source,stamp:'fake'},{...source,argument:'other'}])
   assert.equal(await voiceApplication.perform('Example',ref,binding,signal),'blocked');
  assert.equal(await voiceApplication.perform('Example',source,'invalid',signal),'blocked');
  assert.equal(await voiceApplication.perform('Example',source,binding,AbortSignal.abort()),'takenOver');
  assert.equal(existsSync(log),false);
  assert.equal(await voiceApplication.perform('Example 图形',source,binding,signal),'activated');
  assert.deepEqual(JSON.parse(readFileSync(log,'utf8')),['--assist-application','Example 图形','21','32',source.stamp,binding]);
  assert.deepEqual(await voiceApplication.check('Malformed',signal),{status:'blocked'});
  assert.equal(await voiceApplication.perform('Malformed',source,binding,signal),'unknown');
  assert.equal(await voiceApplication.perform('Slow',source,binding,AbortSignal.timeout(150)),'unknown');
  assert.ok(readFileSync(log,'utf8').trim().split('\n').length<=4);
  const desktop={...switchSource,window:0};
  for(const record of [source,{...switchSource,title:'private'},{...switchSource,window:-1},desktop,switchSource]){
   writeFileSync(helper,'#!/usr/bin/env node\n'+
    'const args=process.argv.slice(2);\n'+
    'if(args.length===1&&args[0]==="--assist-application-source")console.log('+JSON.stringify(JSON.stringify(record))+');\n'+
    'else if(args.length===6&&args[0]==="--assist-application"&&args[3]==="'+record.window+'"&&args[4]==="'+switchSource.stamp+'")console.log(JSON.stringify({status:"activated"}));\n');
   const result=await voiceApplication.source(signal);
   if(record===switchSource||record===desktop){
    assert.deepEqual(result,record);
    assert.equal(await voiceApplication.perform('Example',result,binding,signal),'activated');
   }else assert.equal(result,undefined);
  }
  writeFileSync(helper,`#!/usr/bin/env node
const args=process.argv.slice(2);
if(args[0]==='--assist-application-index'){
 const rl=require('node:readline').createInterface({input:process.stdin});
 rl.on('line',line=>{
  const {name}=JSON.parse(line);
  if(name==='Hang')return;
  if(name==='Invalid')return console.log(JSON.stringify({status:'suggestion',fullName:'Other',binding:'b'.repeat(64)}));
  console.log(JSON.stringify({status:'suggestion',fullName:'Example '+process.pid}));
 });
}else if(args[0]==='--assist-application-check')console.log(JSON.stringify({status:'notFound'}));
else process.exit(1);
`);
  const session=applicationSession();
  try{
   const lookup=await session.check('One',signal);
   assert.equal(lookup.status,'suggestion');
   assert.deepEqual(await session.check('Two',signal),lookup);
   assert.deepEqual(await session.check('Invalid',signal),{status:'notFound'});
   assert.notDeepEqual(await session.check('Three',signal),lookup);
   assert.deepEqual(await session.check('Hang',AbortSignal.timeout(100)),{status:'blocked'});
   assert.equal((await session.check('Four',signal)).status,'suggestion');
  }finally{session.close();}
 }finally{
  if(prior)Object.defineProperty(process,'resourcesPath',prior);else Reflect.deleteProperty(process,'resourcesPath');
  rmSync(folder,{recursive:true,force:true});
 }
});
