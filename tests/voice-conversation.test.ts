import assert from 'node:assert/strict';
import {test} from 'node:test';
import {conversationComposer,conversationOpened,conversationTarget,conversationTitle} from '../desktop/voice-conversation.js';
import {conversationEvidence,readAssistTree} from '../desktop/assist-capture.js';

type Node=Record<string,unknown>;
const contact='乐闻';
function fixture(){
 const nodes:Node[]=[];
 const add=(parent:Node|undefined,role:string,x:number,y:number,w:number,h:number,extra:Node={})=>{
  const node:Node={element_index:nodes.length,parent_index:parent?.element_index,role,frame:{x,y,w,h},...extra};
  nodes.push(node);
  return node;
 };
 const window=add(undefined,'AXWindow',0,0,1260,810,{subrole:'AXStandardWindow'});
 const main=add(window,'AXWebArea',0,32,1260,778,{url:'https://inbox.example'});
 const list=add(main,'AXList',52,88,298,714,{subrole:'AXContentList'});
 const text=(label:string)=>({label,value:label});
 const item=(name:string,y:number,body:string)=>{
  const row=add(list,'AXLink',60,y,282,66,{actions:['AXPress','AXShowMenu'],enabled:true,selected:false,
   label:name+' 10:21 '+body,element_token:'snapshot:'+nodes.length});
  const icon=add(row,'AXImage',72,y+12,40,40);
  const title=add(row,'AXStaticText',124,y+9,60,18,text(name));
  const time=add(row,'AXStaticText',268,y+11,48,16,text('10:21'));
  const summary=add(row,'AXStaticText',124,y+33,175,17,text(body));
  return {row,icon,title,time,summary};
 };
 const first=item('明月',96,contact),second=item(contact,166,'下午有空吗');
 const right=add(main,'AXWebArea',365,40,895,760);
 const title=add(right,'AXStaticText',386,56,92,21,text(contact));
 add(right,'AXTextField',386,131,160,31,{subrole:'AXSearchField'});
 return {nodes,add,window,main,list,item,first,second,right,title};
}

test('分栏会话仅以首个姓名精确定位，返回本次原生令牌以及不含消息或身份文本的核对摘要',()=>{
 const {nodes,first,second}=fixture();
 const target=conversationTarget(nodes,contact);
 assert.equal(target.status,'unique');
 if(target.status!=='unique')return;
 assert.deepEqual(target,{status:'unique',token:second.row.element_token,key:target.key});
 assert.match(target.key,/^[0-9a-f]{64}$/u);
 assert.equal(conversationTarget(nodes,'明月').status,'unique');
 assert.equal(conversationTarget(nodes,'乐').status,'missing');
 assert.equal(conversationTarget(nodes,'下午有空吗').status,'missing');
 for(const row of [first.row,second.row])row.element_token='fresh:'+row.element_index;
 second.row.label=contact+' 11:52 换一条消息';
 second.time.label=second.time.value='11:52';
 second.summary.label=second.summary.value='换一条消息';
 assert.deepEqual(conversationTarget(nodes,contact),{...target,token:second.row.element_token});
 const before=structuredClone(nodes);
 first.title.value=first.title.label='新名字';
 const latest=conversationTarget(nodes,contact);
 assert.equal(latest.status,'unique');
 assert.notDeepEqual(latest,{...target,token:second.row.element_token});
 const moved=structuredClone(before);
 for(const node of moved)(node.frame as {x:number}).x-=1650;
 const after=conversationTarget(moved,contact);
 assert.equal(after.status,'unique');
 assert.notDeepEqual(after,{...target,token:second.row.element_token});
});

test('另一种原生分栏清单可用独立时间列和标题组，姓名有空格时不按前缀匹配',()=>{
 const {nodes,main,list,first,second,right,title,add}=fixture();
 main.role=right.role='AXGroup';
 list.role='AXTable';
 first.row.role=second.row.role='AXRow';
 second.icon.hidden=true;
 const name='Mina Park';
 second.row.label=name+' 10:21 会议记录';
 second.title.label=second.title.value=name;
 title.role='AXHeading';title.label=title.value=name;
 add(title,'AXStaticText',386,56,92,21,{label:name,value:name});
 assert.equal(conversationTarget(nodes,'Mina').status,'missing');
 assert.equal(conversationTarget(nodes,name).status,'unique');
 assert.equal(conversationOpened(nodes,name),true);
 title.label=title.value='另一会话';
 assert.equal(conversationOpened(nodes,name),false);
});

