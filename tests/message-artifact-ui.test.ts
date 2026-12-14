import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {act,createElement,useState} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {privateTempDir} from './helpers/private-temp.js';
import {withClickDom} from './helpers/react-act-dom.js';

const id={roomId:'room',messageId:'reply'};
const agent={...id,roomSequence:6,sender:{kind:'agent',logicalAgentId:'designer'}};
const page='<!doctype html><html><title>进度</title><body><script>secretMarker()</script></body></html>';
const block=['网页已就绪。','```html',page,'```','请核对日期。'].join('\n');
const dataLink='[周报.html](data:text/html;base64,'+Buffer.from(page).toString('base64')+')';

async function buildUI(t:TestContext){
 const output=await build({
  stdin:{resolveDir:join(process.cwd(),'desktop/renderer/src'),contents:[
   "export {MessageRow} from './components';",
   "export {RuntimeMessageContent} from './harness-status';",
   "export {api} from './api';",
   "export {ArtifactViewer,showGeneratedFile,showMessageHtml,showMessageAttachment} from './artifact-viewer';"
  ].join('\n')},platform:'node',bundle:true,format:'esm',write:false,packages:'external',jsx:'automatic',
  loader:{'.css':'empty','.svg':'text'}
 });
 const dir=privateTempDir(join(process.cwd(),'node_modules/.kteam-page-ui-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const file=join(dir,'ui.mjs');
 writeFileSync(file,output.outputFiles[0]!.text);
 return pathToFileURL(file).href;
}

test('会话网页只在明确操作时使用原消息身份，普通代码和原有产物入口不变',async t=>{
 const bundle=await buildUI(t);
 await withClickDom(async dom=>{
  const {MessageRow,RuntimeMessageContent,api}=await import(bundle);
  const row=(text:string,props:Record<string,unknown>={},fields:Record<string,unknown>={})=>
   renderToStaticMarkup(createElement(MessageRow,{message:{...agent,text,...fields},bots:[],onAction:assert.fail,...props}));
  const calls:unknown[]=[];
  api.openMessageHtml=async(input:unknown)=>{calls.push(input);return {ok:true};};
  api.downloadArtifact=async(input:unknown)=>{calls.push(input);return {ok:true,cancelled:false};};

  for(const fields of [{},{sourceRef:{kind:'aimp_reply'}},{sourceRef:{kind:'external_agent_reply'}}]){
   const html=row(block,{},fields);
   assert.match(html,/网页已就绪。[\s\S]*进度\.html[\s\S]*打开网页[\s\S]*下载[\s\S]*预览[\s\S]*查看源代码[\s\S]*请核对日期。/);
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
  await dom.click('预览');
  assert.deepEqual(previews,[identity]);
  assert.doesNotMatch(dom.markup(),/role="alert"/);
 });
});


test('网页预览只在点击后使用本次房间的临时地址，异常、重试和换房间不复用旧页面',async t=>{
 const bundle=await buildUI(t);
 await withClickDom(async dom=>{
  const {api,RuntimeMessageContent,ArtifactViewer,showGeneratedFile,showMessageHtml,showMessageAttachment}=await import(bundle);
  const events=new EventTarget();
  window.addEventListener=events.addEventListener.bind(events);
  window.removeEventListener=events.removeEventListener.bind(events);
  window.dispatchEvent=events.dispatchEvent.bind(events);
  const calls:unknown[]=[];
  const link=(digit:string)=>'kteam-preview://page/'+digit.repeat(64);
  const prepared=(url:string)=>({ok:true,url,name:'进度.html',bytes:2048});
  let next=async()=>prepared(link('a'));
  api.prepareHtmlPreview=async(input:unknown)=>{calls.push(input);return next();};
  api.conversationMessage=async()=>({message:{...agent,text:block}});
  api.previewGeneratedFile=async({toolCallId}:{toolCallId:string})=>toolCallId==='txt'?
   {ok:true,name:'note.txt',kind:'text',content:'纯文本',bytes:9}:
   {ok:true,name:'large.HTML',kind:'unsupported',reason:'preview_too_large',content:'',bytes:3*1024*1024};
  api.previewMessageAttachment=async()=>({ok:true,file:{name:'进度.html',bytes:2048},preview:'<script>truncated',truncated:true});
  let changeRoom!:(roomId:string)=>void;
  function Panel(){
   const [roomId,setRoomId]=useState(id.roomId);
   changeRoom=setRoomId;
   return createElement('div',null,createElement(RuntimeMessageContent,{message:{...agent,text:block},text:block,files:[]}),
    createElement(ArtifactViewer,{roomId}));
  }
  await dom.mount(createElement(Panel));
  assert.equal(calls.length,0);
  await dom.click('预览');
  assert.deepEqual(calls,[{...id,htmlIndex:0}]);
  const verify=(digit:string)=>{
   const html=dom.markup();
   assert.ok(html.includes('src="'+link(digit)+'"'));
   assert.match(html,/<iframe[^>]*sandbox="allow-scripts"/);
   assert.match(html,/referrerpolicy="no-referrer"/i);
   assert.match(html,/2.0 KiB · 交互预览 · 离线/);
   assert.doesNotMatch(html,/allow-same-origin|srcdoc|secretMarker|truncated|已截断/i);
  };
  verify('a');
  const file={roomId:id.roomId,toolCallId:'report'};
  next=async()=>prepared(link('b'));
  await act(async()=>{await showGeneratedFile({...file,review:false});});
  assert.deepEqual(calls.at(-1),file);
  verify('b');
  await dom.click('切换静态版');
  assert.doesNotMatch(dom.markup(),/<iframe|交互预览 · 离线/);
  assert.match(dom.markup(),/文件较大/);
  assert.equal(calls.length,2);
  next=async()=>prepared(link('c'));
  await dom.click('切换交互版');
  verify('c');
  assert.equal(calls.length,3);
  const attachment={...id,fileId:'file'};
  next=async()=>prepared(link('d'));
  await act(async()=>showMessageAttachment({...attachment,name:'进度.html',extension:'html'}));
  verify('d');
  assert.deepEqual(calls.at(-1),attachment);
  await act(async()=>{await showGeneratedFile({...file,toolCallId:'txt'});});
  assert.match(dom.markup(),/纯文本/);
  assert.doesNotMatch(dom.markup(),/<iframe|切换静态版/);
  assert.equal(calls.length,4);
  for(const url of ['https://example.invalid/file','data:text/html,hello',link('g'),link('F'),link('f')+'?file=x',link('1').slice(0,-1)]){
   next=async()=>prepared(url);
   await act(async()=>showMessageHtml({...id,htmlIndex:0}));
   assert.match(dom.markup(),/交互预览不可用/);
   assert.doesNotMatch(dom.markup(),/<iframe|secretMarker/);
  }
  next=async()=>{throw Error('forbidden');};
  await dom.click('重新读取');
  assert.doesNotMatch(dom.markup(),/<iframe/);
  next=async()=>prepared(link('e'));
  await dom.click('重新读取');
  verify('e');
  let finish!:(result:ReturnType<typeof prepared>)=>void;
  next=()=>new Promise(resolve=>{finish=resolve;});
  await act(async()=>showMessageHtml({...id,htmlIndex:0}));
  assert.doesNotMatch(dom.markup(),/<iframe/);
  await act(async()=>changeRoom('new-room'));
  await act(async()=>finish(prepared(link('f'))));
  await act(async()=>changeRoom(id.roomId));
  assert.doesNotMatch(dom.markup(),/<aside|<iframe|kteam-preview:/);

  const count=calls.length;
  const target={roomId:'new-room',toolCallId:'jump'};
  next=async()=>prepared(link('b'));
  await act(async()=>{await showGeneratedFile(target);});
  assert.equal(calls.length,count);
  assert.doesNotMatch(dom.markup(),/<aside|<iframe/);
  await act(async()=>{changeRoom(target.roomId);await showGeneratedFile(target);});
  verify('b');
  assert.equal(calls.length,count+1);
  assert.deepEqual(calls.at(-1),target);
 });
});
