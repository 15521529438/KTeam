import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {VoiceControlSession} from '../src/service/voice-control.js';
import {navigationStep,spokenNavigation} from '../src/service/spoken-navigation.js';
import {clickLabel,verifiedControlResult,type VoiceControl} from '../src/protocol/voice-control.js';
import {canVerifyLocally,describeAction,quickNavigationTarget,verifyLocalChange,voiceSurface} from '../desktop/voice-controls.js';

const tab=(label:string,id:number,value='未选中'):VoiceControl=>({label,role:'AXRadioButton',actions:['click'],value,id});
const button=(label:string,id:number):VoiceControl=>({label,role:'AXButton',actions:['click'],id});
const controls=[tab('月度',8),tab('季度',2),tab('年度',1,'已选中')];
const receipt=(name:string)=>verifiedControlResult(clickLabel(name));
const click=(id:number)=>({action:'click',id});
function command(text:string,visible=controls){
 const session=new VoiceControlSession();
 const controlId=session.audio({action:'transcribe',id:randomUUID(),audioBase64:''},0,1).finish({text})!;
 const step=(controls:VoiceControl[]=visible,results:string[]=[])=>session.claim({
  app:'报表',sequence:1,step:results.length+1,results,controlId,controls
 },results.length?1:0);
 return {session,step};
}

test('同一句话按可见名称规划并重新取号，要求逐步核对，最后不再调用模型',()=>{
 for(const text of ['请在左侧先点月度，然后点季度，最后切回年度。','请依次点击月度、季度、年度这三个按钮。',
  '请点击月度、季度、年度按钮。','请点击月度，季度，年度按钮。',
  '按顺序切换到月度，季度，最后切回年度。','请点击工具栏中的月度按钮，再点击季度，最后切换到年度。']){
  const {step}=command(text);
  const first=step();
  assert.equal(first.local,true);
  assert.deepEqual(first.finish(),click(8));
  assert.throws(()=>first.finish(),/assist_stale/);
  assert.throws(()=>step(),/assist_stale/);
  const second=[tab('季度',5),tab('年度',4)];
  assert.throws(()=>step(second,[receipt('年度')]),/assist_stale/);
  assert.deepEqual(step(second,[receipt('月度')]).finish(),click(5));
  assert.throws(()=>step(second,[receipt('错项'),receipt('季度')]),/assist_stale/);
  assert.deepEqual(step([tab('年度',7)],[receipt('月度'),receipt('季度')]).finish(),click(7));
  const end=step([],[receipt('月度'),receipt('季度'),receipt('年度')]);
  assert.equal(end.local,true);
  assert.equal(end.budget.calls,0);
  assert.deepEqual(end.finish(),{action:'answer',text:'已逐步核对 3 步操作。「月度」 → 「季度」 → 「年度」'});
 }
});

test('转写在礼貌词或完整动词后断句时，仅提议逐字唯一的可核对单选项',()=>{
 for(const speech of ['请。点击。左侧。上方的月度按钮。','请，选择右边的月度标签页。','切换到。月度选项卡。']){
  const {step}=command(speech);
  const first=step();
  assert.equal(first.local,true);
  assert.equal(JSON.parse(first.prompt).question,speech);
  assert.deepEqual(first.finish(),click(8));
  assert.throws(()=>first.finish(),/assist_stale/);
  assert.throws(()=>step([],[receipt('季度')]),/assist_stale/);
  assert.equal(step([],[receipt('月度')]).finish().action,'answer');
 }
 const speech='请。点击。左侧。上方的月度按钮。';
 for(const visible of [[],[button('月度',2)],[tab('月度',5,'已选中')],[tab('月度',4,'未知')],
  [...controls,tab('月度',3)],[...controls,tab('阅读',3)],[...controls,tab('左侧',3)],
  [...controls,tab('月度按钮',3)],[{...tab('月度',6),actions:[]}]]){
  assert.equal(command(speech,visible).step().finish().action,'answer');
 }
 for(const name of ['付款','同意','批准','删除','权限','取消','停一下','发送','拒绝']){
  const request=command('请。点击。左侧。上方的'+name+'按钮。',[tab(name,5)]).step();
  if(request.local)assert.equal(request.finish().action,'answer',name);
  else assert.equal(JSON.parse(request.prompt).readOnly,true,name);
 }
 for(const text of ['请。不要。点击。月度按钮。','停。请。点击。月度按钮。','请。点击。月度按钮？','请。点击。越度按钮。']){
  const request=command(text).step();
  if(request.local)assert.equal(request.finish().action,'answer',text);
  else assert.equal(JSON.parse(request.prompt).readOnly,true,text);
 }
 for(const text of ['请。点。击。月度按钮。','请。点击。月。度按钮。','请。左侧。月度按钮。','请。点击。月度、季度按钮。']){
  assert.equal(command(text).step().local,false,text);
 }
});

