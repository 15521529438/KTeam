import assert from 'node:assert/strict';
import {test} from 'node:test';
import {conversationOpened,conversationTarget} from '../desktop/voice-conversation.js';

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
