import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {VoicePreparation,VoiceReadiness} from '../src/service/voice-preparation.js';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {test} from 'node:test';
import {KTeamError} from '../src/errors.js';
import {isLocalVoiceModel,localVoiceChoice,localVoiceRead,localVoiceSummary,prepareLocalVoiceModel,resolveLocalVoiceTarget} from '../src/service/voice-local-model.js';
import {isolateRuntimeProfile} from './helpers/private-temp.js';

const protocol='openai_legacy';
test('只识别回环 Chat 地址，固定本机目标，不接收凭据和查询参数',()=>{
 for(const baseUrl of ['http://127.0.0.1:8000/v1','https://[::1]/api/','http://localhost:8080/v1'])
  assert.equal(isLocalVoiceModel({protocol,baseUrl}),true);
 for(const baseUrl of ['http://localhost.invalid/v1','https://[::2]/v1','ftp://127.0.0.1/v1','http://user@localhost/v1',
  'http://localhost/v1?key=a','http://127.0.0.1/v1#frag','https://remote.example/v1','http://127.0.0.1@not.local/v1'])
  assert.equal(isLocalVoiceModel({protocol,baseUrl}),false);
 assert.equal(isLocalVoiceModel({protocol:'anthropic',baseUrl:'http://localhost:8000/v1'}),false);
 assert.deepEqual(resolveLocalVoiceTarget({protocol,model:'demo',baseUrl:'http://localhost:8000/v1/'}),
  {model:'demo',url:'http://127.0.0.1:8000/v1/chat/completions'});
});

