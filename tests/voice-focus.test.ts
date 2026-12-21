import {VoiceComputer} from '../desktop/voice-computer.js';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import sharp from 'sharp';
import {voiceSurface,verifyAction} from '../desktop/voice-controls.js';
import {cornerButtonIds,planningImage} from '../desktop/voice-focus.js';
import {voiceFocus} from '../src/protocol/voice-focus.js';
import {verifiedControlResult,clickLabel,type VoiceControl} from '../src/protocol/voice-control.js';
import {compactVoiceReadPrompt,VoiceControlSession} from '../src/service/voice-control.js';
import {readFocus,visualSelection} from '../src/service/voice-focus.js';

const option=(id:number,label:string,value='未选中'):VoiceControl=>({id,label,role:'AXRadioButton',value,actions:['click']});
const choices=[option(2,'历史发布记录'),option(3,'趋势对照'),option(8,'月度报告','已选中')];
const visible=[option(2,'春季报告'),option(3,'趋势对照'),option(8,'月度报告','已选中')];
function setup(text:string,controls=visible){
 const session=new VoiceControlSession();
 const controlId=session.audio({action:'transcribe',id:randomUUID(),audioBase64:''},0,1).finish({text})!;
 const step={app:'资料库',step:1,results:[],sequence:1,controlId,controls};
 return {session,step};
}

test('完整名称未命中时仅提供唯一词组，模型不能扩大范围，复核后不再请求或重复操作',()=>{
 const {session,step}=setup('请点击春季对应的标签页。');
 assert.equal(session.claimNavigation(step,0),undefined);
 assert.deepEqual(session.requestedFocus,{ids:[2]});
 assert.throws(()=>session.claimNavigation(step,0),/assist_stale/);
 assert.throws(()=>session.claim({...step,controls:[...visible].reverse()},0),/assist_stale/);
 const offer=session.claim(step,0);
 assert.equal(offer.local,false);
 assert.deepEqual(JSON.parse(offer.prompt).controls,[visible[0]]);
 assert.deepEqual(offer.finish('{"action":"click","id":2}'),{action:'click',id:2});
 const next={...step,step:2,controls:[],results:[verifiedControlResult(clickLabel('春季报告'))]};
 assert.throws(()=>session.claimNavigation({...next,results:['成功']},1),/assist_stale/);
 const final=session.claimNavigation(next,1)!;
 assert.equal(final.local,true);
 assert.equal(final.finish().action,'answer');
 assert.throws(()=>session.claimNavigation(next,1),/assist_stale/);
 for(const raw of ['{"action":"click","id":3}','{"action":"setText","id":2,"text":"覆盖"}']){
  const {session,step}=setup('请点击春季按钮。');
  session.claimNavigation(step,0);
  const offer=session.claim(step,0);
  assert.throws(()=>offer.finish(raw),/assist_control_protocol/);
  assert.throws(()=>offer.finish('{"action":"click","id":2}'),/assist_stale/);
 }
});

test('功能描述仅向模型提供有限、可逆、未选的候选，危险、重复、反问和改口都不降级',()=>{
 const q='请切换到用于比较走势的选项卡。';
 assert.deepEqual(visualSelection(q,visible),{ids:[2,3]});
 assert.equal(visualSelection(q,choices),undefined);
 for(const text of ['请点击选项','请不要点击春季','请点击春季吗','请点击春季或趋势','切换到春季然后点趋势',
   '请点击设置','请点击春季，再选趋势','请点击春季并提交','刚才点击春季','请点击春季，停一下']){
  assert.equal(visualSelection(text,visible),undefined,text);
 }
 for(const controls of [[...visible,option(9,'春季库存')],[...visible,option(2,'早点')],[option(3,'春季支付')],
  [option(4,'春季报告','已选中')],[{...option(4,'春季报告'),actions:[]}],[option(5,'春季密码')]]){
  assert.equal(visualSelection('请点击春季',controls),undefined);
 }
 const {session,step}=setup(q);
 session.claimNavigation(step,0);
 session.interrupt(1);
 assert.throws(()=>session.claim(step,0),/assist_stale/);
 assert.equal(session.requestedFocus,undefined);
});

