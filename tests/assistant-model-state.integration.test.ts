import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {realUpstreams} from './helpers/real-upstreams.js';
import {isolateRuntimeProfile} from './helpers/private-temp.js';
import {TeamAutomation} from '../src/service/automation.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {ModelSettings} from '../src/service/model-settings.js';
import {TeamStore} from '../src/service/team-store.js';
import {ToolApprovals} from '../src/service/tool-approvals.js';

const user={requestSource:'user'};
async function enqueue(upstream:any,store:TeamStore,roomId:string){
 const id=randomUUID();
 const {message}=await upstream.sendMessage(roomId,{text:'核对本机模型设置和默认模型。',kind:'text',threadId:id,
  responsePolicy:'none',contextScope:{kind:'room_only'},idempotencyKey:'msg_'+id.replaceAll('-','')});
 store.enqueue(id,roomId,message.messageId);
 return id;
}

test('the owner can request a read-only model list in the assistant runtime but not in a member chat',async t=>{
 isolateRuntimeProfile(t);
 const fixture=await realUpstreams(),store=new TeamStore(fixture.root),approvals=new ToolApprovals(store);
 const requests:any[]=[];
 const provider=createServer(async(req,res)=>{
  let body='';
  for await(const chunk of req)body+=chunk;
  requests.push(JSON.parse(body));
  const query=requests.length%2===1;
  const delta=query?{role:'assistant',tool_calls:[{index:0,id:'query-'+requests.length,type:'function',
   function:{name:'get_execution_state',arguments:JSON.stringify({includeModels:true})}}]}:{role:'assistant',content:'已核对工具回执。'};
  res.writeHead(200,{'content-type':'text/event-stream'});
  for(const choice of [{index:0,delta,finish_reason:null},{index:0,delta:{},finish_reason:query?'tool_calls':'stop'}])
   res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture',choices:[choice],usage:{prompt_tokens:10,completion_tokens:5}})+'\n\n');
  res.end('data: [DONE]\n\n');
 });
 let automation:TeamAutomation|undefined;
 try{
  await new Promise<void>(done=>provider.listen(0,'127.0.0.1',done));
  const settings=new ModelSettings(),baseUrl='http://127.0.0.1:'+(provider.address() as any).port+'/v1';
  const first=await settings.save({expectedRevision:(await settings.view()).revision,label:'初始模型',model:'fixture',protocol:'openai_legacy',
   apiKey:'SYNTHETIC_PRIVATE_KEY',providerLabel:'SYNTHETIC_PRIVATE_PROVIDER',baseUrl,makeDefault:true});
  const coordinator=new TeamCoordinator(fixture.upstream,store,1);
  const assistant=await coordinator.bootstrap(user);
  const member=await coordinator.createMember({name:'普通成员',modelId:first.defaultModelId,requestId:'ordinary'},user);
  const next=await settings.save({expectedRevision:first.revision,label:'http://hidden.invalid/private',model:'alternate-model',
   protocol:'openai_legacy',baseUrl,makeDefault:true});
  const file=join(process.env.KTEAM_MODEL_CONFIG_DIR!,'config.json'),before=readFileSync(file);
  automation=new TeamAutomation(fixture.upstream,store,1,undefined,coordinator,undefined,undefined,approvals);
  for(const room of [assistant,member]){
   const id=await enqueue(fixture.upstream,store,room.roomId);
   await automation.tick();
   assert.equal(store.job(id).state,'delivered',JSON.stringify(store.job(id)));
   assert.deepEqual(approvals.list(),[]);
  }
  assert.equal(requests.length,4);
  const schema=(index:number)=>requests[index].tools.find((entry:any)=>entry.function.name==='get_execution_state').function.parameters;
  assert.equal(schema(0).properties.includeModels.type,'boolean');
  assert.equal(schema(2).properties.includeModels,undefined);
  const output=(index:number)=>requests[index].messages.findLast((message:any)=>message.role==='tool').content;
  const actual=JSON.parse(output(1)).modelSettings;
  assert.deepEqual(actual,{readOnly:true,settingsPath:'设置 → 模型设置 → 添加服务商 / 模型',
   defaultModelId:next.defaultModelId,assistantModelId:first.defaultModelId,
   models:[
    {id:first.defaultModelId,label:'初始模型',model:'fixture',protocol:'openai_legacy'},
    {id:next.defaultModelId,label:null,model:'alternate-model',protocol:'openai_legacy'},
   ]});
  assert.doesNotMatch(JSON.stringify(actual),/SYNTHETIC_PRIVATE|hidden\.invalid|127\.0\.0\.1|apiKey|baseUrl|credentials|revision/i);
  for(const index of [0,2,3])assert.doesNotMatch(JSON.stringify(requests[index].messages),/alternate-model|SYNTHETIC_PRIVATE/);
  assert.doesNotMatch(output(3),/modelSettings/);
  assert.deepEqual(readFileSync(file),before);
 }finally{
  await automation?.close();approvals.close();store.close();
  provider.closeAllConnections();await new Promise<void>(done=>provider.close(()=>done()));
  await fixture.close();
 }
});

test('assistant model state rechecks identity and binding and recovers without reusing stale or unreadable settings',async t=>{
 isolateRuntimeProfile(t);
 const fixture=await realUpstreams(),store=new TeamStore(fixture.root);
 let automation:TeamAutomation|undefined;
 try{
  const root=process.env.KTEAM_MODEL_CONFIG_DIR!,file=join(root,'config.json');
  mkdirSync(root);
  const coordinator=new TeamCoordinator(fixture.upstream,store,1,{
   catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'}),
  });
  const assistant=await coordinator.bootstrap(user);
  let checked=false;
  automation=new TeamAutomation(fixture.upstream,store,1,async turn=>{
   await turn.onRequest?.();
   const tool=turn.tools?.find(entry=>entry.definition.name==='get_execution_state');
   assert.ok(tool);
   const query=async()=>JSON.parse(await tool.execute({includeModels:true},{})).modelSettings;
   assert.equal(JSON.parse(await tool.execute({},{})).modelSettings,undefined);
   await assert.rejects(tool.execute({includeModels:'true'},{}),/invalid_include_models/);
   await assert.rejects(tool.execute({includeModels:true,apiKey:'fixture'},{}),/unknown_field/);
   const initial=await query();
   writeFileSync(file,'{bad-json:private-placeholder}',{mode:0o600});
   await assert.rejects(query,/^Error: model_settings_unavailable$/);
   writeFileSync(file,JSON.stringify({schemaVersion:2,providers:{},models:{},defaultModelId:''}));
   assert.deepEqual(await query(),initial);
   const op=store.operation('assistant:'+store.installationId());
   const invalid=store.saveOperation({...op,receipt:{...op.receipt,roomId:'other'}},op.revision);
   await assert.rejects(query,/assistant_scope_required/);
   store.saveOperation(op,invalid.revision);
   const binding=store.binding(assistant.botId)!;
   store.bind({...binding,revision:binding.revision+1});
   await assert.rejects(query,/model_binding_changed/);
   store.bind(binding);
   assert.deepEqual(await query(),initial);
   checked=true;
   return {text:'完成读取。',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};
  },coordinator);
  const id=await enqueue(fixture.upstream,store,assistant.roomId);
  await automation.tick();
  assert.equal(checked,true,JSON.stringify(store.job(id)));
  assert.equal(store.job(id).state,'delivered');
 }finally{await automation?.close();store.close();await fixture.close();}
});
