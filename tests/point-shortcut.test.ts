import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pointShortcutSettings,type PointAskSettings} from '../desktop/point-shortcut.js';
import {voiceShortcuts,voiceShortcutLabel} from '../desktop/voice-shortcut.js';
import {createDesktopAPI,dispatchDesktop} from '../desktop/semantic-api.js';

const primary='Command+Shift+Space',alternate='Alt+Space';
function fixture(t:TestContext){
 const dir=mkdtempSync(join(tmpdir(),'kteam-point-shortcut-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const file=join(dir,'point-shortcut');
 const held=new Map<string,()=>void>(),occupied=new Set<string>();
 const registry={
  register(key:string,action:()=>void){
   if(held.has(key)||occupied.has(key))return false;
   held.set(key,action);
   return true;
  },
  unregister(key:string){assert(held.delete(key));}
 };
 const toggle=()=>{};
 const voiceFile=join(dir,'voice-assist-shortcut');
 return {file,dir,held,occupied,toggle,voiceFile,start:(open?:()=>void)=>pointShortcutSettings(file,registry,toggle,
  open&&{file:voiceFile,open})};
}

test('随处问从原有偏好启动，菜单和设置共用版本，重复保存不重复注册，关闭后重启仍生效',async t=>{
 const {file,start,held,toggle}=fixture(t);
 writeFileSync(file,alternate);
 const menu=start();
 const api=createDesktopAPI(async()=>assert.fail('no host request'),{nativeActions:{
  pointAskSettings:async()=>menu.read(),savePointAskSettings:async input=>menu.save(input)
 }});
 const current=await dispatchDesktop(api,'pointAskSettings',[]) as PointAskSettings;
 assert.equal(current.shortcut,alternate);
 assert.equal(held.get(alternate),toggle);
 const patch={shortcut:primary,expectedRevision:current.revision};
 const changed=await dispatchDesktop(api,'savePointAskSettings',[patch]) as PointAskSettings;
 assert.equal(changed.shortcut,primary);
 assert.deepEqual([...held.keys()],[primary]);
 assert.equal(readFileSync(file,'utf8'),primary);
 if(process.platform!=='win32')assert.equal(statSync(file).mode&0o777,0o600);
 assert.deepEqual(menu.save({...patch,expectedRevision:changed.revision}),changed);
 assert.throws(()=>menu.save({...patch,shortcut:'off'}),{code:'point_settings_changed'});
 menu.save({shortcut:'off',expectedRevision:changed.revision});
 assert.equal(held.size,0);
 menu.close();
 const relaunched=start();
 assert.equal(relaunched.read().shortcut,'off');
 assert.equal(held.size,0);
 relaunched.close();
});

test('随处问仅接受本机预设快捷键，拒绝附带其他字段及不支持平台的操作',async t=>{
 const {start,held,file}=fixture(t);
 writeFileSync(file,'Command+Q');
 const settings=start();
 const {revision}=settings.read();
 for(const input of [null,{},'off',{shortcut:'Command+Q',expectedRevision:revision},
   {shortcut:alternate,expectedRevision:revision,requestSource:'user'},{shortcut:'off',expectedRevision:revision,path:file}]){
  assert.throws(()=>settings.save(input),{code:'point_settings_invalid'});
 }
 assert.deepEqual([...held.keys()],[primary]);
 assert.equal(readFileSync(file,'utf8'),'Command+Q');
 settings.close();
 const unsupported=createDesktopAPI(async()=>assert.fail('no host request'));
 assert.equal((await unsupported.pointAskSettings()).supported,false);
 await assert.rejects(unsupported.savePointAskSettings({shortcut:alternate,expectedRevision:0}),/point_settings_unavailable/);
});

test('快捷键被占用时显示实际回退值，保留原偏好，允许用户明确保存回退值',t=>{
 const {file,start,occupied,held}=fixture(t);
 writeFileSync(file,primary);
 occupied.add(primary);
 const first=start();
 const {revision,shortcut,conflict}=first.read();
 assert.equal(shortcut,alternate);
 assert.equal(conflict,true);
 assert.throws(()=>first.save({shortcut:primary,expectedRevision:revision}),{code:'point_shortcut_taken'});
 assert.equal(readFileSync(file,'utf8'),primary);
 assert.deepEqual([...held.keys()],[alternate]);
 first.close();
 occupied.add(alternate);
 const second=start();
 assert.equal(second.read().shortcut,'off');
 assert.equal(second.read().conflict,true);
 assert.equal(held.size,0);
 const saved=second.save({shortcut:'off',expectedRevision:second.read().revision});
 assert.equal(saved.conflict,undefined);
 assert.equal(readFileSync(file,'utf8'),'off');
 second.close();
});

test('写入失败时释放刚注册的组合并保留旧快捷键，恢复后能再次切换',t=>{
 const {dir,file,start,held}=fixture(t);
 const settings=start();
 const previous=settings.read();
 mkdirSync(file);
 const patch={shortcut:alternate,expectedRevision:previous.revision};
 assert.throws(()=>settings.save(patch),{code:'point_settings_save_failed'});
 assert.deepEqual(settings.read(),previous);
 assert.deepEqual([...held.keys()],[primary]);
 assert.deepEqual(readdirSync(dir),['point-shortcut']);
 rmSync(file,{recursive:true});
 assert.equal(settings.save(patch).shortcut,alternate);
 assert.deepEqual([...held.keys()],[alternate]);
 settings.close();
 assert.equal(held.size,0);
});


const voicePrimary=voiceShortcuts[0][0],voiceAlternate=voiceShortcuts[1][0];

test('语音协作快捷键只打开面板，两种快捷键独立保存、关闭和恢复',async t=>{
 const {start,held,file,voiceFile,toggle}=fixture(t);
 let opened=0;
 const open=()=>{opened++;};
 const menu=start(open);
 const api=createDesktopAPI(async()=>assert.fail('no host request'),{nativeActions:{
  pointAskSettings:async()=>menu.read(),savePointAskSettings:async input=>menu.save(input)
 }});
 const current=await dispatchDesktop(api,'pointAskSettings',[]) as PointAskSettings;
 assert.deepEqual(current.voice,{shortcut:voicePrimary,revision:1});
 assert.equal(voicePrimary,'OptionTap');
 assert.equal(voiceShortcutLabel(voicePrimary),'轻按 ⌥ Option');
 assert.equal(held.get(primary),toggle);
 assert.equal(held.get(voicePrimary),open);
 assert.equal(opened,0);
 held.get(voicePrimary)!();
 assert.equal(opened,1);
 const patch={voiceShortcut:voiceAlternate,expectedRevision:1};
 const next=await dispatchDesktop(api,'savePointAskSettings',[patch]) as PointAskSettings;
 assert.equal(next.revision,current.revision);
 assert.deepEqual(next.voice,{shortcut:voiceAlternate,revision:2});
 assert.equal(readFileSync(voiceFile,'utf8'),voiceAlternate);
 if(process.platform!=='win32')assert.equal(statSync(voiceFile).mode&0o777,0o600);
 assert(!held.has(voicePrimary));
 assert.equal(held.get(voiceAlternate),open);
 assert.deepEqual(menu.save({...patch,expectedRevision:2}),next);
 assert.throws(()=>menu.save({...patch,voiceShortcut:'off'}),{code:'point_settings_changed'});
 assert.deepEqual(menu.save({shortcut:alternate,expectedRevision:1}).voice,next.voice);
 assert.equal(readFileSync(file,'utf8'),alternate);
 menu.close();
 assert.equal(held.size,0);
 const second=start(open);
 assert.equal(second.read().voice?.shortcut,voiceAlternate);
 assert.equal(second.read().shortcut,alternate);
 second.save({voiceShortcut:'off',expectedRevision:1});
 assert.equal(voiceShortcutLabel('off'),'');
 assert.deepEqual([...held.keys()],[alternate]);
 second.close();
 const third=start(open);
 assert.deepEqual(third.read().voice,{shortcut:'off',revision:1});
 assert.deepEqual([...held.keys()],[alternate]);
 assert.equal(opened,1);
 third.close();
});

test('语音协作仅接受预设的独立快捷键，不支持时拒绝更改',t=>{
 const {start,held,voiceFile}=fixture(t);
 const menu=start();
 assert.equal(menu.read().voice,undefined);
 assert.throws(()=>menu.save({voiceShortcut:voicePrimary,expectedRevision:1}),{code:'point_settings_invalid'});
 menu.close();
 writeFileSync(voiceFile,primary);
 const two=start(()=>{});
 for(const patch of [{voiceShortcut:primary},{voiceShortcut:'Command+Q'},{shortcut:voicePrimary},
  {voiceShortcut:'off',shortcut:'off'},{voiceShortcut:'off',requestSource:'user'}]){
  assert.throws(()=>two.save({...patch,expectedRevision:1}),{code:'point_settings_invalid'});
 }
 assert.deepEqual([...held.keys()],[primary,voicePrimary]);
 two.close();
});

test('语音快捷键冲突时回读真实生效值，偏好写入失败后可重试',t=>{
 const {held,start,occupied,voiceFile,toggle}=fixture(t);
 const open=()=>{};
 occupied.add(voicePrimary);
 const first=start(open);
 assert.deepEqual(first.read().voice,{shortcut:voiceAlternate,revision:1,conflict:true});
 assert.throws(()=>first.save({voiceShortcut:voicePrimary,expectedRevision:1}),{code:'point_shortcut_taken'});
 assert.equal(held.get(voiceAlternate),open);
 first.close();
 occupied.add(voiceAlternate);
 occupied.add('Command+Shift+Alt+Space');
 const second=start(open);
 assert.deepEqual(second.read().voice,{shortcut:'off',revision:1,conflict:true});
 assert.equal(held.get(primary),toggle);
 occupied.clear();
 mkdirSync(voiceFile);
 const patch={voiceShortcut:voicePrimary,expectedRevision:1};
 assert.throws(()=>second.save(patch),{code:'point_settings_save_failed'});
 assert.deepEqual([...held.keys()],[primary]);
 rmSync(voiceFile,{recursive:true});
 assert.deepEqual(second.save(patch).voice,{shortcut:voicePrimary,revision:2});
 assert.equal(held.get(voicePrimary),open);
 second.close();
});

test('单键监听退出时回退到已注册组合，恢复后可重选，不改随处问和已保存偏好',t=>{
 const {start,held,occupied,voiceFile,toggle}=fixture(t);
 const open=()=>{};
 const initial=start(open);
 assert.equal(initial.optionFailed(),true);
 assert.equal(initial.optionFailed(),false);
 assert.deepEqual(initial.read().voice,{shortcut:voiceAlternate,revision:2,conflict:true});
 assert.equal(held.get(primary),toggle);
 assert.equal(held.get(voiceAlternate),open);
 assert(!held.has(voicePrimary));
 assert.throws(()=>initial.save({voiceShortcut:'off',expectedRevision:1}),{code:'point_settings_changed'});
 initial.save({voiceShortcut:voicePrimary,expectedRevision:2});
 assert.equal(held.get(voicePrimary),open);
 assert(!held.has(voiceAlternate));
 initial.close();
 assert.equal(initial.optionFailed(),false);
 assert.equal(held.size,0);
 const old='Command+Shift+Alt+Space';
 writeFileSync(voiceFile,old);
 const explicit=start(open);
 assert.equal(explicit.read().voice?.shortcut,old);
 assert.equal(held.get(old),open);
 assert(!held.has(voicePrimary));
 explicit.close();
 occupied.add(old);occupied.add(voiceAlternate);
 const blocked=start(open);
 assert.deepEqual(blocked.read().voice,{shortcut:'off',revision:1,conflict:true});
 assert(!held.has(voicePrimary));
 assert.equal(readFileSync(voiceFile,'utf8'),old);
 blocked.close();
});