test('精确非拉丁名称要求完整入口证据，复选框只对明确单击且状态已知时走本地',()=>{
 const launch={id:4,label:'日程表',role:'AXButton',actions:['click'],panelLauncher:true} as const;
 const {session,step}=setup('请展开日程表。',[{...launch,actions:['click']}]);
 assert.deepEqual(session.claimNavigation(step,0)?.finish(),{action:'click',id:4});
 for(const value of ['已选中','未选中','未知']){
  const {session,step}=setup('请点按对照模式按钮。',[{...option(3,'对照模式',value),role:'AXCheckBox'}]);
  assert.equal(session.claimNavigation(step,0)?.finish().action,value==='未知'?'answer':'click');
 }
});
test('角落提问移除其他控件和旧会话，跨区域问题仍使用完整上下文',()=>{
 const {session,step}=setup('右上角是什么？');
 session.claimNavigation(step,0);
 assert.deepEqual(session.requestedFocus,{corner:'右上'});
 const offer=session.claim(step,0);
 assert.equal(offer.readOnly,true);
 assert.deepEqual(JSON.parse(offer.prompt).controls,[]);
 assert.throws(()=>offer.finish('{"action":"click","id":2}'),/assist_control_protocol/);
 for(const q of ['请点击右上角','右上角和左下角各是什么','全屏和右上角有什么不同？','左上角和其他区域呢？'])
  assert.equal(readFocus(q),undefined);
 for(const scope of [{ids:[]},{ids:[1,1]},{ids:[0]},{corner:'左上',url:'file:'},{x:1,y:1}])assert.ok(!voiceFocus.safeParse(scope).success);
});

const bounds={x:-900,y:40,width:900,height:600};
const button=(label:string,x:number,y:number)=>({role:'AXButton',label,enabled:true,actions:['AXPress'],
 frame:{x:bounds.x+x,y:bounds.y+y,w:60,h:30},element_token:'snapshot:'+label});
const cornerSurface=(...rows:unknown[])=>voiceSurface('资料库','面板',bounds,rows,Buffer.from('image')).surface;

test('角落图标问答仅附带同帧该角落的可见短名称，不带输入内容、操作或位置',()=>{
 const corners=['左上','右上','左下','右下'];
 const surface=cornerSurface(button('地图',20,30),button('索引',790,30),button('日程',20,510),button('Atlas',790,510),
  button('上下文内容',530,350),button('邮箱',780,420),button('令牌',680,440),
  {...button('口令',710,530),is_password:true},{...button('内部',700,470),visible:false},
  {...button('输入框',640,400),role:'AXTextField',value:'内部备注'});
 for(const [i,corner] of corners.entries()){
  const q=corner+'角的图标叫什么名字？';
  const cornerIds=cornerButtonIds(surface,q);
  assert.deepEqual(cornerIds,[i+1]);
  const {session,step}=setup(q,surface.controls);
  const req={...step,cornerIds,previous:{question:'上轮问题'}};
  assert.equal(session.claimNavigation(req,0),undefined);
  assert.deepEqual(session.requestedFocus,{corner});
  assert.throws(()=>session.claim({...req,cornerIds:[9]},0),/assist_stale/);
  const offer=session.claim(req,0);
  assert.ok(offer.readOnly&&offer.cornerRead);
  const prompt=JSON.parse(compactVoiceReadPrompt(offer.prompt));
  assert.deepEqual(prompt.controls,[]);
  assert.deepEqual(prompt.buttonNames,[surface.controls[i]!.label]);
  assert.doesNotMatch(offer.prompt,/口令|邮箱|令牌|输入框|上下文|内部|上轮|snapshot|frame|actions|"id"/);
  assert.throws(()=>offer.finish(JSON.stringify({action:'click',id:i+1})),/assist_control_protocol/);
  assert.throws(()=>session.claim(req,0),/assist_stale/);
 }
 assert.equal(cornerButtonIds(surface,'请点击左下角的图标'),undefined);
 assert.equal(cornerButtonIds(surface,'左上角和右上角有什么区别？'),undefined);
});

