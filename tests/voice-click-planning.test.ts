import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {test} from 'node:test';
import sharp from 'sharp';
import {clickLabel,verifiedControlResult,type VoiceControl} from '../src/protocol/voice-control.js';
import {modelIdentity,nativeTurn,sharedRuntime} from '../src/runtime/native.js';
import {VoiceControlSession,voiceControlSystem} from '../src/service/voice-control.js';
import {isolateRuntimeProfile} from './helpers/private-temp.js';

const options:VoiceControl[]=[
 {id:4,role:'AXRadioButton',label:'季度趋势',value:'未选中',actions:['click']},
 {id:7,role:'AXRadioButton',label:'年度统计',value:'未选中',actions:['click']},
 {id:9,role:'AXTextField',label:'内部备注',value:'已有正文',actions:['setText']}
];
const question='请点击季度对应的标签页。';
function setup(text=question,controls=options){
 const session=new VoiceControlSession();
 const controlId=session.audio({action:'transcribe',id:randomUUID(),audioBase64:''},0,1).finish({text})!;
 const input={app:'报表',step:1,results:[],sequence:1,controlId,controls};
 return {session,input};
}
function bound(text=question){
 const {session,input}=setup(text);
 assert.equal(session.claimNavigation(input,0),undefined);
 const offer=session.claim(input,0);
 assert.ok(offer.selection);
 return {session,input,offer,selection:offer.selection};
}

test('单击精简规划只使用两次绑定一致的候选，保留原名、状态、编号和逐步回执',()=>{
 const {session,input,offer,selection}=bound();
 assert.equal(selection.voiceVision,'selection');
 assert.ok(selection.system.length<voiceControlSystem.length);
 assert.deepEqual(JSON.parse(selection.prompt),{question,app:'报表',
  controls:[{id:4,role:'AXRadioButton',label:'季度趋势',value:'未选中'}]});
 assert.doesNotMatch(selection.prompt,/内部备注|已有正文|年度统计|results|previous/);
 assert.deepEqual(offer.finish('{"action":"click","id":4}'),{action:'click',id:4});
 const next={...input,step:2,controls:[],results:[verifiedControlResult(clickLabel('季度趋势'))]};
 assert.throws(()=>session.claimNavigation({...next,results:['成功']},1),/assist_stale/);
 const receipt=session.claimNavigation(next,1)!;
 assert.equal(receipt.selection,undefined);
 assert.equal(receipt.finish().action,'answer');
 for(const plan of [{action:'click',id:7},{action:'click',id:4,confirmed:true},
  {action:'scroll',id:4,direction:'up'},{action:'setText',id:9,text:'覆盖'}]){
  assert.throws(()=>bound().offer.finish(JSON.stringify(plan)),/assist_control_protocol/);
 }
 const many=bound('请切换到用于比较走势的选项卡。');
 assert.deepEqual(JSON.parse(many.selection.prompt).controls.map((c:VoiceControl)=>c.id),[4,7]);
 assert.equal(many.offer.finish('{"action":"answer","text":"无法判断唯一目标"}').action,'answer');
});

test('用途选择比较可逆入口的功能，交错编号、替换顺序、跨应用不改变候选范围',async()=>{
 const cases=[
  {question:'请切换到用于查找往来邮件的选项卡。',labels:['日程表','收件箱'],id:26},
  {question:'请选择用于规划行程的标签页。',labels:['相册','路线图'],id:26},
  {question:'请点击代表设备剩余电量的选项。',labels:['电池','网络'],id:91}
 ];
 for(const {question,labels,id} of cases){
  const choices=labels.map((label,i)=>({...options[0]!,label,id:i===0?91:26}));
  const {session,input}=setup(question,[...choices,options[2]!]);
  input.app='示例窗口';
  assert.equal(session.claimNavigation(input,0),undefined);
  const offer=session.claim(input,0);
  assert.ok(offer.selection);
  const batch=JSON.parse(offer.selection.prompt);
  assert.deepEqual(batch,{question,app:input.app,role:'AXRadioButton',value:'未选中',
   controls:choices.map(({id,label})=>({id,label}))});
  assert.deepEqual(offer.textChoice,{question,controls:batch.controls});
  assert.match(offer.selection.system,/只选入口.*按用途.*切换前/);
  assert.match(offer.selection.system,/多个合理或均无关/);
  assert.doesNotMatch(offer.selection.system,/日程表|收件箱|邮件|电池|季度|路线图/);
  assert.ok(offer.selection.prompt.length<JSON.stringify({question,app:input.app,
   controls:choices.map(({id,role,label,value})=>({id,role,label,value}))}).length);
  const plan=await offer.generate(async()=>JSON.stringify({action:'click',id}));
  assert.deepEqual(plan,{action:'click',id});
  assert.throws(()=>offer.finish('{"action":"click","id":91}'),/assist_stale/);
 }
 const givenHistory=setup(cases[0]!.question,cases[0]!.labels.map((label,id)=>({...options[0]!,id:id+1,label})));
 const prior={...givenHistory.input,previous:{question:'历史文字'}};
 assert.equal(givenHistory.session.claimNavigation(prior,0),undefined);
 const step=givenHistory.session.claim(prior,0);
 assert.equal(step.selection,undefined);
 assert.match(JSON.parse(step.prompt).view,/按用途/);
 assert.doesNotMatch(step.prompt,/历史文字/);
 const spatial=bound('请切换到表示红色图标的选项卡。');
 assert.equal(spatial.offer.textChoice,undefined);
 assert.doesNotMatch(spatial.selection.system,/按用途|只选入口|切换前/);
 const refusal=bound('请切换到用于比较走势的选项卡。').offer;
 let calls=0;
 assert.equal((await refusal.generate(async()=>{
  calls++;return '{"action":"answer","text":"无法区分两个入口"}';
 })).action,'answer');
 assert.equal(calls,1);
});

