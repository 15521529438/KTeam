import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createAssistCapture,getAssistAnchor,getAssistText,readVoiceApp,redactAssistFrame} from '../desktop/assist-capture.js';

const root=fileURLToPath(new URL('../..',import.meta.url));
test('语音只解析前台应用名称，拒绝敏感应用、伪造自身、额外字段和已取消的读取，失败后可恢复',
 {skip:process.platform!=='darwin',timeout:120_000},async()=>{
 const folder=mkdtempSync(join(tmpdir(),'kteam-voice-app-'));
 const prior=Object.getOwnPropertyDescriptor(process,'resourcesPath');
 const helper=join(folder,'Helpers','KTeamPoint'),main=join(folder,'main.swift');
 const unavailable={kind:'unavailable'};
 try{
  for(const path of ['Resources','Helpers'])mkdirSync(join(folder,path));
  Object.defineProperty(process,'resourcesPath',{value:join(folder,'Resources'),configurable:true});
  const read=()=>readVoiceApp(new AbortController().signal);
  assert.deepEqual(await read(),unavailable);
  // Exercise the native policy and the helper protocol with synthetic metadata only.
  writeFileSync(main,`import Foundation
guard Array(CommandLine.arguments.dropFirst()) == ["--assist","frontmost"] else { exit(1) }
precondition(AssistCapture.run(["frontmost","extra"])["failed"] as? Bool == true)
let blocked = ["kind":"unavailable"]
for bundle in ["com.apple.systempreferences","com.apple.SecurityAgent","com.apple.Passwords","com.apple.CoreAuthUI","com.kteam.desktop",""] {
    precondition(AssistCapture.voiceApp(bundle:bundle,name:"Fixture",parent:false,regular:true) == blocked)
}
for name in ["密码","系统设置","", "a/b", "a\\nb", "a\\u{202e}b"] {
    precondition(AssistCapture.voiceApp(bundle:"local.fixture",name:name,parent:false,regular:true) == blocked)
}
precondition(AssistCapture.voiceApp(bundle:"local.fixture",name:"Agent",parent:false,regular:false) == blocked)
let result:[String:String]
switch try String(contentsOfFile:CommandLine.arguments[0]+".mode",encoding:.utf8) {
case "self": result = AssistCapture.voiceApp(bundle:"com.kteam.desktop",name:"KTeam",parent:true,regular:true)
case "app": result = AssistCapture.voiceApp(bundle:"local.fixture",name:"测试应用",parent:false,regular:true)
case "extra": result = ["kind":"app","name":"Fixture","title":"unexpected"]
case "invalid": result = ["kind":"self","name":"Fixture"]
default: print("not JSON");exit(0)
}
print(String(data:try JSONSerialization.data(withJSONObject:result),encoding:.utf8)!)`);
  execFileSync('xcrun',['--sdk','macosx','swiftc','-swift-version','5',
   join(root,'desktop','point-ask','AssistCapture.swift'),main,'-o',helper],{timeout:90_000});
  for(const mode of ['extra','invalid','malformed']){
   writeFileSync(helper+'.mode',mode);
   assert.deepEqual(await read(),unavailable);
  }
  writeFileSync(helper+'.mode','self');
  assert.deepEqual(await read(),{kind:'self'});
  writeFileSync(helper+'.mode','app');
  assert.deepEqual(await readVoiceApp(AbortSignal.abort()),unavailable);
  assert.deepEqual(await read(),{kind:'app',name:'测试应用'});
 }finally{
  if(prior)Object.defineProperty(process,'resourcesPath',prior);else Reflect.deleteProperty(process,'resourcesPath');
  rmSync(folder,{recursive:true,force:true});
 }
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
  const main=join(folder,'main.swift');
  writeFileSync(main,'import Foundation\nlet result = AssistCapture.run(Array(CommandLine.arguments.dropFirst(2)))\nprint(String(data:try! JSONSerialization.data(withJSONObject:result),encoding:.utf8)!)');
  const swift=(...args:string[])=>execFileSync('xcrun',['--sdk','macosx','swiftc','-swift-version','5',...args],{timeout:90_000});
  swift(join(root,'desktop','point-ask','AssistCapture.swift'),main,'-o',join(folder,'Helpers','KTeamPoint'));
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
