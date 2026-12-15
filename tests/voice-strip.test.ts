import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {act,createElement} from 'react';
import {build} from 'esbuild';
import {withClickDom} from './helpers/react-act-dom.js';
import {privateTempDir} from './helpers/private-temp.js';

test('顶部语音条在确认前不打开麦克风或选窗，开启途中取消，拒绝后可恢复，改口与关闭可撤销',async t=>{
 const folder=privateTempDir(join(process.cwd(),'node_modules/.kteam-voice-strip-'));
 t.after(()=>rmSync(folder,{force:true,recursive:true}));
 const file=join(folder,'strip.mjs');
 const output=await build({
  stdin:{resolveDir:join(process.cwd(),'desktop/renderer/src'),contents:"export {VoiceStrip} from './voice-strip';"},
  bundle:true,platform:'node',format:'esm',packages:'external',write:false,jsx:'automatic',loader:{'.css':'empty'},
  plugins:[{name:'test-microphone',setup(builder){
   builder.onResolve({filter:/voice-capture$/},()=>({path:'microphone',namespace:'test'}));
   builder.onLoad({filter:/.*/,namespace:'test'},()=>({contents:'export const microphone=(...args)=>window.capture(...args)'}));
  }}]
 });
 writeFileSync(file,output.outputFiles[0]!.contents);
 const {VoiceStrip}=await import(pathToFileURL(file).href);
 const actions:string[]=[];
 let toggle!:(()=>void),opening:((result:{id:string})=>void)|undefined;
 let signal:AbortSignal|undefined,receive:((pcm:Int16Array)=>void)|undefined,attempt=0;
 await withClickDom(async dom=>{
  Object.assign(window,{
   pointAssist:{
    onToggle:(callback:()=>void)=>{toggle=callback;return ()=>{};},
    finish:async()=>actions.push('close'),
    voiceBar:async(input:any)=>{
     actions.push(input.action);
     if(input.action==='inspect')return {stamp:'consent',provider:'https://model.test',model:'model',asr:'https://speech.test',streaming:false};
     if(input.action==='begin'){
      assert.equal(input.confirmed,true);
      assert.equal(input.stamp,'consent');
      if(++attempt===1)return new Promise(resolve=>{opening=resolve;});
      return {id:'active'};
     }
     if(input.action==='cancelBegin')assert.equal(input.stamp,'consent');
     if(input.action==='stop')assert.equal(input.id,attempt===1?'late':'active');
     return {ok:true};
    },
   },
   capture:async(s:AbortSignal,feed:typeof receive)=>{
    if(attempt===2)throw new Error('NotAllowedError');
    signal=s;receive=feed;
   }
  });
  await dom.mount(createElement(VoiceStrip,{target:{roomId:'r',name:'助理',botId:'bot'},screen:()=>actions.push('screen')}));
  assert.equal(actions.length,0);
  assert.doesNotMatch(dom.markup(),/转写|录音|草稿|<select/);
  await dom.click('开启语音');
  assert.deepEqual(actions,['inspect']);
  assert.match(dom.markup(),/speech.test/);assert.match(dom.markup(),/model.test/);
  await dom.click('取消开启');
  assert.deepEqual(actions.splice(0),['inspect','cancelBegin']);
  await dom.click('开启语音');
  await dom.click('确认并开始');
  await act(async()=>toggle());
  assert.deepEqual(actions,['inspect','begin','cancelBegin']);
  await act(async()=>opening?.({id:'late'}));
  assert.equal(signal,undefined);
  assert.equal(actions.at(-1),'stop');
  await dom.click('开启语音');await dom.click('确认并开始');
  assert.match(dom.markup(),/无法使用麦克风/);
  await dom.click('开启语音');await dom.click('确认并开始');
  assert.match(dom.markup(),/正在听/);
  await act(async()=>{for(let i=0;i<9;i++)receive!(new Int16Array(320).fill(1500));});
  await act(async()=>toggle());
  assert.match(dom.markup(),/已打断/);
  assert.equal((signal as AbortSignal|undefined)?.aborted,false);
  await act(async()=>toggle());
  assert.equal((signal as AbortSignal|undefined)?.aborted,true);
  assert.equal(actions.includes('audio'),false);
  assert.equal(actions.includes('screen'),false);
  await dom.click('选择窗口');
  assert.equal(actions.at(-1),'screen');
  await dom.click('关闭语音条');
  assert.equal(actions.at(-1),'close');
 });
});
