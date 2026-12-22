import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createAssistCapture} from '../desktop/assist-capture.js';
import {actionStep,bindFocusedEditor,bottomEditor,directEntrySite,needsEditorFocus,sameDirectEntry,voiceSurface} from '../desktop/voice-controls.js';
import {genericEntryTarget,spokenComposition,spokenEntry} from '../src/service/spoken-entry.js';
import {visualOperationRequested} from '../src/service/spoken-navigation.js';
import type {VoiceControl} from '../src/protocol/voice-control.js';

const window={x:0,y:40,width:860,height:600,frontTitle:'工作区'};
const field={role:'AXTextArea',enabled:true,actions:['AXPress'],in_web_content:true,
 frame:{x:40,y:480,w:500,h:18},element_index:1,element_token:'first:1'};
const lower={...field,element_index:2,element_token:'first:2',frame:{x:32,y:560,w:548,h:34}};
const snapshot=(items:unknown[]=[field,lower],frontTitle='工作区')=>
 voiceSurface('应用','工作区',{...window,frontTitle},items,Buffer.from('frame'));
const write={action:'setText',id:2,text:'明天上午开会'} as const;
const proof={role:lower.role,...lower.frame};

test('前台多编辑区按明确的底部位置或原生焦点区分，能力只绑定当前快照和直写',async()=>{
 for(const focus of [false,true]){
  const {surface,tokens}=snapshot();
  assert.equal(directEntrySite(surface,write),undefined);
  assert.equal(focus?bindFocusedEditor(surface,proof):bottomEditor(surface),2);
  assert.ok(directEntrySite(surface,write));
  assert.equal(needsEditorFocus(surface),focus);
  assert.equal(bindFocusedEditor(surface,{role:field.role,...field.frame}),undefined);
  assert.equal(directEntrySite(surface,{...write,id:1}),undefined);
  assert.throws(()=>actionStep(surface,tokens,write),/assist_control_blocked/);
  assert.throws(()=>actionStep(surface,tokens,{action:'focus',id:2}),/assist_control_blocked/);
  const fresh=snapshot([{...field,element_token:'second:1'},{...lower,element_token:'second:2'}]);
  assert.ok(sameDirectEntry(surface,write,fresh.surface));
  assert.equal(needsEditorFocus(fresh.surface),focus);
  assert.deepEqual(actionStep(fresh.surface,fresh.tokens,write,true),{tool:'set_value',args:{element_token:'second:2',value:write.text}});
  for(const altered of [snapshot([lower]),snapshot([lower,field]),snapshot([field,lower],'其他'),
   snapshot([{...field,frame:{...field.frame,y:484}},lower]),snapshot([field,{...lower,value:' '}]),
   snapshot([{...field,read_only:true},lower]),snapshot([field,{...lower,identifier:'other'}])]){
   assert.equal(sameDirectEntry(surface,write,altered.surface),false);
  }
 }
 await assert.rejects(createAssistCapture().applicationSource('stale',new AbortController().signal),/assist_changed/);
});

test('不根据哪个为空猜测目标，焦点证据必须精确，底部候选不能与其他编辑区并排或重叠',()=>{
 for(const patch of [{x:42},{w:539},{role:'AXTextField'},{h:null}]){
  assert.equal(bindFocusedEditor(snapshot().surface,{...proof,...patch}),undefined);
 }
 for(const patch of [{value:'草稿'},{value:' '},{role:'AXSearchField'},{subrole:'AXSearchField'},{label:'查找'},{label:'验证码'},
  {enabled:false},{is_password:true},{read_only:true},{element_token:'first:1'}]){
  const surface=snapshot([field,{...lower,...patch}]).surface;
  assert.equal(bindFocusedEditor(surface,proof),undefined,JSON.stringify(patch));
  assert.notEqual(bottomEditor(surface),2);
 }
 const side={...field,frame:{...field.frame,x:602,w:140,y:560}};
 assert.equal(bottomEditor(snapshot([side,lower]).surface),undefined);
 const overlapping=snapshot([{...field,frame:{...field.frame,y:545}},lower]).surface;
 assert.equal(bindFocusedEditor(overlapping,proof),undefined);
 assert.equal(bottomEditor(overlapping),undefined);
 assert.equal(bottomEditor(snapshot([field,lower],'非前台').surface),undefined);
 assert.equal(bindFocusedEditor(snapshot([field,lower],'非前台').surface,proof),undefined);
});

