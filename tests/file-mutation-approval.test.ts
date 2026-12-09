import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {createHarness} from '../src/runtime/harness.js';
import {modelIdentity,runtimeArtifactRevision,sharedRuntime} from '../src/runtime/native.js';
import {runtimeIntegrationRevision} from '../src/service/integration-settings.js';
import {TeamStore} from '../src/service/team-store.js';
import {ToolApprovals} from '../src/service/tool-approvals.js';
import {literalRemovalBatch} from '../src/service/terminal-access.js';
import {privateTempDir} from './helpers/private-temp.js';

test('file approvals persist only the exact member, path and operation',async()=>{
 const base=privateTempDir(join(tmpdir(),'kteam-file-approval-')),config=join(base,'config'),cwd=join(base,'work');
 mkdirSync(config,{mode:0o700});mkdirSync(cwd,{mode:0o700});
 process.env.KTEAM_MODEL_CONFIG_DIR=config;
 const store=new TeamStore(base);
 let approvals=new ToolApprovals(store),registry:any;
 try{
  const core=await sharedRuntime(),modelId='file-fixture';
  const models=await core.loadConfig();
  models.providers.fixture={protocol:'openai_legacy',baseUrl:'http://127.0.0.1:1/v1',apiKey:'fixture'};
  models.models[modelId]={provider:'fixture',model:modelId};await core.saveConfig(models);
  const {fingerprint:modelFingerprint}=await modelIdentity(modelId);
  const roomId='room',botId='member',jobId='job';
  let scope={roomId,botId,jobId,cwd,bindingRevision:1,profileRevision:1,permissionEpoch:0,modelId,modelFingerprint,deadline:Date.now()+60000};
  const job={roomId,activeBotId:botId,state:'running',task:{taskRef:'task'}};
  store.enqueue(jobId,roomId,'origin');store.save({...store.job(jobId),...job});
  const facts={index:0,permissionFingerprint:createHash('sha256').update(JSON.stringify(core.mergeRules(await core.loadSettings(cwd)))).digest('hex'),
   settingsRevision:await runtimeIntegrationRevision(),runtimeRevision:await runtimeArtifactRevision()};
  const guard=async()=>{};
  approvals.setDurableGuard(guard);
  let pending:any;
  const onWait=async(row:any)=>{pending=store.saveOperation({...row,handoffId:'fixture:'+row.id},row.revision);};
  const prepare=(batchId:string,name:string,input:Record<string,unknown>)=>approvals.prepareDurable(scope,name,input,{...facts,batchId},'prompt','write',onWait,guard);
  const decide=(decision:string)=>approvals.decide({id:pending.id,expectedHash:pending.hash,decision});
  const open=async()=>{
   registry?.dispose();
   const harness=await createHarness({workspace:cwd,permissions:{store:approvals.permissions,botId,bindingRevision:1},signal:AbortSignal.timeout(20000),assertCurrent:guard,onPrompt:async()=>assert.fail('unexpected confirmation')});
   registry=new core.ToolRegistry(harness.registryOptions,harness.tools);
   return harness.registryOptions.permissionManager;
  };
  const folder=join(cwd,'reports');
  mkdirSync(folder);
  const file=join(folder,'stage 3.md'),sibling=join(folder,'stage 4.md');
  writeFileSync(file,'original');writeFileSync(sibling,'different');
  const overwrite={file_path:file,content:'first replacement'};
  const remove={command:'rm -f -- "reports/stage 3.md"',workdir:cwd};
  const unlink={command:'unlink "reports/stage 3.md"',workdir:cwd};

  await assert.rejects(prepare('write','write',overwrite),core.isToolApprovalPause);
  assert.deepEqual(approvals.list(roomId)[0]?.fileMutation,{path:file,operation:'overwrite'});
  assert.equal(approvals.list(roomId)[0]?.directory,undefined);
  assert.equal(approvals.list(roomId)[0]?.canAlways,false);
  await assert.rejects(decide('allow_directory'),/tool_directory_changed/);
  await assert.rejects(approvals.decide({id:pending.id,expectedHash:pending.hash,decision:'allow_file'},undefined,{id:'mobile',epoch:1}),/mobile_approval_scope_forbidden/);

  // A previously queued directory-style card upgrades to a file card with a new hash.
  const prior=store.saveOperation({...pending,fileMutation:undefined,hash:'old-card'},pending.revision);
  store.save({...store.job(jobId),state:'waiting'});
  await approvals.reconcilePendingPolicy();
  pending=store.operation(prior.id);
  assert.notEqual(pending.hash,'old-card');
  assert.deepEqual(approvals.list(roomId)[0]?.fileMutation,{path:file,operation:'overwrite'});
  await decide('allow_file');
  store.save({...store.job(jobId),state:'running'});
  const stored=approvals.permissions.list().find(grant=>grant.kind==='file')!;
  assert.equal(stored.operation,'overwrite');assert.equal(stored.path,file);
  assert.equal(await prepare('write','write',overwrite),true);
  let permission=await open();
  if(process.platform!=='win32'&&existsSync('/usr/bin/shasum')){
   const checksumFile='10-stage3-module4-verification.md',checksumInput={command:'ls -l '+checksumFile+'; shasum -a 256 '+checksumFile,workdir:cwd};
   writeFileSync(join(cwd,checksumFile),'checksum fixture');
   assert.equal(await permission.check('bash',checksumInput),'allow');
   assert.match(await registry.executeTool('bash',checksumInput),new RegExp(createHash('sha256').update('checksum fixture').digest('hex')));
  }
  assert.match(await registry.executeTool('write',overwrite),/已写入/);
  approvals.finishDurable(jobId,'write',0,true);
  assert.match(await registry.executeTool('edit',{file_path:file,old_string:'first',new_string:'second'}),/已编辑/);
  assert.equal(readFileSync(file,'utf8'),'second replacement');
  assert.equal(await permission.check('write',{...overwrite,file_path:sibling}),'prompt');
  if(process.platform!=='win32'){
   assert.equal(await permission.check('bash',remove),'prompt');
   await assert.rejects(prepare('remove','bash',remove),core.isToolApprovalPause);
   const deleteCard=approvals.list(roomId).find(row=>row.id===pending.id)!;
   assert.deepEqual(deleteCard.fileMutation,{path:file,operation:'delete'});
   await decide('allow_file');
   assert.equal(await prepare('remove','bash',remove),true);
   assert.equal(await registry.executeTool('bash',remove),'');
   approvals.finishDurable(jobId,'remove',0,true);
   assert.equal(existsSync(file),false);
   writeFileSync(file,'recreated');
   assert.equal(await permission.check('bash',unlink),'allow');
   assert.equal(await registry.executeTool('bash',unlink),'');
   assert.equal(await registry.executeTool('bash',remove),'');
   assert.equal(existsSync(file),false);
   assert.equal(await permission.check('bash',{...remove,command:remove.command+'; rm "reports/stage 4.md"'}),'prompt');
   assert.equal(readFileSync(sibling,'utf8'),'different');
  }
  writeFileSync(file,'present again');
  approvals.close();approvals=new ToolApprovals(store);approvals.setDurableGuard(guard);
  permission=await open();
  assert.equal(await permission.check('write',overwrite),'allow');
  assert.equal(approvals.permissions.findFile('another-member',pending.fileMutation),undefined);
  renameSync(folder,join(cwd,'old-reports'));mkdirSync(folder);writeFileSync(file,'new directory');
  assert.equal(await permission.check('write',overwrite),'prompt');
  if(process.platform!=='win32'){
   rmSync(file);symlinkSync(join(cwd,'old-reports','stage 3.md'),file);
   assert.notEqual(await permission.check('bash',remove),'allow');
   assert.equal(readFileSync(file,'utf8'),'present again');
  }
  approvals.permissions.revoke({id:stored.id});
  scope={...scope,permissionEpoch:approvals.permissions.revision(scope)};
  assert.equal(approvals.permissions.list().some(grant=>grant.id===stored.id),false);
  assert.ok(scope.permissionEpoch>0);
 }finally{registry?.dispose();approvals.close();store.close();rmSync(base,{recursive:true,force:true});}
});