test('控件变化、重复、歧义、已选中和缺少回执均停止，不盲点也不交给模型猜',()=>{
 for(const next of [[],[tab('季度',3,'已选中')],[tab('季度',3),tab('季 度',7)],[button('季度',2)]]){
  const {step}=command('请先点月度，再点季度');
  assert.deepEqual(step().finish(),click(8));
  const result=step(next,[receipt('月度')]).finish();
  assert.equal(result.action,'answer');
  assert.match('text'in result?result.text:'',/已停止/);
 }
 for(const text of ['请选择年度','请点月度再点月度','点击并不存在的按钮','请点击月度、季度这三个按钮']){
  const turn=command(text).step();
  assert.equal(turn.local,true);
  assert.equal(turn.finish().action,'answer');
 }
 for(const c of [tab('月度',5),button('月度',9),button('月 度',3)]){
  assert.equal(command('点击月度',[...controls,c]).step().finish().action,'answer');
 }
});

test('反向展开只可在新画面中绑定到原目标，改口和取消使旧回执过期',()=>{
 const name='收起筛选器',inverse='展开筛选器';
 for(const text of ['先收起筛选器，然后再打开它。','请先收起筛选器，再把它展开，两个动作按顺序执行。']){
  const {step,session}=command(text,[button(name,7)]);
  assert.deepEqual(step().finish(),click(7));
  const next=step([button(inverse,3)],[receipt(name)]);
  session.interrupt(1);
  assert.throws(()=>next.finish(),/assist_stale/);
 }
 const {step}=command('请把筛选器重新展开。',[button(inverse,2)]);
 assert.deepEqual(step().finish(),click(2));
 const again=command('先收起筛选器，再展开它。',[button(name,5)]);
 again.step().finish();
 assert.equal(again.step([button('展开统计',5)],[receipt(name)]).finish().action,'answer');
});

test('中英文混排的展开按钮按完整名称匹配，回执和下一步仍使用原始控件名称',()=>{
 const visible=[button('展开 Alpha',7)];
 for(const text of ['请展开 alpha。','点击展开ＡＬＰＨＡ按钮。','请，点击展开 ALPHA 按钮。','请点击。展开，Alpha。按钮。','展开，aLpHa。']){
  const {step}=command(text,visible);
  const first=step();
  assert.equal(first.local,true,text);
  assert.equal(JSON.parse(first.prompt).question,text);
  assert.deepEqual(first.finish(),click(7),text);
  assert.throws(()=>step([],[receipt('展开alpha')]),/assist_stale/);
  assert.equal(step([],[receipt('展开 Alpha')]).finish().action,'answer');
 }
 for(const text of ['展开 alpha，然后收起它。','请展开 alpha，再收起 ALPHA。']){
  const {step}=command(text,visible);
  assert.deepEqual(step().finish(),click(7));
  assert.deepEqual(step([button('收起 Alpha',3)],[receipt('展开 Alpha')]).finish(),click(3));
 }
 const {step}=command('请显示 Beta，再隐藏 beta。',[button('显示 Beta',2)]);
 assert.deepEqual(step().finish(),click(2));
 assert.equal(step([button('隐藏 Beta',3),button('隐藏BETA',4)],[receipt('显示 Beta')]).finish().action,'answer');
});