test('列表重名不猜测，即使同名项隐藏、不可执行或缺令牌也拒绝自动打开',()=>{
 for(const patch of [{},{visible:false},{enabled:false},{actions:[]},{element_token:undefined}]){
  const {nodes,item}=fixture();
  Object.assign(item(contact,240,'周末见').row,patch);
  assert.deepEqual(conversationTarget(nodes,contact),{status:'ambiguous'});
  assert.equal(conversationOpened(nodes,contact),false);
 }
});

test('隐藏、越界、遮挡、不安全链接、缺少结构证据、伪造令牌均不能作为目标',()=>{
 const mutations:((f:ReturnType<typeof fixture>)=>void)[]=[
  f=>{f.window.hidden=true;},f=>{f.main.visible=false;},f=>{f.list.enabled=false;},
  f=>{f.second.title.value='同音字';},f=>{f.second.title.hidden=true;},
  f=>{f.second.row.label='不一致';},f=>{f.second.row.role='AXButton';},
  f=>{f.second.row.hidden=true;},f=>{f.second.row.enabled=false;},
  f=>{f.second.row.actions=['AXShowMenu'];},f=>{f.second.row.occluded=true;},
  f=>{f.second.row.url='https://example.org';},f=>{f.second.row.href='javascript:alert(1)';},
  f=>{f.second.row.description='mailto:user@example.org';},f=>{f.second.row.title='支付';},
  f=>{f.second.title.is_password=true;},f=>{f.second.row.element_token=undefined;},
  f=>{f.second.row.element_token='stale:'+f.second.row.element_index;},
  f=>{f.second.row.element_token='snapshot:999';},f=>{f.first.row.element_token=f.second.row.element_token;},
  f=>{f.second.summary.parent_index=f.main.element_index;},f=>{f.second.summary.label='不一致';},
  f=>{f.second.summary.visible=false;},f=>{f.second.icon.hidden=f.second.time.hidden=true;},
  f=>{f.second.title.frame=f.second.summary.frame;},f=>{f.second.row.frame=f.list.frame;},
  f=>{f.second.row.parent_index=f.second.row.element_index;},f=>{f.list.element_index=1;},
  f=>{f.add(f.main,'AXButton',220,174,70,40,{actions:['AXPress']});},
  f=>{f.add(undefined,'AXHelpTag',120,180,40,24);},
  f=>{f.add(f.main,'AXGroup',120,180,120,50);},
 ];
 for(const [i,mutate] of mutations.entries()){
  const scene=fixture();mutate(scene);
  assert.notEqual(conversationTarget(scene.nodes,contact).status,'unique','mutation '+i);
  assert.equal(conversationOpened(scene.nodes,contact),false,'mutation '+i);
 }
 for(const name of ['',' '+contact,'密码','https://example.org','验证码','身份\u200b证']){
  assert.deepEqual(conversationTarget(fixture().nodes,name),{status:'unavailable'});
 }
});

test('复核必须有另一个详情面板的顶部标题，列表选中、正文、搜索框与相邻会话不能替代',()=>{
 const f=fixture();
 assert.equal(conversationOpened(f.nodes,contact),true);
 assert.equal(conversationOpened(f.nodes,'明月'),false);
 f.first.row.selected=true;
 assert.equal(conversationOpened(f.nodes,contact),false);
 f.first.row.selected=false;
 f.second.row.selected=true;
 f.title.label=f.title.value='其他会话';
 f.add(f.right,'AXStaticText',381,166,80,18,{label:contact,value:contact});
 assert.equal(conversationOpened(f.nodes,contact),false);
 for(const mutation of [{hidden:true},{role:'AXTextField'},{parent_index:f.list.element_index},{value:'不符'},
  {frame:{x:370,y:380,w:100,h:20}},{actions:['AXPress']},{url:'https://example.org'}]){
  const {nodes,title}=fixture();Object.assign(title,mutation);
  assert.equal(conversationOpened(nodes,contact),false);
 }
 const {nodes,right}=fixture();
 right.hidden=true;
 assert.equal(conversationOpened(nodes,contact),false);
});

