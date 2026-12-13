import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pointShortcutSettings,type PointAskSettings} from '../desktop/point-shortcut.js';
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
 return {file,dir,held,occupied,toggle,start:()=>pointShortcutSettings(file,registry,toggle)};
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
