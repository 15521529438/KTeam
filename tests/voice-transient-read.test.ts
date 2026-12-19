import assert from 'node:assert/strict';
import {test} from 'node:test';
import {AssistImageGuard,AssistTreeText,disclosureTreeReader} from '../desktop/assist-capture.js';

const ref={pid:13,window:80,x:0,y:5,width:640,height:480};
const title='窗口';
const root={role:'AXWindow',subrole:'AXStandardWindow'};
const tree={pid:13,window_id:80,window_title:title,elements:[root],total_element_count:1,truncated:false};
const cut={...tree,truncated:true,truncation_reason:'over_budget'};
const timeout={...tree,degraded:true,degraded_reason:'timeout',elements:undefined};
type Data=Record<string,unknown>;

function fixture(initial:Data|Error,replacement:Data=tree,renew?:()=>void){
 const calls:string[]=[];
 const stop=new AbortController();
 const guard=disclosureTreeReader(ref,stop.signal,new AssistTreeText(),async args=>{
  calls.push('read');
  assert.equal(args.include_screenshot,false);
  if(initial instanceof Error)throw initial;
  return initial;
 },{title,async renew(active){
  calls.push('renew');
  assert.notEqual(active,stop.signal);
  renew?.();
  return async args=>{
   calls.push('reread');
   assert.deepEqual(args,{pid:13,window_id:80,tree_format:'elements',max_elements:2000,
    include_screenshot:false,timeout_ms:900});
   return replacement;
  };
 }});
 return {guard,calls,stop};
}

test('中间展开动画只允许一次同窗 AX 重读，前后采样共用预算，普通读取不重试',async()=>{
 for(const initial of [cut,timeout]){
  const {guard,calls}=fixture(initial);
  assert.deepEqual((await guard()).nodes,[root]);
  await assert.rejects(guard(),/assist_capture/);
  assert.deepEqual(calls,['read','renew','reread','read']);
  let count=0;
  const ordinary=disclosureTreeReader(ref,new AbortController().signal,new AssistTreeText(),async()=>{count++;return initial;});
  await assert.rejects(ordinary(),/assist_capture/);
  assert.equal(count,1);
 }
});

test('授权、接管、窗口变化、敏感内容和未分类错误均不能触发重读',async()=>{
 for(const initial of [
  ...['assist_capture','assist_permission','assist_changed','assist_taken_over','assist_capture_sensitive'].map(code=>Error(code)),
  {...cut,window_title:'变化'},{...cut,window_id:81},{...cut,pid:3},{...cut,window_bounds:{...ref,y:8}},
  {...cut,observations:[{role:'AXDialog'}]},{...cut,elements:[root,{is_password:true}]},
  {...cut,elements:[root,root]},{...cut,truncation_reason:'max_depth'},{...cut,error:'denied'},
  {...timeout,degraded_reason:'permission denied'},{...tree,elements:[]},{...tree,degraded:true}
 ]){
  const {guard,calls}=fixture(initial);
  await assert.rejects(guard());
  assert.deepEqual(calls,['read']);
 }
 const sensitive=fixture({...cut,observations:[{role:'AXStaticText',value:'密 码'}]});
 await assert.rejects(sensitive.guard(),{code:'assist_capture_sensitive'});
 assert.deepEqual(sensitive.calls,['read']);
});

test('树失败也须等 OCR 完成，敏感命中时拒绝重读',async()=>{
 const {guard,calls}=fixture(cut);
 let finish!:()=>void;
 const wait=new Promise<void>(resolve=>{finish=resolve;});
 const images=new AssistImageGuard(async()=>{await wait;throw Error('assist_capture_sensitive');});
 const frame={png:Buffer.from('image'),width:1,height:1};
 const reading=guard((get,active)=>images.review(frame,active,false,get));
 await new Promise<void>(resolve=>setImmediate(resolve));
 assert.deepEqual(calls,['read']);
 finish();
 await assert.rejects(reading,/assist_capture_sensitive/);
 assert.deepEqual(calls,['read']);
});

test('重读前的窗口或权限复核失败和用户接管都停止，重读失败不再尝试',async()=>{
 for(const code of ['assist_permission','assist_capture','assist_changed','assist_taken_over']){
  const {guard,calls}=fixture(cut,tree,()=>{throw Error(code);});
  await assert.rejects(guard(),{message:code});
  assert.deepEqual(calls,['read','renew']);
 }
 const cancelled=fixture(timeout,tree,()=>cancelled.stop.abort());
 await assert.rejects(cancelled.guard(),/assist_cancelled/);
 assert.deepEqual(cancelled.calls,['read','renew']);
 for(const invalid of [cut,timeout,{...tree,window_title:'其他窗口'},{...tree,pid:2},
  {...tree,window_bounds:{...ref,width:700}},{...tree,observations:[{value:'支付'}]},{...tree,query:'局部'}]){
  const {guard,calls}=fixture(cut,invalid);
  await assert.rejects(guard());
  assert.deepEqual(calls,['read','renew','reread']);
 }
});