test('正文摘要可以引用操作词和网址，只豁免被动文本与行标签中完全一致的末尾',()=>{
 for(const body of ['请确认一下','已发送','我已经提交了','https://example.org/weekly']){
  const {nodes,second}=fixture();
  const before=conversationTarget(nodes,contact);
  assert.equal(before.status,'unique');
  second.row.label=contact+' 10:21 '+body;
  second.summary.label=second.summary.value=body;
  second.summary.actions=['AXShowMenu','AXScrollToVisible'];
  assert.deepEqual(conversationTarget(nodes,contact),before,body);
  second.row.description=second.row.label;
  assert.deepEqual(conversationTarget(nodes,contact),before,body);
  assert.equal(conversationOpened(nodes,contact),true,body);
  for(const [field,value] of [['url','https://example.org'],['href','https://example.org'],['description',body],
   ['title',body],['help',body],['label',contact+' 删除 '+body],['label',contact+' '+body+' 更多']] as const){
   const previous=second.row[field];
   second.row[field]=value;
   assert.equal(conversationTarget(nodes,contact).status,'unavailable',field);
   second.row[field]=previous;
  }
  for(const patch of [{label:'另一条'},{value:'另一条'},{actions:['AXPress']},{actions:['AXOpen']},
   {url:'https://example.org'},{href:'https://example.org'},{sensitive:true},{is_password:true},{hidden:true}]){
   const old={...second.summary};
   Object.assign(second.summary,patch);
   assert.equal(conversationTarget(nodes,contact).status,'unavailable',JSON.stringify(patch));
   nodes[second.summary.element_index as number]=second.summary=old;
  }
 }
});

test('右侧内容里的名单不能当会话选择器，无独立同级右栏也不允许派发',()=>{
 const {nodes,add,main,list,right,second}=fixture();
 const nested=add(right,'AXList',397,191,790,410);
 const row=add(nested,'AXLink',409,222,724,66,{actions:['AXPress'],enabled:true,selected:false,
  label:'秋白 09:21 资料',element_token:'snapshot:'+nodes.length});
 add(row,'AXImage',419,231,42,42);
 add(row,'AXStaticText',475,231,46,20,{label:'秋白',value:'秋白'});
 add(row,'AXStaticText',475,261,86,20,{label:'资料',value:'资料'});
 assert.equal(conversationTarget(nodes,'秋白').status,'missing');
 assert.equal(conversationTarget(nodes,contact).status,'unique');
 const prefix=nodes.slice(0,right.element_index as number);
 assert.notEqual(conversationTarget(prefix,contact).status,'unique');
 right.parent_index=list.element_index;
 assert.notEqual(conversationTarget(nodes,contact).status,'unique');
 right.parent_index=main.element_index;
 right.frame=second.row.frame;
 assert.notEqual(conversationTarget(nodes,contact).status,'unique');
});

test('标题按角色和位置核对，不能用辅助树中更早出现的正文姓名掩盖冲突',()=>{
 for(const role of ['AXHeading','AXStaticText']){
  const {nodes,add,right,title,second}=fixture();
  second.row.selected=true;
  title.frame={x:386,y:79,w:80,h:22};
  const other={label:'另一个会话',value:'另一个会话'};
  const heading=add(right,role,386,43,115,23,other);
  if(role==='AXHeading')add(heading,'AXStaticText',386,43,115,23,other);
  assert.equal(conversationOpened(nodes,contact),false,role);
 }
});


