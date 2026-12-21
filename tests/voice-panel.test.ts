import {test} from 'node:test';
import assert from 'node:assert/strict';
import {voiceSurface,canVerifyLocally,describeAction,quickNavigationTarget,verifiedLocalTarget,webPanelTarget} from '../desktop/voice-controls.js';
import {opensNamedPanel,nativePanelTarget} from '../desktop/assist-capture.js';
import {spokenNavigation,navigationStep} from '../src/service/spoken-navigation.js';
import {voiceControl} from '../src/protocol/voice-control.js';

const frame={x:0,y:0,width:1000,height:720};
const node=(role:string,label:string,index:number,x:number,y:number,w:number,h:number)=>({
 role,label,title:label,enabled:true,element_index:index,element_token:'sample:'+index,
 actions:['AXPress'],frame:{x,y,w,h},in_web_content:true,parent_index:1
});
const page={...node('AXWebArea','窗口',1,0,70,1000,650),parent_index:0};
const link=node('AXLink','Atlas',2,10,130,110,40);
const button=node('AXButton','Atlas',3,922,615,52,52);
const close=node('AXButton','收起',5,929,160,38,38);
const start=node('AXButton','新对话',6,891,160,38,38);
const field=node('AXTextArea','问题',7,640,410,330,36);
const click={action:'click',id:1} as const;
const surface=(nodes:unknown[])=>voiceSurface('测试浏览器','页面',frame,nodes,Buffer.alloc(0)).surface;
const before=surface([page,link,button]);
const after=surface([page,link,close,start,field]);

test('新工具栏的同行或同列开关不算正文，即使已出现收起控件与同名分组',()=>{
 const toggle={...node('AXCheckBox','选项',8,853,160,38,38),value:'0',subrole:'AXToggleButton'};
 const group=node('AXGroup','Atlas',9,600,130,390,558);
 for(const vertical of [false,true]){
  const read=(...items:(typeof link)[])=>voiceSurface('浏览器','页面',
   vertical?{...frame,width:720,height:1000}:frame,items.map(n=>{
    const {x,y,w,h}=n.frame;
    return vertical?{...n,frame:{x:y,y:x,w:h,h:w}}:n;
   }),Buffer.alloc(0)).surface;
  const source=read(page,link,button);
  for(const extra of [[],[group]]){
   const marks:string[]=[];
   const controls=[page,link,close,start,toggle,...extra];
   assert.equal(verifiedLocalTarget(source,click,read(...controls),key=>marks.push(key)),undefined);
   assert.deepEqual(marks,['panelLauncherGone','panelToolbar','panelInverse']);
   assert.ok(verifiedLocalTarget(source,click,read(...controls,field)));
  }
 }
});

test('网页悬浮入口需要同名链接与唯一明确的按钮，必须确认并且还要验证新的面板',()=>{
 const controls=before.controls.map(c=>voiceControl.parse(c));
 assert.equal(controls[0]!.panelLauncher,true);
 const plan=spokenNavigation('请展开 Atlas。',controls)!;
 assert.deepEqual(navigationStep(plan,1,controls),click);
 assert.equal(webPanelTarget(before,click),true);
 assert.equal(opensNamedPanel(before,click),true);
 assert.equal(quickNavigationTarget(before,click),false);
 assert.deepEqual(describeAction(before,click),{confirm:true,label:'点击「Atlas」'});
 assert.equal(canVerifyLocally(before,click),true);
 assert.equal(verifiedLocalTarget(before,click,after),1);
 assert.equal(webPanelTarget({...before},click),false);
});

test('只在同一未标状态入口和独立同名链接都仍可见时补读原生布尔值，入口本身不算展开',()=>{
 const target=nativePanelTarget(before,click,frame,surface([page,link,button]));
 assert.ok(target);
 assert.equal(target.label,button.label);
 assert.equal(target.expanded,false);
 for(const key of ['x','y','w','h'] as const)assert.ok(Math.abs(target[key]-button.frame[key])<1e-6);
 assert.equal(verifiedLocalTarget(before,click,before),undefined);
 assert.equal(nativePanelTarget(before,click,frame,after),undefined);
 assert.equal(nativePanelTarget(surface([page,link,{...button,expanded:false}]),click,frame),undefined);
 for(const rows of [
  [page,button],[page,link,button,button],[page,link,button,close],[page,link,{...button,hidden:true}],
  [page,{...link,identifier:'new'},button],[page,link,{...button,identifier:'new'}],
  [page,link,{...button,frame:{...button.frame,y:616}}],[{...page,identifier:'other'},link,button]
 ])assert.equal(nativePanelTarget(before,click,frame,surface(rows)),undefined);
});