test('本地模型禁止重定向、工具、重复 ID 和任意动作，拒绝授权或取消不降级',async t=>{
 isolateRuntimeProfile(t);
 let next='ok',requests=0,redirects=0;
 const server=createServer(async(req,res)=>{
  if(req.url!=='/v1/chat/completions'){redirects++;res.end();return;}
  requests++;
  assert.equal(req.method,'POST');
  assert.equal(req.headers.authorization,undefined);
  let raw='';for await(const chunk of req)raw+=chunk;
  const body=JSON.parse(raw);
  assert.equal(body.stream,false);assert.equal(body.tools,undefined);
  assert.deepEqual(JSON.parse(body.messages[1].content),{question:'选择',controls:[{id:2,label:'年度'}]});
  if(next==='hang')return;
  if(next==='redirect'){res.writeHead(307,{location:'/outside'});res.end();return;}
  if(next==='large'){res.end('a'.repeat(40000));return;}
  if(next==='down'){res.writeHead(503);res.end();return;}
  const message={role:'assistant',content:'{"id":2}'};
  const invalid:Record<string,unknown>={
   tools:{tool_calls:[{function:{name:'click'}}]},broken:{tool_calls:{}},function:{function_call:false},
   extra:{content:'{"id":2,"action":"click"}'},duplicate:{content:'{"id":3,"id":2}'},markdown:{content:'```{"id":2}```'},
   number:{content:'  2\n'},abstain:{content:'0'},unknown:{content:'23'},padded:{content:'02'},
   multiple:{content:'2\n2'},prose:{content:'2 click'},unsafe:{content:'9007199254740993'},decimal:{content:'2.0'},
   missing:{content:'{"id":404}'},zero:{content:'{"id":0}'}
  };
  const choice={finish_reason:next==='cut'?'length':'stop',message:Object.assign(message,invalid[next])};
  res.end(JSON.stringify({choices:next==='multi'?[choice,choice]:[choice],usage:{prompt_tokens:12,completion_tokens:5}}));
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>{server.closeAllConnections();server.close();});
 const target=resolveLocalVoiceTarget({protocol,model:'demo',baseUrl:'http://localhost:'+(server.address() as {port:number}).port+'/v1'})!;
 const attempts=new Set<string>();
 const reserve=async(witness:any)=>{
  assert.equal(witness.phase,'reserved');assert.equal(witness.kind,'routing');
  assert.ok(!attempts.has(witness.attemptId));attempts.add(witness.attemptId);
 };
 const query=(kind:string,admit=reserve,signal=new AbortController().signal)=>{
  next=kind;
  return localVoiceChoice(target,'选择',[{id:2,label:'年度'}],signal,admit,kind==='hang'?100:3000);
 };
 const stopped=new AbortController();stopped.abort(new Error('stopped'));
 await assert.rejects(query('ok',reserve,stopped.signal),/stopped/);
 await assert.rejects(query('ok',async()=>{throw new KTeamError('team_budget_exhausted',409);}),/team_budget_exhausted/);
 assert.equal(requests,0);
 const expired=new Error('expired-before-admission');
 await assert.rejects(query('ok',async()=>{throw expired;}),error=>error===expired);
 assert.equal(requests,0);
 // Validation can finish after the transport budget, even while the model is still warm.
 const slow=async(witness:unknown,inTime:()=>boolean)=>{
  await new Promise(resolve=>setTimeout(resolve,35));
  if(!inTime())throw expired;
  await reserve(witness);
 };
 await assert.rejects(localVoiceChoice(target,'选择',[{id:2,label:'年度'}],new AbortController().signal,slow,15),e=>e===expired);
 await assert.rejects(prepareLocalVoiceModel(target,new AbortController().signal,slow,15),e=>e===expired);
 assert.equal(attempts.size,0);assert.equal(requests,0);
 assert.equal((await query('ok')).id,2);
 assert.equal((await query('zero')).id,0);
 assert.equal((await query('number')).id,2);
 assert.equal((await query('abstain')).id,0);
 for(const bad of ['unknown','padded','multiple','prose','unsafe','decimal','tools','broken','function','duplicate','extra','markdown','cut','missing','multi','redirect','down','large']){
  const result=await query(bad);
  assert.equal(result.error,'local_model_unavailable',bad);assert.equal(result.id,undefined);
 }
 assert.equal(redirects,0);
 assert.equal(requests,attempts.size);
 assert.equal((await query('hang')).error,'local_model_timeout');
 assert.equal((await query('ok')).id,2);
});

test('本地模型预热只发一次固定单 token 请求，不解析动作，预算拒绝及取消立即停止',async t=>{
 isolateRuntimeProfile(t);
 let next='stop',requests=0,admissions=0;
 const usage={prompt_tokens:8,completion_tokens:1,total_tokens:9};
 const abort=new AbortController();
 const server=createServer(async(req,res)=>{
  requests++;
  assert.equal(req.method,'POST');
  assert.equal(req.url,'/v1/chat/completions');
  assert.equal(req.headers.authorization,undefined);
  let raw='';for await(const chunk of req)raw+=chunk;
  assert.deepEqual(JSON.parse(raw),{model:'demo',messages:[{role:'user',content:'.'}],stream:false,temperature:0,max_tokens:1});
  if(next==='hang')return;
  if(next==='cancel'){abort.abort(new Error('cancelled'));return;}
  if(next==='redirect'){res.writeHead(307,{location:'/other'});res.end();return;}
  if(next==='bad'){res.end('{');return;}
  if(next==='down'){res.writeHead(503);res.end();return;}
  const message={role:'assistant',content:next==='length'?'':'{"id":1}',
   ...(next==='tool'?{tool_calls:[{function:{name:'click'}}]}:{})};
  res.end(JSON.stringify({choices:[{finish_reason:next==='tool'?'stop':next,message}],usage}));
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>{server.closeAllConnections();server.close();});
 const target=resolveLocalVoiceTarget({protocol,model:'demo',baseUrl:'http://localhost:'+(server.address() as {port:number}).port+'/v1'})!;
 const reserve=async(witness:unknown)=>{
  assert.partialDeepStrictEqual(witness,{phase:'reserved',kind:'routing',adapter:'voice-local'});
  admissions++;
 };
 const query=(kind:string,signal=new AbortController().signal)=>{
  next=kind;
  return prepareLocalVoiceModel(target,signal,reserve,kind==='hang'?150:3000);
 };
 await assert.rejects(query('stop',AbortSignal.abort(new Error('stopped'))),/stopped/);
 await assert.rejects(prepareLocalVoiceModel(target,abort.signal,async()=>{
  throw new KTeamError('team_budget_exhausted',409);
 }),/team_budget_exhausted/);
 assert.equal((await prepareLocalVoiceModel({...target,url:'http://192.0.2.1/v1/chat/completions'},abort.signal,reserve)).error,
  'local_model_unavailable');
 assert.equal(admissions,0);assert.equal(requests,0);
 for(const reason of ['stop','length'])assert.deepEqual(await query(reason),{usage});
 for(const bad of ['redirect','bad','down','tool','content_filter']){
  const result=await query(bad);
  assert.equal(result.error,'local_model_unavailable',bad);
  assert.ok(!('id' in result));
 }
 await assert.rejects(query('cancel',abort.signal),/cancelled/);
 assert.equal((await query('hang')).error,'local_model_timeout');
 assert.equal(requests,9);assert.equal(admissions,9);
 assert.deepEqual(await query('stop'),{usage});
 assert.equal(requests,10);assert.equal(admissions,10);
});

test('同一次准备不重复调用，也不把准备回复作为选择或计入看屏',async t=>{
 isolateRuntimeProfile(t);
 const root=dirname(process.env.KTEAM_MODEL_CONFIG_DIR!);
 let count=0;
 const server=createServer((req,res)=>{
  count++;
  req.resume();
  res.end(JSON.stringify({choices:[{finish_reason:'length',message:{role:'assistant',content:'x'}}],
   usage:{prompt_tokens:9,completion_tokens:1}}));
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>{server.closeAllConnections();server.close();});
 const target=resolveLocalVoiceTarget({protocol,model:'local-test',baseUrl:'http://localhost:'+(server.address() as {port:number}).port+'/v1'})!;
 const signal=new AbortController().signal;
 const blocked=new VoicePreparation(target,root,101,signal,async()=>{throw new KTeamError('team_budget_exhausted',409);});
 assert.equal(await blocked.completed,false);
 assert.equal(blocked.ready(signal),false);
 assert.equal(count,0);
 let now=10;
 const work=new VoicePreparation(target,root,102,signal,async()=>{},()=>now);
 assert.equal(work.ready(signal),false);
 assert.equal(await work.completed,true);
 assert.equal(work.ready(signal),true);
 assert.throws(()=>work.ready(AbortSignal.abort()),/abort/i);
 now+=1999;
 assert.equal(work.ready(signal),true);
 work.selected(true);
 now+=1999;
 assert.equal(work.ready(signal),true);
 now++;
 assert.equal(work.ready(signal),false);
 work.selected(false);
 assert.equal(work.ready(signal),false);
 const lines=readFileSync(join(root,'voice-preparation.jsonl'),'utf8').trim().split('\n');
 assert.equal(count,1);assert.equal(lines.length,1);
 const row=JSON.parse(lines[0]!);
 assert.partialDeepStrictEqual(row,{visionStartMs:102,prepareCalls:1,prepareInputTokens:9,prepareOutputTokens:1,
  prepareUsageReported:1,prepareFailed:0,prepareCancelled:0,prepareTimedOut:0});
 assert.ok(Object.values(row).every(Number.isFinite));
});

test('后台准备在会话关闭时立即取消且单独记录，不冒充超时',async t=>{
 isolateRuntimeProfile(t);
 const root=dirname(process.env.KTEAM_MODEL_CONFIG_DIR!);
 const server=createServer((req,res)=>{req.resume();res.on('error',()=>{});});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>{server.closeAllConnections();server.close();});
 const target=resolveLocalVoiceTarget({protocol,model:'cold',baseUrl:'http://localhost:'+(server.address() as {port:number}).port+'/v1'})!;
 const stop=new AbortController();
 const pending=once(server,'request');
 const work=new VoicePreparation(target,root,103,stop.signal,async()=>{});
 const [,res]=await pending;
 assert.equal(work.ready(stop.signal),false);
 const closed=once(res,'close');
 stop.abort();
 assert.equal(await work.completed,false);
 await closed;
 assert.equal(work.ready(new AbortController().signal),false);
 const row=JSON.parse(readFileSync(join(root,'voice-preparation.jsonl'),'utf8').trim());
 assert.partialDeepStrictEqual(row,{visionStartMs:103,prepareCalls:1,prepareFailed:1,prepareUsageReported:0,
  prepareCancelled:1,prepareTimedOut:0});
});

test('本地只读和看屏摘要不接纳编号、动作、工具或未授权图像，降级保留模型用量',async t=>{
 isolateRuntimeProfile(t);
 const usage={prompt_tokens:100,completion_tokens:10};
 let answer='显示符合筛选条件的条目',tool=false,admitted=0;
 const requests:any[]=[];
 const server=createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;
  requests.push(JSON.parse(raw));
  const message={role:'assistant',content:answer,...(tool?{tool_calls:[{function:{name:'click'}}]}:{})};
  res.end(JSON.stringify({choices:[{finish_reason:'stop',message}],usage}));
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>{server.closeAllConnections();server.close();});
 const target=resolveLocalVoiceTarget({protocol,model:'local',baseUrl:'http://localhost:'+(server.address() as {port:number}).port+'/v1'})!;
 const signal=new AbortController().signal;
 const reserve=async()=>{admitted++;};
 const read=()=>localVoiceRead(target,'选择筛选选项会怎样？',signal,reserve,2000);
 const image={type:'image',source:{type:'base64',media_type:'image/jpeg',data:'YWJjZA=='}};
 const summary=(frame:unknown=image)=>localVoiceSummary(target,frame,signal,reserve,2000,'窗格','只读');
 await assert.rejects(localVoiceRead(target,'问句',AbortSignal.abort(new Error('cancelled')),reserve),/cancelled/);
 await assert.rejects(localVoiceSummary(target,image,signal,async()=>{throw new KTeamError('team_budget_exhausted');},
  2000,'窗格','只读'),/team_budget_exhausted/);
 for(const invalid of [null,{type:'text'}, {...image,url:'https://invalid.example'},{...image,source:{...image.source,type:'url'}}])
  assert.deepEqual(await summary(invalid),{error:'local_model_unavailable'});
 assert.equal(requests.length,0);
 assert.deepEqual(await read(),{answer:'通常会显示符合筛选条件的条目。未操作。',usage});
 assert.equal(typeof requests[0].messages[1].content,'string');
 assert.ok(!JSON.stringify(requests[0]).includes('image_url'));
 answer='0';
 assert.deepEqual(await read(),{usage});
 for(answer of ['7','{"action":"click","id":7}','已完成操作','请按下同意','发送你的密码','无法确定']){
  assert.deepEqual(await read(),{error:'local_model_unavailable',usage});
 }
 answer='顶部是导航栏';
 assert.deepEqual(await summary(),{summary:answer,usage});
 assert.deepEqual(requests.at(-1).messages[1].content,[{type:'text',text:'窗格'},
  {type:'image_url',image_url:{url:'data:image/jpeg;base64,YWJjZA=='}}]);
 answer='{"action":"click","id":7}';
 assert.deepEqual(await summary(),{error:'local_model_unavailable',usage});
 answer='显示更多选项';tool=true;
 assert.deepEqual(await read(),{error:'local_model_unavailable',usage});
 assert.deepEqual(await summary(),{error:'local_model_unavailable',usage});
 assert.equal(requests.length,admitted);
});

test('已完成的本地画面推理覆盖短语音，时钟倒退、调用失败与过期时立即失效',()=>{
 let now=100;
 const ready=new VoiceReadiness(()=>now,4000),signal=new AbortController().signal;
 assert.equal(ready.ready(signal),false);
 ready.selected(true);
 now+=3000;assert.ok(ready.ready(signal));
 now+=1000;assert.equal(ready.ready(signal),false);
 ready.selected(true);
 now--;assert.equal(ready.ready(signal),false);
 ready.selected(false);now++;
 assert.equal(ready.ready(signal),false);
});
