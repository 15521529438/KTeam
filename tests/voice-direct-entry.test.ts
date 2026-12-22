import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {performWithRecheck} from '../desktop/assist-capture.js';
import {VoiceComputer} from '../desktop/voice-computer.js';
import {actionStep,directEntrySite,voiceSurface} from '../desktop/voice-controls.js';

const bounds={x:0,y:0,width:640,height:480};
const field={role:'AXTextArea',enabled:true,actions:['AXPress'],frame:{x:12,y:360,w:500,h:60},
 element_index:1,element_token:'before:1'};
const write={action:'setText',id:1,text:'明天上午开会'} as const;
const scene=(items:unknown[],image='frame',observations:unknown[]=[])=>voiceSurface('试验','未命名',bounds,items,Buffer.from(image),observations);

test('直写候选只接受完整、可定位的普通输入框，既有内容、敏感项和重复令牌不能参与',()=>{
 const candidate=(...items:unknown[])=>directEntrySite(scene(items).surface,write);
 assert.ok(candidate(field));
 assert.ok(candidate({...field,role:'AXTextField',value:''}));
 for(const patch of [{value:'草稿'},{value:' '},{value:'\n'},{value:[]},{value_description:'保留'},
   {identifier:'apiToken'},{identifier:'apiKey'},{title:'备注',placeholder:'OTP'},{help:'密码'},{role:'AXButton'},{is_password:true},{subrole:'AXSecureTextField'},
   {enabled:false},{editable:false},{read_only:true},{visible:false},{element_token:'stale:2'}]){
  assert.equal(candidate({...field,...patch}),undefined,JSON.stringify(patch));
 }
 assert.equal(candidate(field,{...field,element_index:2,element_token:undefined}),undefined);
 assert.equal(candidate(field,{...field,element_index:2,element_token:'before:2'}),undefined);
 assert.equal(candidate(field,{...field,label:'其他',element_index:2,element_token:'before:2',frame:{...field.frame,x:17}}),undefined);
 assert.equal(candidate(field,{...field,role:'AXStaticText'}),undefined);
 assert.equal(directEntrySite(scene([field],'frame',[field]).surface,write),undefined);
});

test('无 AXEnabled 的原生编辑区只允许前台原生核验路径，不授予点击或普通填写能力',()=>{
 const editor={...field,actions:['AXShowMenu'],enabled:undefined,label:'文稿'};
 const read=(frontTitle?:string,patch={})=>voiceSurface('试验','未命名',{...bounds,frontTitle},[{...editor,...patch}],Buffer.from('frame'));
 assert.equal(read().surface.controls.length,0);
 assert.equal(read('其他').surface.controls.length,0);
 assert.equal(read('未命名',{enabled:false}).surface.controls.length,0);
 const {surface,tokens}=read('未命名');
 assert.deepEqual(surface.controls[0]?.actions,['setText']);
 assert.ok(directEntrySite(surface,write));
 assert.throws(()=>actionStep(surface,tokens,{action:'focus',id:1}),/assist_control_blocked/);
 assert.throws(()=>actionStep(surface,tokens,write),/assist_control_blocked/);
 assert.deepEqual(actionStep(surface,tokens,write,true),{tool:'set_value',args:{element_token:'before:1',value:write.text}});
});

test('直写派发前重新定位同一控件，只用新快照中的令牌，光标闪烁不触发第二次写入',async()=>{
 const original=scene([field]).surface;
 let calls=0;
 const attempt=(patch:object,preceding=false)=>performWithRecheck(original,write,new AbortController().signal,async inspect=>{
  const {surface,tokens}=scene([{...field,element_token:'current:1',...patch}],'caret');
  await inspect(surface,async action=>{
   assert.deepEqual(actionStep(surface,tokens,action),{tool:'set_value',args:{element_token:'current:1',value:write.text}});
   calls++;
  },preceding?original:undefined);
  return {width:640,height:480,png:Buffer.from('frame')};
 },undefined,undefined,true);
 await attempt({});
 for(const change of [{value:'正在输入'},{identifier:'other'},{read_only:true},{enabled:false},{frame:{...field.frame,w:501}}]){
  await assert.rejects(attempt(change),/assist_changed/);
 }
 await assert.rejects(attempt({},true),/assist_changed/);
 assert.equal(calls,1);
});

