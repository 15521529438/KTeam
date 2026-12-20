import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readAssistTree,verifyOpeningPanel} from '../desktop/assist-capture.js';
import {canVerifyLocally,describeAction,verifiedLocalTarget,verifyAction,voiceSurface} from '../desktop/voice-controls.js';

const click={action:'click',id:1} as const;
const bounds={x:0,y:0,width:720,height:540};
const ref={...bounds,pid:18,window:52,app:'应用'};
const root={role:'AXWindow',subrole:'AXStandardWindow',depth:0,element_index:0};
const button={role:'AXButton',label:'概览',identifier:'summary',element_index:1,parent_index:0,enabled:true,
 actions:['AXPress'],frame:{x:250,y:150,w:128,h:54},element_token:'first:1'};
const changed={...button,element_token:'next:1'};
const read=(rows:unknown[],image='fresh')=>voiceSurface(ref.app,'报告',bounds,[root,...rows],Buffer.from(image)).surface;

test('按钮消失或只出现无关的新控件均不是点击结果，回退到画面比对也不能放行',()=>{
 for(const label of ['概览','展开报表','下一页']){
  const start=read([{...button,label}],'before');
  for(const after of [read([]),read([{...changed,label}]),
   read([{...changed,label:'其他项目',frame:{...changed.frame,x:50}}])]){
   assert.equal(verifyAction(start,click,after),false);
   assert.equal(verifiedLocalTarget(start,click,after),undefined);
  }
 }
});

test('同一控件的布尔选中或展开变化可以单独核验，状态消失、重名、角色与作用范围变化不能核验',()=>{
 for(const [role,attribute] of [['AXRadioButton','selected'],['AXButton','selected'],['AXButton','expanded']] as const){
  const start=read([{...button,role,[attribute]:false}],'before');
  const applied={...changed,role,[attribute]:true};
  const end=read([applied]);
  assert.ok(canVerifyLocally(start,click));
  assert.equal(describeAction(start,click).confirm,true);
  assert.equal(verifiedLocalTarget(start,click,end),1);
  assert.equal(verifyAction(start,click,end),true);
  assert.equal(verifiedLocalTarget(end,click,start),role==='AXRadioButton'?undefined:1);
  for(const rows of [
   [],[applied,applied],[{...applied,[attribute]:false}],[{...applied,[attribute]:'true'}],
   [{...applied,[attribute]:undefined}],[{...applied,role:'AXTab'}],[{...applied,identifier:'replacement'}],
   [{...applied,parent_index:9}],[{...applied,in_web_content:true}],
   [{...applied,frame:{...applied.frame,x:251}}],[{...applied,enabled:false}],[{...applied,element_token:''}],
   [{...applied,help:'批准'}],[{...applied,is_password:true}]
  ]){
   assert.equal(verifyAction(start,click,read(rows)),false);
   assert.equal(verifiedLocalTarget(start,click,read(rows)),undefined);
  }
 }
});

test('单选项可只提供 selected，有 value 时必须一致，无法解析的状态不得沿用上次选择',()=>{
 const radio={...button,role:'AXRadioButton',selected:false};
 const source=read([radio]);
 const chosen={...radio,selected:true,element_token:'next:1'};
 assert.equal(source.controls[0]?.value,'未选中');
 assert.equal(read([chosen]).controls[0]?.value,'已选中');
 for(const value of [true,'true',1,'1'])assert.equal(verifiedLocalTarget(source,click,read([{...chosen,value}])),1);
 for(const value of [false,'false','0',0,'on',{},[1]]){
  const result=read([{...chosen,value}]);
  assert.equal(result.controls[0]?.value,undefined);
  assert.equal(verifyAction(source,click,result),false);
 }
 const ambiguous=read([{...radio,value:1}]);
 assert.equal(canVerifyLocally(ambiguous,click),false);
 assert.equal(verifyAction(ambiguous,click,read([chosen])),false);
});

test('显式面板状态仍需新快照唯一回执，重绘只补读，取消立刻停止，下一轮独立核验',async()=>{
 const page={role:'AXWebArea',element_index:1,parent_index:0,in_web_content:true,enabled:true,
  frame:{x:0,y:85,w:720,h:455},label:'报告'};
 const target={...button,element_index:2,parent_index:1,element_token:'first:2',in_web_content:true,expanded:false};
 const source=read([page,target],'before');
 const run=async(mode:string)=>{
  const cancel=new AbortController();
  let reads=0;
  const done=await verifyOpeningPanel(ref,source,click,cancel.signal,async()=>{
   const count=++reads;
   const id=mode==='repeated'?'same':String(count);
   const observed={...target,expanded:true,element_token:mode==='token'?'old:2':id+':2'};
   const elements=count===1?[root,page]:[root,page,observed];
   const tree=await readAssistTree(ref,async()=>({
    pid:ref.pid,window_id:ref.window,window_title:'报告',elements,snapshot_id:id,
    total_element_count:elements.length,element_count:elements.length,returned_element_count:elements.length,
    tree_format:'elements',elements_complete:true,truncated:false,window_bounds:bounds
   }));
   if(mode==='cancel'&&count===2)cancel.abort();
   return {tree,revision:'paint'+count};
  },async()=>true);
  return {done,reads};
 };
 for(const mode of ['repeated','token'])assert.deepEqual(await run(mode),{done:false,reads:2});
 await assert.rejects(run('cancel'),/assist_cancelled/);
 assert.deepEqual(await run('ordinary'),{done:true,reads:2});
});