test('混排口述不拼接断开的单词，不猜测同名、敏感、否定或缺失的目标',()=>{
 const visible=[button('展开 Alpha',7)];
 for(const text of ['请点击展开 ALPHA 按钮。','请点击展开，Alpha 按钮。']){
  for(const extra of [button('展开ALPHA',1),tab('展开alpha',2),button('展开 Alpha 按钮',3)]){
   assert.equal(command(text,[...visible,extra]).step().finish().action,'answer',text);
  }
 }
 for(const label of ['展开 Delete','展开 SEND','显示 付款A']){
  const text='请点击'+label.toLowerCase()+'按钮。';
  assert.equal(command(text,[button(label,2)]).step().finish().action,'answer',text);
 }
 for(const text of ['请点击展开，AL。PHA按钮','请点击展开 ALFA 按钮','请点击展开 ALPHA 按钮？','别展开，alpha','请不要点击展开 alpha 按钮','请点击展开，Alpha，停止']){
  const turn=command(text,visible).step();
  if(turn.local)assert.equal(turn.finish().action,'answer',text);
  else if(/？|别|不要|停止/u.test(text))assert.equal(JSON.parse(turn.prompt).readOnly,true,text);
 }
 assert.equal(command('请点击展开，alpha 按钮',[...visible,button('展开',4)]).step().finish().action,'answer');
 assert.equal(command('alpha 按钮',visible).step().local,false);
});

const launcher=(label:string,id=7):VoiceControl=>({...button(label,id),panelLauncher:true});
test('完整拼读只解析为一个原名入口，分段冲突、问句、否定和过期控件不能触发操作',()=>{
 const site=launcher('Aria');
 for(const text of ['请展开 A r，IA。','请展开Ａ R Ｉ A','展开 a，R，i，a。','请展开 AR I A',
  '请点击。展开。a r IA 按钮。','请点按，展开 A R I A，按钮','单击展开 a r i a 按钮']){
  const step=command(text,[site]).step();
  assert.equal(JSON.parse(step.prompt).question,text);
  assert.deepEqual(step.finish(),click(7));
  assert.throws(()=>step.finish(),/assist_stale/);
 }
 const text='请展开 A r，IA。';
 const plan=spokenNavigation(text,[site])!;
 for(const alt of [button('展开 Ar',3),button('IA',9),button('R',9),tab('Ari',10),launcher('图集'),button('展开',3),button('点击',3)]){
  assert.equal(command(text,[site,alt]).step().finish().action,'answer');
  assert.equal(navigationStep(plan,1,[site,alt]).action,'answer');
 }
 assert.equal(navigationStep(plan,1,[button('Aria',7)]).action,'answer');
 for(const phrase of ['不要展开 A R I A。','请展开 A R I A？','请展开 A R I A 然后关闭','请展开 A ria','请展开 A R I B',
  '请点击。展开。a r IA','请展开 A R I A，按钮','请点击。展开。a r IA 按钮？','请不要点击。展开。a r IA 按钮。']){
  const candidate=spokenNavigation(phrase,[site]);
  assert.ok(!candidate?.targets.length,phrase);
 }
 assert.equal(command('请展开 S E N D。',[launcher('Send')]).step().finish().action,'answer');
});
test('具备面板入口证据的原名按钮只按单步完整词展开，保留原名确认和结果核对',()=>{
 for(const text of ['请展开 Alpha。','展开 alpha','请展开 ALPHA！','请点击展开 Alpha 按钮。','点按展开 alpha 按钮','单击展开 ALPHA 按钮']){
  const {step}=command(text,[launcher('Alpha')]);
  const first=step();
  assert.ok(first.local&&first.finalAction);
  assert.equal(JSON.parse(first.prompt).question,text);
  assert.deepEqual(first.finish(),click(7));
  assert.throws(()=>first.finish(),/assist_stale/);
  for(const wrong of ['展开 Alpha','alpha'])assert.throws(()=>step([],[receipt(wrong)]),/assist_stale/);
  assert.deepEqual(step([],[receipt('Alpha')]).finish(),{action:'answer',text:'已逐步核对 1 步操作。「Alpha」'});
 }
 const full=command('请展开 Alpha。',[launcher('Alpha'),button('展开 Alpha',2)]);
 assert.deepEqual(full.step().finish(),click(2));
 const view=voiceSurface('试验','窗口',{x:0,y:0,width:480,height:240},[
  {label:'Alpha',role:'AXButton',enabled:true,actions:['AXPress'],element_token:'test',frame:{x:5,y:5,w:100,h:22}}
 ],Buffer.alloc(0)).surface;
 const action={action:'click',id:1} as const;
 assert.deepEqual(describeAction(view,action),{label:clickLabel('Alpha'),confirm:true});
 assert.equal(quickNavigationTarget(view,action),false);
});