test('只有本轮前台授权的字面口述可以直写一次，改口和结果未知不重放，不能再派发提交',async()=>{
 for(const mode of ['ok','draft','unknown','disabled','preview','model','visual','substitution','ambiguous','interrupted',
  'nonFinal','noSpeech','permission','missing','dispatchError','changedAfter','replay']){
  const id=randomUUID(),app='试验',label=app;
  const items=mode==='ambiguous'?[field,{...field,element_index:2,element_token:'before:2',frame:{...field.frame,y:60}}]:
   [mode==='draft'?{...field,value:'已有草稿'}:field];
  const {surface}=scene(items);
  let writes=0,approvals=0,verified=0;
  const computer=new VoiceComputer({
   async controlList(){return [{id,label,app,frontmost:true}];},
   async frontControl(){return {id,label,app,identity:surface.identity,windowKey:'window'};},
   startControl(){},
   watchInput(){return {async check(){},close(){}};},
   async observe(){return {app,surface,frame:{width:64,height:48,png:Buffer.from('frame')}};},
   async localReceipt(){throw Error('detached receipt');},
   async perform(_id,_before,action,_signal,dispatch,_old,watch,receipt,_metric,_quick,direct){
    assert.equal(direct,true);
    assert.deepEqual(action,write);
    assert.ok(watch&&dispatch&&receipt);
    if(mode==='unknown')throw Error('assist_entry_not_empty');
    dispatch();
    writes++;
    if(mode==='dispatchError')throw Error('assist_effect_unknown');
    if(mode==='changedAfter')throw Error('assist_changed');
    if(mode!=='missing')receipt(23);
    if(mode==='interrupted')computer.hold(1)();
   },
   close(){}
  });
  try{
   if(mode==='preview')await computer.preview();else await computer.followFront();
   const pending=computer.run({sequence:1,controlId:randomUUID(),localNavigation:true,quickNavigation:true,directEntry:mode!=='disabled',
    question:mode==='noSpeech'?undefined:mode==='substitution'?'输入周三开会':'输入明天上午开会',
    guard(){},async revalidate(){if(mode==='permission')throw Error('assist_permission');},
    notify({approval}){if(approval){approvals++;computer.decide(1,approval.id,false);}},
    metric(event){if(event==='verified')verified++;},
    async request(payload,local){
     assert.doesNotMatch(JSON.stringify(payload),/已有草稿|before:1/);
     if(payload.step===1){
      if(mode!=='model')local!(mode!=='nonFinal',mode==='visual');
      return write;
     }
     assert.deepEqual(payload.controls,[]);
     assert.deepEqual(payload.results,['将「文本框」填写为「明天上午开会」，已核对窗口变化']);
     return mode==='replay'?write:{action:'answer',text:'已填写'};
    }});
   if(['nonFinal','substitution','ambiguous','noSpeech','replay'].includes(mode))await assert.rejects(pending,/assist_invalid/);
   else if(['interrupted','missing','dispatchError','changedAfter'].includes(mode))await assert.rejects(pending,/assist_effect_unknown/);
   else if(mode==='permission')await assert.rejects(pending,/assist_permission/);
   else{
    const response=await pending;
    if(mode==='draft'||mode==='unknown')assert.match('suggestion' in response?response.suggestion:'',/未写入/);
   }
   assert.equal(writes,['ok','missing','interrupted','dispatchError','changedAfter','replay'].includes(mode)?1:0,mode);
   assert.equal(approvals,['disabled','preview','model','visual'].includes(mode)?1:0,mode);
   assert.equal(verified,['ok','replay'].includes(mode)?1:0,mode);
  }finally{computer.close();}
 }
});