function section(open:boolean,count=4,change?:(rows:Record<string,unknown>[])=>void){
 const page={...button,role:'AXWebArea',label:'选项',frame:{x:0,y:40,w:720,h:500},in_web_content:true};
 const rows:Record<string,unknown>[]=[page];
 const add=(role:string,label:string,parent_index:number,x:number,y:number,w:number,h:number)=>{
  const element_index=rows.length+1;
  rows.push({role,label,title:label,element_index,parent_index,frame:{x,y,w,h},actions:['AXPress'],enabled:true,
   in_web_content:true,element_token:'first:'+element_index,...(role==='AXButton'?{selected:false}:{}),
   ...(role==='AXTextField'?{value:''}:{})});
  return element_index;
 };
 const heading=(label:string,y:number,offset=0)=>{
  const parent=add('AXHeading',label,1,75,y,235,52);
  add('AXButton',label,parent,75,y+offset,235,52-offset);
 };
 heading('运输条件',82);
 if(open)for(let i=0;i<count;i++)add('AXTextField','',1,91,150+i*44,162,28);
 heading('保障范围',open?369:133,1);
 heading('交付计划',open?420:185,1);
 change?.(rows);
 return read(rows,open?'open':'closed');
}

test('未知网页无展开标记时，固定标题下多个可操作目标整体收放且后续同域标题同步移动才能核验',()=>{
 const expanded=section(true),collapsed=section(false);
 assert.equal(describeAction(expanded,click).confirm,true);
 assert.equal(verifyAction(expanded,click,collapsed),true);
 assert.equal(verifyAction(collapsed,click,expanded),true);
 assert.equal(verifiedLocalTarget(expanded,click,collapsed),1);
 assert.equal(verifyAction(section(true,2),click,collapsed),true);
 assert.equal(verifyAction(section(true,1),click,collapsed),false);
 assert.equal(verifyAction(expanded,click,section(true,2)),false);
 assert.equal(verifyAction(expanded,click,section(true,0)),false);
 assert.equal(verifyAction(expanded,click,section(true,4,rows=>{rows[2]!.selected=true;})),false);
});

test('标题缺失、局部随机位移、字段残留、作用域改变或回执冲突不能伪造整段收放',()=>{
 const expanded=section(true),collapsed=section(false);
 const invalid=[
  section(false,0,rows=>{rows[0]!.identifier='different';}),
  section(false,0,rows=>{rows[0]!.frame={x:0,y:40,w:710,h:500};}),
  section(false,0,rows=>{rows[2]!.parent_index=1;}),
  section(false,0,rows=>{rows[2]!.identifier='other';}),
  section(false,0,rows=>{rows[1]!.label='新标题';}),
  section(false,0,rows=>{rows[3]!.label=rows[4]!.label='另一区域';}),
  section(false,0,rows=>{rows[1]!.frame=rows[2]!.frame={x:75,y:83,w:235,h:52};}),
  section(false,0,rows=>{rows[5]!.frame=rows[6]!.frame={x:75,y:198,w:235,h:52};}),
  section(false,0,rows=>{rows[4]!.element_token='stale:5';}),
  section(false,0,rows=>{rows.splice(5);}),
  section(false,0,rows=>{rows.push({...button,role:'AXTextField',label:'',value:'',in_web_content:true,
   element_index:8,parent_index:1,element_token:'first:8',frame:{x:91,y:150,w:162,h:28}});})
 ];
 for(const damaged of invalid)assert.equal(verifyAction(expanded,click,damaged),false);
 for(const damaged of [
  section(true,2,rows=>{rows[3]!.parent_index=0;}),
  section(true,2,rows=>{rows[3]!.enabled=false;}),
  section(true,2,rows=>{rows[3]!.frame=rows[4]!.frame;}),
  section(true,2,rows=>{rows[3]!.frame={x:480,y:159,w:162,h:28};})
 ])assert.equal(verifyAction(collapsed,click,damaged),false);
});

test('复选框的开关均须本次确认，原位同名同角色且选中值一致才认定已变化',()=>{
 const off={...button,role:'AXCheckBox',subrole:'AXToggle',selected:false,value:0};
 const on={...off,selected:true,value:1,element_token:'next:1'};
 for(const [a,b] of [[off,on],[on,off]] as const){
  const source=read([a],'before');
  assert.equal(describeAction(source,click).confirm,true);
  assert.equal(canVerifyLocally(source,click),true);
  assert.equal(verifyAction(source,click,read([b])),true);
  assert.equal(verifiedLocalTarget(source,click,read([b])),1);
  for(const rows of [[],[a],[b,b],[{...b,identifier:'replacement'}],[{...b,role:'AXRadioButton'}],
   [{...b,subrole:'AXOther'}],[{...b,label:'其他'}],[{...b,frame:{...b.frame,w:b.frame.w+1}}],
   [{...b,selected:a.selected}],[{...b,selected:undefined}],[{...b,value:a.value}],
   [{...b,value:''}],[{...b,value:'mixed'}],[{...b,enabled:false}],[{...b,element_token:'other:2'}]]){
   assert.equal(verifyAction(source,click,read(rows)),false);
   assert.equal(verifiedLocalTarget(source,click,read(rows)),undefined);
  }
 }
 for(const v of [{...off,value:1},{...off,value:undefined},{...on,value:0},{...on,selected:'true'}]){
  const surface=read([v]);
  assert.equal(canVerifyLocally(surface,click),false);
  assert.equal(surface.controls[0]?.value,undefined);
 }
});