test('one approval deletes the listed directories and rejects a changed target',{skip:process.platform==='win32'},async()=>{
 const base=privateTempDir(join(tmpdir(),'kteam-batch-removal-')),cwd=join(base,'work');
 const config=join(base,'config'),previousConfig=process.env.KTEAM_MODEL_CONFIG_DIR;
 mkdirSync(config);mkdirSync(cwd);process.env.KTEAM_MODEL_CONFIG_DIR=config;
 const store=new TeamStore(base),approvals=new ToolApprovals(store);
 let registry:any,prompts=0;
 try{
  const scope={roomId:'room',botId:'member',jobId:'job',cwd},signal=AbortSignal.timeout(15000),guard=async()=>{};
  const harness=await createHarness({workspace:cwd,signal,assertCurrent:guard,onPrompt:async(name,input)=>{
   prompts++;
   return approvals.ask(scope,name,input,signal,guard);
  }});
  const core=await sharedRuntime();
  registry=new core.ToolRegistry(harness.registryOptions,harness.tools);
  const targets=['old bundle','old-cache'].map(name=>join(cwd,name)),keep=join(cwd,'keep');
  for(const target of [...targets,keep]){mkdirSync(target);writeFileSync(join(target,'item'),'fixture');}
  const input={workdir:cwd,command:'rm -rf -- "old bundle" old-cache'};
  for(const command of ['rm -rf old-* "old bundle"','find . -name old -delete','rm -rf old-cache ../sibling',
    'rm -rf old-cache "old bundle"; ls .','rm -rf old-cache "old bundle" "$(ls)"','rm -rf old-cache /'])
   assert.equal(literalRemovalBatch(command,cwd),undefined);
  const waitForCard=async()=>{
   while(!approvals.list(scope.roomId).length){signal.throwIfAborted();await new Promise(done=>setTimeout(done,10));}
   const cards=approvals.list(scope.roomId);
   assert.equal(cards.length,1);
   const [card]=cards;
   assert.equal(card!.removalBatchCount,2);
   assert.equal(card!.canAlways,false);
   assert.deepEqual(card!.operationFacts.map(fact=>fact.target),targets);
   return card!;
  };
  let run=registry.executeTool('bash',input);
  let card=await waitForCard();
  const changed=targets[0]!;
  renameSync(changed,join(cwd,'renamed'));
  mkdirSync(changed);
  await assert.rejects(approvals.decide({id:card.id,expectedHash:card.hash,decision:'allow_once'}),/tool_file_changed/);
  assert(targets.every(existsSync));
  await approvals.decide({id:card.id,expectedHash:card.hash,decision:'deny'});
  await run;
  run=registry.executeTool('bash',input);
  card=await waitForCard();
  assert.equal(prompts,2);
  await assert.rejects(approvals.decide({id:card.id,expectedHash:card.hash,decision:'allow_always'}),/tool_permission_once_required/);
  await approvals.decide({id:card.id,expectedHash:card.hash,decision:'allow_once'});
  assert.equal(await run,'');
  assert(targets.every(target=>!existsSync(target)));
  assert(existsSync(keep));
  const replay=await approvals.decide({id:card.id,expectedHash:card.hash,decision:'allow_once'});
  assert.equal(replay.reused,true);
  assert.equal(approvals.permissions.list().length,0);
 }finally{
  registry?.dispose();approvals.close();store.close();rmSync(base,{recursive:true,force:true});
  if(previousConfig===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previousConfig;
 }
});

test('scheduled approval budget and cleanup plans are not reset by retry or recovery',{skip:process.platform==='win32'},async()=>{
 const root=privateTempDir(join(tmpdir(),'kteam-approval-budget-'));
 const store=new TeamStore(root),approvals=new ToolApprovals(store);
 try{
  const core=await sharedRuntime();
  store.enqueue('scheduled','room','routine-event');
  store.save({...store.job('scheduled'),trigger:'routine'});
  store.enqueue('resumed','room','routine-event');
  store.save({...store.job('resumed'),trigger:'recovery',recoveryOf:'scheduled',routine:{id:'fixture'}});
  for(const item of ['a','b','c','d','e'])mkdirSync(join(root,item));
  const guard=async()=>{};
  const request=(jobId:string,batchId:string,command:string)=>approvals.prepareDurable({
   roomId:'room',botId:'member',jobId,cwd:root,bindingRevision:1,profileRevision:1,
  },'bash',{command,workdir:root},{batchId,index:0},'prompt','bash',guard,guard);
  await assert.rejects(request('scheduled','one','rm -rf -- a b'),core.isToolApprovalPause);
  assert.equal(await request('resumed','duplicate','rm -rf -- b a'),false);
  await assert.rejects(request('resumed','two','rm -rf -- c'),core.isToolApprovalPause);
  await assert.rejects(request('resumed','three','rm -rf -- d'),core.isToolApprovalPause);
  assert.equal(await request('resumed','four','rm -rf -- e'),false);
  assert.equal(store.operationsWithPrefix('tool-approval:').length,3);
  assert(['a','b','c','d','e'].every(item=>existsSync(join(root,item))));
 }finally{approvals.close();store.close();rmSync(root,{recursive:true,force:true});}
});
