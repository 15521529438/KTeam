import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawn,spawnSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createAssistCapture,getAssistAnchor,getAssistText,redactAssistFrame} from '../desktop/assist-capture.js';

const root=fileURLToPath(new URL('../..',import.meta.url));
function buildHelper(output:string){
  execFileSync('xcrun',['--sdk','macosx','swiftc','-swift-version','5','-D','KTEAM_HOST_DISCLOSURE','-target',
   (process.arch==='arm64'?'arm64':'x86_64')+'-apple-macos12.0',
   join(root,'desktop','point-ask','AssistCapture.swift'),join(root,'desktop','point-ask','AssistStream.swift'),
   join(root,'tests','fixtures','assist-stream','main.swift'),'-o',output],{timeout:90_000});
}

test('单窗取帧丢弃过期和中断的图像，剥离透明像素及行填充，拒绝无效目标及请求',{skip:process.platform!=='darwin'},()=>{
 const folder=mkdtempSync(join(tmpdir(),'kteam-window-stream-'));
 try{
  const executable=join(folder,'KTeamPoint');
  buildHelper(executable);
  assert.equal(execFileSync(executable,[],{encoding:'utf8',timeout:5_000}).trim(),'passed');
  for(const [target,input] of [[['0','2'],'frame\n'],[['1','2','3'],'frame\n'],[['1','2'],'change\n'],[['1','2'],'frame']] as const){
   const result=spawnSync(executable,['--assist-stream',...target],{encoding:'utf8',input,timeout:5_000});
   assert.equal(result.status,1);
   assert.deepEqual(JSON.parse(result.stdout),{failed:true});
  }
  assert.equal(execFileSync(executable,['--assist-stream','1','2'],{input:'',encoding:'utf8',timeout:5_000}),'');
 }finally{rmSync(folder,{recursive:true,force:true});}
});

// Run from a logged-in macOS desktop with the approved driver. No permission prompts in CI.
test('真机单窗只读取独立原生夹具，遮挡后 OCR 不恢复文字，拒绝密码和纯图像支付窗且不能重用旧选项',
 {skip:process.platform!=='darwin'||process.env.KTEAM_ASSIST_CAPTURE_PROBE!=='1',timeout:180_000},async()=>{
 const folder=mkdtempSync(join(tmpdir(),'kteam-assist-window-'));
 const appName='AssistProbe'+randomBytes(8).toString('hex');
 const app=join(folder,appName+'.app'),contents=join(app,'Contents');
 const executable=join(contents,'MacOS','Fixture');
 const prior=Object.getOwnPropertyDescriptor(process,'resourcesPath');
 try{
  for(const path of ['Resources','Helpers'])mkdirSync(join(folder,path));
  mkdirSync(join(contents,'MacOS'),{recursive:true});
  Object.defineProperty(process,'resourcesPath',{value:join(folder,'Resources'),configurable:true});
  const swift=(...args:string[])=>execFileSync('xcrun',['--sdk','macosx','swiftc','-swift-version','5',...args],{timeout:90_000});
  buildHelper(join(folder,'Helpers','KTeamPoint'));
  writeFileSync(join(contents,'Info.plist'),'<plist version="1.0"><dict>'+
   '<key>CFBundleName</key><string>'+appName+'</string><key>CFBundleExecutable</key><string>Fixture</string>'+
   '<key>CFBundleIdentifier</key><string>local.'+appName+'</string><key>CFBundlePackageType</key><string>APPL</string>'+
   '<key>CFBundleVersion</key><string>1.0</string></dict></plist>');
  swift(join(root,'tests','assist-capture-fixture.swift'),'-o',executable);
  execFileSync('codesign',['-s','-','--force',app],{timeout:10_000,stdio:'ignore'});
  for(const mode of ['regular','secure','payment']){
   const child=spawn(executable,[mode],{cwd:folder});
   const session=createAssistCapture();
   try{
    const [pid]=await once(child.stdout,'data',{signal:AbortSignal.timeout(10_000)});
    assert.equal(Number(pid.toString()),child.pid);
    const select=async()=>{
     const choices=(await session.list()).filter(item=>item.app===appName);
     assert.equal(choices.length,1);
     assert.deepEqual(Object.keys(choices[0]!).sort(),['app','id','ordinal']);
     return choices[0]!.id;
    };
    const old=await select(),id=await select();
    assert.notEqual(old,id);assert.equal(await session.check(old),false);
    assert.equal(await session.check(id),true);
    assert.equal(await session.stable(id),false);
    await assert.rejects(session.capture(id,AbortSignal.abort()),/assist_cancelled/);
    if(mode!=='regular'){
     await assert.rejects(session.capture(id),/assist_capture/);
    }else{
     const frame=await session.capture(id);
     assert.ok(frame.png.length<4*1024*1024);
     assert.match(await getAssistText(frame),/KTEAM DRAFT 2048/i);
     const match=await getAssistAnchor(frame,'KTEAM DRAFT 2048');
     assert.ok(match&&match.x>0&&match.x+match.w<1&&match.y>.1&&match.y+match.h<.75);
     const masked=await redactAssistFrame(frame,{masks:[{x:0,y:0,w:1,h:1}]});
     assert.equal(await getAssistAnchor(masked,'KTEAM DRAFT 2048'),undefined);
     await assert.rejects(getAssistText(masked),/assist_ocr/);
    }
    session.close();assert.equal(await session.check(id),false);
   }finally{
    session.close();
    if(child.exitCode===null&&child.signalCode===null){
     const exit=once(child,'exit');child.kill('SIGTERM');await exit;
    }
   }
  }
 }finally{
  if(prior)Object.defineProperty(process,'resourcesPath',prior);else Reflect.deleteProperty(process,'resourcesPath');
  rmSync(folder,{recursive:true,force:true});
 }
});
