import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

test('单窗指引只接受已定义消息，定位适配副屏和边界，并拒绝遮挡、窗口变更和异常输入',
 {skip:process.platform!=='darwin',timeout:120000},()=>{
  const dir=mkdtempSync(join(tmpdir(),'kteam-guide-test-'));
  try{
   const output=join(dir,'guide-test');
   execFileSync('xcrun',['--sdk','macosx','swiftc','-swift-version','5','-target',
    (process.arch==='arm64'?'arm64':'x86_64')+'-apple-macos12.0',
    'desktop/point-ask/AssistCapture.swift','desktop/point-ask/AssistGuide.swift',
    'tests/fixtures/assist-guide/main.swift','-o',output],{timeout:90000});
   assert.equal(execFileSync(output,[],{encoding:'utf8',timeout:5000}).trim(),'passed');
  }finally{rmSync(dir,{recursive:true,force:true});}
 });
