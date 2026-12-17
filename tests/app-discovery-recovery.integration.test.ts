import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {spacePythonFiles} from '../src/service/space-python-files.js';
import {createHarness} from '../src/runtime/harness.js';
import {modelIdentity,runtimeArtifactRevision,sharedRuntime} from '../src/runtime/native.js';
import {CollaborationService,LOCAL_HUMAN} from '../src/service/collaboration.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {runtimeIntegrationRevision} from '../src/service/integration-settings.js';
import {defaultWorkspaceRoot,effectiveWorkspace} from '../src/service/kteam-space.js';
import {PrivateConversations} from '../src/service/private-conversations.js';
import {TeamStore} from '../src/service/team-store.js';
import {ToolApprovals} from '../src/service/tool-approvals.js';
import {WorkHandoffs} from '../src/service/work-handoffs.js';
import {realUpstreams} from './helpers/real-upstreams.js';

const discovery='lsof -a -p 2345 -U 2>/dev/null | head; echo ---; plutil -p "/Applications/Notes Helper.app/Contents/Info.plist" 2>/dev/null | grep -i -E "url|bundleidentifier|NSApple" | head -20; echo ---; sdef "/Applications/Notes Helper.app" 2>&1 | head -60';

test('upgrading a parked Space app discovery returns it for replanning without executing or granting the shell request',
 {skip:process.platform!=='darwin'},async()=>{
 const up=await realUpstreams(),store=new TeamStore(up.root),models=join(up.root,'models');
 const previous=process.env.KTEAM_MODEL_CONFIG_DIR;
 let approvals=new ToolApprovals(store),chats:PrivateConversations|undefined;
 try{
  mkdirSync(models,{mode:0o700});
  process.env.KTEAM_MODEL_CONFIG_DIR=models;
  writeFileSync(join(models,'integrations.json'),JSON.stringify({cua:{enabled:true,command:'cua-driver',args:['mcp']}}));
  const core=await sharedRuntime(),config=await core.loadConfig(),modelId='discovery-fixture';
  config.providers.fixture={protocol:'openai_legacy',apiKey:'fixture',baseUrl:'http://127.0.0.1:1/v1'};
  config.models[modelId]={provider:'fixture',model:modelId};
  writeFileSync(join(models,'config.json'),JSON.stringify(config),{mode:0o600});
  const coordinator=new TeamCoordinator(up.upstream,store,1,{catalog:async()=>({defaultModelId:modelId}),identity:modelIdentity});
  const {bot,roomId}=await coordinator.createMember({name:'应用查询验收员',modelId,requestId:'discovery'},{requestSource:'user'});
  const botId=bot.id,binding=store.binding(botId)!,cwd=effectiveWorkspace(store,botId,roomId);
  const space=defaultWorkspaceRoot(store,cwd);
  assert.ok(space);
  const marker=join(cwd,'keep.txt');
  writeFileSync(marker,'untouched');
  chats=new PrivateConversations(up.upstream,store,coordinator,()=>{});
  const handoffs=new WorkHandoffs(up.upstream,store,coordinator,chats,async()=>{},()=>{});
  const guard=async()=>{await coordinator.guardConversation(roomId);};
  const signal=AbortSignal.timeout(60000);
  const actor={botId,cwd,bindingRevision:binding.revision};
  const fingerprint=createHash('sha256').update(JSON.stringify(core.mergeRules(await core.loadSettings(cwd)))).digest('hex');
  const settingsRevision=await runtimeIntegrationRevision();
  const park=async(id:string,command:string,customAsk=false)=>{
   const sent=await new CollaborationService(up.upstream).send({
    aimp:'1.0',id:'msg_'+id.repeat(32),room_id:roomId,thread_id:'discovery',from:LOCAL_HUMAN,to:[],mentions:[],
    ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'检查应用状态 '+id,
   });
   const jobId='discovery-'+id;
   store.enqueue(jobId,roomId,String(sent.messageId));
   const job=store.job(jobId);
   job.state='running';store.save(job);
   const scope={...actor,roomId,jobId,sessionCwd:cwd,modelId,modelFingerprint:binding.fingerprint,
    permissionEpoch:approvals.permissions.revision(actor),deadline:Date.now()+60000};
   const facts={batchId:'prior-'+id,index:0,permissionFingerprint:fingerprint,settingsRevision,runtimeRevision:'prior-policy',customAsk};
   const input={command,workdir:cwd};
   await assert.rejects(approvals.prepareDurable(scope,'bash',input,facts,'prompt','command',row=>handoffs.waitForApproval({
    roomId,botId,jobId,originId:job.originId,admission:{},signal,assertCurrent:guard,
   },job,row),guard),core.isToolApprovalPause);
   job.state='waiting';store.save(job);
   const approvalId=job.handoffWait.approvalId;
   assert.equal(store.operation(approvalId).status,'pending');
   return {approvalId,job,scope,input,facts};
  };

  const original=await park('a',discovery);
  const script="python3 - <<'PY'\nprint(open('keep.txt').read())\nPY";
  const reader=spacePythonFiles(script,cwd)?await park('e',script):undefined;
  const changed=reader?await park('f',script):undefined;
  const controls=[await park('b','npm run inspect'),await park('c',discovery+'; rm -f keep.txt'),await park('d',discovery,true)];
  approvals.close();
  approvals=new ToolApprovals(store);
  approvals.setDurableGuard(row=>handoffs.guardApproval(row));
  approvals.setPolicyScope(async row=>({defaultWorkspaceRoot:defaultWorkspaceRoot(store,row.sessionCwd)}));
  await approvals.reconcileRuntimeVersion();
  const {approvalId,job,scope,input,facts}=original;
  const reviewed=store.operation(approvalId);
  assert.equal(reviewed.status,'denied');
  assert.equal(reviewed.decision,'policy_replan');
  assert.equal(reviewed.policyReviewRevision,await runtimeArtifactRevision());
  assert.equal(approvals.recent(roomId,20,true).find(row=>row.id===approvalId)?.policyDeferred,true);
  for(const control of controls){
   const row=store.operation(control.approvalId);
   assert.equal(row.status,'cancelled',control.facts.batchId);
   assert.equal(row.reason,'runtime_changed_before_execution');
  }
  await approvals.reconcileRuntimeVersion();
  assert.equal(store.operation(approvalId).revision,reviewed.revision);
  assert.equal(approvals.list().length,0);
  assert.deepEqual(approvals.permissions.list(),[]);

  const wait=store.operation(job.currentHandoffId);
  store.saveOperation({...wait,status:'returned'},wait.revision);
  job.state='running';store.save(job);
  const harness=await createHarness({workspace:cwd,defaultWorkspaceRoot:space,permissions:{store:approvals.permissions,...actor},signal,assertCurrent:guard});
  const decision=await harness.registryOptions.permissionManager.check('bash',input);
  assert.equal(decision,'deny');
  assert.equal(await approvals.prepareDurable(scope,'bash',input,{...facts,runtimeRevision:await runtimeArtifactRevision()},
   decision,'command',async()=>assert.fail('recovery must not create another approval'),guard),false);
  assert.equal(store.operation(approvalId).revision,reviewed.revision);
  assert.equal(store.operationsWithPrefix('tool-approval:').length,reader?6:4);
  if(reader&&changed){
   for(const entry of [reader,changed]){
    const row=store.operation(entry.approvalId);
    assert.equal(row.decision,'policy_allow');
    assert.match(row.spaceReceipt,/^[a-f0-9]{64}$/);
    const handoff=store.operation(entry.job.currentHandoffId);
    store.saveOperation({...handoff,status:'returned'},handoff.revision);
    entry.job.state='running';store.save(entry.job);
    if(entry===changed)writeFileSync(marker,'updated file');
    assert.equal(await harness.registryOptions.permissionManager.check('bash',entry.input),'allow');
    const resumed=approvals.prepareDurable(entry.scope,'bash',entry.input,{...entry.facts,runtimeRevision:await runtimeArtifactRevision(),
     spaceReceipt:harness.spaceReceipt(script,cwd)},'allow','command',async()=>assert.fail('unexpected prompt'),guard);
    if(entry===changed)await assert.rejects(resumed,/tool_file_changed/);
    else assert.equal(await resumed,true);
   }
  }
  assert.deepEqual(approvals.permissions.list(),[]);
  assert.equal(readFileSync(marker,'utf8'),reader?'updated file':'untouched');
 }finally{
  approvals.close();chats?.close();store.close();
  if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previous;
  await up.close();
 }
});
