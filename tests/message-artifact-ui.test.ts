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
   "export {artifactRows,messageFilesByReply} from './message-files';",
   "export {MessageRow} from './components';",
   "export {htmlVersions} from './artifact-history';",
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

test('同名网页按原作者与房间分组，刷新只提示新版，比较和换版各自校验原件',async t=>{
 const bundle=await buildUI(t);
 await withClickDom(async dom=>{
  const events=new EventTarget();
  window.addEventListener=events.addEventListener.bind(events);
  window.removeEventListener=events.removeEventListener.bind(events);
  window.dispatchEvent=events.dispatchEvent.bind(events);
  const {ArtifactViewer,showMessageHtml,api,htmlVersions}=await import(bundle);
  const original={...agent,text:block},source={...id,htmlIndex:0};
  const fileId='b'.repeat(64),file={fileId,sha256:'c'.repeat(64),hostId:'host',name:'进度.html',bytes:128,extension:'html'};
  const attachment={...agent,attachmentView:true,messageId:'attachment',roomSequence:7,
   text:JSON.stringify({kind:'kteam_message_with_attachments',version:1,text:'',attachments:[file]})};
  const next={...original,messageId:'new',roomSequence:8};
  const unrelated=[
   {...attachment,messageId:'unrelated',roomId:'other'},
   {...next,messageId:'other',sender:{kind:'agent',logicalAgentId:'another'}},
   {...attachment,messageId:'unknown',sender:{kind:'user',userId:'designer'}},
   {...next,messageId:'other-name',text:block.replace('进度','财务')},
   {...next,messageId:'private',sourceRef:{kind:'bot_private_message'}},
  ];
  assert.equal(htmlVersions(source,[...unrelated,original,original],[]).length,1);
  const calls:any[]=[],url=(digit:string)=>'kteam-preview://page/'+digit.repeat(64);
  api.conversationMessage=async({messageId}:{messageId:string})=>({message:{...original,messageId}});
  api.previewMessageAttachment=async()=>({ok:true,file,preview:page});
  let delay=false,finish!:()=>void;
  api.prepareHtmlPreview=async(input:any)=>{
   calls.push(input);
   if(delay)await new Promise<void>(done=>{finish=done;});
   return {ok:true,name:file.name,url:url(input.fileId?'b':input.messageId==='new'?'c':'a'),bytes:128};
  };
  let update!:(items:unknown[])=>void;
  function Preview(){
   const [messages,setMessages]=useState<unknown[]>([original,...unrelated]);update=setMessages;
   return createElement(ArtifactViewer,{roomId:id.roomId,messages});
  }
  await dom.mount(createElement(Preview));
  assert.deepEqual(calls,[]);
  await act(async()=>showMessageHtml(source));
  assert.deepEqual(calls,[source]);
  assert.doesNotMatch(dom.markup(),/并排比较|查看最新版/);
  await act(async()=>update([attachment,original,...unrelated]));
  assert.match(dom.markup(),/版本 1 \/ 2[\s\S]*查看最新版/);
  assert.deepEqual(calls,[source]);
  await dom.click('并排比较');
  const attached={roomId:id.roomId,messageId:attachment.messageId,fileId};
  assert.deepEqual(calls,[source,attached]);
  assert.equal(dom.markup().match(/sandbox="allow-scripts"/g)?.length,2);
  assert.doesNotMatch(dom.markup(),/allow-same-origin|srcdoc|secretMarker/);
  await act(async()=>update([next,attachment,original]));
  assert.match(dom.markup(),/版本 1 \/ 3/);
  assert.equal(calls.length,2);
  await dom.click('仅看此版');
  assert.equal(calls.length,2);
  assert.ok(dom.markup().includes(url('a'))&&!dom.markup().includes(url('b')));
  delay=true;
  await dom.click('下一版');
  assert.deepEqual(calls.at(-1),attached);
  delay=false;
  await dom.click('查看最新版');
  assert.deepEqual(calls.at(-1),{...source,messageId:'new'});
  await act(async()=>finish());
  assert.ok(dom.markup().includes(url('c'))&&!dom.markup().includes(url('b')));
  await dom.click('上一版');
  assert.deepEqual(calls.at(-1),attached);
  assert.match(dom.markup(),/版本 2 \/ 3/);
  await dom.click('并排比较');
  assert.deepEqual(calls.at(-1),source);
  const count=calls.length;
  await act(async()=>update([next,attachment]));
  assert.equal(calls.length,count);
  assert.equal(dom.markup().match(/<iframe/g)?.length,1);
  assert.ok(dom.markup().includes(url('b')));
 });
});

