import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {act,createElement} from 'react';
import {build} from 'esbuild';
import {withClickDom} from './helpers/react-act-dom.js';
import {privateTempDir} from './helpers/private-temp.js';

test('语音协作入口显示生效快捷键，单聊与浮窗各自打开，拒绝时不重试或开麦',async t=>{
 const folder=privateTempDir(join(process.cwd(),'node_modules/.kteam-voice-entry-'));
 t.after(()=>rmSync(folder,{force:true,recursive:true}));
 const file=join(folder,'entry.mjs');
 const output=await build({
  entryPoints:['desktop/renderer/src/voice-assist-entry.tsx'],bundle:true,platform:'node',format:'esm',
  packages:'external',write:false,jsx:'automatic',loader:{'.css':'empty'},define:{'globalThis.navigator':'{"platform":"MacIntel"}'}
 });
 writeFileSync(file,output.outputFiles[0]!.contents);
 const {VoiceAssistEntry}=await import(pathToFileURL(file).href);
 const actions:string[]=[];
 let shortcut='Command+Shift+Alt+Space',busy=true;
 let refresh:(()=>Promise<void>)|undefined;
 await withClickDom(async dom=>{
  Object.assign(window,{kteam:{
   pointAskSettings:async()=>({voice:{shortcut}}),
   onPointAskSettingsChanged:(callback:()=>Promise<void>)=>{refresh=callback;return ()=>{refresh=undefined;};},
   mainMicrophone:async()=>actions.push('microphone'),
   screenAssist:async()=>actions.push('capture'),
   openVoiceAssist:async(...args:unknown[])=>{
    assert.deepEqual(args,[]);actions.push('panel');
    return busy?{ok:false,code:'voice_busy'}:{ok:true};
   },
  }});
  const notice=(message:string)=>actions.push(message);
  await dom.mount(createElement(VoiceAssistEntry,{notice,open:()=>actions.push('direct')}));
  assert.match(dom.markup(),/语音协作/);
  assert.match(dom.markup(),/Meta\+Shift\+Alt\+Space/);
  assert.deepEqual(actions,[]);
  await dom.click('语音协作');
  assert.deepEqual(actions,['direct']);
  shortcut='Control+Shift+Space';
  await act(async()=>{await refresh?.();});
  assert.match(dom.markup(),/Control\+Shift\+Space/);
  assert.doesNotMatch(dom.markup(),/⇧⌥⌘/);
  shortcut='off';
  await dom.mount(createElement(VoiceAssistEntry,{notice}));
  assert.doesNotMatch(dom.markup(),/aria-keyshortcuts|全局快捷键/);
  await dom.click('语音协作');
  assert.match(actions.at(-1)!,/先结束/);
  busy=false;
  await dom.click('语音协作');
  assert.deepEqual(actions.filter(x=>!/先结束/.test(x)),['direct','panel','panel']);
 });
 assert.equal(refresh,undefined);
});