test('入口消失、反向按钮和主体可分别计时，跨帧拼接和仅单项出现都不能证明展开',()=>{
 const steps:string[]=[];
 const progress=(key:string)=>{steps.push(key);};
 const check=(rows:Parameters<typeof surface>[0],expected:string[])=>{
  steps.length=0;
  const proof=verifiedLocalTarget(before,click,surface(rows),progress);
  assert.equal(proof,undefined);
  assert.deepEqual(steps,expected);
 };
 check([page,link,button],[]);
 check([page,link],['panelLauncherGone']);
 check([page,link,close],['panelLauncherGone','panelInverse']);
 check([page,link,field],['panelLauncherGone','panelBody']);
 check([page,link,close,field],['panelLauncherGone','panelBody','panelInverse']);
 check([page,{...link,frame:{...link.frame,x:20}},close,start,field],[]);
 assert.equal(verifiedLocalTarget(before,click,after,progress),1);
});

test('缺名、位置不符、危险、重复或跨窗口的浮动入口不能用于操作确认',()=>{
 for(const rows of [[page,button],[page,link,link,button],[page,link,button,button],
  [page,link,{...button,enabled:false}],[page,link,{...button,label:'',title:''}],
  [page,link,{...button,parent_index:0}],[page,link,{...button,description:'支付'}],
  [page,link,{...button,frame:{...button.frame,x:400}}],[page,link,{...button,hidden:true}],
  [page,link,{...button,title:'Alias'}],[page,link,button,close]]){
  assert.equal(surface(rows).controls.some(c=>c.panelLauncher),false);
 }
 for(const rows of [[page,link],[page,link,close],[page,close,start,field],[page,link,close,start],
  [page,link,close,start,field,button],[page,link,close,start,field,field],
  [page,link,close,start,{...field,frame:{...field.frame,x:330}}],
  [page,link,close,{...start,frame:{...start.frame,y:300}},field],
  [page,link,{...close,visible:false},start,field],[page,link,close,start,{...field,is_password:true}],
  [{...page,frame:{...page.frame,y:65}},link,close,start,field]]){
  assert.equal(verifiedLocalTarget(before,click,surface(rows)),undefined);
 }
 assert.equal(verifiedLocalTarget(surface([page,link,button,field]),click,after),undefined);
 assert.equal(verifiedLocalTarget(before,click,surface([page,{...link,frame:{...link.frame,y:230}},close,start,field])),undefined);
 assert.equal(verifiedLocalTarget(before,click,{...after,identity:'other'}),undefined);
 assert.equal(verifiedLocalTarget(before,click,after),1);
});

test('无状态入口可在不同方向和比例的页面使用，新增的操作组与内容区可提供结构证据',()=>{
 const report=node('AXLink','日报数据',2,10,130,110,40);
 const launch=node('AXButton','日报数据',3,878,615,94,35);
 const hide=node('AXButton','Hide',4,930,160,36,36);
 const peer=node('AXButton','分类',5,852,160,74,36);
 const content=node('AXSearchField','筛选',6,625,380,344,35);
 const unrelated=node('AXTextArea','输入',7,176,120,295,33);
 for(const direction of ['original','mirror','flip','transpose']){
  const transform=(item:typeof report)=>{
   const {x,y,w,h}=item.frame;
   return {...item,frame:direction==='mirror'?{x:1000-x-w,y,w,h}:
    direction==='flip'?{x,y:720-y-h,w,h}:direction==='transpose'?{x:y,y:x,w:h,h:w}:item.frame};
  };
  const bounds=direction==='transpose'?{...frame,width:720,height:1000}:frame;
  const read=(...items:(typeof report)[])=>voiceSurface('应用','窗口',bounds,items.map(transform),Buffer.alloc(0)).surface;
  const source=read(page,report,launch,unrelated);
  const result=read(page,report,unrelated,peer,content,hide);
  assert.ok(webPanelTarget(source,click),direction);
  assert.equal(describeAction(source,click).confirm,true);
  assert.equal(verifiedLocalTarget(source,click,result),4,direction);
 }
});

test('预先存在的操作、重排、跨页面、目标存留和危险操作均不能补足面板证据',()=>{
 const old=surface([page,link,button,start]);
 const extra={...field,element_index:10,element_token:'sample:10',label:'筛选',title:'筛选',frame:{...field.frame,y:510}};
 assert.equal(verifiedLocalTarget(old,click,after),undefined);
 assert.equal(verifiedLocalTarget(surface([page,link,button,{...field,frame:{...field.frame,y:510}}]),click,after),undefined);
 for(const changes of [
  [page,link,close,start,field,extra],
  [page,link,close,start,field,{...button,enabled:false}],
  [page,link,close,start,{...field,parent_index:0}],
  [page,link,close,start,{...field,element_token:close.element_token}],
  [page,link,close,{...start,label:'支付',title:'支付'},field],
  [page,link,{...close,expanded:false},start,field],
  [page,{...link,href:'https://elsewhere.invalid/'},close,start,field],
  [{...page,url:'https://elsewhere.invalid/'},link,close,start,field],
  [page,link,close,start,field,{...page,element_index:55}],
  [page,link,close,start,field,node('AXButton','Collapse',8,40,110,100,40)]
 ])assert.equal(verifiedLocalTarget(before,click,surface(changes)),undefined);
});

