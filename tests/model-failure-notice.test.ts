import {test} from 'node:test';
import {Children,isValidElement} from 'react';
import assert from 'node:assert/strict';
import {executionDiagnostic} from '../src/protocol/execution-failure.js';
import {currentModelFailure,modelFailureMessage} from '../src/protocol/model-failure-notice.js';
const failed={id:'routing',roomId:'group',originId:'message',trigger:'group-discussion',state:'blocked',failure:{code:'model_authentication_failed',phase:'routing',httpStatus:401,botId:'cto',model:'model'}};
test('group routing authentication failures remain visible without a recoverable work projection',()=>{
 const notice=currentModelFailure('group',[failed,{id:'source',roomId:'group',originId:'message',state:'queued'}]);
 assert.equal(notice?.job.id,'routing');assert.equal(notice?.failure.httpStatus,401);
 assert.match(modelFailureMessage(notice!.failure.code,notice!.failure.phase).guidance,/后续成员尚未开始/);
});
test('new requests, successful retries and conversation changes suppress historical model failures',()=>{
 for(const state of ['queued','routing','running','delivered'])assert.equal(currentModelFailure('group',[{...failed,id:'new',state},failed]),undefined);
 assert.equal(currentModelFailure('group',[{...failed,id:'new',state:'delivered',originId:'new-message'},failed]),undefined);
 assert.equal(currentModelFailure('other',[failed]),undefined);assert.equal(currentModelFailure(undefined,[failed]),undefined);
 assert.equal(currentModelFailure('group',[{...failed,state:'delivered'}]),undefined);
});
test('background replies do not hide the current request failure and unrelated errors keep their own recovery',()=>{
 assert.equal(currentModelFailure('group',[{...failed,id:'peer',trigger:'peer',state:'delivered'},failed])?.job.id,failed.id);
 assert.equal(currentModelFailure('group',[{...failed,failure:{code:'native_result_unknown'}}]),undefined);
});
test('credential and quota explanations describe actionable causes without raw provider exceptions',()=>{
 assert.match(modelFailureMessage('model_authentication_failed','routing').reason,/凭据无效/);
 assert.match(modelFailureMessage('model_quota_exhausted','model').reason,/额度|限流/);
 assert.match(modelFailureMessage('model_service_unavailable','model').guidance,/工作记录已保留/);
});
const rejectedCodex={id:'rejected',roomId:'direct',originId:'request',state:'blocked',trigger:'recovery',
 failure:{botId:'developer',code:'native_model_unsupported',phase:'preparing',evidence:'captured'}};
const uncertainCodex={...rejectedCodex,state:'unknown',failure:{...rejectedCodex.failure,
 code:'native_result_unknown',causeCode:'native_model_unsupported',phase:'model'}};
test('a Codex model rejection explains the probe or preserves an unknown outcome without guessing other causes',()=>{
 for(const job of [rejectedCodex,uncertainCodex]){
  const notice=currentModelFailure('direct',[job])!;
  assert.equal(notice.failure.code,job.failure.code);
  const message=modelFailureMessage(notice.failure.code,notice.failure.phase,notice.failure.causeCode);
  assert.match(message.reason,/账号不支持所选模型/);
  assert.doesNotMatch(message.reason,/额度|余额/);
  const diagnostic=executionDiagnostic(job)!;
  assert.equal(diagnostic.code,job.failure.code);
  assert.match(diagnostic.next,/Codex 模型/);
  if(job===uncertainCodex){
   assert.match(message.reason,/结果待核对/);
   assert.match(message.guidance,/核对.*不会自动重试/);
  }
  assert.equal(currentModelFailure('direct',[{...job,id:'retry',state:'delivered'},job]),undefined);
 }
 for(const failure of [{code:'native_execution_failed'},{code:'native_result_unknown',causeCode:'native_execution_failed'}]){
  assert.equal(currentModelFailure('direct',[{...uncertainCodex,failure}]),undefined);
 }
});

function findButton(element:any,label:string):any{
 if(!isValidElement<any>(element))return;
 if(element.type==='button'&&(element.props['aria-label']??element.props.children)===label)return element;
 for(const child of Children.toArray(element.props.children)){
  const match=findButton(child,label);
  if(match)return match;
 }
}

