import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {createHarness} from '../src/runtime/harness.js';
import {modelIdentity,runtimeArtifactRevision,sharedRuntime} from '../src/runtime/native.js';
import {runtimeIntegrationRevision} from '../src/service/integration-settings.js';
import {assignedManagedWorkspace,effectiveWorkspace} from '../src/service/kteam-space.js';
import {TeamStore} from '../src/service/team-store.js';
import {ToolApprovals} from '../src/service/tool-approvals.js';
import {privateTempDir} from './helpers/private-temp.js';

test('a member creates files in its assigned workspace without prompting or overwriting a raced target',async()=>{
 const base=privateTempDir(join(tmpdir(),'kteam-managed-create-')),state=join(base,'state'),config=join(base,'config');
 mkdirSync(state,{mode:0o700});mkdirSync(config,{mode:0o700});
 process.env.KTEAM_MODEL_CONFIG_DIR=config;
 const store=new TeamStore(state),approvals=new ToolApprovals(store);
 let registry:any;
 try{
  const core=await sharedRuntime(),modelId='managed-fixture';
  const models=await core.loadConfig();
  models.providers.fixture={protocol:'openai_legacy',baseUrl:'http://127.0.0.1:1/v1',apiKey:'fixture'};
  models.models[modelId]={provider:'fixture',model:modelId};await core.saveConfig(models);
  const {fingerprint:modelFingerprint}=await modelIdentity(modelId);
  const roomId='room',botId='member',jobId='job';
  assert.equal(assignedManagedWorkspace(store,botId,roomId),undefined);
  const cwd=effectiveWorkspace(store,botId,roomId);
  assert.equal(assignedManagedWorkspace(store,botId,roomId),cwd);
  assert.equal(assignedManagedWorkspace(store,botId,roomId,cwd),undefined);
  assert.equal(assignedManagedWorkspace(store,'other-member',roomId),undefined);
  const guard=async()=>{};
  store.enqueue(jobId,roomId,'origin');
  const job={...store.job(jobId),activeBotId:botId,state:'running',task:{taskRef:'task'}};
  store.save(job);
  const scope={roomId,botId,jobId,cwd,bindingRevision:1,profileRevision:1,permissionEpoch:0,modelId,modelFingerprint,deadline:Date.now()+60000};
  const facts={index:0,batchId:'legacy-write',permissionFingerprint:createHash('sha256').update(JSON.stringify(core.mergeRules(await core.loadSettings(cwd)))).digest('hex'),
   settingsRevision:await runtimeIntegrationRevision(),runtimeRevision:await runtimeArtifactRevision()};
  approvals.setDurableGuard(guard);
  const previous={file_path:join(cwd,'old-card.txt'),content:'restored'};
  let parked:any;
  await assert.rejects(approvals.prepareDurable(scope,'write',previous,facts,'prompt','write',async row=>{
   parked=store.saveOperation({...row,handoffId:'fixture:'+row.id},row.revision);
  },guard),core.isToolApprovalPause);
  assert.equal(parked.resource.version,'missing');
  store.save({...job,state:'waiting'});
  approvals.setPolicyScope(async()=>({managedCreateWorkspace:cwd}));
  await approvals.reconcilePendingPolicy();
  assert.equal(store.operation(parked.id).decision,'policy_managed_create');
  assert.equal(approvals.list(roomId).length,0);
  store.save(job);

  let prompts=0,handoffAttempts=0,shouldRace=false;
  const raced=join(cwd,'raced.txt');
  const harness=await createHarness({workspace:cwd,managedCreateWorkspace:cwd,signal:AbortSignal.timeout(20000),assertCurrent:guard,
   onPrompt:async()=>{prompts++;return false;},onTool:event=>{
    if(shouldRace&&event.name==='write'&&event.state==='running'){
     shouldRace=false;writeFileSync(raced,'arrived first',{flag:'wx'});
    }
   }});
  registry=new core.ToolRegistry(harness.registryOptions,harness.tools);
  const execute=(name:string,request:Record<string,unknown>,batchId:string)=>registry.executeTool(name,request,{
   toolInvocationId:batchId,
   prepareToolApproval:({input,decision,permission}:any)=>approvals.prepareDurable({...scope,managedCreateWorkspace:cwd},name,input,{...facts,batchId},decision,permission,async()=>{handoffAttempts++;},guard),
  });
  assert.match(await execute('write',previous,facts.batchId),/已写入/);
  assert.equal(readFileSync(previous.file_path,'utf8'),'restored');
  approvals.finishDurable(jobId,facts.batchId,0,true);
  const nested=join(cwd,'reports','fresh.md');
  assert.match(await execute('write',{file_path:nested,content:'new report'},'fresh'),/已写入/);
  assert.equal(readFileSync(nested,'utf8'),'new report');
  assert.equal(prompts,0);
  assert.equal(handoffAttempts,0);
  assert.equal(await harness.registryOptions.permissionManager.check('write',{file_path:nested,content:'changed'}),'prompt');
  shouldRace=true;
  assert.match(await execute('write',{file_path:raced,content:'attempted replacement'},'race'),/Error:/);
  assert.equal(readFileSync(raced,'utf8'),'arrived first');
  const outside=join(base,'outside');mkdirSync(outside);
  if(process.platform!=='win32'){
   symlinkSync(outside,join(cwd,'linked'));
   assert.match(await execute('write',{file_path:join(cwd,'linked','escaped.txt'),content:'blocked'},'link'),/Error:/);
   assert.equal(existsSync(join(outside,'escaped.txt')),false);
  }
 }finally{registry?.dispose();approvals.close();store.close();rmSync(base,{recursive:true,force:true});}
});