test('显式展开状态不依赖链接或布局，同一页面只允许原站点原名称的完整状态转换',()=>{
 const panel={...node('AXButton','总览',3,395,266,180,35),identifier:'summary',expanded:false};
 const opened={...panel,expanded:true};
 const source=surface([page,panel]);
 assert.ok(webPanelTarget(source,click));
 assert.equal(quickNavigationTarget(source,click),false);
 assert.equal(describeAction(source,click).confirm,true);
 assert.equal(verifiedLocalTarget(source,click,surface([page,field,opened])),2);
 assert.equal(verifiedLocalTarget(source,click,surface([page,opened])),1);
 for(const changed of [
  [page],[page,panel],[page,{...opened,expanded:'true'}],[page,{...opened,identifier:'other'}],
  [page,{...opened,frame:{...opened.frame,y:265}}],[page,{...opened,parent_index:0}],
  [page,{...opened,in_web_content:false}],[page,{...opened,help:'删除'}],
  [page,{...opened,element_token:''}],[page,{...opened,hidden:true}],
  [page,opened,opened],[{...page,identifier:'other'},opened],[page,{...opened,label:'别名'}]
 ])assert.equal(verifiedLocalTarget(source,click,surface(changed)),undefined);
 assert.equal(surface([page,panel,{...panel,element_index:4,element_token:'sample:4',label:'其它',title:'其它'}])
  .controls.some(c=>c.panelLauncher),false);
});

test('具名区域可独立定位新内容，不要求头部或输入框处在特定边界',()=>{
 const area={...node('AXGroup','Atlas',12,155,100,840,605),expanded:true};
 const body=node('AXSearchField','检索',10,480,360,205,31);
 const inverse=node('AXButton','折叠',11,178,520,84,33);
 const read=(groups:unknown[],rows:unknown[]=[])=>voiceSurface('测试浏览器','页面',frame,
  [page,link,...rows],Buffer.alloc(0),groups).surface;
 const opened=read([area],[inverse,body]);
 assert.equal(verifiedLocalTarget(before,click,opened),1);
 for(const groups of [[],[area,area],[{...area,hidden:true}],[{...area,parent_index:22}],
  [{...area,frame:{...area.frame,h:500}}],[{...area,expanded:false}]]){
  assert.equal(verifiedLocalTarget(before,click,read(groups,[inverse,body])),undefined);
 }
 assert.equal(verifiedLocalTarget(read([area],[button]),click,opened),undefined);
 assert.equal(verifiedLocalTarget(before,click,read([area],[inverse])),undefined);
});

test('无关的折叠项不改变入口身份，两个独立无状态候选、混合快照或被替换的反向令牌一律拒绝',()=>{
 const other={...node('AXButton','明细',12,370,125,67,28),expanded:false};
 const source=surface([page,link,button,other]);
 assert.ok(webPanelTarget(source,click));
 assert.equal(verifiedLocalTarget(source,click,surface([page,link,other,close,start,field])),2);
 const another=[node('AXLink','明细',10,45,220,62,40),node('AXButton','明细',11,903,470,83,40)];
 assert.equal(surface([page,link,button,...another]).controls.some(c=>c.panelLauncher),false);
 assert.equal(verifiedLocalTarget(before,click,surface([page,link,close,start,{...field,element_token:'other:7'}])),undefined);
 assert.equal(verifiedLocalTarget(before,click,surface([page,link,{...close,element_token:'sample:4'},start,field])),undefined);
});

test('同一连续工具栏可以有多个相邻操作，但只能指向一个新内容区',()=>{
 const adjacent=node('AXButton','分类',8,853,160,38,38);
 const extra=node('AXTextField','筛选',9,645,370,322,30);
 const probe=(peer:typeof adjacent,...others:typeof adjacent[])=>verifiedLocalTarget(before,click,
  surface([page,link,peer,close,start,field,...others]));
 assert.equal(probe(adjacent),2);
 assert.equal(probe(adjacent,extra),undefined);
 const separated={...start,frame:{x:902,y:160,w:27,h:38}};
 assert.equal(verifiedLocalTarget(before,click,surface([page,link,adjacent,close,separated,field])),undefined);
 for(const frame of [{x:877,y:160,w:30,h:38},{x:853,y:168,w:38,h:38}]){
  assert.equal(probe({...adjacent,frame}),undefined);
 }
});
