import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const read=(file:string)=>readFileSync(join(root,file),'utf8');
const platformModule=async()=>await import(pathToFileURL(join(root,'scripts/release-platform.mjs')).href) as {verifiedPlatform:(code:string,platform?:string,arch?:string)=>{key:string,electronBinary:string},VERIFIED_PLATFORMS:Record<string,unknown>};

test('desktop and release gates accept macOS Arm64 and both Windows architectures',async()=>{
 const {verifiedPlatform,VERIFIED_PLATFORMS}=await platformModule();
 assert.deepEqual(Object.keys(VERIFIED_PLATFORMS).sort(),['darwin-arm64','win32-arm64','win32-x64']);
 assert.ok(Object.isFrozen(VERIFIED_PLATFORMS));
 for(const code of ['desktop_platform_not_verified','release_platform_not_verified']){
  assert.deepEqual(verifiedPlatform(code,'darwin','arm64'),{key:'darwin-arm64',platform:'darwin',arch:'arm64',electronBinary:'Electron.app/Contents/MacOS/Electron'});
  assert.deepEqual(verifiedPlatform(code,'win32','x64'),{key:'win32-x64',platform:'win32',arch:'x64',electronBinary:'electron.exe'});
  assert.deepEqual(verifiedPlatform(code,'win32','arm64'),{key:'win32-arm64',platform:'win32',arch:'arm64',electronBinary:'electron.exe'});
  for(const [platform,arch] of <[string,string][]>[['darwin','x64'],['win32','ia32'],['linux','x64'],['linux','arm64'],['freebsd','x64'],['constructor',''],['__proto__','']])
   assert.throws(()=>verifiedPlatform(code,platform,arch),new Error(code),`${platform}-${arch}`);
 }
});

test('both gate scripts use the shared platform table instead of a darwin-only check',()=>{
 for(const [file,code] of [['scripts/ensure-electron.mjs','desktop_platform_not_verified'],['scripts/package-release.mjs','release_platform_not_verified']] as const){
  const text=read(file);
  assert.match(text,/from '\.\/release-platform\.mjs'/,file);
  assert.ok(text.includes(`verifiedPlatform('${code}')`),file);
  assert.doesNotMatch(text,/process\.platform!==/,file);
 }
});

test('electron-builder uses unsigned Windows NSIS and portable targets alongside the macOS targets',()=>{
 const yaml=createRequire(import.meta.url)('js-yaml') as {load:(text:string)=>any};
 const config=yaml.load(read('electron-builder.yml'));
 assert.deepEqual(config.publish,{provider:'github',owner:'kaisersong',repo:'KTeam',releaseType:'draft'});
 assert.deepEqual(config.win.target,['nsis','portable']);
 assert.equal(config.win.forceCodeSigning,false);
 for(const key of ['certificateFile','certificateSubjectName','certificateSha1','signtoolOptions','azureSignOptions','publisherName'])assert.equal(config.win[key],undefined,key);
 assert.equal(config.nsis.artifactName,'${productName}-setup-${version}.${ext}');
 assert.equal(config.portable.artifactName,'${productName}-portable-${version}.${ext}');
 assert.notEqual(config.nsis.artifactName,config.portable.artifactName);
 // The NSIS blockmap drives differential updates; latest.yml comes from the publish block above.
 assert.notEqual(config.nsis.differentialPackage,false);
 assert.equal(config.nsis.oneClick,false);assert.equal(config.nsis.perMachine,false);
 assert.deepEqual(config.mac.target,['dir','dmg','zip']);
 assert.equal(config.mac.artifactName,'${productName}-${version}-${arch}-mac.${ext}');
 assert.equal(config.dmg.artifactName,'${productName}-${version}-${arch}-mac.${ext}');
 assert.equal(config.mac.hardenedRuntime,true);assert.equal(config.mac.notarize,false);
 assert.equal(config.mac.entitlements,'desktop/assets/entitlements.mac.plist');
 assert.equal(config.mac.entitlementsInherit,'desktop/assets/entitlements.mac.inherit.plist');
});

test('the macOS main app declares Messages automation without granting it to helpers',()=>{
 const require=createRequire(import.meta.url);
 const yaml=require('js-yaml') as {load:(text:string)=>any};
 const plist=require('plist') as {parse:(text:string)=>Record<string,unknown>};
 const {mac}=yaml.load(read('electron-builder.yml'));
 assert.match(mac.extendInfo.NSAppleEventsUsageDescription,/iMessage.*批准.*发送/);
 const key='com.apple.security.automation.apple-events';
 assert.equal(plist.parse(read(mac.entitlements))[key],true);
 assert.equal(plist.parse(read(mac.entitlementsInherit))[key],undefined);
});

test('Arm64 releases use distinct artifacts and reject a feed for the other architecture',async()=>{
 const {windowsRelease,verifyWindowsRelease}=await import(pathToFileURL(join(root,'scripts/windows-release.mjs')).href);
 const x64=windowsRelease('x64','1.2.3'),arm=windowsRelease('arm64','1.2.3');
 assert.deepEqual(x64.artifacts,['KTeam-setup-1.2.3.exe','KTeam-setup-1.2.3.exe.blockmap','KTeam-portable-1.2.3.exe','latest.yml']);
 assert.deepEqual(arm.artifacts,['KTeam-setup-1.2.3-arm64.exe','KTeam-setup-1.2.3-arm64.exe.blockmap','KTeam-portable-1.2.3-arm64.exe','latest-arm64.yml']);
 assert.equal(arm.unpacked,'win-arm64-unpacked');
 const directory=mkdtempSync(join(tmpdir(),'kteam-windows-release-'));
 try{
  const bytes=Buffer.from('synthetic installer');
  for(const artifact of arm.artifacts)writeFileSync(join(directory,artifact),bytes);
  const sha512=createHash('sha512').update(bytes).digest('base64');
  const writeFeed=(target:string)=>writeFileSync(join(directory,'latest-arm64.yml'),JSON.stringify({
   version:'1.2.3',path:target,sha512,files:[{url:target,sha512,size:bytes.length}],
  }));
  writeFeed(x64.setup);
  assert.throws(()=>verifyWindowsRelease(directory,'arm64','1.2.3'),/release_windows_feed_mismatch/);
  writeFeed(arm.setup);
  assert.deepEqual(verifyWindowsRelease(directory,'arm64','1.2.3'),arm);
  writeFileSync(join(directory,arm.setup),'changed');
  assert.throws(()=>verifyWindowsRelease(directory,'arm64','1.2.3'),/release_windows_feed_digest_mismatch/);
 }finally{rmSync(directory,{recursive:true,force:true});}
});