// Anonymous replay of a split view with a retained web document. No
// transcript, real contact, application identifier or driver token is used.
function flatFixture(retained=true){
 const scene=fixture();
 const {nodes,window,main,list,first,second,right,add}=scene;
 window.frame={x:0,y:0,w:1504,h:900};
 main.frame={x:0,y:31,w:1504,h:869};
 list.frame={x:72,y:111,w:304,h:789};
 right.frame={x:386,y:85,w:1118,h:815};
 for(const [item,y] of [[first,119],[second,441]] as const){
  item.row.frame={x:80,y,w:288,h:64};
  item.icon.frame={x:96,y:y+12,w:40,h:40};
  item.title.frame={x:144,y:y+15,w:27,h:16};
  item.time.frame={x:326,y:y+16,w:30,h:14};
  item.summary.frame={x:144,y:y+36,w:79,h:14};
 }
 nodes.splice(Number(right.element_index)+1);
 if(retained){
  add(right,'AXStaticText',398,99,68,22,{label:'明月',value:'明月'});
  add(right,'AXLink',395,106,86,21,{label:contact,actions:['AXPress']});
  add(right,'AXButton',672,152,72,34,{actions:['AXPress']});
 }
 const header=add(main,'AXStaticText',402,106,34,21,{label:contact,value:contact});
 const tools=[1384,1424,1464].map(x=>add(main,'AXLink',x,105,24,24,{actions:['AXPress']}));
 const history=add(main,'AXGroup',386,149,1118,551,{actions:['AXPress','AXShowMenu','AXScrollToVisible'],
  enabled:true,element_token:'snapshot:'+nodes.length});
 add(history,'AXStaticText',410,174,38,21,{label:contact,value:contact});
 add(main,'AXList',386,701,1118,46);
 const editor=add(main,'AXTextArea',386,747,1118,109);
 add(main,'AXButton',1392,863,96,30,{actions:['AXPress']});
 return {...scene,header,history,tools,editor};
}

test('会话正文命中敏感词时只保留标题核对所需的位置，不授予点击能力，不影响全屏保护',async()=>{
 const {nodes,history,header,editor}=flatFixture();
 const ref={pid:12,window:52},message='请保护验证码';
 const read=async()=>({pid:ref.pid,window_id:ref.window,window_title:'收件箱',truncated:false,tree_format:'elements',
  snapshot_id:'snapshot',elements_complete:false,elements:nodes,total_element_count:nodes.length,
  element_count:nodes.length,returned_element_count:nodes.length});
 const safe=await conversationEvidence(ref,read,contact);
 assert.equal(safe.target?.status,'unique');
 assert.equal(safe.receiptOnly,false);
 history.label=history.description=message;
 const row=nodes.find(n=>n.parent_index===history.element_index)!;
 row.label=row.value=message;
 await assert.rejects(readAssistTree(ref,read),/assist_capture_sensitive/);
 const result=await conversationEvidence(ref,read,contact);
 assert.equal(result.receiptOnly,true);
 assert.equal(result.target,undefined);
 assert.equal(result.opened,false);
 assert.deepEqual(result.candidate,header.frame);
 assert.doesNotMatch(JSON.stringify(result),/验证码|snapshot:\d+|乐闻/);
 await assert.rejects(conversationEvidence(ref,read,'另一位'),/assist_capture_sensitive/);
 editor.value=message;
 await assert.rejects(conversationEvidence(ref,read,contact),/assist_capture_sensitive/);
 delete editor.value;
 editor.is_password=true;
 await assert.rejects(conversationEvidence(ref,read,contact),/assist_capture/);
});

test('平铺会话标题与旧网页重叠时需独立命中，旧标题或链接不能证明打开成功',()=>{
 const {nodes,header,second}=flatFixture();
 const box={x:402,y:106,w:34,h:21};
 const target=conversationTarget(nodes,contact);
 assert.equal(target.status,'unique');
 if(target.status==='unique')assert.equal(target.token,second.row.element_token);
 assert.deepEqual(conversationTitle(nodes,contact),box);
 assert.equal(conversationOpened(nodes,contact),false);
 assert.equal(conversationOpened(nodes,contact,{x:398,y:99,w:68,h:22}),false);
 assert.equal(conversationOpened(nodes,contact,{...box,y:box.y+1}),false);
 assert.equal(conversationOpened(nodes,contact,box),true);
 assert.equal(conversationTarget(nodes,'明月').status,'unique');
 assert.equal(conversationTitle(nodes,'明月'),undefined);
 assert.equal(conversationOpened(nodes,'明月'),false);
 header.label=header.value='新标题';
 assert.equal(conversationOpened(nodes,contact,box),false);
 assert.equal(conversationTitle(nodes,contact),undefined);
});

