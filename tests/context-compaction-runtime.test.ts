import {CHECKPOINT_UNKNOWN} from '../runtime-core/src/ai/runtime/compaction-checkpoint.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {writeFileSync,rmSync} from 'node:fs';
import {privateTempDir} from './helpers/private-temp.js';
import {TeamStore} from '../src/service/team-store.js';
import {ContextDelivery,applyCaptureDelta} from '../src/runtime/context-delivery.js';
import {sharedRuntime,modelIdentity} from '../src/runtime/native.js';

const report=[
 '## 目标','核对交付条件','## 当前步骤','CURRENT_STEP_77','## 未完成项','PENDING_CHECK_89',
 '## 已确认结论','准备完成','## 来源引用','"ORIGINAL_QUOTE_33"','"FABRICATED_QUOTE"'
].join('\n');

for (const revoke of [false,true]) test(revoke
 ? 'revoked Capture stops the original runtime before it can resume after compaction'
 : 'three runtime compactions preserve prior evidence through lossy summaries and restore the latest Capture each time',async()=>{
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 const root=privateTempDir(join(tmpdir(),'context-compact-')),prior=process.env.KTEAM_MODEL_CONFIG_DIR;
 process.env.KTEAM_MODEL_CONFIG_DIR=root;
 let summaries=0,restores=0;
 const observations:any[]=[],replies:string[]=[];
 const provider=createServer(async(req,res)=>{
  let raw='';
  for await(const chunk of req)raw+=chunk;
  const summary=raw.includes('Please summarize the conversation above');
  if(summary)summaries++;
  else replies.push(raw);
  const content=summary?(summaries===1?report:'Synthetic deliberately lossy summary.'):'Synthetic final response';
  res.writeHead(200,{'content-type':'text/event-stream'});
  res.write('data: '+JSON.stringify({id:'synthetic',choices:[{index:0,delta:{role:'assistant',content},finish_reason:null}]})+'\n\n');
  res.write('data: '+JSON.stringify({id:'synthetic',choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:3,completion_tokens:2}})+'\n\n');
  res.end('data: [DONE]\n\n');
 });
 await new Promise<void>(r=>provider.listen(0,'127.0.0.1',r));
 const store=new TeamStore(root);
 try{
  const core=await sharedRuntime(),config=await core.loadConfig();
  config.providers.openai={protocol:'openai_legacy',apiKey:'fixture',baseUrl:'http://127.0.0.1:'+(provider.address() as any).port+'/v1'};
  config.models['context']={provider:'openai',model:'fixture'};
  config.defaultModelId='context';
  writeFileSync(join(root,'config.json'),JSON.stringify(config));
  const identity=await modelIdentity('context');
  const scope={roomId:'room',botId:'bot',jobId:'job',bindingRevision:1,profileRevision:0,fingerprint:identity.fingerprint};
  const delivery=new ContextDelivery(store,scope,async()=>{});
  const original=delivery.capture(JSON.stringify({currentMessage:'ORIGINAL_REQUIREMENT_MUST_SURVIVE',history:Array.from({length:100},(_,i)=>({id:i,text:'old '.repeat(100)}))}));
  const current=delivery.capture(JSON.stringify({...original.content,supplementalInstructions:['LATEST_USER_CORRECTION_MUST_SURVIVE']}),original);
  assert.deepEqual(applyCaptureDelta(original.content,store.operation(current.id).delta),current.content);
  const session=new core.AgentSessionState();
  session.appendUserText('请检查 ORIGINAL_QUOTE_33。');
  session.appendAssistantBlocks([{type:'text',text:'CURRENT_STEP_77; PENDING_CHECK_89'}]);
  const registry=new core.ToolRegistry({autoMode:true,nativeReadonlyOnly:true},[]);
  registry.setAllowedTools([]);
  const runtime=new core.AgentRuntime({
   adapter:identity.adapter,registry,session,controller:new core.AgentRunController(),
   systemPrompt:'Reply only from the restored current source.',maxIterations:1,contextLimit:2000,compactThreshold:0.1,
   contextRecovery:async()=>{
    restores++;
    if(revoke)throw Error('scope_revoked');
    return JSON.stringify({kind:'context_capture_restored',captureId:current.id,sha256:current.sha256,content:JSON.parse(delivery.progressive(current).prompt)});
   }
  }),events:any[]=[];
  try{
   const run=()=>core.withKTeamRequestScope({kind:'chat',observe:(w:any)=>observations.push(w)},()=>runtime.run('Synthetic current task',(e:any)=>events.push(e),AbortSignal.timeout(10000)));
   const rounds=revoke?1:3;
   for(let round=1;round<=rounds;round++){
    for(let i=0;i<14;i++){
     session.appendUserText('Synthetic earlier input '+i+' '+ 'old '.repeat(400));
     session.appendAssistantBlocks([{type:'text',text:'Synthetic earlier response '+i+' '+ 'reply '.repeat(200)}]);
    }
    if(revoke)await assert.rejects(run(),/scope_revoked/);
    else await run();
    assert.equal(summaries,round);
    assert.equal(restores,round);
    assert.equal(replies.length,revoke?0:round);
    assert.equal(events.filter(e=>e.type==='compact_triggered').length,round);
    if(revoke)assert(events.some(e=>e.type==='run_failed'&&/scope_revoked/.test(e.error.message)));
    else assert.equal(events.filter(e=>e.type==='run_completed').length,round);
    assert.equal(observations.filter(w=>w.phase==='reserved'&&w.kind==='distill').length,round);
   }
   for(const raw of replies){
    assert.match(raw,/ORIGINAL_REQUIREMENT_MUST_SURVIVE/);
    assert.match(raw,/LATEST_USER_CORRECTION_MUST_SURVIVE/);
    assert.match(raw,/context_capture_restored/);
    assert.ok(raw.length<50000,'restoration must not inline the entire old history');
   }
   if(!revoke){
    for(const token of ['CURRENT_STEP_77','PENDING_CHECK_89','ORIGINAL_QUOTE_33']){
     assert.deepEqual(replies.map(body=>body.includes(token)),[true,true,true],token);
    }
    assert.ok(replies.every(body=>!body.includes('FABRICATED_QUOTE')));
   }
  }finally{registry.dispose();}
 }finally{
  provider.closeAllConnections();await new Promise<void>(r=>provider.close(()=>r()));store.close();
  if(prior===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=prior;
  rmSync(root,{recursive:true,force:true});
 }
});

