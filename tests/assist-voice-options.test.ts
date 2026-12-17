import assert from 'node:assert/strict';
import {test} from 'node:test';
import {rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type {AssistView} from '../src/protocol/screen-assist.js';
import {privateTempDir} from './helpers/private-temp.js';
import {withClickDom} from './helpers/react-act-dom.js';

test('语音协作显示可用入口及原因，仅在点击后跳转对应设置',async t=>{
 const directory=privateTempDir(join(process.cwd(),'node_modules/.kteam-voice-options-'));
 t.after(()=>rmSync(directory,{force:true,recursive:true}));
 const file=join(directory,'options.mjs');
 const result=await build({
  entryPoints:['desktop/renderer/src/assist-voice-options.tsx'],platform:'node',
  bundle:true,format:'esm',write:false,packages:'external',jsx:'automatic',loader:{'.css':'empty'}
 });
 writeFileSync(file,result.outputFiles[0]!.text);
 const {AssistVoiceOptions}=await import(pathToFileURL(file).href);
 const actions:string[]=[];
 const element=(data:Partial<AssistView>,busy=false,hasInput=false)=>createElement(AssistVoiceOptions,{
  view:{ok:true,...data},busy,hasInput,onSettings:(page:string)=>actions.push(page),onReselect:()=>actions.push('window')
 });
 const preview={png:'secret',width:30,height:20,expiresAt:Date.now()+60000};
 const selected={assistId:'s',preview};
 await t.test('远程服务仍可单次提问，原因和设置一一对应且不重复',async()=>{
  await withClickDom(async dom=>{
   const view:Partial<AssistView>={liveReasons:['asr_remote','model_remote','vision_missing','model_remote']};
   await dom.mount(element(view));
   assert.match(dom.markup(),/查看一次.*录音提问/);
   assert.match(dom.markup(),/远程语音识别/);
   assert.match(dom.markup(),/远端运行且不支持读图/);
   assert.equal(dom.markup().match(/模型设置/g)?.length,1);
   await dom.mount(element({...view,...selected}));
   assert.match(dom.markup(),/仍可录音提问/);
   assert.doesNotMatch(dom.markup(),/secret|开启本机连续协作/);
   assert.deepEqual(actions,[]);
   await dom.click('语音设置');await dom.click('模型设置');
   assert.deepEqual(actions,['voice','models']);
  });
 });
 await t.test('语音输入未配置时，选窗前后均给出设置入口，忙碌时不能跳转',async()=>{
  await withClickDom(async dom=>{
   const view:Partial<AssistView>={liveReasons:['asr_missing','continuous_disabled']};
   for(const state of [view,{...selected,...view}]){
    await dom.mount(element(state,true));
    assert.match(dom.markup(),/需启用语音输入/);
    assert.doesNotMatch(dom.markup(),/可录音提问/);
    assert.equal(dom.markup().match(/disabled/g)?.length,2);
    await dom.click('语音设置');await dom.click('电脑操作');
   }
   assert.deepEqual(actions,['voice','models']);
   await dom.mount(element({...selected,...view}));await dom.click('电脑操作');
   assert.equal(actions.at(-1),'computer');
  });
 });
 await t.test('仅在有效预览且无输入时让位给真正的启动按钮，过期和不可信文稿提示重新选窗',()=>{
  const ready={...selected,liveAvailable:true,liveReasons:[]};
  assert.equal(renderToStaticMarkup(element(ready)),'');
  assert.match(renderToStaticMarkup(element(ready,false,true)),/清空问题和补充摘录/);
  assert.match(renderToStaticMarkup(element({...ready,preview:{...preview,expiresAt:0}})),/已过期/);
  assert.match(renderToStaticMarkup(element({...selected,liveReasons:['document_unverified']})),/无法确认当前文稿/);
  assert.match(renderToStaticMarkup(element({...selected,liveReasons:['frame_edited']})),/重新选窗/);
 });
 await t.test('宿主缺少原因时不猜测配置或自动重试，用户仍可手动换窗',async()=>{
  await withClickDom(async dom=>{
   await dom.mount(element({...selected,liveAvailable:false}));
   assert.doesNotMatch(dom.markup(),/远程语音识别|模型设置/);
   await dom.click('换个窗口');assert.equal(actions.at(-1),'window');
  });
 });
});