test('平铺标题与正文和编辑区分离，整体缩放、移至副屏及无旧内容时仍可核对',()=>{
 const {nodes,tools}=flatFixture(false);
 tools[0]!.hidden=tools[1]!.hidden=true;
 for(const n of nodes){
  const {x,y,w,h}=n.frame as {x:number;y:number;w:number;h:number};
  n.frame={x:x*1.25-2000,y:y*1.25+20,w:w*1.25,h:h*1.25};
 }
 assert.deepEqual(conversationTitle(nodes,contact),{x:-1497.5,y:152.5,w:42.5,h:26.25});
 assert.equal(conversationOpened(nodes,contact),true);
 assert.equal(conversationOpened(nodes,contact,{x:402,y:106,w:34,h:21}),false);
});

test('平铺复核拒绝混淆正文、标题冲突、遮挡和不完整或跨栏的内容布局，即便给出旧命中框',()=>{
 const mutations:((s:ReturnType<typeof flatFixture>)=>void)[]=[
  s=>{s.header.parent_index=s.history.element_index;},
  s=>{s.header.frame={x:402,y:152,w:34,h:21};},
  s=>{s.header.value='另一个人';},
  s=>{s.header.actions=['AXPress'];},
  s=>{s.header.hidden=true;},
  s=>{s.history.frame={x:386,y:123,w:1118,h:580};},
  s=>{s.history.hidden=true;},
  s=>{s.editor.frame={x:386,y:650,w:1118,h:109};},
  s=>{s.editor.frame={x:72,y:747,w:304,h:109};},
  s=>{s.editor.hidden=true;},
  s=>{s.editor.is_password=true;},
  s=>{s.editor.parent_index=s.right.element_index;},
  s=>{for(const tool of s.tools)tool.hidden=true;},
  s=>{s.add(s.main,'AXStaticText',560,106,94,21,{label:'另一会话',value:'另一会话'});},
  s=>{s.add(s.main,'AXButton',405,108,20,20);},
  s=>{s.add(s.main,'AXHelpTag',402,106,40,24);},
  s=>{s.first.row.selected=true;},
 ];
 for(const [i,mutate] of mutations.entries()){
  const scene=flatFixture();mutate(scene);
  assert.equal(conversationTitle(scene.nodes,contact),undefined,'mutation '+i);
  assert.equal(conversationOpened(scene.nodes,contact,{x:402,y:106,w:34,h:21}),false,'mutation '+i);
 }
});

function draftFixture(){
 const f=flatFixture(),send=f.nodes.at(-1)!;
 for(const node of [f.editor,send])Object.assign(node,{actions:['AXPress','AXShowMenu','AXScrollToVisible'],
  enabled:true,in_web_content:true,element_token:'snapshot:'+node.element_index});
 send.title=send.label='发送';
 return {...f,send};
}

test('当前会话只给出精确标题、编辑区及其令牌，发送按钮只提供屏幕坐标',()=>{
 const {nodes,editor,send,header,history,add}=draftFixture();
 const expected={name:contact,title:header.frame,editor:editor.frame,token:editor.element_token,send:send.frame};
 assert.deepEqual(conversationComposer(nodes),expected);
 assert.deepEqual(conversationComposer(nodes,contact),expected);
 for(const wrong of ['','乐',contact+' ','明月'])assert.equal(conversationComposer(nodes,wrong),undefined);
 // Neither the body nor the current draft supplies identity or authority.
 history.label='确认收到';
 editor.value='https://example.org/meeting';
 const paragraph=add(editor,'AXGroup',395,750,1080,25);
 add(paragraph,'AXStaticText',398,752,110,20,{label:editor.value,value:editor.value});
 assert.deepEqual(conversationComposer(nodes,contact),expected);
 send.enabled=false;send.actions=[];
 assert.deepEqual(conversationComposer(nodes),{name:contact,title:header.frame,editor:editor.frame,token:editor.element_token});
});