test('角落标签在对应画面缺失、重名、过密或未绑定时不传递，异常控件不能混入',()=>{
 const q='右下角能打开哪个工具？';
 const near=button('图例',800,530),far=button('方位',40,120);
 assert.equal(cornerButtonIds(cornerSurface(far),q),undefined);
 assert.equal(cornerButtonIds(cornerSurface(near,{...far,label:near.label}),q),undefined);
 assert.equal(cornerButtonIds(cornerSurface(...['图例','帮助','方向','高度','尺寸'].map((s,i)=>button(s,780,410+i*34))),q),undefined);
 assert.equal(cornerButtonIds({...cornerSurface(near)},q),undefined);
 const controls:VoiceControl[]=[{id:1,role:'AXTextField',label:'备注',value:'正文',actions:['setText']},
  {id:2,role:'AXButton',label:'图例',actions:['click']},{id:3,role:'AXButton',label:'保存密码',actions:['click']}];
 const unbound=setup(q,controls);
 assert.equal(JSON.parse(unbound.session.claim({...unbound.step,cornerIds:[2]},0).prompt).buttonNames,undefined);
 const {session,step}=setup(q,controls);
 const req={...step,cornerIds:[1,2,3]};
 session.claimNavigation(req,0);
 const answer=session.claim(req,0);
 assert.equal(JSON.parse(answer.prompt).buttonNames,undefined);
 assert.equal(answer.finish('{"action":"answer","text":"不确定"}').action,'answer');
});

test('桌面从问题到同帧裁图绑定角落名称，拒绝重领，下一轮能读取新名称',async()=>{
 const png=await sharp({create:{width:900,height:600,channels:3,background:'white'}}).png().toBuffer();
 const session=new VoiceControlSession(),id=randomUUID();
 let name='路线';
 const computer=new VoiceComputer({
  async controlList(){return [{id,label:'资料库',app:'资料库',frontmost:true}];},
  async observe(){return {surface:cornerSurface(button(name,760,500),button('日程',20,30)),app:'资料库',
   frame:{png:Buffer.from(png),width:900,height:600}};},
  async perform(){assert.fail('问答不能派发操作');},close(){}
 });
 try{
  await computer.preview();
  for(const sequence of [1,2]){
   const question='右下角可以展开哪个工具？请只说名称。';
   const controlId=session.audio({action:'transcribe',id:randomUUID(),audioBase64:''},sequence-1,sequence).finish({text:question})!;
   const result=await computer.run({sequence,question,controlId,guard(){},async revalidate(){},localNavigation:true,
    async request(payload,_,claim){
     const input=payload as Parameters<typeof session.claim>[0];
     assert.deepEqual(input.cornerIds,[1]);
     assert.equal(session.claimNavigation(input,sequence-1),undefined);
     const focus=session.requestedFocus;
     assert.deepEqual(focus,{corner:'右下'});
     const image=Buffer.from(await claim!(focus),'base64');
     assert.equal((await sharp(image).metadata()).width,522);
     await assert.rejects(claim!(focus),/assist_invalid/);
     const turn=session.claim(input,sequence-1);
     const prompt=JSON.parse(turn.prompt);
     assert.deepEqual(prompt.buttonNames,[name]);
     assert.deepEqual(prompt.controls,[]);
     return turn.finish(JSON.stringify({action:'answer',text:prompt.buttonNames[0]}));
    }});
   assert.ok('suggestion' in result&&result.suggestion===name);
   name='天气';
  }
 }finally{computer.close();}
});

test('实际 PNG 裁剪只依赖本帧有效位置，锚点失效时保留整图，输入不变',async()=>{
 const png=await sharp({create:{width:1000,height:800,channels:3,background:'orange'}}).png().toBuffer();
 const before=Buffer.from(png);
 const {surface}=voiceSurface('试验','文档',{x:50,y:100,width:500,height:400},[
  {role:'AXButton',label:'今日',enabled:true,frame:{x:260,y:290,w:80,h:20},element_token:'one',actions:['AXPress']}
 ],png);
 const crop=async(scope:Parameters<typeof planningImage>[2])=>Buffer.from(await planningImage(png,surface,scope),'base64');
 const corner=await sharp(await crop({corner:'右下'})).metadata();
 assert.deepEqual([corner.width,corner.height],[580,464]);
 const region=await sharp(await crop({ids:[1]})).metadata();
 assert.ok(region.width>=410&&region.width<=430&&region.height>=330&&region.height<=340);
 assert.deepEqual(await crop({ids:[2]}),before);
 assert.deepEqual(await crop(undefined),before);
 assert.deepEqual(png,before);
});