test('面板入口必须唯一、可点且仍有标记，按钮文字相同也不能继承过期证据',()=>{
 const text='请展开 Alpha。',target=launcher('Alpha');
 const plan=spokenNavigation(text,[target])!;
 assert.deepEqual(navigationStep(plan,1,[launcher('Alpha',4)]),click(4));
 for(const visible of [[],[button('Alpha',7)],[launcher('Al pha')],[{...target,actions:[]}],
  [{...target,role:'AXRadioButton'}],[target,button('另一项',7)],[target,button('Alpha',8)],
  [target,launcher('Beta',9)],[target,launcher('Alpha',3)],[target,tab('ALPHA',2)],
  [target,button('Alpha 按钮',3)],[target,button('收起 Alpha',4)],[target,button('隐藏 Alpha',4)],
  [target,button('展开',5)],[target,button('收起',5)],
  [target,...Array.from({length:99},(_,i)=>button('选项'+i,10+i))]]){
  assert.equal(command(text,visible).step().finish().action,'answer');
  assert.equal(navigationStep(plan,1,visible).action,'answer');
 }
 assert.equal(navigationStep(plan,1,[launcher('ALPHA')]).action,'answer');
 assert.equal(navigationStep(plan,1,[target,button('展开 Alpha',2)]).action,'answer');
});

test('不对入口原名使用近音、分词、多步或危险词推断，否定和问句仍只读',()=>{
 const other=button('展开 Brik',2);
 assert.deepEqual(command('请展开 Brim',[other]).step().finish(),click(2));
 assert.equal(command('请展开 Brim',[launcher('Brim'),other]).step().finish().action,'answer');
 for(const word of ['Send','Delete','Install','Approve','Stop','Reject','Back','Next','Expand','Ab','Alpha2']){
  assert.equal(command('请展开 '+word+'。',[launcher(word)]).step().finish().action,'answer',word);
 }
 for(const text of ['请点击展开 Brim 按钮','请点击展开 B rik 按钮','请点击展开，Brik 按钮','请展开 Brim','请展开 B rik','请展开，Brik','请点击展开 Brik','展开 Brik 按钮',
  '请收起 Brik','请显示 Brik','请展开 Brik，然后收起它','请展开 Brik，再展开 Brik']){
  assert.equal(command(text,[launcher('Brik')]).step().finish().action,'answer',text);
 }
 for(const text of ['请不要展开 Brik','别展开 Brik','请展开 Brik？','他说请展开 Brik 吗？']){
  const step=command(text,[launcher('Brik')]).step();
  if(step.local)assert.equal(step.finish().action,'answer',text);
  else assert.equal(step.readOnly,true,text);
 }
});