test('当前编辑区识别无需左侧列表、残留文档或标题按钮，适配副屏与不同缩放',()=>{
 const {nodes,main,header,editor,send}=draftFixture();
 const band=nodes.filter(n=>n===header||Number(n.element_index)>Number(header.element_index)&&n.role!=='AXLink');
 const active=[nodes[0]!,main,...band];
 const ids=new Map(active.map((n,i)=>[n.element_index,i]));
 for(const [i,node] of active.entries()){
  node.element_index=i;
  if(node.element_token)node.element_token='new:'+i;
  node.parent_index=ids.get(node.parent_index);
  const {x,y,w,h}=node.frame as {x:number;y:number;w:number;h:number};
  node.frame={x:x*0.75-1800,y:y*0.75-20,w:w*0.75,h:h*0.75};
 }
 header.label=header.value='Ari Lo';
 send.title=send.label='Send';
 assert.deepEqual(conversationComposer(active,'Ari Lo'),{name:'Ari Lo',title:header.frame,editor:editor.frame,
  token:editor.element_token,send:send.frame});
});

test('不把敏感、只读、搜索、受遮挡或缺少单次凭据的编辑器当成可写会话',()=>{
 for(const patch of [{enabled:false},{hidden:true},{editable:false},{read_only:true},{focusable:false},
  {actions:['AXShowMenu']},{sensitive:true},{is_password:true},{secure:true},{title:'验证码'},{label:'支付'},
  {is_editable:false},{is_read_only:true},{value_description:'银行卡'},{placeholder:'Search'},
  {url:'https://example.org'},{subrole:'AXSearchField'},{element_token:undefined},
  {element_token:'snapshot:999'}]){
  const f=draftFixture();
  Object.assign(f.editor,patch);
  assert.equal(conversationComposer(f.nodes),undefined,JSON.stringify(patch));
 }
 const mutations:((s:ReturnType<typeof draftFixture>)=>void)[]=[
  s=>{s.editor.element_token='stale:'+s.editor.element_index;},
  s=>{s.history.element_token=s.editor.element_token;},
  s=>{s.header.label=s.header.value='验证码';},
  s=>{s.header.value='另一人';},
  s=>{s.header.hidden=true;},
  s=>{s.header.parent_index=s.history.element_index;},
  s=>{s.history.role='AXList';},
  s=>{s.history.hidden=true;},
  s=>{s.history.frame={x:386,y:149,w:1118,h:608};},
  s=>{s.editor.parent_index=s.right.element_index;},
  s=>{s.editor.frame={x:72,y:747,w:304,h:109};},
  s=>{s.send.parent_index=s.right.element_index;},
  s=>{s.send.title='删除';},
  s=>{s.send.hidden=true;},
  s=>{s.send.url='https://example.org';},
  s=>{s.send.frame={x:410,y:863,w:96,h:30};},
  s=>{s.add(s.main,'AXTextArea',386,747,1118,109);},
  s=>{s.add(s.main,'AXStaticText',602,106,64,21,{label:'另一人',value:'另一人'});},
  s=>{s.add(s.main,'AXButton',1160,863,96,30,{label:'发送',actions:['AXPress']});},
  s=>{s.add(s.main,'AXHelpTag',400,756,100,20);},
  s=>{s.add(s.main,'AXHelpTag',1400,866,36,20);},
  s=>{s.add(s.editor,'AXLink',400,750,64,21,{actions:['AXPress']});},
 ];
 for(const [i,mutate] of mutations.entries()){
  const f=draftFixture();mutate(f);
  assert.equal(conversationComposer(f.nodes,contact),undefined,'mutation '+i);
 }
});

test('有两个可写会话时，即使只指定其中一个姓名也不猜测活动窗格',()=>{
 const {nodes,main,window,add}=draftFixture();
 (window.frame as {w:number}).w=(main.frame as {w:number}).w=2700;
 const title=add(main,'AXStaticText',1550,106,44,21,{label:'晓朗',value:'晓朗'});
 add(main,'AXGroup',1530,149,1118,551);
 add(main,'AXTextArea',1530,747,1118,109,{enabled:true,actions:['AXPress'],element_token:'snapshot:'+nodes.length});
 add(main,'AXButton',2536,863,96,30,{enabled:true,label:'发送',actions:['AXPress']});
 assert.equal(conversationComposer(nodes),undefined);
 assert.equal(conversationComposer(nodes,contact),undefined);
 assert.equal(conversationComposer(nodes,'晓朗'),undefined);
 title.label=title.value=contact;
 assert.equal(conversationComposer(nodes,contact),undefined);
});

