import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {join} from 'node:path';
import {rmSync,writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {privateTempDir} from './helpers/private-temp.js';

test('窗口协作的预览、录音与本人跟进边界',async t=>{
 const result=await build({
  stdin:{resolveDir:join(process.cwd(),'desktop/renderer/src'),contents:[
   "export * from './screen-assist-preview';",
   "export * from './screen-assist-settings';",
   "export * from './screen-assist-voice';",
   "export * from './screen-assist-note';",
   "export {AssistGoal} from './screen-assist';",
   "export {api} from './api';",
   "export {utterance} from './voice-capture';"
  ].join('\n')},platform:'node',bundle:true,format:'esm',write:false,packages:'external',jsx:'automatic',
  loader:{'.css':'empty','.svg':'text'},define:{window:'{"kteam":{}}'}
 });
 const directory=privateTempDir(join(process.cwd(),'node_modules/.kteam-assist-render-'));
 t.after(()=>rmSync(directory,{force:true,recursive:true}));
 const file=join(directory,'test.mjs');
 writeFileSync(file,result.outputFiles[0]!.text);
 const ui=await import(pathToFileURL(file).href);
 const render=(name:string,props:Record<string,unknown>)=>renderToStaticMarkup(createElement(ui[name],props));
 await t.test('窗口协作三项设置分别提交，带上读取时的版本，保存中不再接受操作',()=>{
  const data={ok:true,revision:4,enabled:false,continuous:false,notes:false};
  const panel=render('AssistToggles',{data,busy:false});
  assert.equal(panel.match(/aria-checked="false"/g)?.length,3);
  assert.match(panel,/允许追加个人跟进/);
  const reviewing=render('AssistToggles',{data:{...data,notes:true},busy:true});
  assert.equal(reviewing.match(/disabled/g)?.length,3);
  const saved={...data,enabled:true,continuous:true};
  assert.deepEqual(ui.assistPreferenceChange(saved,'notes',true),
   {expectedRevision:4,enabled:true,continuous:true,notes:true});
  assert.deepEqual(ui.assistPreferenceChange(saved,'enabled',false),
   {expectedRevision:4,enabled:false,continuous:true,notes:false});
 });
 await t.test('仅在提交前提供裁剪与遮挡，方向键及反向拖动不得越界',()=>{
  const frame={width:1280,height:800,png:'YWJj'};
  const editor=render('AssistPreview',{frame,canEdit:true});
  assert.match(editor,/裁剪/);
  assert.match(editor,/遮挡/);
  const box=ui.selection({x:1.05,y:.75},{x:-.1,y:.25});
  assert.deepEqual(box,{x:0,y:.25,w:1,h:.5});
  assert.deepEqual(ui.adjust(box,'ArrowRight',false),box);
  assert.deepEqual(ui.adjust(box,'ArrowRight',true),box);
  assert.deepEqual(ui.adjust(box,'ArrowDown',false),{...box,y:.27});
  assert.deepEqual(ui.adjust(box,'ArrowUp',true),{...box,h:.48});
  const answer=render('AssistPreview',{frame,canEdit:false,highlight:box});
  assert.doesNotMatch(answer,/裁剪|遮挡|<button/);
  assert.match(answer,/建议位置，距左 0%，距顶 25%/);
 });
 await t.test('只展示本房间允许关联的普通原话，默认不创建目标',()=>{
  const original={roomId:'r',messageId:'m1',sender:{kind:'user',userId:'user.local'},text:'核对范围',roomSequence:1};
  const messages=[
   {...original,roomId:'other',messageId:'m2',text:'房间外'},
   {...original,sourceRef:{kind:'bot_private_message'},messageId:'m3',text:'私下信息'},
  ];
  const empty=render('AssistGoal',{messages,roomId:'r'});
  assert.match(empty,/没有可关联/);assert.doesNotMatch(empty,/<select|房间外|私下信息/);
  const form=render('AssistGoal',{messages:[original,...messages],roomId:'r'});
  assert.match(form,/核对范围/);assert.match(form,/<button[^>]+disabled/);
  assert.doesNotMatch(form,/房间外|私下信息/);
 });
 await t.test('追加只面向本会话可编辑的未完成目标，进入前不显示草稿或选择目标',()=>{
  const props={roomId:'r',assistId:'s',draft:'本机核实草稿',disabled:false,onBusy:()=>{}};
  const button=render('AssistNote',props);
  assert.match(button,/追加到已有跟进/);
  assert.doesNotMatch(button,/本机核实草稿|<select|确认追加/);
  assert.equal(render('AssistNote',{...props,disabled:true}),'');
  const row={plan:{title:'核对客户回执'},allowed:['note']};
  const item={roomId:'r',messageId:'m1',revision:3,outcomes:[
   {...row,accepted:{}},{...row,closed:{}},{...row,allowed:[]},row
  ]};
  assert.deepEqual(ui.assistNoteTargets([item,{...item,roomId:'other'},{...item,stopped:true}],'r'),
   [{index:3,title:row.plan.title,messageId:'m1',expectedRevision:3}]);
 });
 await t.test('本机录音一次性消费，取消和复用不再产生可上传数据',()=>{
  const frame=new Int16Array(320).fill(122);
  const cancelled=new ui.VoiceSegment();
  cancelled.feed(frame);cancelled.clear();
  assert.ok(frame.every(sample=>sample===0));
  assert.throws(()=>cancelled.consume(),/voice_no_speech/);
  cancelled.feed(frame);
  assert.equal(cancelled.duration,0);
  const segment=new ui.VoiceSegment();
  assert.equal(segment.feed(new Int16Array(480320)),true);
  assert.equal(segment.duration,30);
  const wav=Buffer.from(segment.consume(),'base64');
  assert.equal(wav.length,44+480000*2);
  assert.equal(wav.toString('ascii',8,12),'WAVE');
  assert.throws(()=>segment.consume(),/voice_no_speech/);
 });
 await t.test('录音仅显示当前识别服务，不显示凭据，未配置时不可用',()=>{
  const voice={defaultProfileId:'s',asrEnabled:true,profiles:{s:{baseUrl:'https://example.test/v1/?secret=private',model:'asr'}}};
  assert.deepEqual(ui.voiceDestination({revision:'r',settings:{voice}}),{host:'example.test',model:'asr',revision:'r'});
  assert.equal(ui.voiceDestination({revision:'r',settings:{voice:{...voice,asrEnabled:false}}}),undefined);
 });
 await t.test('通话切换时晚到的流式会话也要关闭，关闭失败不能声称已停流',async()=>{
  const calls:string[]=[];
  let begin:(value:{id:string})=>void;
  ui.api.voiceStream=async(input:{action:string})=>{
   calls.push(input.action);
   if(input.action==='start')return new Promise(resolve=>{begin=resolve;});
   throw Error('disconnect');
  };
  const audio=ui.utterance({settings:{voice:{defaultProfileId:'s',profiles:{s:{provider:'volcengine',baseUrl:'wss://example.test/'}}}}},()=>{},()=>{});
  for(let i=0;i<6;i++)audio.feed(new Int16Array(320));
  await Promise.resolve();
  audio.cancel();
  begin!({id:'s'});
  assert.equal(await audio.drained(),false);
  assert.deepEqual(calls,['start','cancel']);
 });
});
