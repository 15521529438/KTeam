import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {test} from 'node:test';
import {KTeamError} from '../src/errors.js';
import {isLocalVoiceModel,localVoiceChoice,resolveLocalVoiceTarget} from '../src/service/voice-local-model.js';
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
 assert.equal((await query('ok')).id,2);
 assert.equal((await query('zero')).id,0);
 for(const bad of ['tools','broken','function','duplicate','extra','markdown','cut','missing','multi','redirect','down','large']){
  const result=await query(bad);
  assert.equal(result.error,'local_model_unavailable',bad);assert.equal(result.id,undefined);
 }
 assert.equal(redirects,0);
 assert.equal(requests,attempts.size);
 assert.equal((await query('hang')).error,'local_model_timeout');
 assert.equal((await query('ok')).id,2);
});
