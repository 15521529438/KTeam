import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {AssistTreeText,readAssistTree,verifiedBatchEntry,verifiedEntryObservation} from '../desktop/assist-capture.js';
import {VoiceComputer} from '../desktop/voice-computer.js';
import {canVerifyEntry,canVerifyLocally,describeAction,voiceSurface} from '../desktop/voice-controls.js';

const ref={pid:5,window:7,app:'测试',x:0,y:0,width:640,height:480};
const root={role:'AXWindow',subrole:'AXStandardWindow',depth:0,element_index:0};
const field={role:'AXTextArea',label:'备注',identifier:'entry',enabled:true,frame:{x:10,y:30,w:240,h:48},
 depth:1,parent_index:0,element_index:1,element_token:'old:1',value:'草稿'};
const action={action:'setText',id:1,text:'周三复核'} as const;
const view=(rows:unknown[])=>voiceSurface(ref.app,'单窗',ref,[root,...rows],Buffer.from('sample')).surface;
const before=view([field]);
const fresh={...field,element_token:'new:1',value:action.text};

test('已确认的写入只能以新快照中的原字段和原文精确核实，投影不能证明消失，不能转为导航授权',async()=>{
 const proof=async(rows:unknown[],patch:Record<string,unknown>={})=>{
  const elements=[root,...rows],count=elements.length;
  const tree=await readAssistTree(ref,async()=>({pid:5,window_id:7,window_title:'单窗',snapshot_id:'new',
   tree_format:'elements',elements_complete:false,truncated:false,elements,total_element_count:count,
   element_count:count,returned_element_count:count,...patch}));
  return verifiedEntryObservation(ref,before,action,'old',tree);
 };
 assert.equal(canVerifyLocally(before,action),false);
 assert.equal(canVerifyEntry(before,action),true);
 assert.equal(canVerifyEntry(view([fresh]),action),false);
 assert.equal(describeAction(before,action).confirm,true);
 assert.equal(await proof([fresh]),true);
 assert.equal(await proof([fresh],{elements_complete:true}),true);
 assert.equal(await proof([]),false);
 assert.equal(await proof([{role:'AXStaticText',element_index:1},{...fresh,element_index:2,element_token:'new:2'}]),true);
 for(const change of [{identifier:'other'},{role:'AXTextField'},{label:'地址'},{hidden:true},{enabled:false},
  {frame:{...field.frame,x:11}},{frame:{...field.frame,w:200}},{value:'周三复核 '},{value:'草稿'},
  {element_token:''},{element_token:'old:1'},{element_token:'new:4'},{value:['周三复核']},{element_index:2}]){
  assert.equal(await proof([{...fresh,...change}]),false);
 }
 for(const patch of [{snapshot_id:'old'},{ok:false},{snapshot_id:''},{window_title:'副窗'},{max_depth:2},{query:'备注'},
  {window_bounds:{x:0,y:0,width:650,height:480}},{tree_diff:{}},{since:'old'},{returned_element_count:1},
  {element_count:3},{tree_format:'text'},{elements_complete:undefined}]){
  assert.equal(await proof([fresh],patch),false);
 }
 for(const other of [{...fresh,element_token:'new:2'},{...fresh,label:'其他',element_token:'new:2'},
   {role:'AXStaticText',element_token:'new:1'}]){
  assert.equal(await proof([fresh,{...other,element_index:2}]),false);
 }
 await assert.rejects(proof([fresh],{pid:6}),/assist_capture/);
 await assert.rejects(proof([fresh],{truncated:true}),/assist_capture/);
 await assert.rejects(proof([{...fresh,is_password:true}]),/assist_capture/);
 assert.equal(await proof([fresh]),true);
});