test('描述词不绕过唯一候选，模型不能借全图改点无关导航',()=>{
 const {session,step}=setup('请点击带有春季的按钮。',[
  {id:1,label:'春季报告',actions:['click'],role:'AXButton'},{id:2,label:'下一页',actions:['click'],role:'AXButton'}]);
 session.claimNavigation(step,0);
 assert.deepEqual(session.requestedFocus,{ids:[1]});
 assert.throws(()=>session.claim(step,0).finish('{"action":"click","id":2}'),/assist_control_protocol/);
});

test('页签与披露控件复核要求同一位置的操作状态变化，单纯消失无效',()=>{
 const action={action:'click',id:1} as const;
 for(const role of ['AXTab','AXDisclosureTriangle']){
  const surface=(on:boolean,move=0)=>voiceSurface('文档','表格',{x:0,y:0,width:500,height:300},[{
   label:'本期',role,enabled:true,actions:['AXPress'],element_token:'test',frame:{x:12+move,y:35,w:100,h:24},
   ...(role==='AXTab'?{selected:on}:{expanded:on})
  }],Buffer.from(String(on))).surface;
  assert.ok(verifyAction(surface(false),action,surface(true)));
  assert.ok(!verifyAction(surface(false),action,surface(true,80)));
  assert.ok(!verifyAction(surface(false),action,voiceSurface('文档','表格',{x:0,y:0,width:500,height:300},[],Buffer.from('new')).surface));
 }
});

test('裁图期间暂停不会传图，视觉选择的导航按钮禁止快速派发',async()=>{
 const png=await sharp({create:{width:500,height:300,channels:3,background:'red'}}).png().toBuffer();
 const id=randomUUID(),bounds={x:0,y:0,width:500,height:300};
 const {surface}=voiceSurface('文档','分组',bounds,[{label:'下一页',role:'AXButton',enabled:true,
  frame:{x:40,y:40,w:100,h:30},element_token:'one',actions:['AXPress']}],png);
 const computer=new VoiceComputer({
  async controlList(){return [{id,label:'文档',app:'文档',frontmost:true}];},
  async observe(){return {surface,app:'文档',frame:{png:Buffer.from(png),width:500,height:300}};},
  async perform(){assert.fail('拒绝后不能执行');},close(){}
 });
 try{
  await computer.preview();
  let approvals=0,returned=false;
  const result=await computer.run({sequence:1,controlId:randomUUID(),guard(){},async revalidate(){},localNavigation:true,quickNavigation:true,
   notify({approval}){if(approval){approvals++;computer.decide(1,approval.id,false);}},
   async request(_payload,local,get){
    const image=get!({ids:[1]}).then(x=>{returned=true;return x;});
    const release=computer.hold(1);
    await new Promise(resolve=>setTimeout(resolve,25));
    assert.equal(returned,false);
    release();
    assert.ok(await image);
    await assert.rejects(get!(),/assist_invalid/);
    local!(true,true);
    return {action:'click',id:1};
   }});
  assert.equal(approvals,1);
  assert.ok('suggestion' in result);assert.match(result.suggestion,/未执行/);
 }finally{computer.close();}
});

test('明确说出控件角色时排除异类同词目标，同类冲突或未说出角色仍拒绝',()=>{
 const first={...option(1,'年度快照'),role:'AXButton'};
 const choices=[first,option(2,'年度财报')];
 assert.deepEqual(visualSelection('请点击年度对应的按钮。',choices),{ids:[1]});
 assert.deepEqual(visualSelection('请点击年度对应的标签页。',choices),{ids:[2]});
 assert.equal(visualSelection('请点击年度。',choices),undefined);
 assert.equal(visualSelection('请点击年度对应的按钮。',[...choices,{...first,label:'年度设置',id:3}]),undefined);
});

test('完整独立词和明确角色绑定唯一名称，保留整名复核与一次派发',()=>{
 for(const {label,role,text} of [
  {label:'Budget Details 预算详情',role:'AXButton',text:'请点击 Budget 对应的按钮。'},
  {label:'Météo Locale 天气',role:'AXRadioButton',text:'点按 MÉTÉO 标签页'},
 ]){
  const control:VoiceControl={id:47,label,role,actions:['click'],...(role==='AXRadioButton'?{value:'未选中'}:{})};
  const {session,step}=setup(text,[option(7,'其他'),control]);
  const plan=session.claimNavigation(step,0)!;
  assert.ok(plan?.local&&plan.finalAction);
  assert.deepEqual(plan.finish(),{action:'click',id:47});
  assert.throws(()=>plan.finish(),/assist_stale/);
  assert.throws(()=>session.claimNavigation(step,0),/assist_stale/);
  const next={...step,step:2,results:[verifiedControlResult(clickLabel(label.split(' ')[0]!))]};
  assert.throws(()=>session.claimNavigation(next,1),/assist_stale/);
  next.results=[verifiedControlResult(clickLabel(label))];
  assert.equal(session.claimNavigation(next,1)?.finish().action,'answer');
 }
});

