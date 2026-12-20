import {test} from 'node:test';
import assert from 'node:assert/strict';
import {prepareDisclosure} from '../desktop/voice-disclosure.js';

const selected={pid:4001,window:9,bundle:'test.window',stamp:'instance',app:'应用',x:-320,y:24,width:300,height:260};
const button={x:-222,y:40,w:20,h:24,label:'显示侧边栏',inverse:'隐藏侧边栏'};
const grant=()=>({quick:true,front:false,reader:true,signal:new AbortController().signal,authorized:()=>{}});
test('后台侧栏仅接受明确快速导航和有界目标，缺授权、未选窗和普通操作不会加载本机模块',()=>{
 const bad=()=>assert.fail('非本次授权');
 for(const denied of [{quick:false},{front:true},{front:undefined},{reader:false},{authorized:undefined},{signal:AbortSignal.abort()}])
  assert.equal(prepareDisclosure(selected,'窗口',button,{...grant(),...denied},bad),undefined);
 for(const patch of [{label:'发送'},{label:'显示工具栏',inverse:'隐藏工具栏'},{label:'显示侧边栏\n'},{inverse:'收起侧边栏'},
  {label:'显示 侧边栏',inverse:'隐藏 侧边栏'},{x:0},{y:0},{w:Number.NaN},{h:0}])
  assert.equal(prepareDisclosure(selected,'窗口',{...button,...patch},grant(),bad),undefined);
 assert.equal(prepareDisclosure({...selected,stamp:''},'窗口',button,grant(),bad),undefined);
 assert.equal(prepareDisclosure(selected,'',button,grant(),bad),undefined);
 assert.equal(prepareDisclosure(selected,'窗口',button,grant(),()=>undefined),undefined);
});
test('只读预检拒绝多窗等不支持的目标时保留驱动，不消费授权或尝试点击',()=>{
 const bad=()=>assert.fail('预检不能执行操作');
 const probe=(eligible:(body:string)=>boolean)=>prepareDisclosure(selected,'窗口',button,
  {...grant(),authorized:bad},()=>({eligible,press:bad}));
 assert.equal(probe(body=>{assert.equal(JSON.parse(body).window,9);return false;}),undefined);
 assert.throws(()=>probe(()=>{throw Error('broken');}),/broken/);
});
test('一个侧栏请求只消费一次同步派发检查，原生失败、迟到取消和异常都不能重放',()=>{
 for(const state of ['allowed','hold','cancel','after','refuse','unknown']){
  const controller=new AbortController();
  let checks=0,presses=0;
  const target={...button,value:'不应传递'};
  const send=prepareDisclosure(selected,'窗口',target,{...grant(),signal:controller.signal,authorized:()=>{
   checks++;
   if(state==='hold')throw Error('assist_held');
   if(state==='after')controller.abort();
  }},()=>({eligible:()=>true,press:input=>{
   assert.equal(checks,1);
   presses++;
   assert.deepEqual(JSON.parse(input),{...selected,title:'窗口',target:button});
   if(state==='unknown')throw Error('lost');
   return state!=='refuse';
  }}));
  assert.ok(send);
  target.label='发送';
  if(state==='cancel')controller.abort();
  if(state==='allowed')send();
  else assert.throws(send,state==='hold'?/assist_held/:state==='cancel'||state==='after'?/assist_cancelled/:/assist_effect_unknown/);
  assert.throws(send,/assist_cancelled/);
  assert.equal(presses,Number(['allowed','refuse','unknown'].includes(state)));
  assert.equal(checks,Number(state!=='cancel'));
 }
});