test('英文首辅音和词尾转写偏差仅可提议唯一可逆按钮，桌面逐项确认原名并核对反向状态',()=>{
 const view=(label:string)=>voiceSurface('试验','窗口',{x:0,y:0,width:480,height:240},[
  {label,role:'AXButton',enabled:true,actions:['AXPress'],element_token:'test',frame:{x:5,y:5,w:100,h:22}}
 ],Buffer.alloc(0)).surface;
 for(const [text,actual,opposite] of [
  ['请点击展开 Rick 按钮。','展开 Brik','收起 Brik'],
  ['请收起 Trick。','收起 Brik','展开 Brik'],
  ['请。点击显示，Lack 按钮。','显示 Flak','隐藏 Flak'],
  ['隐藏 BLack。','隐藏 Blak','显示 Blak'],
  ['请显示 Snow。','显示 Snop','隐藏 Snop'],
  ['请展开 Flo 按钮。','展开 Flot','收起 Flot'],
  ['请点击展开 Blip 按钮。','展开 Glit','收起 Glit'],
  ['显示 Trip。','显示 Prick','隐藏 Prick'],
  ['请点击展开 Trait 按钮。','展开 Track','收起 Track'],
  ['请显示 Plot。','显示 Plout','隐藏 Plout'],
  ['请显示 Clone。','显示 Clok','隐藏 Clok'],
  ['请点击展开 Brave 按钮。','展开 Brat','收起 Brat']
 ] as const){
  const before=view(actual);
  const {step}=command(text,before.controls);
  const turn=step();
  assert.ok(turn.local&&turn.finalAction,text);
  const action=turn.finish();
  assert.ok(action.action==='click',text);
  assert.deepEqual(describeAction(before,action),{label:clickLabel(actual),confirm:true});
  assert.ok(canVerifyLocally(before,action));
  assert.equal(verifyLocalChange(before,action,view(opposite)),true);
  assert.equal(verifyLocalChange(before,action,view('收起其他')),false);
  assert.throws(()=>step([],[receipt(text)]),/assist_stale/);
  assert.equal(step([],[receipt(actual)]).finish().action,'answer');
 }
});

test('混排按钮有冲突、涉及敏感操作、词干不足或多步骤时拒绝近似匹配',()=>{
 const target=button('展开 Brik',3);
 for(const visible of [[],[tab(target.label,2)],[{...target,actions:[]}],
  [target,button('展开其他',2)],[target,button('收起 Brik',2)],[target,tab('Rick',2)],
  [target,button('Brik',1)],[target,button('展开BRIK',9)],[button('展开 B rik',9)]]){
  assert.equal(command('请点击展开 Rick 按钮',visible).step().finish().action,'answer');
 }
 for(const [word,label] of [['rick','Break'],['rick','Trickier'],['Arik','Brik'],['ik','Bik'],
  ['Flo','Flat'],['Frim','Brik'],['Brim','Brits'],['Bow','Bot'],['Brat','Bramble'],['Snow','Snip'],
  ['Blip','Plit'],['Blip','Glid'],['Blip','Grit'],['Blip','Glot'],['Pin','Kit'],
  ['Trait','Brak'],['Trait','Trag'],['Trait','Trick'],['Trait','Trapdoor'],['Trait','Traut'],
  ['Clone','Blok'],['Clone','Clak'],['Clone','Cloks'],['Clove','Club'],['Glove','Blot'],
  ['send','Spend'],['stop','Drop'],['Rick1','Brik1'],['R ick','Brik'],['TRIK','Delete']] as const){
  assert.equal(command('请点击展开 '+word+' 按钮',[button('展开 '+label,7)]).step().finish().action,'answer');
 }
 for(const extra of [tab('Brive',2),button('收起 Brive',7),button('展开 其他',5)]){
  assert.equal(command('展开 Brive',[target,extra]).step().finish().action,'answer');
 }
 for(const text of ['展开 Brim','请点击展开 Brim 按钮']){
  for(const extra of [button('展开 Brick',4),button('收起 Brim',2),tab('Brim',4)]){
   assert.equal(command(text,[target,extra]).step().finish().action,'answer',text);
  }
 }
 const crowded=[button('展开 Glit',1),...Array.from({length:99},(_,i)=>button('选项'+i,i+2))];
 assert.equal(command('请点击展开 Blip 按钮',crowded).step().finish().action,'answer');
 for(const text of ['不要展开 Rick','请点击展开 Rick 按钮？','请点击展开 Rick 按钮，再点击其他','展开 Rick，再收起它','点击 Rick','请点击展开 Rick，停止']){
  const turn=command(text,[target,button('其他',2)]).step();
  if(turn.local)assert.equal(turn.finish().action,'answer',text);
  else assert.equal(JSON.parse(turn.prompt).readOnly,true,text);
 }
});