test('直接带图、历史、问句、否定、歧义、危险或被替换的候选不能进入精简路径',()=>{
 const direct=setup();
 assert.equal(direct.session.claim(direct.input,0).selection,undefined);
 const withHistory=setup();
 const prior={...withHistory.input,previous:{question:'之前的任务'}};
 assert.equal(withHistory.session.claimNavigation(prior,0),undefined);
 assert.equal(withHistory.session.claim(prior,0).selection,undefined);
 const {session,input}=setup();
 session.claimNavigation(input,0);
 const focus=session.requestedFocus;
 assert.ok(focus&&'ids' in focus);
 focus.ids[0]=7;
 assert.deepEqual(session.requestedFocus,{ids:[4]});
 assert.throws(()=>session.claim({...input,controls:options.slice().reverse()},0),/assist_stale/);
 const pending=session.claim(input,0);
 session.interrupt(1);
 assert.throws(()=>pending.finish('{"action":"click","id":4}'),/assist_stale/);
 for(const [text,controls] of [
  ['请不要点击季度',options],['右上角是什么？',options],['点击季度吗？',options],
  [question,[...options,{...options[0]!,id:11,label:'季度明细'}]],
  [question,[{...options[0]!,label:'季度支付'}]],
  [question,[{...options[0]!,value:'已选中'}]],
  [question,[{...options[0]!,actions:['click','scroll']}]]
 ] satisfies [string,VoiceControl[]][]){
  const {session,input}=setup(text,controls);
  const result=session.claimNavigation(input,0)??session.claim(input,0);
  assert.equal(result.selection,undefined,text);
 }
});

test('隔离单击请求保持原 PNG 和真实计量路径，仅限一次、单图、无工具和无续写',async t=>{
 isolateRuntimeProfile(t);
 const dir=process.env.KTEAM_MODEL_CONFIG_DIR!;
 mkdirSync(dir,{recursive:true,mode:0o700});
 const requests:string[]=[];
 const server=createServer(async(req,res)=>{
  let body='';
  for await(const data of req)body+=data;
  requests.push(body);
  res.writeHead(200,{'content-type':'text/event-stream'});
  const event={id:'local',object:'chat.completion.chunk',model:'fixture',choices:[{index:0,
   delta:{role:'assistant',content:'{"action":"click","id":4}'},finish_reason:'stop'}],
   usage:{prompt_tokens:141,completion_tokens:11}};
  res.end('data: '+JSON.stringify(event)+'\n\ndata: [DONE]\n\n');
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(async()=>{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));});
 const addr=server.address();assert.ok(addr&&typeof addr==='object');
 const core=await sharedRuntime(),config=await core.loadConfig();
 config.providers.localTest={protocol:'openai_legacy',apiKey:'fixture',baseUrl:'http://127.0.0.1:'+addr.port+'/v1'};
 const modelId='click';
 config.models[modelId]={provider:'localTest',model:'fixture',capabilities:['image_in']};
 config.defaultModelId=modelId;
 writeFileSync(join(dir,'config.json'),JSON.stringify(config),{mode:0o600});
 const {adapter,fingerprint}=await modelIdentity(modelId);
 const streams=t.mock.method(Object.getPrototypeOf(adapter) as {stream:(...args:any[])=>unknown},'stream');
 const png=await sharp({create:{width:162,height:104,channels:3,background:'green'}}).png().toBuffer();
 const {image}=await core.prepareConversationImage(png,'image/png');
 const {offer,selection}=bound();
 let admitted=0;
 const request:Parameters<typeof nativeTurn>[0]={...selection,modelId,fingerprint,images:[image],
  tools:[],maxIterations:1,disallowToolCalls:true,requestKind:'routing',signal:AbortSignal.timeout(5000),
  onRequest:()=>{admitted++;}};
 for(const change of [{images:[]},{images:[image,image]},{tools:[{}]},{disallowToolCalls:false},
  {maxIterations:2},{requestKind:'chat'},{fingerprint:''},{requestAccountingMode:'shadow'},
  {onRequest:undefined},{onInputReady:()=>{}},{takePendingInput:()=>'追加'}] satisfies Partial<typeof request>[]){
  await assert.rejects(nativeTurn({...request,...change}),/assist_invalid/);
 }
 assert.equal(requests.length,0);
 assert.equal(admitted,0);
 const result=await nativeTurn(request);
 assert.equal(admitted,1);
 assert.equal(requests.length,1);
 assert.equal(result.usageReported,true);
 assert.deepEqual(result.usage,{inputTokens:141,outputTokens:11});
 assert.deepEqual(offer.finish(result.text),{action:'click',id:4});
 const sent=requests[0]!;
 assert.doesNotMatch(sent,/当前主机时间|自然周为|setText|内部备注|已有正文/);
 assert.match(sent,/季度趋势/);
 assert.ok(sent.includes('data:image/png;base64,'+png.toString('base64')));
 const opts=streams.mock.calls.at(-1)!.arguments[3];
 assert.equal(opts.reasoningMode,'disabled');
 assert.equal(opts.responseFormat,'json_object');
});