test('只有本轮批准的末步写入接受派发内回执，拒批、失效、中断或结果未知均不重放',async()=>{
 for(const mode of ['ok','denied','missing','held','failed','cancel','notFinal','remote']){
  const id=randomUUID(),events:string[]=[];
  let writes=0,reads=0,approvals=0;
  const computer=new VoiceComputer({
   async controlList(){return [{id,app:ref.app,label:ref.app,frontmost:true}];},
   async observe(){
    reads++;
    return {app:ref.app,surface:writes?view([fresh]):before,frame:{width:64,height:48,png:Buffer.from('frame')}};
   },
   async perform(_id,_before,_action,_signal,dispatch,_old,_watch,receipt){
    assert.equal(approvals,1);
    dispatch!();
    writes++;
    if(mode==='notFinal'||mode==='remote'){assert.equal(receipt,undefined);return;}
    assert.ok(receipt);
    if(mode==='failed')throw Error('assist_effect_unknown');
    if(mode!=='missing')receipt(36);
    if(mode==='held')computer.hold(1)();
    if(mode==='cancel')computer.interrupt();
   },
   async localReceipt(){throw Error('detached entry read');},close(){}
  });
  try{
   await computer.preview();
   const result=computer.run({sequence:1,controlId:randomUUID(),localNavigation:true,quickNavigation:true,
    guard(){},async revalidate(){},metric(event){events.push(event);},
    notify({approval}){
     if(!approval)return;
     assert.equal(approval.label,'将「备注」填写为「周三复核」');
     approvals++;
     computer.decide(1,approval.id,mode!=='denied');
     assert.throws(()=>computer.decide(1,approval.id,true),/assist_stale/);
    },
    async request(payload,local,claim){
     if(payload.step===1){
      if(mode==='remote')await claim!();else local!(mode!=='notFinal');
      return action;
     }
     if(mode==='ok'){
      assert.equal(payload.png,undefined);
      assert.deepEqual(payload.controls,[]);
      assert.doesNotMatch(JSON.stringify(payload),/草稿|old:1|new:1/);
     }
     return {action:'answer',text:'已核对'};
    }});
   if(mode==='failed'||mode==='cancel')await assert.rejects(result,mode==='failed'?/assist_effect_unknown/:/assist_cancelled/);
   else await result;
   assert.equal(writes,mode==='denied'?0:1,mode);
   assert.equal(approvals,1);
   assert.equal(events.filter(e=>e==='localReceipt').length,mode==='ok'?1:0,mode);
   assert.equal(events.filter(e=>e==='verified').length,['denied','failed','cancel'].includes(mode)?0:1,mode);
   assert.equal(reads,['ok','denied','failed','cancel'].includes(mode)?2:3,mode);
  }finally{computer.close();}
 }
});

test('同批填写复核只承认一次成功派发后的完整原字段，拒绝歧义回包、旧值和越权窗口',async()=>{
 const raw={pid:5,window_id:7,window_title:'单窗',snapshot_id:'new',tree_format:'elements',
  elements_complete:false,truncated:false,elements:[root,fresh],total_element_count:2,element_count:2,returned_element_count:2};
 const text=new AssistTreeText();
 const check=(state:Record<string,unknown>={},response:Record<string,unknown>={},observation:Record<string,unknown>={})=>
  verifiedBatchEntry({ok:true,executed:1,total:1,observation:{ok:true,tool:'get_window_state',state:{...raw,...state},
   ...observation},...response},ref,before,action,'old',text);
 assert.equal(await check(),true);
 for(const patch of [{executed:2},{failed_step:0},{total:2},{window_state:{}},{observe:{}},{error:'error'}])
  assert.equal(await check({},patch),false);
 for(const patch of [{ok:false},{elements:[]},{error:'error'},{tool:'set_value'}])
  assert.equal(await check({},{},patch),false);
 for(const patch of [{snapshot_id:'old'},{elements:[root,field]},{query:'备注'},{max_depth:2}])
  assert.equal(await check(patch),false);
 await assert.rejects(check({pid:9}),/assist_capture/);
 await assert.rejects(check({truncated:true}),/assist_capture/);
 assert.equal(await check(),true);
});