test('failure notice starts collapsed and offers independent dismissal, settings and details',async()=>{
 const {build}=await import('esbuild'),{renderToStaticMarkup}=await import('react-dom/server'),{createElement}=await import('react'),{mkdtempSync,writeFileSync,rmSync}=await import('node:fs'),{join}=await import('node:path'),{pathToFileURL}=await import('node:url');
 const output=await build({stdin:{contents:"export {ModelFailureNotice,useModelFailureNotice} from './desktop/renderer/src/execution-failure';",resolveDir:process.cwd(),loader:'tsx'},bundle:true,platform:'node',format:'esm',write:false,packages:'external'});
 const directory=mkdtempSync(join(process.cwd(),'node_modules/.kteam-failure-notice-')),file=join(directory,'render.mjs'),previous=(globalThis as any).window;(globalThis as any).window={kteam:{}};
 try{
  writeFileSync(file,output.outputFiles[0]!.text);
  const {ModelFailureNotice,useModelFailureNotice}=await import(pathToFileURL(file).href);
  const limited={...failed,failure:{...failed.failure,code:'model_http_429',httpStatus:429,phase:'model'}};
  for(const [job,action,reason] of [[failed,'打开模型设置','凭据无效'],[limited,'调整成员模型','具体原因未确认']] as const){
   const calls:string[]=[];
   const element=ModelFailureNotice({
    notice:currentModelFailure('group',[job]),bots:[{id:'cto',name:'CTO'}],
    onSettings:()=>calls.push('settings'),onDetails:()=>calls.push('details'),onDismiss:()=>calls.push('dismiss'),
   });
   const html=renderToStaticMarkup(element);
   assert.match(html,/<details><summary>/);
   const summary=html.split('</summary>')[0]!;
   for(const content of ['role="alert"','CTO','model','HTTP '+job.failure.httpStatus,reason])assert(summary.includes(content),content);
   assert(!summary.includes(action));
   assert(html.indexOf('关闭本次失败提示')>html.indexOf('</details>'));
   for(const label of ['关闭本次失败提示',action,'查看失败详情'])findButton(element,label).props.onClick();
   assert.deepEqual(calls,['dismiss','settings','details']);
  }
  const developer={id:'developer',name:'开发',binding:{kind:'local-native',modelId:'local-agent:codex'}};
  for(const job of [rejectedCodex,uncertainCodex]){
   let target:unknown;
   const props={notice:currentModelFailure('direct',[job]),onSettings:(bot:unknown)=>{target=bot;}};
   const element=ModelFailureNotice({...props,bots:[{id:'other',name:'其他成员'},developer]});
   assert.match(renderToStaticMarkup(element),/开发.*账号不支持所选模型/);
   findButton(element,'调整 Codex 模型').props.onClick();
   assert.equal(target,developer);
   for(const bots of [[],[{...developer,binding:null}]]){
    const stale=ModelFailureNotice({...props,bots});
    assert.doesNotMatch(renderToStaticMarkup(stale),/调整 Codex 模型|打开模型设置/);
   }
  }
  const storage=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  const saved=new Map<string,string>();
  try{
   Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:(key:string)=>saved.get(key)??null,
    setItem:(key:string,value:string)=>saved.set(key,value),
   }});
   function read(job:typeof failed){
    let result:any;
    renderToStaticMarkup(createElement(function Probe(){result=useModelFailureNotice(job.roomId,[job]);return null;}));
    return result;
   }
   read(limited).dismiss();
   assert.equal(read({...limited}),undefined);
   assert(read({...limited,id:'next'}));
   assert(read({...limited,roomId:'other'}));
   assert(read({...limited,failure:{...limited.failure,at:'2026-01-01T00:00:00Z'}} as typeof failed));
  }finally{
   if(storage)Object.defineProperty(globalThis,'localStorage',storage);
   else Reflect.deleteProperty(globalThis,'localStorage');
  }
 }finally{rmSync(directory,{recursive:true,force:true});if(previous===undefined)delete (globalThis as any).window;else (globalThis as any).window=previous;}
});
test('one group member failure stays visible beside another member reply and clears after its own successful retry',()=>{
 const member={...failed,id:'member',trigger:'group-response',failure:{...failed.failure,phase:'model'},activeBotId:'cto'},reply={...failed,id:'reply',trigger:'group-response',state:'delivered',failure:undefined,activeBotId:'qa'};
 assert.equal(currentModelFailure('group',[reply,member])?.job.id,'member');
 assert.equal(currentModelFailure('group',[{...reply,id:'retry',activeBotId:'cto'},reply,member]),undefined);
 assert.equal(currentModelFailure('group',[{...reply,originId:'new-message'},member]),undefined);
});

test('invalid planning has a visible plain-language routing explanation',()=>{const notice=currentModelFailure('group',[{...failed,failure:{...failed.failure,code:'group_plan_invalid'}}]);assert.equal(notice?.failure.code,'group_plan_invalid');assert.match(modelFailureMessage('group_plan_invalid','routing').reason,/分工方案未通过校验/);});

test('invalid provider control output explains that no new tool ran and preserves completed results',()=>{const notice=modelFailureMessage('model_response_protocol_invalid','model');assert.match(notice.reason,/未执行的工具请求/);assert.match(notice.guidance,/工具结果已保留/);});

test('a delivered research closure clears the active evidence blocker while an unrelated failure remains visible',()=>{
 const missing={...failed,id:'missing',trigger:'group-response',activeBotId:'pm',failure:{code:'group_research_evidence_missing',phase:'model',botId:'pm'}};
 const closure={...failed,id:'closure',trigger:'group-response',state:'delivered',researchClosure:true,failure:undefined,activeBotId:'cto'};
 assert.equal(currentModelFailure('group',[{...closure,state:'running'},missing])?.job.id,'missing');
 assert.equal(currentModelFailure('group',[closure,missing]),undefined);
 assert.equal(currentModelFailure('group',[closure,{...failed,activeBotId:'qa',failure:{...failed.failure,botId:'qa'}},missing])?.job.id,'routing');
});

test('a routing timeout shows that the message arrived and execution was never dispatched',()=>{
 const timeout={...failed,failure:{...failed.failure,code:'execution_timeout'}};
 assert.equal(currentModelFailure('group',[timeout])?.job.id,timeout.id);
 assert.equal(modelFailureMessage('execution_timeout','routing').title,'成员分派超时');
 assert.match(modelFailureMessage('execution_timeout','routing').reason,/消息已送达.*暂未派发/);
});


test('the latest blocked group reply distinguishes confirmed provider causes from a bare HTTP 429',()=>{
 const reply={...failed,id:'reply',trigger:'group-response',failure:{...failed.failure,code:'model_http_429',httpStatus:429,phase:'model'}};
 const notice=currentModelFailure('group',[reply,failed]);
 assert.equal(notice?.job.id,'reply');
 assert.match(modelFailureMessage(notice!.failure.code,notice!.failure.phase).reason,/具体原因未确认/);
 assert.match(modelFailureMessage('model_rate_limited','model').reason,/频率/);
 assert.match(modelFailureMessage('model_provider_quota_exhausted','model').reason,/额度已用尽/);
 assert.match(modelFailureMessage('model_provider_balance_insufficient','model').reason,/余额不足/);
});