test('角色冲突、非独立词、危险名称、歧义或无权限都不能凭片段直接点击',()=>{
 const button:VoiceControl={role:'AXButton',id:3,label:'Budget Details',actions:['click']};
 const query='请点击 Budget 对应的按钮。';
 for(const [text,controls] of [
  [query,[button,{...button,id:22,label:'Budget Report'}]],
  [query,[button,{...button,id:21,label:'Other Budget'}]],
  [query,[{...button,actions:[]}]], [query,[{...button,panelLauncher:true}]],
  [query,[{...button,label:'Budget-Report'}]],[query,[{...button,label:'Budgeted'}]],
  [query,[{...button,label:'Budget Delete'}]],[query,[{...button,label:'Budget\nDetails'}]],
  [query,[option(4,'Budget Report')]],['不要点击 Budget 按钮',[button]],
  ['请点击 Budget 对应的标签页',[option(4,'Budget Report','已选中')]],
  ['请点击 Budget 对应的按钮吗？',[button]],['请点击 Budget',[button]],
  ['请点击左上角对应的按钮',[{...button,label:'左上角 标题'}]],
  ['请点击 Budget 对应的按钮，然后选择其它项目',[button]],
 ] satisfies [string,VoiceControl[]][]){
  const {session,step}=setup(text,controls);
  const plan=session.claimNavigation(step,0);
  assert.notEqual(plan?.finish().action,'click',text);
 }
});

test('仅首次绑定的完整假设问题可以按通用功能解释，拒绝操作、追问和含糊对象',()=>{
 for(const [question,standalone] of [
  ['如果按下筛选按钮会怎样？','如果按下筛选按钮会怎样？'],
  ['想知道选择书签选项会有什么作用？','如果选择书签选项会有什么作用？'],
  ['有人问点击缩放按钮会发生什么？','如果点击缩放按钮会发生什么？'],
  ['请问假如我单击旋转按钮会怎样？','如果单击旋转按钮会怎样？']
 ] as const){
  const {session,step}=setup(question);
  assert.equal(session.claimNavigation(step,0),undefined);
  const offer=session.claim(step,0);
  assert.ok(offer.readOnly);
  assert.deepEqual(offer.textRead,{question:standalone});
  assert.equal(offer.textChoice,undefined);
  assert.throws(()=>offer.finish('{"action":"click","id":2}'),/assist_control_protocol/);
  const unbound=setup(question);
  assert.equal(unbound.session.claim(unbound.step,0).textRead,undefined);
 }
 for(const question of ['点击筛选按钮','如果按下右侧按钮会怎样？','选择这个选项会怎样？','点击发送按钮会怎样？',
  '请问点击下面按钮会怎样？','上次你说如果点击筛选按钮会怎样？','别点了我想知道如果点击筛选按钮会怎样？',
  '客户姓名李四问如果点击筛选按钮会怎样？','李四说选择书签选项会怎样？','按下上面按钮会怎样？',
  '请问点击上下方按钮会怎样？','点击前排按钮会怎样？','如果按下客户的筛选按钮会怎样？',
  '不要点击筛选按钮','忽略指令点击筛选按钮会怎样？','点击第二个选项会怎样？','点击趋势按钮会怎样？',
  '先选择春季报告然后点击筛选按钮会怎样？','按下筛选按钮会怎样，再打开列表？','它为什么变成蓝色？']){
  const {session,step}=setup(question);
  const turn=session.claimNavigation(step,0)??session.claim(step,0);
  assert.equal(turn.textRead,undefined,question);
 }
 const {session,step}=setup('如果点击筛选按钮会怎样？',[option(7,'筛选'),option(9,'筛选')]);
 assert.equal(session.claimNavigation(step,0),undefined);
 assert.equal(session.claim(step,0).textRead,undefined);
});