function statusFixture(){
 const f=draftFixture();
 f.header.frame={x:402,y:97,w:51,h:22};
 const icon=f.add(f.main,'AXImage',402,120,18,19,{actions:['AXShowMenu','AXScrollToVisible']});
 const status=f.add(f.main,'AXStaticText',425,122,147,14,{label:'明月',value:'明月'});
 return {...f,icon,status};
}

test('状态行必须由独立小图标和小字组成，即使它匹配列表中的另一个人也只核对主标题',()=>{
 const {nodes,header,status,editor,send}=statusFixture();
 const hit={x:402,y:97,w:51,h:22};
 assert.deepEqual(conversationTitle(nodes,contact),hit);
 assert.equal(conversationOpened(nodes,contact,hit),true);
 assert.deepEqual(conversationComposer(nodes),{name:contact,title:hit,editor:editor.frame,token:editor.element_token,send:send.frame});
 assert.equal(conversationComposer(nodes,'明月'),undefined);
 assert.equal(conversationTitle(nodes,'明月'),undefined);
 assert.equal(conversationOpened(nodes,'明月',{x:425,y:122,w:147,h:14}),false);
 // AX order may differ from visual order.
 const before={...header};
 Object.assign(header,status,{element_index:before.element_index});
 Object.assign(status,before,{element_index:status.element_index});
 assert.deepEqual(conversationComposer(nodes,contact)?.title,hit);
 assert.deepEqual(conversationTitle(nodes,contact),hit);
});

test('多行同级标题、遮挡、错误位置、交互控件以及缺失主标题均不能混作状态行',()=>{
 const mutations:((f:ReturnType<typeof statusFixture>)=>void)[]=[
  f=>{f.header.hidden=true;},f=>{f.icon.hidden=true;},f=>{f.icon.parent_index=f.history.element_index;},
  f=>{f.icon.actions=['AXPress'];},f=>{f.icon.url='https://example.org';},f=>{f.status.actions=['AXPress'];},
  f=>{f.status.value='其他';},f=>{f.status.role='AXHeading';},f=>{f.status.frame={x:425,y:122,w:147,h:22};},
  f=>{f.status.frame={x:425,y:118,w:147,h:14};},f=>{f.status.frame={x:417,y:122,w:147,h:14};},
  f=>{f.icon.frame={x:402,y:117,w:18,h:19};},f=>{f.icon.frame={x:401,y:120,w:8,h:19};},
  f=>{f.add(f.main,'AXButton',443,125,18,12);},f=>{f.add(f.main,'AXImage',403,120,18,19);},
  f=>{f.add(f.main,'AXStaticText',589,122,75,14,{label:'另一行',value:'另一行'});},
 ];
 for(const [i,mutate] of mutations.entries()){
  const f=statusFixture();mutate(f);
  assert.equal(conversationComposer(f.nodes),undefined,'mutation '+i);
  assert.equal(conversationTitle(f.nodes,contact),undefined,'mutation '+i);
  assert.equal(conversationTitle(f.nodes,'明月'),undefined,'mutation '+i);
 }
});

test('写入后只有精确回显的正文可与编辑器标签区分，原有敏感控件仍拦截',()=>{
 const {nodes,editor}=statusFixture();
 const text='这是通知发送流程演示。';
 editor.value=editor.label=text;
 assert.equal(conversationComposer(nodes,contact),undefined);
 assert.equal(conversationComposer(nodes,contact,'别的内容'),undefined);
 assert.ok(conversationComposer(nodes,contact,text)?.send);
 editor.value='另一个草稿';
 assert.equal(conversationComposer(nodes,contact,text),undefined);
 editor.value=text;
 editor.placeholder='密码';
 assert.equal(conversationComposer(nodes,contact,text),undefined);
});