test('单换行仅允许前台网页多行框进入原生空段落核验，空白、图片占位和多换行仍拒绝',()=>{
 const candidate=(patch:object,title?:string)=>directEntrySite(snapshot([{...field,value:'\n',...patch}],title).surface,{...write,id:1});
 assert.ok(candidate({}));
 assert.equal(candidate({},'其他'),undefined);
 for(const patch of [{role:'AXTextField'},{in_web_content:false},{value:'\n\n'},{value:' '},{value:'\uFFFC'},{value:'\u200b'}]){
  assert.equal(candidate(patch),undefined);
 }
});

const editor:VoiceControl={id:3,role:'AXTextArea',label:'正文',actions:['setText']};
test('输入栏里的自然口述区分待输入的原文和请求生成一句话',()=>{
 for(const [speech,text,position] of [
  ['请在这个界面下面的输入栏里写一行字，明天上午开会','明天上午开会','bottom'],
  ['在输入栏写你好','你好','focused'],
  ['在底部的编辑框里写上一句话，周三见','周三见','bottom'],
  ['请帮我在这个输入框里输入一行文字，内容是明早 9:30 见','明早 9:30 见','focused'],
  ['在文本框里，写「一句话」','一句话','focused'],
  ['在输入栏里写一行字，内容是“你好，世界！”','你好，世界！','focused']
 ] as const){
  assert.equal(visualOperationRequested(speech),true,speech);
  assert.equal(genericEntryTarget(speech),position,speech);
  assert.deepEqual(spokenEntry(speech,[editor]),{field:'正文',plan:{action:'setText',id:3,text}},speech);
  assert.equal(spokenComposition(speech,[editor]),undefined);
 }
 for(const speech of ['在输入栏里写行字','请在输入栏里写行字。','请在输入栏里，写行字','在输入栏里写一句话',
  '在输入栏里随便写一句话','请在底部的编辑框写一句祝福语。']){
  assert.equal(visualOperationRequested(speech),true,speech);
  assert.equal(genericEntryTarget(speech),speech.includes('底部')?'bottom':'focused');
  assert.equal(spokenEntry(speech,[editor]),undefined);
  assert.deepEqual(spokenComposition(speech,[editor]),{id:3});
  assert.equal(spokenComposition(speech,[editor,{...editor,id:4}]),'ambiguous');
  for(const patch of [{role:'AXSearchField'},{label:'搜索'},{label:'令牌'},{actions:[]}]){
   assert.equal(spokenComposition(speech,[{...editor,...patch}]),'unavailable');
  }
 }
});

test('只有位置明确的输入指令能纠正开头的同音介词，正文和改口不变',()=>{
 for(const speech of ['请再输入栏里写行字。','再输入框中写一句话','帮我再底部的编辑框里面，写一句问候语。']){
  assert.deepEqual(spokenComposition(speech,[editor]),{id:editor.id},speech);
  assert.equal(spokenEntry(speech,[editor]),undefined);
 }
 assert.deepEqual(spokenEntry('麻烦你再输入区内写一行字，明天再见。',[editor]),
  {field:'正文',plan:{action:'setText',id:editor.id,text:'明天再见'}});
 for(const speech of ['再输入栏写一句话','不要再输入栏里写行字','他说请再输入框里写行字','再输入栏里写行字然后发送','请再输入栏里写行字，算了']){
  assert.equal(spokenComposition(speech,[editor]),undefined,speech);
  assert.equal(spokenEntry(speech,[editor]),undefined,speech);
 }
});

test('转述、否定、纠正、复合和敏感指令不能直写或触发生成，具名目标不能被焦点替代',()=>{
 for(const speech of ['不要在输入栏写你好','在输入栏里写一句话吗','在输入栏里写一句话并发送','在输入栏里写行字然后点击按钮',
  '在编辑框写一行字，发给同事','在输入栏里写一句祝福语，然后打开日历','在输入栏里写内容，改口','在输入栏里写我的密码',
  '他说在输入栏里写行字','在输入栏里写着你好','在输入栏里写了一句话','在输入栏里写行字，改成周三','在输入栏里写一行字，',
  '在输入栏里写一行字，内容是','在输入栏里写一句话，内容为：']){
  assert.equal(genericEntryTarget(speech),undefined,speech);
  assert.equal(spokenEntry(speech,[editor]),undefined,speech);
  assert.equal(spokenComposition(speech,[editor]),undefined,speech);
 }
 assert.equal(genericEntryTarget('在备注输入框里输入周六'),undefined);
});
