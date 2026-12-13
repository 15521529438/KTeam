import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join,resolve} from 'node:path';
import {mkdirSync,readdirSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {realUpstreams} from './helpers/real-upstreams.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {TeamAutomation} from '../src/service/automation.js';
import {saveBotProfile} from '../src/service/bot-profile.js';
import {ToolApprovals} from '../src/service/tool-approvals.js';
import {ToolOutput} from '../src/service/tool-output.js';
import {sharedRuntime,modelIdentity,nativeTurn} from '../src/runtime/native.js';

test('three scheduled turns retain one thread across restart, same-time one-off trials stay isolated and original tool output stays readable',async()=>{
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 const f=await realUpstreams(),root=join(f.root,'host'),configRoot=join(f.root,'config'),workspace=join(f.root,'work');
 const previous=process.env.KTEAM_MODEL_CONFIG_DIR;
 for(const dir of [root,configRoot,workspace])mkdirSync(dir);
 process.env.KTEAM_MODEL_CONFIG_DIR=configRoot;
 const store=new TeamStore(root),approvals=new ToolApprovals(store);
 const requests:any[]=[],file=join(workspace,'material.txt');
 writeFileSync(file,'ORIGINAL_MATERIAL_65\n'+'A'.repeat(96000));
 const provider=createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;
  const body=JSON.parse(raw),main=!!body.tools?.length;
  if(main)requests.push(body);
  const read=main&&requests.length===1;
  const delta=read
   ?{role:'assistant',tool_calls:[{index:0,id:'read-original',type:'function',function:{name:'read',arguments:JSON.stringify({file_path:file,max_chars:120000})}}]}
   :{role:'assistant',content:main?'ROUND_RECEIPT_'+(requests.length-1):'[]'};
  res.writeHead(200,{'content-type':'text/event-stream'});
  for(const chunk of [{choices:[{index:0,delta,finish_reason:null}]},{choices:[{index:0,delta:{},finish_reason:read?'tool_calls':'stop'}],usage:{prompt_tokens:10,completion_tokens:5}}]){
   res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture',...chunk})+'\n\n');
  }
  res.end('data: [DONE]\n\n');
 });
 let automation:TeamAutomation|undefined,now=Date.now();
 try{
  await new Promise<void>(done=>provider.listen(0,'127.0.0.1',done));
  const core=await sharedRuntime(),config=await core.loadConfig();
  config.providers.openai={protocol:'openai_legacy',apiKey:'fixture',baseUrl:'http://127.0.0.1:'+(provider.address() as any).port+'/v1'};
  config.models.fixture={provider:'openai',model:'fixture'};config.defaultModelId='fixture';
  writeFileSync(join(configRoot,'config.json'),JSON.stringify(config));
  const coordinator=new TeamCoordinator(f.upstream,store,1,{catalog:async()=>({defaultModelId:'fixture'}),identity:modelIdentity});
  const {bot,roomId}=await coordinator.createMember({name:'周期核对',modelId:'fixture',requestId:'create-member'},{requestSource:'user'});
  await saveBotProfile(f.upstream,store,{botId:bot.id,expectedRevision:0,description:'核对',instructions:'每期独立核对材料',participation:'mentions',workspace,followup:false});
  const start=()=>new TeamAutomation(f.upstream,store,1,nativeTurn,coordinator,undefined,undefined,approvals,undefined,undefined,()=>now);
  automation=start();
  const input={roomId,botId:bot.id,name:'核对周报',prompt:'核对本期材料并给出结果。',schedule:{kind:'interval',startAt:now+60000,minutes:15},timeZone:'Asia/Shanghai',maxRuns:3,endAt:null,enabled:true,expectedRevision:0,requestId:'three-turns',overlap:'skip'};
  const {routine}=await automation.routines.save(input);
  let firstOutput:{roomId:string;jobId:string;eventId:string}|undefined;
  const threadIds=new Set<string>();
  const sessions=()=>readdirSync(join(root,'harness'),{recursive:true,encoding:'utf8'}).filter(name=>/kteam_[a-f0-9]+\.json$/.test(name));
  for(let i=1;i<=3;i++){
   now+=i===1?61000:15*60000;
   await Promise.all([automation.tick(),automation.tick()]);
   const jobs=store.jobs(roomId).filter(job=>job.routine?.id===routine.id),job=jobs[0];
   assert.equal(jobs.length,i);
   assert.equal(job.state,'delivered',job.reason);
   const message=(await f.upstream.conversationMessage(roomId,job.results[0].messageId)).message as any;
   assert.equal(message.threadId,routine.threadId);
   threadIds.add(message.threadId);
   assert.equal(sessions().length,1);
   assert.equal(requests.length,i+1);
   const messages=requests.at(-1).messages;
   for(let old=1;old<i;old++)assert.ok(messages.some((m:any)=>m.role==='assistant'&&m.content==='ROUND_RECEIPT_'+old));
   assert.match(JSON.stringify(messages),/ORIGINAL_MATERIAL_65/);
   if(i===1){
    const event=job.toolTrace.find((event:any)=>event.type==='tool_output_saved');
    assert.ok(event?.output?.sessionId);
    assert.ok(sessions()[0]!.endsWith(event.output.sessionId+'.json'));
    firstOutput={roomId,jobId:job.id,eventId:event.id};
    await automation.close();automation=start();
   }
  }
  const once=(await automation.routines.save({...input,requestId:'once',schedule:{kind:'once',at:now+60000},maxRuns:1})).routine;
  for(const requestId of ['one','two']){
   const {jobId}=await automation.routines.trial({roomId,id:once.id,expectedRevision:once.revision,requestId,onActive:'wait'});
   await automation.tick();
   const job=store.job(jobId);
   assert.equal(job.state,'delivered',job.reason);
   const message=(await f.upstream.conversationMessage(roomId,job.results[0].messageId)).message as any;
   assert.equal(message.threadId,job.routine.threadId);
   assert.doesNotMatch(JSON.stringify(requests.at(-1).messages),/ROUND_RECEIPT_|ORIGINAL_MATERIAL_65/);
   threadIds.add(message.threadId);
  }
  assert.equal(requests.length,6);
  assert.equal(threadIds.size,3);
  assert.equal(sessions().length,3);
  const outputs=new ToolOutput(f.upstream,store);
  assert.match((await outputs.read(firstOutput!)).text,/ORIGINAL_MATERIAL_65/);
  await assert.rejects(outputs.read({...firstOutput!,roomId:'other-room'}),/work_record_not_found/);
 }finally{
  approvals.close();await automation?.close();store.close();
  provider.closeAllConnections();await new Promise<void>(done=>provider.close(()=>done()));
  if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previous;
  await f.close();
 }
});
