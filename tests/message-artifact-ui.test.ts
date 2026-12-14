import assert from 'node:assert/strict';
import {test} from 'node:test';
import {writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {act,createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {privateTempDir} from './helpers/private-temp.js';
import {withClickDom} from './helpers/react-act-dom.js';

const id={roomId:'room',messageId:'reply'};
const agent={...id,roomSequence:6,sender:{kind:'agent',logicalAgentId:'designer'}};
const page='<!doctype html><html><title>进度</title><body><script>secretMarker()</script></body></html>';
const block=['网页已就绪。','```html',page,'```','请核对日期。'].join('\n');
const dataLink='[周报.html](data:text/html;base64,'+Buffer.from(page).toString('base64')+')';

test('会话网页只在明确操作时使用原消息身份，普通代码和原有产物入口不变',async t=>{
 const output=await build({
  stdin:{resolveDir:join(process.cwd(),'desktop/renderer/src'),contents:[
   "export {MessageRow} from './components';",
   "export {RuntimeMessageContent} from './harness-status';",
   "export {api} from './api';"
  ].join('\n')},platform:'node',bundle:true,format:'esm',write:false,packages:'external',jsx:'automatic',
  loader:{'.css':'empty','.svg':'text'}
 });
 const dir=privateTempDir(join(process.cwd(),'node_modules/.kteam-page-ui-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const file=join(dir,'ui.mjs');
 writeFileSync(file,output.outputFiles[0]!.text);
 await withClickDom(async dom=>{
  const {MessageRow,RuntimeMessageContent,api}=await import(pathToFileURL(file).href);
  const row=(text:string,props:Record<string,unknown>={},fields:Record<string,unknown>={})=>
   renderToStaticMarkup(createElement(MessageRow,{message:{...agent,text,...fields},bots:[],onAction:assert.fail,...props}));
  const calls:unknown[]=[];
  api.openMessageHtml=async(input:unknown)=>{calls.push(input);return {ok:true};};
  api.downloadArtifact=async(input:unknown)=>{calls.push(input);return {ok:true,cancelled:false};};

  for(const fields of [{},{sourceRef:{kind:'aimp_reply'}},{sourceRef:{kind:'external_agent_reply'}}]){
   const html=row(block,{},fields);
   assert.match(html,/网页已就绪。[\s\S]*进度\.html[\s\S]*打开网页[\s\S]*下载[\s\S]*静态预览[\s\S]*查看源代码[\s\S]*请核对日期。/);
   assert.doesNotMatch(html,/secretMarker|<iframe|<script/);
   assert.match(html,/回复 reply/);
  }
  const mixed=row(block+'\n'+dataLink,{cards:[{offset:block.indexOf('secretMarker'),content:'{}',artifactId:'original'}]});
  assert.match(mixed,/进度\.html[\s\S]*runtime-card[\s\S]*请核对日期。[\s\S]*周报\.html/);
  assert.doesNotMatch(mixed,/secretMarker|data:text|base64/);
  assert.equal(calls.length,0);
  assert.match(row(block,{},{sender:{kind:'user',userId:'user.local'}}),/secretMarker/);
  assert.doesNotMatch(row(block,{},{sender:{kind:'user',userId:'user.local'}}),/打开网页/);
  assert.match(row('```html\n<p>片段</p>\n```'),/片段/);
  assert.doesNotMatch(row('```html\n<p>片段</p>\n```'),/打开网页/);
  assert.match(row('<tool_call>'+block),/工具请求格式错误/);

  const receipt={id:'tool',state:'completed',file:{roomId:id.roomId,name:'进度.html'}};
  const attachment={id:'file',file:receipt.file,attachment:{roomId:id.roomId,messageId:'linked',fileId:'file'}};
  for(const existing of [receipt,attachment]){
   const duplicate=row(block,{files:[existing]});
   assert.doesNotMatch(duplicate,/打开网页|secretMarker/);
   assert.match(duplicate,/查看源代码/);
  }
  assert.match(row(block,{files:[{...receipt,file:{...receipt.file,roomId:'other'}}]}),/打开网页/);

  const text=block+'\n'+dataLink,identity={...id,htmlIndex:1};
  await dom.mount(createElement(RuntimeMessageContent,{message:{...agent,text},text,files:[receipt]}));
  assert.equal(calls.length,0);
  let finish!:()=>void;
  api.openMessageHtml=async(input:unknown)=>{
   calls.push(input);
   await new Promise<void>(resolve=>{finish=resolve;});
   return {ok:false};
  };
  await dom.click('打开网页');
  await dom.click('下载');
  assert.deepEqual(calls,[identity]);
  await act(async()=>finish());
  assert.match(dom.markup(),/role="alert"/);
  await dom.click('下载');
  assert.deepEqual(calls,[identity,identity]);
  assert.match(dom.markup(),/已保存/);
  api.downloadArtifact=async()=>({ok:true,cancelled:true});
  await dom.click('下载');
  assert.doesNotMatch(dom.markup(),/已保存|role="alert"/);
  api.downloadArtifact=async()=>({ok:true});
  await dom.click('下载');
  assert.match(dom.markup(),/role="alert"/);
  const previews:unknown[]=[];
  window.dispatchEvent=event=>{previews.push((event as CustomEvent).detail);return true;};
  await dom.click('静态预览');
  assert.deepEqual(previews,[identity]);
  assert.doesNotMatch(dom.markup(),/role="alert"/);
 });
});
