import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {existsSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {assessAssistWrite} from '../src/service/assist-write-capability.js';
import {findCuaDriver,probeAssistWrite} from '../src/service/cua-driver.js';
import {privateTempDir} from './helpers/private-temp.js';

test('驱动的窗口观测版本不能充当目标端条件写，声明额外参数也不能自动开放填入',()=>{
 assert.equal(assessAssistWrite([]).reason,'no_driver');
 const setter=(properties:object)=>({name:'set_value',inputSchema:{properties}});
 assert.deepEqual(assessAssistWrite([setter({value:{},element_token:{},ui_tree_revision:{}}),{name:'verify_state'}]),
  {canFill:false,reason:'no_conditional_write'});
 assert.deepEqual(assessAssistWrite([setter({expected_value:{},expected_version:{}})]),
  {canFill:false,reason:'unverified_target'});
});

// Explicit macOS probe. Even the raw driver bypass below only targets this test's private child.
if(process.platform==='darwin'&&process.env.KTEAM_ASSIST_WRITE_PROBE==='1'){
 test('真机并发改值与切窗后，旧快照不能证明条件写入安全', {timeout:150_000},async t=>{
  const driver=findCuaDriver();
  assert.ok(driver);
  const capability=await probeAssistWrite();
  assert.equal(capability.canFill,false);
  assert.notEqual(capability.reason,'no_driver');
  const folder=privateTempDir(join(tmpdir(),'kteam-assist-write-'));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  const executable=join(folder,'Scratch'),marker='KTeam-'+randomUUID();
  const source=fileURLToPath(new URL('../../tests/assist-write-fixture.swift',import.meta.url));
  execFileSync('xcrun',['--sdk','macosx','swiftc','-swift-version','5',source,'-o',executable],{timeout:90_000});
  const child=spawn(executable,[marker],{cwd:folder,stdio:'ignore'});
  const ended=once(child,'close');
  const wait=async(name:string)=>{
   for(let i=0;i<250;i++){
    const path=join(folder,name);
    if(existsSync(path))return readFileSync(path,'utf8');
    await delay(20);
   }
   throw Error('assist_write_fixture_timeout');
  };
  try{
   const pid=child.pid,windowId=Number(await wait('ready'));
   assert.ok(pid&&Number.isSafeInteger(windowId)&&windowId>0);
   const call=(tool:string,args:object)=>{
    assert.equal(child.exitCode,null);
    const payload={...args,pid,window_id:windowId,session:marker};
    return JSON.parse(execFileSync(driver,['call',tool,JSON.stringify(payload)],{encoding:'utf8',timeout:8_000}));
   };
   const before=call('get_window_state',{include_screenshot:false,tree_format:'elements'});
   assert.equal(before.pid,pid);
   assert.equal(before.window_id,windowId);
   assert.equal(before.window_title,marker);
   assert.ok(Number.isSafeInteger(before.ui_tree_revision));
   const fields=before.elements.filter((e:any)=>e.role==='AXTextArea'&&e.label===marker);
   assert.equal(fields.length,1);
   assert.match(fields[0].element_token,/^s[0-9a-f]{8}:\d+$/);
   assert.ok(!fields[0].value);
   writeFileSync(join(folder,'change'),'');
   assert.notEqual(Number(await wait('changed')),windowId);
   call('set_value',{element_token:fields[0].element_token,ui_tree_revision:before.ui_tree_revision,value:'Draft'});
   writeFileSync(join(folder,'inspect'),'');
   const readback=await wait('readback');
   assert.match(readback,/^(Draft|Concurrent update)\|Other$/);
   t.diagnostic(readback==='Draft|Other'?'旧快照覆盖了更新，继续禁用协作填入':'本次未发生覆盖，仍无稳定文稿与原子写入保证');
  }finally{
   if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');
   await ended;
  }
 });
}