test('生成网页按本机来源区分，旧文件变化时仅允许手动选择同答复且同摘要的副本',async t=>{
 const bundle=await buildUI(t);
 await withClickDom(async dom=>{
  const events=new EventTarget();
  window.addEventListener=events.addEventListener.bind(events);
  window.removeEventListener=events.removeEventListener.bind(events);
  window.dispatchEvent=events.dispatchEvent.bind(events);
  const {ArtifactViewer,showGeneratedFile,api,htmlVersions}=await import(bundle);
  const {roomId}=id,botId=agent.sender.logicalAgentId;
  const fileId='e'.repeat(64),file={fileId,sha256:'c'.repeat(64),hostId:'host',name:'进度.html',bytes:128,extension:'html'};
  const published={...agent,attachmentView:true,messageId:'posted',artifactReplyMessageId:id.messageId,
   text:JSON.stringify({kind:'kteam_message_with_attachments',version:1,text:'',attachments:[file]})};
  const source={roomId,toolCallId:'first'},job=(toolCallId:string,htmlSeries:string,savedAt:number)=>({
   roomId,results:[{botId,messageId:id.messageId}],generatedFiles:[
    {id:toolCallId,state:'completed',botId,file:{name:file.name,roomId,sha256:file.sha256,savedAt,htmlSeries}}]
  });
  const jobs=[job('second','project',20),job('first','project',10),job('unrelated','other',30)];
  assert.deepEqual(htmlVersions({...source,review:true},[published],jobs),[]);
  const match=htmlVersions(source,[published],jobs);
  assert.equal(match.length,2);assert.equal(match[0].copy.fileId,fileId);
  for(const changed of [{roomId:'another'},{artifactReplyMessageId:'another'},{sender:{kind:'agent',logicalAgentId:'someone'}},
   {text:published.text.replace(file.sha256,'a'.repeat(64))}]){
   assert.equal(htmlVersions(source,[{...published,...changed}],jobs)[0].copy,undefined);
  }
  const calls:any[]=[];
  api.previewGeneratedFile=async(input:unknown)=>{calls.push(input);throw Error('generated_file_changed');};
  api.previewMessageAttachment=async()=>({ok:true,file,preview:page});
  api.prepareHtmlPreview=async(input:unknown)=>{
   calls.push(input);return {ok:true,name:file.name,url:'kteam-preview://page/'+'f'.repeat(64),bytes:128};
  };
  await dom.mount(createElement(ArtifactViewer,{roomId,messages:[published],jobs}));
  await act(async()=>{await showGeneratedFile(source);});
  assert.deepEqual(calls,[source]);
  assert.doesNotMatch(dom.markup(),/<iframe/);
  await dom.click('查看会话副本');
  assert.deepEqual(calls.at(-1),{roomId,messageId:'posted',fileId});
  assert.match(dom.markup(),/会话副本[\s\S]*sandbox="allow-scripts"/);
 });
});

test('验收回复点击同路径时使用原文件消息，独立请求、同名异路径和跨成员不借用附件',async t=>{
 const bundle=await buildUI(t);
 await withClickDom(async dom=>{
  const {artifactRows,messageFilesByReply,RuntimeMessageContent}=await import(bundle);
  const {roomId}=id,botId=agent.sender.logicalAgentId;
  const file={fileId:'b'.repeat(64),sha256:'c'.repeat(64),hostId:'host',name:'index.html',bytes:128,extension:'html'};
  const original={...agent,text:'[index.html](/work/demo/index.html)'};
  const posted={...agent,messageId:'file',roomSequence:7,attachmentView:true,artifactReplyMessageId:agent.messageId,
   text:JSON.stringify({kind:'kteam_message_with_attachments',version:1,text:'',attachments:[file]})};
  assert.deepEqual(artifactRows([original,posted]),[{message:posted,workMessage:original}]);
  for(const change of [{roomId:'other'},{roomSequence:9},{attachmentView:false},{artifactReplyMessageId:'other'},
   {sender:{kind:'agent',logicalAgentId:'other'}}]){
   assert.equal(artifactRows([original,{...posted,...change}]).length,2);
  }
  for(const text of ['说明 '+original.text,original.text+'\n还有改动','[说明](/work/demo/index.html)',
   '[index.html](https://example.org/index.html)','[index.html](/work/other.html)']){
   assert.equal(artifactRows([{...original,text},posted]).length,2);
  }
  const final={...agent,messageId:'final',roomSequence:8,text:'交付 [demo/index.html](/work/demo/index.html)'};
  const jobs=[{id:'first',roomId,state:'delivered',results:[{botId,messageId:agent.messageId,taskRef:'task'}]},
   {id:'last',roomId,state:'delivered',originId:'accept',results:[{botId,messageId:final.messageId}]}];
  const input={messageId:'accept',jobId:'first',queuedJobId:'last',botId,status:'queued'};
  const rows=(change={},receipt={},source={})=>messageFilesByReply([original,{...posted,...source},{...final,...change}],jobs,[{...input,...receipt}]).get('final');
  assert.equal(rows({text:'[index.html](/other/index.html)'}),undefined);
  assert.equal(rows({},{independentAt:1}),undefined);
  assert.equal(rows({},{},{sender:{kind:'agent',logicalAgentId:'other'}}),undefined);
  assert.equal(rows({},{},{roomId:'other'}),undefined);
  const opened:unknown[]=[];
  window.dispatchEvent=event=>{opened.push((event as CustomEvent).detail);return true;};
  await dom.mount(createElement(RuntimeMessageContent,{message:final,text:final.text,files:rows()}));
  await dom.click('demo/index.html');
  assert.deepEqual(opened,[{roomId,messageId:'file',fileId:file.fileId,name:file.name,extension:file.extension}]);
 });
});
