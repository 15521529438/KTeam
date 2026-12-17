import {privateTempDir as mkdtempSync} from './helpers/private-temp.js';
import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {realpathSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {sharedRuntime} from '../src/runtime/native.js';
// A session write also registers its directory. Keep this suite's registry lock
// independent of the live profile and of concurrent approval/restart tests.
const priorConfig=process.env.KTEAM_MODEL_CONFIG_DIR;
let config:string;
before(()=>{
 config=mkdtempSync(join(tmpdir(),'kteam-batch-config-'));
 process.env.KTEAM_MODEL_CONFIG_DIR=config;
});
after(()=>{
 if(priorConfig===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;
 else process.env.KTEAM_MODEL_CONFIG_DIR=priorConfig;
 if(config)rmSync(config,{recursive:true,force:true});
});
test('original SessionStore preserves a partial tool batch and rejects malformed cached results without granting permission',async()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'kteam-tool-batch-'))),core=await sharedRuntime();
 try{const session=new core.AgentSessionState();session.restoreSnapshot({...session.exportSnapshot(),sessionId:'batch-fixture',cwd:root});const calls=[{type:'tool_use',id:'first',name:'write',input:{file_path:'proof',content:'synthetic'}},{type:'tool_use',id:'second',name:'edit',input:{file_path:'proof',old_string:'synthetic',new_string:'reviewed'}}];session.appendUserText('synthetic request');session.appendAssistantBlocks(calls);const pending={version:1,id:'batch_'+'a'.repeat(32),ownerId:'original-job',calls,results:[{type:'tool_result',tool_use_id:'first',content:'first actual result'}],state:'waiting_approval',approvalId:'tool-approval:fixture'};session.setToolBatch(pending);const store=new core.FileSessionStore(join(root,'sessions'));await store.save(session.exportSnapshot());const restored=new core.AgentSessionState();restored.restoreSnapshot(await store.load('batch-fixture'));assert.deepEqual(restored.getToolBatch(),pending);assert.equal(core.toolBatchCompletedCount(restored.getToolBatch()),1);const copy=restored.getToolBatch();copy.results[0].content='forged';assert.equal(restored.getToolBatch().results[0].content,'first actual result');assert.throws(()=>restored.setToolBatch({...pending,results:[{type:'tool_result',tool_use_id:'second',content:'out of order'}]}),/tool_batch_checkpoint_invalid/);assert.throws(()=>restored.restoreSnapshot({...restored.exportSnapshot(),toolBatch:{...pending,calls:[calls[0],calls[0]]}}),/tool_batch_checkpoint_invalid/);assert.equal(core.isToolApprovalPause({message:'tool_approval_waiting',approvalId:'tool-approval:fixture'}),false);assert.equal(core.isToolApprovalPause(core.toolApprovalPause('tool-approval:fixture')),true);
 }finally{rmSync(root,{recursive:true,force:true});}
});
for(const approved of [true,false])test(`original runtime resumes only the unexecuted suffix after a durable ${approved?'allow':'deny'} and does not rerun permission hooks before review`,async()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'kteam-tool-resume-'))),core=await sharedRuntime();let first=0,second=0,requests=0,hooks=0,livePrompts=0,granted:boolean|undefined;
 const calls=[{type:'tool_use',id:'first',name:'fixture_first',input:{}},{type:'tool_use',id:'second',name:'fixture_second',input:{}}],store=new core.FileSessionStore(join(root,'sessions'));
 const tools=[{permission:'safe',definition:{name:'fixture_first',description:'fixture',inputSchema:{type:'object'}},async execute(_input:any,context:any){assert.equal(context.prepareToolApproval,undefined);first++;return 'ACTUAL_FIRST_RESULT';}},{permission:'confirm',definition:{name:'fixture_second',description:'fixture',inputSchema:{type:'object'}},async execute(_input:any,context:any){assert.equal(context.prepareToolApproval,undefined);second++;return 'ACTUAL_SECOND_RESULT';}}];
 const registry=new core.ToolRegistry({onPrompt:async()=>{livePrompts++;return true;},hooksRunner:{async runHooks(name:string){if(name==='PermissionRequest'){hooks++;return {decision:'allow'};}},async runPreHooks(){return {ok:true};},async runPostHooks(){return [];} }},tools);
 const adapter={getModelName:()=> 'fixture',getModelPolicy:()=>({contextLimit:200000}),async*stream(){requests++;if(requests===1){for(const call of calls)yield call;}else yield {type:'text',delta:'SYNTHETIC_FINAL'};yield {type:'done'};}};
 const port={ownerId:'original-job',async prepare(value:any){if(value.name==='fixture_second'&&value.decision==='prompt'){if(granted===undefined)throw core.toolApprovalPause('tool-approval:fixture');return granted;}return undefined;}};
 let session=new core.AgentSessionState();session.restoreSnapshot({...session.exportSnapshot(),sessionId:'batch-resume',cwd:root});
 const open=()=>new core.AgentRuntime({toolApprovalPort:port,adapter,registry,session,controller:new core.AgentRunController(),systemPrompt:'fixture',checkpoint:()=>store.save(session.exportSnapshot()),maxIterations:3});
 try{const events:any[]=[];await open().run('ORIGINAL_INPUT',(event:any)=>events.push(event));assert.equal(first,1,JSON.stringify(session.getMessages()));assert.equal(second,0);assert.equal(hooks,0);assert.equal(requests,1);assert.ok(events.some(event=>event.type==='run_suspended'));const saved=await store.load('batch-resume');assert.equal(saved.toolBatch.results[0].content,'ACTUAL_FIRST_RESULT');session=new core.AgentSessionState();session.restoreSnapshot(saved);granted=approved;const resumed:any[]=[];await open().run('MUST_NOT_APPEND_ANOTHER_USER_TURN',(event:any)=>resumed.push(event));assert.equal(first,1);assert.equal(second,approved?1:0);assert.equal(hooks,approved?1:0);assert.equal(livePrompts,0);assert.equal(requests,2);assert.equal(session.getToolBatch(),undefined);const history=JSON.stringify(session.getMessages());assert.doesNotMatch(history,/MUST_NOT_APPEND/);assert.match(history,/ACTUAL_FIRST_RESULT/);assert.match(history,approved?/ACTUAL_SECOND_RESULT/:/权限不足/);assert.equal(resumed.some(event=>event.type==='tool_started'&&event.toolName==='fixture_first'),false);
 }finally{registry.dispose();rmSync(root,{recursive:true,force:true});}
});
for(const failure of ['checkpoint','receipt'])test(`an actual completed tool remains frozen after a failed ${failure}, preserving its result without replay`,async()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'kteam-tool-unknown-'))),core=await sharedRuntime();
 let effects=0,requests=0;const session=new core.AgentSessionState();session.restoreSnapshot({...session.exportSnapshot(),sessionId:'unknown-batch',cwd:root});
 const store=new core.FileSessionStore(join(root,'sessions')),registry=new core.ToolRegistry({},[{permission:'safe',definition:{name:'fixture_effect',description:'synthetic observable counter',inputSchema:{type:'object'}},async execute(){effects++;return 'ACTUAL_COMMITTED_RESULT';}}]);
 const adapter={getModelName:()=> 'fixture',getModelPolicy:()=>({contextLimit:200000}),async*stream(){requests++;yield {type:'tool_use',id:'effect',name:'fixture_effect',input:{}};yield {type:'done'};}};
 const port={ownerId:'original-job',async prepare(){return undefined;},async finished(){if(failure==='receipt')throw Error('synthetic_receipt_loss');}};
 const open=(state:any)=>new core.AgentRuntime({toolApprovalPort:port,adapter,registry,session:state,controller:new core.AgentRunController(),systemPrompt:'fixture',checkpoint:async()=>{if(failure==='checkpoint'&&state.getToolBatch()?.results.length)throw Error('synthetic_checkpoint_loss');await store.save(state.exportSnapshot());},maxIterations:2});
 try{
  await assert.rejects(open(session).run('one actual effect',()=>{}),/synthetic_(checkpoint|receipt)_loss/);
  assert.equal(effects,1);assert.equal(session.getToolBatch().results[0].content,'ACTUAL_COMMITTED_RESULT');
  await store.save(session.exportSnapshot());const restored=new core.AgentSessionState();restored.restoreSnapshot(await store.load('unknown-batch'));
  await assert.rejects(open(restored).run('must not retry',()=>{}),/tool_batch_execution_unknown/);assert.equal(effects,1);assert.equal(requests,1);
 }finally{registry.dispose();rmSync(root,{recursive:true,force:true});}
});