test('询问、引用、否定和叫停不能执行，只有分开的肯定改口可以换目标',()=>{
 const rows=[button('下一页',1),button('上一页',2)];
 for(const text of ['停','停下来','停，保持原样，不要展开。','停，不要说请切回下一页','停，不要切换到下一页',
  '请不要点击下一页','别操作了','先别动','别按下一页','点击下一页？','屏幕里写着“点击下一页”','请解释怎么点击下一页','假如点击下一页呢']){
  const request=command(text,rows).step();
  if(request.local)assert.equal(request.finish().action,'answer',text);
  else{
   assert.equal(JSON.parse(request.prompt).readOnly,true,text);
   assert.throws(()=>request.finish(JSON.stringify(click(1))),/assist_control_protocol/,text);
  }
 }
 assert.deepEqual(command('停，不要切换到下一页。请换回上一页。',rows).step().finish(),click(2));
 assert.equal(command('请描述这里的两个按钮',rows).step().local,false);
 assert.equal(command('查找已取消的订单',rows).step().local,false);
 for(const text of ['请点第二个按钮','请点击红色按钮','点右上角的按钮','请点击带有标记的按钮']){
  const step=command(text,rows).step();
  assert.equal(step.local,false);
  assert.equal(JSON.parse(step.prompt).readOnly,false);
 }
 assert.equal(command('点击选项',[{...rows[0]!,label:'选项',role:'AXCheckBox'}]).step().local,false);
 assert.equal(command('请点击下一页，再展开详情，然后勾选收藏。',rows).step().local,false);
});

test('转写同音只可提议唯一的单选项，名称不得少字或用近音替代，动作前仍须核对',()=>{
 const visible=[tab('进度',3),tab('记录',2),tab('归档',1,'已选中')];
 for(const text of ['请切到左边的近度标签页。','切到左边的近度标，耶。','选择记路。']){
  const turn=command(text,visible).step();
  assert.equal(turn.local,true);
  assert.deepEqual(turn.finish(),click(text.includes('近度')?3:2));
 }
 for(const v of [[button('进度',7)],[...visible,tab('禁度',8)],[...visible,button('禁度',9)],[tab('进度',5,'已选中')]]){
  assert.equal(command('请切到左边的近度标签页',v).step().finish().action,'answer');
 }
 for(const text of ['点击进标签页','点击静态标签页','点击近度，不','点击近度标签页？','不要切回近度标签页']){
  const turn=command(text,visible).step();
  if(turn.local)assert.equal(turn.finish().action,'answer',text);
  else assert.equal(JSON.parse(turn.prompt).readOnly,true,text);
 }
});

test('连续选择的省略动词项也核对读音，任一项有歧义时整句不得发出第一步',()=>{
 const visible=[tab('计划',1),tab('进度',2),tab('归档',3,'已选中')];
 for(const phrase of ['请按顺序切换到计划、近度，最后切换回归档。','请依次点击计划、近度、归档这三个按钮。','请以此点击计划、近度、归档这三个按钮。']){
  const {step}=command(phrase,visible);
  assert.deepEqual(step().finish(),click(1));
  assert.deepEqual(step([tab('进度',8),visible[2]!],[receipt('计划')]).finish(),click(8));
  assert.deepEqual(step([tab('归档',4)],[receipt('计划'),receipt('进度')]).finish(),click(4));
  for(const ambiguous of [[...visible,tab('禁度',9)],[...visible,button('禁度',9)],[tab('计划',1),button('进度',2),visible[2]!]]){
   assert.equal(command(phrase,ambiguous).step().finish().action,'answer');
  }
 }
});

