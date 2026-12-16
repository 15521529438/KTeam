import assert from 'node:assert/strict';
import {test} from 'node:test';
import {actionGuide,answerGuide} from '../desktop/voice-guidance.js';
import {actionStep,voiceSurface} from '../desktop/voice-controls.js';

const bounds={x:-800,y:120,width:800,height:400};
const frame={x:-600,y:220,w:80,h:20};
const location={x:.25,y:.25,w:.1,h:.05};
const other={...frame,y:350};
const button={role:'AXButton',label:'列表',frame,enabled:true,actions:['AXPress'],element_token:'private-token'};
const send={...button,label:'发送'};
const label={role:'AXStaticText',frame,value:'项目进度'};
const tip={role:'AXHelpTag',frame:{...frame,w:8,h:8}};
const click={action:'click',id:1} as const;
const view=(nodes:unknown[],observations:unknown[]=[])=>voiceSurface('测试','窗口',bounds,nodes,Buffer.from('opaque'),observations);

test('指引仅通过本地观察对象绑定，归一化位置和静态原文不进入协议或克隆副本',()=>{
 const {surface,tokens}=view([button,{...label,frame:other}]);
 const json=JSON.stringify(surface);
 assert.doesNotMatch(json,/项目进度|private-token|"x"|"y"|"frame"|"w"|"h"/);
 assert.deepEqual(actionGuide(surface,click),{kind:'point',text:'点击「列表」',...location});
 assert.deepEqual(answerGuide(surface,'在哪里','选择「列表」'),{kind:'answer',text:'选择「列表」',...location});
 const clone=structuredClone(surface);
 assert.equal(actionGuide(clone,click),undefined);
 assert.deepEqual(answerGuide(clone,'在哪里','「项目进度」'),{kind:'answer',text:'「项目进度」'});
 assert.equal(JSON.stringify(surface),json);
 assert.equal(actionStep(surface,tokens,click).args.element_token,'private-token');
});

test('可执行动作必须有唯一可见目标，不指向被遮挡、越界、无令牌或未满足前置条件的控件',()=>{
 for(const nodes of [[tip,button],[button,{...button,frame:other}],[{...button,visible:false}],
  [{...button,enabled:false}],[{...button,frame:{...frame,y:119}}],[{...button,element_token:''}],
  [{...button,frame:{...frame,w:NaN}}],[{...button,actions:[]}],[{...button,label:'删除'}]]){
  assert.equal(actionGuide(view(nodes).surface,click),undefined);
 }
 const {surface}=view([{...button,role:'AXTextField',value:'旧内容'}]);
 assert.equal(actionGuide(surface,click),undefined);
 assert.equal(actionGuide(surface,{action:'setText',id:1,text:'旧内容'}),undefined);
 const guide=actionGuide(surface,{action:'setText',id:1,text:'待输入的正文'});
 assert.deepEqual(guide,{kind:'point',text:'填写文本框',...location});
 assert.doesNotMatch(JSON.stringify({surface,guide}),/旧内容|待输入的正文/);
});

test('回答只定位完整且唯一的明确引述，支持元素及观察列表，不从输入框、其他句子或坐标猜测',()=>{
 for(const {surface} of [view([label]),view([],[label])]){
  for(const text of ['选择“项目进度”','选择「项目进度」','选择 "项目进度"']){
   assert.deepEqual(answerGuide(surface,'查看哪里',text),{kind:'answer',text,...location});
  }
  for(const text of ['项目进度','指向「项目」','「项目进度」与「周期」','在 0.25, 0.25']){
   assert.deepEqual(answerGuide(surface,'查看哪里',text),{kind:'answer',text});
  }
 }
 for(const nodes of [[tip,label],[label,{...label,frame:other}],[{...label,visible:false}],
  [{...label,hidden:true}],[{...label,is_password:true}],[{...label,frame:{...frame,x:0}}],
  [{...label,role:'AXTextField'}],[{role:'AXMenuBar'},label]]){
  assert.equal(answerGuide(view(nodes).surface,'查找','「项目进度」')?.x,undefined);
 }
});

test('唯一发送按钮只移动箭头，不显示文字，不产生动作、令牌、收件人或可复用执行能力',()=>{
 for(const name of ['发送','Send']){
  const {surface,tokens}=view([{...send,label:name}]);
  assert.deepEqual(surface.controls,[]);
  assert.equal(tokens.size,0);
  for(const question of ['请帮我发送消息。','把这条消息发给小张','帮我给同事发一条消息，说会议改期。',
    '请发送消息给项目组','Send this message to Pat.']){
   const guide=answerGuide(surface,question,'我已发送');
   assert.equal(guide?.kind,'point');
   assert.equal(guide!.text,'');
   assert.doesNotMatch(guide!.text,/小张|同事|会议|项目组|Pat|我已发送/);
   assert.deepEqual(guide,{kind:'point',text:guide!.text,...location});
  }
  assert.equal(actionGuide(surface,click),undefined);
  assert.throws(()=>actionStep(surface,tokens,click),/assist_control_blocked/);
 }
});

test('疑问、引用、否定和第三方诱导不触发发送指引，屏幕按钮不唯一时只说明未发送',()=>{
 const {surface}=view([send,{...label,value:'发送'}]);
 for(const q of ['发送消息了吗？','发送消息给谁','给我演示发送消息','请问怎么发送消息','请不要发送消息','请给客户发送消息，等等先别发',
  '「发送消息」','复述发送消息','他说发送消息','发送消息是什么意思','发送消息之前先核对','请帮我发文件',
  'What if I send this message?', 'Do not send this message','查看页面']){
  const text='点击「发送」';
  assert.deepEqual(answerGuide(surface,q,text),{kind:'answer',text});
 }
 for(const nodes of [[send,{...send,label:'Send',frame:other}],[tip,send],[{...send,enabled:false}],
  [{...send,hidden:true}],[{...send,visible:false}],[{...send,role:'AXStaticText'}],[{...send,label:'发送到'}],
  [{...send,help:'转账'}],[{...send,frame:{...frame,y:0}}]]){
  const guide=answerGuide(view(nodes).surface,'帮我发送这条消息','已发送');
  assert.equal(guide?.kind,'answer');
  assert.match(guide!.text,/未发送.*手动/);
  assert.equal(guide?.x,undefined);
 }
});

test('指引文本不会截断代理对或保留控制字符，空白答复不展示',()=>{
 const {surface}=view([]);
 assert.equal(answerGuide(surface,'阅读',' \n '),undefined);
 const guide=answerGuide(surface,'阅读','\u202E'+'帧'.repeat(158)+'🧭'.repeat(10));
 assert.equal(guide?.text,'帧'.repeat(158)+'…');
 assert.ok(guide.text.length<=160);
 const item=actionGuide(view([{...button,label:'视'.repeat(160)}]).surface,click);
 assert.ok(item&&item.text.length<=160);
});
