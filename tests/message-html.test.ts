import {test} from 'node:test';
import assert from 'node:assert/strict';
import {messageHtmlArtifacts,maxMessageHtmlArtifacts} from '../src/protocol/message-html.js';
import {artifactDownloadIdentity} from '../src/protocol/artifact-download.js';

const message={roomId:'room',messageId:'reply',sender:{kind:'agent',logicalAgentId:'member'}};
const html='<!doctype html><meta charset="utf-8"><title>交付流程</title><style>svg{width:100%}</style>'+
 '<svg><text>一 + 二</text></svg><script>[1,2].map(x=>x+1)</script>';
const encoded=encodeURIComponent(html).replace('%3D%3E','=>').replace('%2B','+');
const link='[预览流程](<data:text/html;charset=utf-8,'+encoded+'>)';
const document='<html lang="zh-CN">\r\n<body>报告</body>\r\n</html>';
const fence='```html\r\n'+document+'\r\n```';
const from=(text:string)=>messageHtmlArtifacts({...message,text});

test('rich replies keep the full literal arrow, UTF-8, surrounding prose and bounded document ranges',()=>{
 const intro='完成了，保存为 `flow.html`。\n',between='\n还有一份：\r\n';
 const text=intro+link+between+fence+'\r\n结束。';
 const [a,b]=from(text);
 assert.deepEqual(a,{index:0,name:'flow.html',content:html,start:intro.length,end:intro.length+link.length});
 assert.equal(text.slice(b!.start,b!.end),fence);
 assert.equal(b!.index,1);
 assert.equal(b!.content,document);
 assert.equal(b!.name,'KTeam-2.html');
 assert.deepEqual(from(html),[{index:0,name:'交付流程.html',content:html,start:0,end:html.length}]);
 const base64=Buffer.from(html).toString('base64');
 for(const data of ['data:text/html;base64,'+base64,'<DATA:text/html;CHARSET=UTF-8;base64,'+encodeURIComponent(base64)+'>']){
  const [part]=from('[看板.html]('+data+')');
  assert.equal(part?.content,html);
  assert.equal(part?.name,'看板.html');
 }
});

test('plain data links keep nested JS parentheses and inline code examples stay literal',()=>{
 const page='<html><script>draw(scale(2), () => run())</script></html>';
 const plain='[图表](data:text/html,'+encodeURIComponent(page)+')';
 const prefix='示例 `'+link+'`、``代码 ` '+plain+'``。实际文件 ';
 const text=prefix+plain+'。'+link;
 const [first,second]=from(text);
 assert.deepEqual(first,{index:0,name:'KTeam-1.html',content:page,start:prefix.length,end:prefix.length+plain.length});
 assert.equal(second?.content,html);
 assert.equal(second?.start,text.indexOf(link,prefix.length));
 assert.deepEqual(from(plain.slice(0,-1)),[]);
 assert.deepEqual(from('`'+plain+'`'),[]);
 assert.equal(from('未完成的链接 [查看](data:text/html,broken(\n'+link)[0]?.content,html);
});

test('HTML projection never treats malformed, partial, privileged or oversized data as a document',()=>{
 for(const text of [
  '```html\n'+document,'```js\n'+link+'\n```','<html><body>截断','<p>一段话</p>','<!doctype html><script>x=>1',
  '```html\n<!doctype html><html><script>ok()</script>\n```',
  '[查看](file:///private/demo.html)','[查看](<data:text/html,%zz>)','[查看](data:text/html;base64,???)',
  '[查看](data:text/html;base64,/w==)','[查看](<data:text/plain,'+encoded+'>)',
  '<tool_call>{"name":"read"}</tool_call>\n'+link,'[查看](<data:text/html,'+encodeURIComponent('<html><tool_call>bad</tool_call></html>')+'>)',
  'a'.repeat(512*1024)+link
 ])assert.deepEqual(from(text),[],text.slice(0,48));
 for(const patch of [
  {roomId:''},{messageId:''},{sender:{kind:'user'}},{sender:{kind:'agent'}},{sender:{kind:'system'}},
  {sourceRef:{kind:'bot_private_message'}},{sourceRef:{kind:'aimp_event'}},{sourceRef:{kind:'bot_introduction'}},
  {sourceRef:{kind:'aimp_reply',artifactFileId:'attachment'}}
 ])assert.deepEqual(messageHtmlArtifacts({...message,...patch,text:link}),[]);
 assert.equal(from((fence+'\r\n').repeat(maxMessageHtmlArtifacts+2)).length,maxMessageHtmlArtifacts);
 for(const unsafe of ['../report.html','a\\\\b.html','nul.html','a\u202eevil.html','C:out.html'])
  assert.equal(from('保存为 `'+unsafe+'`\n'+link)[0]?.name,'交付流程.html');
});

test('download accepts only in-range message identities without mixed path, payload, tool or file fields',()=>{
 const source={roomId:'room',messageId:'reply',htmlIndex:0};
 assert.deepEqual(artifactDownloadIdentity(source),source);
 for(const htmlIndex of [-1,0.5,'0',null,maxMessageHtmlArtifacts,NaN])assert.throws(()=>artifactDownloadIdentity({...source,htmlIndex}),/invalid_html_index/);
 for(const extra of [{fileId:'file'},{toolCallId:'tool'},{path:'report.html'},{content:html},{name:'report.html'}]){
  assert.throws(()=>artifactDownloadIdentity({...source,...extra}),/unknown_field/);
 }
});