test('顺序修饰词同音时必须有明确动作、完整数量、唯一单选状态与逐步确认',()=>{
 const visible=[tab('摘要',1),tab('细节',2)];
 const text='请以此选择摘要、细节这两个选项。';
 assert.deepEqual(command(text,visible).step().finish(),click(1));
 for(const controls of [[button('摘要',1),visible[1]!],[visible[0]!,button('细节',2)],
  [...visible,tab('细节',3)],[visible[0]!]]){
  assert.equal(command(text,controls).step().finish().action,'answer');
 }
 for(const bad of ['不要以此选择摘要、细节这两个选项。','请以此选择摘要、细节这两个选项？',
  '请以此选择摘要、细节这三个选项。','请以此选择摘要、摘要这两个选项。']){
  const step=command(bad,visible).step();
  if(step.local)assert.equal(step.finish().action,'answer');
  else assert.equal(JSON.parse(step.prompt).readOnly,true);
 }
 for(const other of ['请以此选择摘要。','请以此选择摘要、细节。','请以此摘要、细节这两个选项。']){
  assert.equal(command(other,visible).step().local,false);
 }
});


test('转写重复角色首音时仅提议唯一单选项，不能猜名字、跨控件或放宽确认',()=>{
 const visible=[tab('进度',3),tab('记录',2),tab('归档',1,'已选中')];
 const speech='切到左边的近度标标签页。';
 const f=command(speech,visible).step();
 assert.deepEqual(f.finish(),click(3));
 assert.throws(()=>f.finish(),/assist_stale/);
 assert.deepEqual(command('选择记路选选项卡',visible).step().finish(),click(2));
 for(const controls of [[button('进度',1)],[tab('进度',2,'已选中')],[...visible,tab('进度表',4)],[...visible,button('禁度',5)]]){
  assert.equal(command(speech,controls).step().finish().action,'answer');
 }
 for(const text of ['切换到近标标签页','切到近度标标标签页','选择近度标表页','切换到近度标标签页？','不要切换到近度标标签页']){
  const turn=command(text,visible).step();
  if(turn.local)assert.equal(turn.finish().action,'answer',text);
  else assert.equal(JSON.parse(turn.prompt).readOnly,true,text);
 }
});

test('具名选项兼容口述序数的两种写法，保留原名和选中状态核验',()=>{
 const choice={...tab('第二视图',8),role:'AXCheckBox'};
 const plan=spokenNavigation('请点击第 2 视图按钮。',[choice])!;
 assert.deepEqual(plan.targets,[{role:'AXCheckBox',label:'第二视图',checkbox:'未选中'}]);
 assert.deepEqual(navigationStep(plan,1,[choice]),click(8));
 for(const changed of [[{...choice,label:'第2视图'}],[{...choice,value:'已选中'}],[choice,tab('第2视图',6)],[]]){
  assert.equal(navigationStep(plan,1,changed).action,'answer');
 }
 assert.deepEqual(command('请点击第2视图按钮。',[choice]).step().finish(),click(8));
 assert.deepEqual(command('选择第十二分组',[tab('第12分组',7)]).step().finish(),click(7));
});

test('口述序数不按位置猜控件，歧义、敏感动作和无状态按钮均不扩展',()=>{
 for(const [speech,rows] of [
  ['点击第2视图',[tab('第二视图',1),tab('第2视图',2)]],
  ['点击第二视图',[tab('第二视图',1),button('第2视图',2)]],
  ['点击第2视图',[button('第二视图',1)]],
  ['点击第2项授权',[tab('第二项授权',1)]],
  ['点击第02视图',[tab('第二视图',1)]],
  ['点击第2个按钮',[tab('第二个',1)]],
  ['点击2号',[tab('二号',1)]],
  ['点击第2视图，再点击月度',[tab('第二视图',1),tab('月度',2)]],
  ['不要点击第2视图',[tab('第二视图',1)]]
 ] as [string,VoiceControl[]][])assert.equal(spokenNavigation(speech,rows)?.targets.length??0,0,speech);
});
