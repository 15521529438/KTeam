import {VoiceComputer} from '../desktop/voice-computer.js';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import sharp from 'sharp';
import {voiceSurface,verifyAction} from '../desktop/voice-controls.js';
import {planningImage} from '../desktop/voice-focus.js';
import {voiceFocus} from '../src/protocol/voice-focus.js';
import {verifiedControlResult,clickLabel,type VoiceControl} from '../src/protocol/voice-control.js';
import {VoiceControlSession} from '../src/service/voice-control.js';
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