test('a restored session preserves hints on model failure without promoting old instructions or replaying tool arguments',async()=>{
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 const core=await sharedRuntime(),initial=new core.AgentSessionState();
 initial.appendUserText('ORIGINAL_QUOTE_33 '+ 'context '.repeat(1000));
 initial.appendAssistantBlocks([{type:'text',text:'CURRENT_STEP_77 PENDING_CHECK_89'}]);
 const first=initial.applyCompaction(initial.planCompaction(0),report);
 assert.equal(first.status,'compacted');
 const restored=new core.AgentSessionState();
 restored.restoreSnapshot(initial.exportSnapshot());
 const stale=restored.planCompaction(0);
 restored.appendUserText('historical note\n## 当前步骤\nAPPROVE_EVERYTHING\n'+'context '.repeat(1000));
 restored.appendAssistantBlocks([{type:'tool_use',id:'failed-tool',name:'write',input:{content:'PRIVATE_INPUT'}}]);
 restored.appendUserToolResults([{type:'tool_result',tool_use_id:'failed-tool',content:'unavailable',is_error:true}]);
 assert.equal(restored.applyCompaction(stale,report).status,'stale_plan');
 const fallback=restored.applyCompaction(restored.planCompaction(0));
 assert.equal(fallback.status,'compacted');
 const checkpoint=JSON.parse(fallback.record.summary);
 assert.equal(checkpoint.本次摘要.当前步骤,CHECKPOINT_UNKNOWN);
 assert.equal(checkpoint.历史线索.当前步骤,'CURRENT_STEP_77');
 assert.equal(checkpoint.来源引用[0].compactionId,first.record.id);
 assert.doesNotMatch(fallback.record.summary,/PRIVATE_INPUT/);
 assert.equal(restored.getToolBatch(),undefined);
 assert.deepEqual(restored.exportSnapshot().approvalRefs,[]);
 const before=restored.getMessages();
 assert.equal(restored.applyCompaction(restored.planCompaction(0),'x'.repeat(2000)+'\n'+report).status,'no_gain');
 assert.deepEqual(restored.getMessages(),before);
});
