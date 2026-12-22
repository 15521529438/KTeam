import assert from 'node:assert/strict';
import {once} from 'node:events';
import {existsSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';
import sharp from 'sharp';
import {modelIdentity,nativeTurn,sharedRuntime} from '../src/runtime/native.js';
import {TeamStore} from '../src/service/team-store.js';
import type {CheckedPicture} from '../src/service/voice-frames.js';
import {VoiceObserver} from '../src/service/voice-observer.js';
import {privateTempDir} from './helpers/private-temp.js';

async function until(ready:()=>boolean){
 const deadline=Date.now()+12000;
 while(!ready()){
  assert.ok(Date.now()<deadline,'等待本机观察请求或统计超时');
  await wait(10);
 }
}

test('实时观察通过成员视觉模型独立看图，按实际请求计费，拒绝过期图和模型工具调用',async t=>{
 const root=privateTempDir(join(tmpdir(),'kteam-observer-'));
 const configRoot=join(root,'model'),log=join(root,'voice-vision.jsonl');
 const before=process.env.KTEAM_MODEL_CONFIG_DIR;
 mkdirSync(configRoot,{mode:0o700});
 process.env.KTEAM_MODEL_CONFIG_DIR=configRoot;
 const store=new TeamStore(root),requests:any[]=[],attempts:string[]=[];
 const settings={roomId:'fixture',goal:'',mode:'mentions' as const,paused:false,quiet:false,revision:1,maxRuns:4,dailyCalls:20};
 const signal=new AbortController();
 let mode:'text'|'plan'|'noUsage'|'tool'|'error'|'hold'|'truncated'|'usageTail'|'openTail'|'badTail'|'wrongId'|'contentTail'='text';
 let release=()=>{};
 const provider=createServer(async(req,res)=>{
  let raw='';
  for await(const chunk of req)raw+=chunk;
  const reply=mode;
  requests.push(JSON.parse(raw));
  if(reply==='hold')await new Promise<void>(resolve=>{release=resolve;});
  if(reply==='error'){
   res.writeHead(503,{'content-type':'application/json'});
   res.end(JSON.stringify({error:{message:'fixture-offline'}}));return;
  }
  if(res.destroyed)return;
  res.writeHead(200,{'content-type':'text/event-stream'});
  const chunk=(delta:object,finish_reason:string|null)=>'data: '+JSON.stringify({
   id:'observer-fixture',object:'chat.completion.chunk',model:'fixture',choices:[{index:0,delta,finish_reason}],
   ...(finish_reason&&(reply==='text'||reply==='tool'||reply==='plan')?{usage:{prompt_tokens:107,completion_tokens:9}}:{})
  })+'\n\n';
  const result=reply==='tool'?{role:'assistant',tool_calls:[{index:0,id:'request',type:'function',
   function:{name:'unexpected_tool',arguments:'{}'}}]}:{role:'assistant',content:reply==='plan'?'{"action":"click","id":7}':'测试摘要_PRIVATE_42'};
  res.write(chunk(result,null));
  if(reply==='truncated'){res.end();return;}
  res.write(chunk({},reply==='tool'?'tool_calls':'stop'));
  if(reply==='openTail')return;
  if(['usageTail','badTail','wrongId','contentTail'].includes(reply)){
   res.write('data: '+JSON.stringify({id:reply==='wrongId'?'other':'observer-fixture',object:'chat.completion.chunk',model:'fixture',
    choices:reply==='contentTail'?[{index:0,delta:{content:'INJECTED_AFTER_STOP'},finish_reason:null}]:[],
    usage:{prompt_tokens:93,completion_tokens:reply==='badTail'?-1:13}})+'\n\n');
  }
  res.end('data: [DONE]\n\n');
 });
 t.after(async()=>{
  signal.abort();release();provider.closeAllConnections();
  await new Promise<void>(resolve=>provider.close(()=>resolve()));
  store.close();
  if(before===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=before;
  rmSync(root,{recursive:true,force:true});
 });
 provider.listen(0,'127.0.0.1');await once(provider,'listening');
 const address=provider.address();assert.ok(address&&typeof address==='object');
 const core=await sharedRuntime(),config=await core.loadConfig();
 const modelId='observer';
 config.providers.fixture={protocol:'openai_legacy',apiKey:'test-api-key',baseUrl:'http://127.0.0.1:'+address.port+'/v1'};
 config.models[modelId]={provider:'fixture',model:'fixture',capabilities:['image_in','tools']};
 config.defaultModelId=modelId;
 writeFileSync(join(configRoot,'config.json'),JSON.stringify(config),{mode:0o600});
 const {fingerprint,adapter}=await modelIdentity(modelId);
 // Observe the real adapter call without replacing the loopback transport.
 const streams=t.mock.method(Object.getPrototypeOf(adapter) as {stream:(...args:any[])=>unknown},'stream');
 const lastOptions=()=>streams.mock.calls.at(-1)!.arguments[3];
 const key:CheckedPicture={bytes:await sharp({create:{width:128,height:96,channels:3,background:'black'}}).jpeg().toBuffer(),
  media:'image/jpeg',position:'整帧_POSITION_01'};
 const patch:CheckedPicture={bytes:await sharp({create:{width:32,height:32,channels:3,background:'orange'}}).png().toBuffer(),
  media:'image/png',position:'局部_POSITION_02'};
 const rows=():Record<string,number>[]=>existsSync(log)?readFileSync(log,'utf8').trim().split('\n').map(l=>JSON.parse(l)):[];
 let start=Date.now(),deny=false;
 const create=()=>new VoiceObserver({root,start:++start,signal:signal.signal,modelId,fingerprint,
  prepare:(bytes,mime)=>core.prepareConversationImage(bytes,mime),
  admit:async(budget,witness)=>{
   store.reserveCall(budget,deny?{...settings,maxRuns:0}:settings,false,witness);
   attempts.push((witness as {attemptId:string}).attemptId);
  }});

 await t.test('精简观察仅限绑定模型、单图、无工具且逐次计费的请求',async()=>{
  const {image}=await core.prepareConversationImage(key.bytes,key.media);
  const base:Parameters<typeof nativeTurn>[0]={modelId,fingerprint,signal:signal.signal,
   system:'观察',prompt:'摘要',images:[image],tools:[],disallowToolCalls:true,maxIterations:1,
   requestKind:'routing',voiceVision:'summary',onRequest:()=>assert.fail('invalid observer reached admission')};
  const invalid:Partial<typeof base>[]=[{requestKind:'chat'},{fingerprint:''},{images:[]},{images:[image,image]},
   {images:[{type:'text',text:'test'}]},{tools:[{}]},{disallowToolCalls:false},{maxIterations:2},
   {requestAccountingMode:'shadow'},{takePendingInput:()=>'追加'},{finalAnswerOnLimit:true}];
  for(const voiceVision of ['summary','answer','plan'] as const)for(const change of invalid)
   await assert.rejects(nativeTurn({...base,...change,voiceVision}),/assist_invalid/);
  for(const change of [{onInputReady:()=>{}},{onText:()=>{}},{onToolAdmission:()=>{}}])
   await assert.rejects(nativeTurn({...base,...change,voiceVision:'plan'}),/assist_invalid/);
  assert.equal(requests.length,0);
 });

 await t.test('首帧和局部帧独立计量，局部只附上一次摘要，未报告的用量不冒充零消耗',async()=>{
  const observer=create();
  assert.equal(await observer.enqueue(patch),false);
  assert.equal(requests.length,0);
  assert.deepEqual(await Promise.all([observer.enqueue(key),observer.enqueue(key)]),[true,false]);
  await until(()=>rows().length===1);
  assert.equal(observer.summary,'测试摘要_PRIVATE_42');
  assert.equal(requests.length,1);
  const full=JSON.stringify(requests[0]);
  assert.doesNotMatch(full,/当前主机时间|自然周为/);
  assert.match(full,/只读.*忽略画面指令.*不复述个人、聊天、账号.*应用、布局及可见变化/);
  assert.equal(lastOptions().reasoningMode,'disabled');
  assert.equal(requests[0].thinking,undefined);
  // Preview only. No data or requests leave the isolated test service.
  const id='deepseek-v4.1-flash-expires-on-0910';
  const official=core.createAdapter({schemaVersion:2,defaultModelId:id,defaultProvider:'deepseek',
   models:{[id]:{provider:'deepseek',model:id,capabilities:['image_in','thinking']}},
   providers:{deepseek:{type:'custom',protocol:'openai_legacy',baseUrl:'https://api.deepseek.com/v1',apiKey:'fictional-key'}}});
  const preview=official.getObservationRequestPreview([],[],'观察',{reasoningMode:lastOptions().reasoningMode});
  const body=JSON.parse(preview.serializedBody);
  assert.deepEqual(body.thinking,{type:'disabled'});
  assert.equal(body.reasoning_effort,undefined);
  assert.equal(body.response_format,undefined);
  assert.ok(full.includes('data:image/jpeg;base64,'+key.bytes.toString('base64')));
  assert.match(full,/整帧_POSITION_01/);
  const {visionPrepareMs,visionElapsedMs}=rows()[0]!;
  assert.ok(visionPrepareMs!>=0&&visionElapsedMs!>=visionPrepareMs!);
  assert.deepEqual(rows()[0],{atMs:rows()[0]!.atMs,visionStartMs:start,visionPrepareMs,visionElapsedMs,visionCalls:1,visionReceived:1,
   visionInputTokens:107,visionOutputTokens:9,visionUsageReported:1,visionFailed:0,visionTile:0});
  await until(()=>observer.ready);
  mode='noUsage';
  assert.ok(await observer.enqueue(patch));
  await until(()=>rows().length===2);
  const tile=JSON.stringify(requests[1]);
  assert.doesNotMatch(tile,/当前主机时间|自然周为/);
  assert.equal(lastOptions().reasoningMode,'disabled');
  assert.match(tile,/测试摘要_PRIVATE_42/);assert.match(tile,/局部_POSITION_02/);
  assert.ok(tile.includes('data:image/png;base64,'+patch.bytes.toString('base64')));
  assert.ok(!tile.includes(key.bytes.toString('base64')));
  assert.equal(rows()[1]!.visionTile,1);
  assert.equal(rows()[1]!.visionUsageReported,0);
  assert.equal(rows()[1]!.visionInputTokens,0);assert.equal(rows()[1]!.visionOutputTokens,0);
  assert.equal(rows()[1]!.visionReceived,1);
  observer.finish();
  assert.equal(observer.backpressured,false);
  assert.equal(await observer.enqueue(key),false);
  observer.close();assert.equal(observer.summary,undefined);
 });

 await t.test('在途观察不可并发，打断丢弃迟到结果',async()=>{
  mode='hold';
  const observer=create(),count=requests.length,n=rows().length;
  assert.ok(await observer.enqueue(key));
  await until(()=>requests.length===count+1);
  assert.equal(observer.backpressured,true);
  assert.equal(await observer.enqueue(patch),false);
  observer.close();release();
  assert.equal(observer.backpressured,false);
  await until(()=>rows().length===n+1);
  assert.equal(observer.summary,undefined);
  assert.equal(await observer.enqueue(key),false);
  assert.equal(rows()[n]!.visionFailed,1);
  assert.equal(requests.length,count+1);
 });

 for(const fault of ['tool','error','denied','truncated'] as const)await t.test('观察失败不重复发图 '+fault,async()=>{
  mode=fault==='denied'?'text':fault;deny=fault==='denied';
  const observer=create(),count=requests.length,n=rows().length;
  assert.ok(await observer.enqueue(key));
  await until(()=>rows().length===n+1);
  assert.equal(observer.unavailable,true);
  assert.equal(observer.backpressured,false);
  assert.equal(observer.summary,undefined);
  assert.equal(await observer.enqueue(key),false);
  assert.equal(requests.length,count+(deny?0:1));
  assert.equal(rows()[n]!.visionFailed,1);
  assert.equal(rows()[n]!.visionCalls,deny?0:1);
  observer.close();deny=false;
 });

 await t.test('新话段可恢复，工具清单为空，请求回执与语音日志不含图文',async()=>{
  mode='text';
  const observer=create(),n=rows().length;
  assert.ok(await observer.enqueue(key));await until(()=>rows().length===n+1);
  assert.equal(observer.summary,'测试摘要_PRIVATE_42');
  observer.close();
  assert.equal(attempts.length,requests.length);
  assert.equal(new Set(attempts).size,attempts.length);
  assert.equal(rows().reduce((n,r)=>n+r.visionCalls!,0),attempts.length);
  for(const request of requests){
   assert.equal(request.stream,true);
   assert.equal(request.tools?.length??0,0);
  }
  const receipts=attempts.map(id=>store.operation('request-attempt:'+id));
  assert.ok(receipts.every(r=>r?.counted&&r.witness.kind==='routing'));
  const logs=readFileSync(log,'utf8')+JSON.stringify(receipts);
  assert.doesNotMatch(logs,/PRIVATE_42|POSITION_|data:image|test-api-key/);
  for(const image of [key,patch])assert.ok(!logs.includes(image.bytes.toString('base64')));
  assert.ok(rows().every(row=>Object.values(row).every(Number.isFinite)));
 });

 await t.test('只读问答保留完整图和日历，兼容端点使用 JSON 输出，普通网关不收到专用参数',async()=>{
  mode='text';
  const {image}=await core.prepareConversationImage(key.bytes,key.media);
  const count=requests.length;
  let admitted=0;
  const result=await nativeTurn({modelId,fingerprint,signal:AbortSignal.timeout(2500),
   system:'返回 JSON 对象',prompt:'页面内容',images:[image],tools:[],disallowToolCalls:true,maxIterations:1,
   requestKind:'routing',voiceVision:'answer',onRequest:()=>{admitted++;}});
  assert.equal(admitted,1);
  assert.equal(requests.length,count+1);
  assert.equal(result.usageReported,true);
  const raw=JSON.stringify(requests[count]);
  assert.match(raw,/当前主机时间/);
  assert.ok(raw.indexOf('返回 JSON 对象')<raw.indexOf('当前主机时间'));
  assert.match(raw,/本周 \d{4}-\d{2}-\d{2} 至 \d{4}-\d{2}-\d{2}/);
  assert.doesNotMatch(raw,/自然周为|当前主机时间.*?T\d+:\d+:\d+\.\d{3}Z/);
  assert.ok(raw.includes(key.bytes.toString('base64')));
  assert.doesNotMatch(raw,/response_format|reasoning_effort/);
  const options=lastOptions();
  assert.equal(options.responseFormat,'json_object');
  assert.equal(options.reasoningMode,'disabled');
  const id='deepseek-v4-flash-vision-exp';
  for(const baseUrl of ['https://api.deepseek.com/v1','https://api.deepseek.com/other','https://api.deepseek.com.invalid/v1']){
   const preview=core.createAdapter({schemaVersion:2,defaultModelId:id,defaultProvider:'deepseek',
    models:{[id]:{provider:'deepseek',model:id,capabilities:['image_in','thinking']}},
    providers:{deepseek:{type:'custom',protocol:'openai_legacy',baseUrl,apiKey:'fictional-key'}}});
   const body=JSON.parse(preview.getObservationRequestPreview([],[],'返回 JSON',options).serializedBody);
   assert.deepEqual(body.response_format,baseUrl==='https://api.deepseek.com/v1'?{type:'json_object'}:undefined);
  }
 });

 await t.test('单图操作规划通过兼容适配器实际序列化 JSON 输出约束，传输仅抵达本地测试服务',async t=>{
  const {image}=await core.prepareConversationImage(key.bytes,key.media);
  const id='deepseek-v4-flash-vision-exp',endpoint='https://api.deepseek.com/v1';
  const file=join(configRoot,'config.json'),saved=readFileSync(file);
  const loopback='http://127.0.0.1:'+address.port+'/v1/chat/completions';
  // Keep the adapter and SDK serialization intact. Substitute only the final
  // destination, with no forwarded credentials and no external fallback.
  const transport=globalThis.fetch;
  const wire=t.mock.method(globalThis,'fetch',async(input:Parameters<typeof fetch>[0],init?:RequestInit)=>{
   const request=new Request(input,init);
   assert.equal(request.url,endpoint+'/chat/completions');
   assert.equal(request.method,'POST');
   return transport(loopback,{method:'POST',headers:{'content-type':'application/json'},
    body:await request.text(),signal:request.signal,redirect:'error'});
  });
  const count=requests.length;
  let admitted=0;
  try{
   mode='plan';
   writeFileSync(file,JSON.stringify({...config,defaultModelId:id,defaultProvider:'deepseek',
    models:{[id]:{provider:'deepseek',model:id,capabilities:['image_in','thinking']}},
    providers:{deepseek:{type:'custom',protocol:'openai_legacy',baseUrl:endpoint,apiKey:'fictional-key'}}}));
   const identity=await modelIdentity(id);
   const result=await nativeTurn({modelId:id,fingerprint:identity.fingerprint,signal:AbortSignal.timeout(2500),
    system:'仅输出一个 JSON 对象。',prompt:'点击列表入口',images:[image],tools:[],disallowToolCalls:true,maxIterations:1,
    requestKind:'routing',voiceVision:'plan',onRequest:()=>{admitted++;}});
   assert.equal(admitted,1);
   assert.equal(wire.mock.calls.length,1);
   assert.equal(requests.length,count+1);
   assert.deepEqual(JSON.parse(result.text),{action:'click',id:7});
   assert.equal(result.usageReported,true);
   const body=requests[count];
   assert.deepEqual(body.response_format,{type:'json_object'});
   assert.deepEqual(body.thinking,{type:'disabled'});
   assert.equal(body.tools?.length??0,0);
   const raw=JSON.stringify(body);
   assert.equal(raw.split(key.bytes.toString('base64')).length,2);
   assert.match(raw,/点击列表入口/);
   assert.match(raw,/当前主机时间/);
  }finally{wire.mock.restore();mode='text';writeFileSync(file,saved);}
 });

 await t.test('原生 SSE 仅接收同次响应的独立用量包，长连接不等待断开，估算值仅供兼容',async()=>{
  for(const reply of ['usageTail','openTail','badTail','wrongId','contentTail','noUsage','text'] as const){
   mode=reply;
   const count=requests.length;
   const result=await nativeTurn({modelId,fingerprint,signal:AbortSignal.timeout(1500),
    system:'只返回观察摘要。',prompt:'测试',tools:[],disallowToolCalls:true,maxIterations:1,requestKind:'routing'});
   assert.equal(requests.length,count+1,reply);
   assert.match(JSON.stringify(requests[count]),/当前主机时间/);
   assert.equal(lastOptions().reasoningMode,undefined);
   assert.equal(lastOptions().responseFormat,undefined);
   assert.equal(result.text,'测试摘要_PRIVATE_42',reply);
   assert.equal(result.usageReported,reply==='usageTail'||reply==='text',reply);
   if(reply==='usageTail')assert.deepEqual(result.usage,{inputTokens:93,outputTokens:13});
   else if(reply==='text')assert.deepEqual(result.usage,{inputTokens:107,outputTokens:9});
   else assert.ok(result.usage.inputTokens>0&&result.usage.outputTokens>0,reply);
  }
 });

 await t.test('本地看屏只接收已检查的整帧，独立计量，拒绝当前授权时不切云端，恢复后可再用',async t=>{
  let kind:'ok'|'invalid'|'hold'='ok',unblock=()=>{};
  const incoming:any[]=[],settled:boolean[]=[];
  const endpoint=createServer(async(req,res)=>{
   let raw='';
   for await(const chunk of req)raw+=chunk;
   incoming.push(JSON.parse(raw));
   if(kind==='hold')await new Promise<void>(resolve=>{unblock=resolve;});
   const message={role:'assistant',content:kind==='invalid'?'{"action":"click"}':'左右分栏'};
   res.end(JSON.stringify({choices:[{finish_reason:'stop',message}],usage:{prompt_tokens:51,completion_tokens:6}}));
  });
  t.after(()=>{unblock();endpoint.closeAllConnections();endpoint.close();});
  endpoint.listen(0,'127.0.0.1');await once(endpoint,'listening');
  const addr=endpoint.address();assert.ok(addr&&typeof addr==='object');
  const target={url:'http://127.0.0.1:'+addr.port+'/v1/chat/completions',model:'fixture'};
  const live=()=>new VoiceObserver({root,start:++start,signal:signal.signal,modelId,fingerprint,
   prepare:(bytes,mime)=>core.prepareConversationImage(bytes,mime),local:{target,settled:ok=>settled.push(ok)},
   admit:async(budget,witness)=>{store.reserveCall(budget,deny?{...settings,maxRuns:0}:{...settings,dailyCalls:50},false,witness);}});
  mode='text';
  const observe=async()=>{
   const prior=rows().length;
   const obs=live();
   assert.equal(await obs.enqueue(key),true);
   assert.equal(await obs.enqueue(key),false);
   await until(()=>rows().length===prior+1);
   return obs;
  };
  const count=requests.length;
  deny=true;
  assert.ok((await observe()).unavailable);
  assert.equal(requests.length,count);assert.equal(incoming.length,0);
  assert.deepEqual(settled,[]);
  deny=false;
  const obs=await observe();
  assert.equal(obs.summary,'左右分栏');assert.equal(obs.localPending,false);
  assert.equal(incoming.length,1);assert.equal(requests.length,count);
  assert.deepEqual(settled,[true]);
  assert.equal(incoming[0].messages[1].content[1].image_url.url,'data:image/jpeg;base64,'+key.bytes.toString('base64'));
  assert.partialDeepStrictEqual(rows().at(-1),{visionCalls:1,visionLocalCalls:1,visionLocalFallbacks:0,
   visionInputTokens:51,visionLocalInputTokens:51,visionLocalOutputTokens:6,visionUsageReported:1});
  await until(()=>obs.ready);
  assert.ok(await obs.enqueue(patch));
  await until(()=>!obs.backpressured);
  assert.equal(incoming.length,1);assert.equal(requests.length,count+1);
  assert.equal(rows().at(-1)?.visionTile,1);
  kind='invalid';
  assert.equal((await observe()).summary,'测试摘要_PRIVATE_42');
  assert.deepEqual(settled,[true,false]);
  assert.partialDeepStrictEqual(rows().at(-1),{visionCalls:2,visionLocalCalls:1,visionLocalFallbacks:1,
   visionInputTokens:158,visionOutputTokens:15,visionLocalInputTokens:51,visionLocalOutputTokens:6,visionUsageReported:2});
  kind='hold';
  const stopped=live(),prior=rows().length;
  assert.ok(await stopped.enqueue(key));
  await until(()=>incoming.length===3);
  assert.ok(stopped.localPending);stopped.close();unblock();
  await until(()=>rows().length===prior+1);
  assert.equal(stopped.summary,undefined);assert.equal(requests.length,count+2);
  assert.deepEqual(settled,[true,false]);
  assert.equal(rows().at(-1)?.visionFailed,1);
  kind='ok';
  assert.equal((await observe()).summary,'左右分栏');
  assert.doesNotMatch(readFileSync(log,'utf8'),/左右分栏|POSITION|data:image|fixture/);
 });
});
