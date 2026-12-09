import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {join,resolve} from 'node:path';
import {mkdirSync,writeFileSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {realUpstreams} from './helpers/real-upstreams.js';
import {sharedRuntime,modelIdentity} from '../src/runtime/native.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {initConfig} from '../src/service/config.js';
import {startHost} from '../src/service/server.js';
import {hostRequest} from '../src/service/client.js';
import {createDesktopAPI} from '../desktop/semantic-api.js';
import {ConversationService} from '../src/service/conversation.js';
import {asksForFileIdentity,compareMessageAttachments,beforeRoutingDeadline,routingDeadline} from '../src/service/staged-delivery.js';

async function until<T>(read:()=>Promise<T|undefined>){
 const end=Date.now()+20000;
 do{const value=await read();if(value!==undefined)return value;await delay(25);}while(Date.now()<end);
 throw Error('stage_observation_timeout');
}

test('only an explicit file-identity question admits a checksum as an early result',()=>{
 const names=['A.txt','B.txt'];
 for(const text of ['请对比两个附件是否相同','A.txt 和 B.txt 的内容是否一致？','Are these two files identical?'])
  assert.equal(asksForFileIdentity(text,names),true,text);
 for(const text of ['比较两个附件的利润率','文件的观点是否相同？','不要比较附件是否相同，只分析错别字','Compare the tone of both attachments.'])
  assert.equal(asksForFileIdentity(text,names),false,text);
});

test('elapsed queue time counts and a late router cannot win dispatch',async()=>{
 let invoked=false;
 await assert.rejects(beforeRoutingDeadline(routingDeadline(Date.now()-9000,new AbortController().signal),async()=>{invoked=true;}),{name:'TimeoutError'});
 assert.equal(invoked,false);
 const timeout=AbortSignal.timeout(30);let completed=false;
 await assert.rejects(beforeRoutingDeadline(timeout,async()=>{await delay(80);completed=true;return 1;}),{name:'TimeoutError'});
 await delay(100);assert.equal(completed,true);
});

test('desktop observes verified partial results before the final answer, preserves the receipt on restart and fences an explicitly linked stop',async t=>{
 const f=await realUpstreams(),root=join(f.root,'host'),configRoot=join(f.root,'models');
 const oldConfig=process.env.KTEAM_MODEL_CONFIG_DIR,oldPilot=process.env.KTEAM_STAGED_DELIVERY_ROOMS,oldRuntime=process.env.KTEAM_RUNTIME_ENTRY;
 for(const dir of [root,configRoot])mkdirSync(dir,{mode:0o700});
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');process.env.KTEAM_MODEL_CONFIG_DIR=configRoot;
 let release=()=>{},requests=0,answer='两项检查已完成。';const prompts:string[]=[];
 const provider=createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;
  prompts.push(raw);requests++;
  await new Promise<void>(done=>{release=done;res.once('close',done);});
  if(res.destroyed)return;
  res.writeHead(200,{'content-type':'text/event-stream'});
  for(const choice of [{index:0,delta:{role:'assistant',content:answer},finish_reason:null},{index:0,delta:{},finish_reason:'stop'}]){
   res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture',choices:[choice]})+'\n\n');
  }
  res.end('data: [DONE]\n\n');
 });
 await new Promise<void>(ok=>provider.listen(0,'127.0.0.1',ok));
 let host:Awaited<ReturnType<typeof startHost>>|undefined;
 try{
  const core=await sharedRuntime(),config=await core.loadConfig();
  config.providers.openai={protocol:'openai_legacy',apiKey:'fixture-key',baseUrl:'http://127.0.0.1:'+(provider.address() as any).port+'/v1'};
  config.models.fixture={provider:'openai',model:'fixture'};config.defaultModelId='fixture';
  writeFileSync(join(configRoot,'config.json'),JSON.stringify(config));
  const upstream=f.upstream.options;
  initConfig(root,{version:1,brokerUrl:upstream.brokerUrl,kswarmUrl:upstream.kswarmUrl,brokerTokenFile:join(root,'bt'),kswarmTokenFile:join(root,'kt')});
  writeFileSync(join(root,'bt'),upstream.brokerToken,{mode:0o600});writeFileSync(join(root,'kt'),upstream.kswarmToken,{mode:0o600});
  const store=new TeamStore(root),coordinator=new TeamCoordinator(f.upstream,store,1,{catalog:async()=>({defaultModelId:'fixture'}),identity:modelIdentity});
  const create=(id:string)=>coordinator.createMember({name:id,modelId:'fixture',requestId:id},{requestSource:'user'});
  const baseline=await create('baseline'),pilot=await create('pilot'),separate=await create('separate');
  store.setState('assistant-proactivity',{enabled:false});store.close();
  process.env.KTEAM_STAGED_DELIVERY_ROOMS=[pilot.roomId,separate.roomId].join(',');
  host=await startHost({root,upstream});
  const api=createDesktopAPI((route,value)=>hostRequest(root,'kteam-main',route,value));
  const projection=async(roomId:string)=>(await api.conversationUpdates({roomId,tail:true})).work.jobs;
  const receipts:any[]=[];
  for(const [label,roomId] of [['baseline',baseline.roomId],['pilot',pilot.roomId]] as const){
   const uploadIds:string[]=[];
   for(const name of ['A.txt','B.txt']){
    const staged=await api.stageAttachment({roomId,id:'upload_'+randomBytes(16).toString('hex'),name,data:Buffer.from('identical bytes').toString('base64')});
    uploadIds.push(staged.upload.id);
   }
   const start=performance.now(),before=requests;
   const input={roomId,id:'msg_'+randomBytes(16).toString('hex'),uploadIds,text:'先比较两个附件是否相同，再解释核对依据。'};
   const sent=await api.sendAttachments(input),lookup=async()=>(await projection(roomId)).find((j:any)=>j.originId===sent.messageId);
   const firstState=await until(lookup),stateMs=Math.round(performance.now()-start);
   let earlyMs:number|undefined;
   if(label==='pilot'){
    await until(async()=>(await lookup())?.firstFinding);
    earlyMs=Math.round(performance.now()-start);
   }
   await until(async()=>requests>before?true:undefined);
   const running=await lookup();assert.ok(running);assert.equal(running.state,'running');assert.equal(running.results.length,0);
   if(label==='pilot'){
    assert.equal(running.firstFinding.kind,'attachment_comparison');assert.equal(running.firstFinding.sameBytes,true);
    assert.equal(running.firstFinding.sourceId,sent.messageId);assert.equal(running.firstFinding.fileIds.length,2);
    assert.match(prompts.at(-1)!,/两个附件的实际字节/);
   }else assert.equal(running.firstFinding,undefined);
   // Both variants receive exactly the same request and controlled slow final response.
   await delay(300);release();
   const final=await until(async()=>{const j=await lookup();return j?.state==='delivered'?j:undefined;});
   const finalMs=Math.round(performance.now()-start);
   assert.equal(requests-before,1);assert.equal(final.results.length,1);
   assert.equal((await f.upstream.conversationMessage(roomId,final.results[0].messageId)).message.text,answer);
   assert.equal((await api.sendAttachments(input)).messageId,sent.messageId);
   receipts.push({label,roomId,origin:sent.messageId,finding:final.firstFinding,final:final.results[0].messageId});
   t.diagnostic(JSON.stringify({label,firstState:firstState.state,stateMs,earlyMs,finalMs,modelCalls:requests-before,finalMessages:final.results.length}));
  }
  await host.close();host=await startHost({root,upstream});
  for(const receipt of receipts){
   const row=(await projection(receipt.roomId)).find((j:any)=>j.originId===receipt.origin);
   assert.deepEqual(row.firstFinding,receipt.finding);assert.equal(row.results[0].messageId,receipt.final);
  }
  answer='被取消后不应交付这段文字。';
  const before=requests;
  const pending=await api.send({roomId:pilot.roomId,text:'核对附件说明并解释依据。'});
  await until(async()=>requests>before?true:undefined);
  const keep=await api.send({roomId:pilot.roomId,text:'继续',replyToMessageId:pending.messageId});
  assert(!(await projection(pilot.roomId)).some((job:any)=>job.originId===keep.messageId));
  const stop=await api.send({roomId:pilot.roomId,text:'先别发',replyToMessageId:pending.messageId});
  release();
  const stopped=await until(async()=>{const j=(await projection(pilot.roomId)).find((r:any)=>r.originId===pending.messageId);return j?.state==='stopped'?j:undefined;});
  assert.equal(stopped.results.length,0);assert.equal(requests,before+1);
  assert.ok(!(await f.upstream.messages(pilot.roomId,0,100)).messages.some((m:any)=>m.text===answer));
  const controls=async()=>(await api.conversationUpdates({roomId:pilot.roomId,tail:true})).work.stagedInputReceipts;
  assert.equal((await controls()).find((r:any)=>r.messageId===stop.messageId)?.status,'stop');
  await host.close();host=await startHost({root,upstream});
  assert.equal((await controls()).find((r:any)=>r.messageId===stop.messageId)?.status,'stop');
  answer='已接续原来的核对。';
  const resumeInput={roomId:pilot.roomId,id:'msg_'+randomBytes(16).toString('hex'),text:'继续'};
  const follow=await api.send(resumeInput);
  assert.equal((await controls()).find((r:any)=>r.messageId===follow.messageId)?.status,'resumed');
  await until(async()=>requests>before+1?true:undefined);
  assert.equal((await api.send(resumeInput)).messageId,follow.messageId);
  const extra=await api.send({roomId:pilot.roomId,text:'继续',replyToMessageId:stop.messageId});
  assert.equal((await controls()).find((r:any)=>r.messageId===extra.messageId)?.status,'continue');
  assert(prompts.at(-1)?.includes('核对附件说明并解释依据。'));
  release();
  const resumed=await until(async()=>(await projection(pilot.roomId)).find((j:any)=>j.trigger==='recovery'&&j.state==='delivered'));
  assert.equal(resumed.originId,pending.messageId);assert.equal(resumed.results.length,1);assert.equal(requests,before+2);
  const fresh=await api.send({roomId:pilot.roomId,text:'只回答一个数字：2 加 3 等于多少？'});
  await until(async()=>requests>before+2?true:undefined);
  answer='5';release();
  const freshJob=await until(async()=>(await projection(pilot.roomId)).find((j:any)=>j.originId===fresh.messageId&&j.state==='delivered'));
  assert.equal((await f.upstream.conversationMessage(pilot.roomId,freshJob.results[0].messageId)).message.text,'5');
  await api.pauseAll();
  const beforeNarrow=requests;
  const queued=await api.send({roomId:pilot.roomId,text:'核对材料 A 和 B。'});
  const narrowed=await api.send({roomId:pilot.roomId,text:'只查材料 A。',replyToMessageId:queued.messageId});
  const queue=await projection(pilot.roomId);
  assert.equal(queue.find((j:any)=>j.originId===queued.messageId).state,'stopped');
  assert.equal(queue.find((j:any)=>j.originId===narrowed.messageId).state,'queued');
  assert.equal(requests,beforeNarrow);
  answer='只核对材料 A。';await api.resumeAll();await until(async()=>requests>beforeNarrow?true:undefined);release();
  await until(async()=>(await projection(pilot.roomId)).find((j:any)=>j.originId===narrowed.messageId&&j.state==='delivered'));
  assert.equal(requests,beforeNarrow+1);
  const live=await api.send({roomId:pilot.roomId,text:'核查 A 和 B 并等候结果。'});
  await until(async()=>requests>beforeNarrow+1?true:undefined);
  const held=await api.send({roomId:pilot.roomId,text:'只查材料 A。',replyToMessageId:live.messageId});release();
  const frozen=await until(async()=>(await projection(pilot.roomId)).find((j:any)=>j.originId===live.messageId&&j.state==='stopped'));
  assert.equal(frozen.results.length,0);assert.equal(frozen.stagedInterruption,'narrow');
  assert(!(await projection(pilot.roomId)).some((j:any)=>j.originId===held.messageId));
  const heldContinue=await api.send({roomId:pilot.roomId,text:'继续',replyToMessageId:live.messageId});
  assert.equal((await controls()).find((r:any)=>r.messageId===heldContinue.messageId)?.status,'review');
  assert.equal(requests,beforeNarrow+2);
  await api.send({roomId:separate.roomId,text:'请等待核对编号。'});
  await until(async()=>requests===beforeNarrow+3?true:undefined);
  const plainStop=await api.send({roomId:separate.roomId,text:'先别发'});
  const separateView=(await api.conversationUpdates({roomId:separate.roomId,tail:true})).work;
  assert.equal(separateView.stagedInputReceipts.find((r:any)=>r.messageId===plainStop.messageId)?.status,'stop');
  const independent=await api.send({roomId:separate.roomId,text:'只回答一个数字：4 加 3 等于多少？'});
  await until(async()=>requests===beforeNarrow+4?true:undefined);
  answer='7';release();
  const independentJob=await until(async()=>(await projection(separate.roomId)).find((j:any)=>j.originId===independent.messageId&&j.state==='delivered'));
  assert.equal((await f.upstream.conversationMessage(separate.roomId,independentJob.results[0].messageId)).message.text,'7');
  await api.pauseAll();
  const finalCount=requests;
  const original=await api.send({roomId:pilot.roomId,text:'核对 A、B 和 C。'});
  const revised=await api.send({roomId:pilot.roomId,text:'只查 A 和 B。',replyToMessageId:original.messageId});
  const last=await api.send({roomId:pilot.roomId,text:'只查 A。',replyToMessageId:original.messageId});
  assert.equal((await projection(pilot.roomId)).find((j:any)=>j.originId===revised.messageId).state,'stopped');
  assert.equal((await projection(pilot.roomId)).find((j:any)=>j.originId===last.messageId).state,'queued');
  await api.send({roomId:pilot.roomId,text:'算了',replyToMessageId:original.messageId});
  assert.equal((await projection(pilot.roomId)).find((j:any)=>j.originId===last.messageId).state,'stopped');
  const concurrent=await api.send({roomId:pilot.roomId,text:'比较 A 和 B。'});
  await Promise.all(['只查 A。','停止'].map(text=>api.send({roomId:pilot.roomId,text,replyToMessageId:concurrent.messageId})));
  assert(!(await projection(pilot.roomId)).some((j:any)=>['queued','running','routing'].includes(j.state)));
  await api.resumeAll();
  assert.equal(requests,finalCount);
  const evidenceStore=new TeamStore(root);
  try{
   const source=new ConversationService(root,f.upstream,evidenceStore);
   const original=(await f.upstream.conversationMessage(pilot.roomId,receipts[1].origin)).message;
   assert.equal((await compareMessageAttachments(original,pilot.roomId,source))?.sameBytes,true);
   assert.equal(await compareMessageAttachments(original,baseline.roomId,source),undefined);
   assert.equal(await compareMessageAttachments({...original,attachmentView:true,sourceRef:{kind:'aimp_l0'}},pilot.roomId,source),undefined);
   assert.equal(await compareMessageAttachments({...original,sourceRef:{...original.sourceRef,intentHash:'invalid'}},pilot.roomId,source),undefined);
   await source.removeFile(pilot.roomId,receipts[1].finding.fileIds[0],'remove-test-input');
   assert.equal(await compareMessageAttachments(original,pilot.roomId,source),undefined);
  }finally{evidenceStore.close();}
 }finally{
  release();await host?.close();provider.closeAllConnections();await new Promise<void>(r=>provider.close(()=>r()));await f.close();
  for(const [key,value] of Object.entries({KTEAM_MODEL_CONFIG_DIR:oldConfig,KTEAM_STAGED_DELIVERY_ROOMS:oldPilot,KTEAM_RUNTIME_ENTRY:oldRuntime})){
   if(value===undefined)delete process.env[key];else process.env[key]=value;
  }
 }
});
