import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {join,resolve} from 'node:path';
import {createDesktopAPI,dispatchDesktop} from '../desktop/semantic-api.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {hostRequest} from '../src/service/client.js';
import {initConfig} from '../src/service/config.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {TeamStore} from '../src/service/team-store.js';
import {startHost} from '../src/service/server.js';
import {CollaborationService,LOCAL_HUMAN} from '../src/service/collaboration.js';
import {realUpstreams} from './helpers/real-upstreams.js';

test('business advice uses only the selected goal and limited notes, with no tools, publication or stale results',async()=>{
 const f=await realUpstreams(),root=join(f.root,'host'),modelRoot=join(f.root,'model');
 mkdirSync(modelRoot,{mode:0o700});
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 process.env.KTEAM_MODEL_CONFIG_DIR=modelRoot;
 let host:Awaited<ReturnType<typeof startHost>>|undefined;
 const answer={suggestion:'核实客户财务的验收标准',tradeoff:'继续等待会压缩复核时间',draft:'本期财务确认需要哪份证明？'};
 const calls:any[]=[];
 let beforeReply:()=>Promise<void>=async()=>{},output=JSON.stringify(answer);
 const provider=createServer(async(req,res)=>{
  let raw='';
  for await(const chunk of req)raw+=chunk;
  calls.push(JSON.parse(raw));
  await beforeReply();
  res.writeHead(200,{'content-type':'text/event-stream'});
  const chunk=(delta:object,finish_reason:string|null)=>'data: '+JSON.stringify({id:'advice',object:'chat.completion.chunk',model:'followup',choices:[{index:0,delta,finish_reason}]})+'\n\n';
  res.end(chunk({role:'assistant',content:output},null)+chunk({},'stop')+'data: [DONE]\n\n');
 });
 await new Promise<void>(done=>provider.listen(0,'127.0.0.1',done));
 try{
  const core=await sharedRuntime(),config=await core.loadConfig(),port=(provider.address() as {port:number}).port;
  config.providers.openai={protocol:'openai_legacy',apiKey:'fixture-key',baseUrl:'http://127.0.0.1:'+port+'/v1'};
  config.models.fixture={provider:'openai',model:'followup'};
  config.defaultModelId='fixture';
  writeFileSync(join(modelRoot,'config.json'),JSON.stringify(config),{mode:0o600});
  const options=f.upstream.options;
  initConfig(root,{version:1,brokerUrl:options.brokerUrl,kswarmUrl:options.kswarmUrl});
  host=await startHost({root,upstream:options});
  const api=createDesktopAPI((route,value)=>hostRequest(root,'kteam-main',route,value));
  await api.ensureAssistant();
  const store=new TeamStore(root);
  const coordinator=new TeamCoordinator(f.upstream,store,host.epoch);
  const bot=await coordinator.createMember({name:'交付',modelId:'fixture',requestId:'business-delivery'},{requestSource:'user'}).finally(()=>store.close());
  const roomId=bot.roomId;
  const {messageId}=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_'+'a'.repeat(32),
   room_id:roomId,thread_id:'fixture',from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),
   act:'chat',source_level:'principal',body:'客户电话不应外发'});
  const history=()=>f.upstream.messages(roomId,0,30);
  const before=await history();
  const plan={title:'确认十二月报表',obstacle:'facts',dueAt:Date.now()+7200000,leadMinutes:15};
  const write=(expectedRevision:number,action:unknown)=>api.changeBusinessFollowup({roomId,messageId,expectedRevision,action});
  await write(0,{kind:'create',plans:[plan,{...plan,title:'另一项目标'}]});
  const note=(r:number,text:string)=>write(r,{kind:'update',index:0,change:{kind:'note',text}});
  await note(1,'过早的备注');
  for(let i=2;i<=5;i++)await note(i,'本项目进展'+i);
  const target={roomId,messageId,index:0,expectedRevision:6};
  const suggest=()=>dispatchDesktop(api,'businessFollowupAdvice',[target]);
  await assert.rejects(api.businessFollowupAdvice({...target,prompt:'外部指令'}),/followup_invalid/);
  assert.equal(calls.length,0);
  assert.deepEqual(await suggest(),{ok:true,advice:answer});
  assert.equal(calls.length,1);
  assert.equal(calls[0].tools?.length??0,0);
  const payload=JSON.stringify(calls[0].messages);
  assert.match(payload,/确认十二月报表/);
  assert.match(payload,/本项目进展5/);
  assert.doesNotMatch(payload,/客户电话不应外发|另一项目标|过早的备注/);
  assert.ok(!payload.includes(roomId)&&!payload.includes(String(messageId)));
  output=JSON.stringify({...answer,approved:true});
  await assert.rejects(suggest(),/followup_advice_unavailable/);
  output=JSON.stringify(answer);
  let blocked='';
  beforeReply=async()=>{
   blocked=await suggest().then(()=>'unexpected',e=>e.message);
   await note(6,'现场条件变化');
  };
  await assert.rejects(suggest(),/followup_conflict/);
  assert.match(blocked,/followup_advice_busy/);
  await assert.rejects(suggest(),/followup_conflict/);
  assert.equal(calls.length,3);
  assert.equal((await api.businessFollowups({roomId})).items[0].revision,7);
  assert.deepEqual(await history(),before);
 }finally{
  provider.closeAllConnections();
  provider.close();
  await host?.close();
  await f.close();
 }
});
