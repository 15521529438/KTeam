import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {act,createElement} from 'react';
import {build} from 'esbuild';
import {withClickDom} from './helpers/react-act-dom.js';
import {privateTempDir} from './helpers/private-temp.js';

test('语音入口只显示图标，提示当前快捷键，单聊与浮窗各自打开，拒绝时不重试或开麦',async t=>{
 const folder=privateTempDir(join(process.cwd(),'node_modules/.kteam-voice-entry-'));
 t.after(()=>rmSync(folder,{force:true,recursive:true}));
 const file=join(folder,'entry.mjs');
 const output=await build({
  stdin:{resolveDir:join(process.cwd(),'desktop/renderer/src'),
   contents:"export {VoiceAssistEntry} from './voice-assist-entry'; export {VoiceCall} from './voice-call';"},
  bundle:true,platform:'node',format:'esm',packages:'external',write:false,jsx:'automatic',loader:{'.css':'empty','.svg':'text'},define:{'globalThis.navigator':'{"platform":"MacIntel"}'}
 });
 writeFileSync(file,output.outputFiles[0]!.contents);
 const actions:string[]=[];
 let shortcut='OptionTap',busy=true;
 let refresh:(()=>Promise<void>)|undefined;
 await withClickDom(async dom=>{
  Object.assign(window,{kteam:{
   pointAskSettings:async()=>({voice:{shortcut}}),
   onPointAskSettingsChanged:(callback:()=>Promise<void>)=>{refresh=callback;return ()=>{refresh=undefined;};},
   mainMicrophone:async()=>actions.push('microphone'),
   screenAssist:async()=>actions.push('capture'),
   openVoiceAssist:async(...args:unknown[])=>{
    if(args.length){assert.deepEqual(args,['r']);actions.push('direct-panel');return {ok:true};}
    actions.push('panel');
    return busy?{ok:false,code:'voice_busy'}:{ok:true};
   },
  }});
  const {VoiceAssistEntry,VoiceCall}=await import(pathToFileURL(file).href);
  const notice=(message:string)=>actions.push(message);
  await dom.mount(createElement(VoiceCall,{roomId:'r',botId:'b',name:'助理',messages:[],notice}));
  const header=dom.markup();
  assert.match(header,/<button[^>]*aria-label="语音协作"[^>]*><svg[^>]*aria-hidden="true"/);
  assert.match(header,/<button[^>]*title="语音通话"[^>]*aria-label="语音通话"[^>]*><svg[^>]*aria-hidden="true"/);
  assert.equal(header.replace(/<[^>]*>/g,''),'');
  await dom.click('语音协作');
  assert.deepEqual(actions.splice(0),['direct-panel']);
  await dom.mount(createElement(VoiceAssistEntry,{notice,open:()=>actions.push('direct')}));
  assert.match(dom.markup(),/title="语音协作 · 全局快捷键 轻按 ⌥ Option"/);
  assert.match(dom.markup(),/aria-keyshortcuts="Alt"/);
  shortcut='Command+Shift+Alt+Space';
  await act(async()=>{await refresh?.();});
  assert.match(dom.markup(),/title="语音协作 · 全局快捷键 ⇧⌥⌘ 空格"/);
  assert.match(dom.markup(),/Meta\+Shift\+Alt\+Space/);
  assert.deepEqual(actions,[]);
  await dom.click('语音协作');
  assert.deepEqual(actions,['direct']);
  shortcut='Control+Shift+Space';
  await act(async()=>{await refresh?.();});
  assert.match(dom.markup(),/Control\+Shift\+Space/);
  assert.doesNotMatch(dom.markup(),/⇧⌥⌘/);
  shortcut='Control+Space';
  await act(async()=>{await refresh?.();});
  assert.match(dom.markup(),/aria-keyshortcuts="Control\+Space"/);
  assert.match(dom.markup(),/全局快捷键 ⌃ 空格（Ctrl \+ Space）/);
  shortcut='OptionTapOrControlSpace';
  await act(async()=>{await refresh?.();});
  assert.match(dom.markup(),/aria-keyshortcuts="Alt Control\+Space"/);
  assert.match(dom.markup(),/全局快捷键 轻按 ⌥ Option 或 ⌃ 空格/);
  assert.deepEqual(actions,['direct']);
  shortcut='off';
  await dom.mount(createElement(VoiceAssistEntry,{notice}));
  assert.doesNotMatch(dom.markup(),/aria-keyshortcuts|全局快捷键/);
  assert.match(dom.markup(),/title="语音协作 · 唤起后直接说话，不带入此会话内容"/);
  await dom.click('语音协作');
  assert.match(actions.at(-1)!,/先结束/);
  busy=false;
  await dom.click('语音协作');
  assert.deepEqual(actions.filter(x=>!/先结束/.test(x)),['direct','panel','panel']);
 });
 assert.equal(refresh,undefined);
});
