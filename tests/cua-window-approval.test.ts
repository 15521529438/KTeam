import {parkApproval} from './helpers/approval-handoff.js';
import {toolLifecycle} from '../src/service/tool-lifecycle.js';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {existsSync,mkdirSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {test} from 'node:test';
import {mobileApprovalCard} from '../src/protocol/mobile-approval-card.js';
import {createHarness} from '../src/runtime/harness.js';
import {modelIdentity,runtimeArtifactRevision,sharedRuntime} from '../src/runtime/native.js';
import {runtimeIntegrationRevision} from '../src/service/integration-settings.js';
import {TeamStore} from '../src/service/team-store.js';
import {computerUseTool,computerWindowApplication} from '../src/service/tool-approval-policy.js';
import {ToolApprovals} from '../src/service/tool-approvals.js';
import {privateTempDir} from './helpers/private-temp.js';

test('one durable CUA decision covers window-local operations by this task and member', {skip:process.platform!=='darwin'},async()=>{
 const root=privateTempDir(join(tmpdir(),'kteam-cua-approval-')),config=join(root,'config');
 mkdirSync(config,{mode:0o700});
 process.env.KTEAM_MODEL_CONFIG_DIR=config;
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 writeFileSync(join(config,'integrations.json'),JSON.stringify({cua:{enabled:true,command:'cua-driver',args:['mcp']}}));
 const store=new TeamStore(root);
 let approvals=new ToolApprovals(store),registry:any;
 const target=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
 try{
  await once(target,'spawn');
  const core=await sharedRuntime(),modelId='window-fixture';
  const models=await core.loadConfig();
  models.providers.fixture={protocol:'openai_legacy',baseUrl:'http://127.0.0.1:1/v1',apiKey:'fixture'};
  models.models[modelId]={provider:'fixture',model:modelId};
  await core.saveConfig(models);
  const {fingerprint:modelFingerprint}=await modelIdentity(modelId);
  const roomId='room',botId='bot',jobId='job';
  const scope={roomId,botId,jobId,cwd:root,bindingRevision:1,profileRevision:1,permissionEpoch:0,modelId,modelFingerprint,deadline:Date.now()+60000};
  const task={taskRef:'task'};
  store.enqueue(jobId,roomId,'origin');
  const job={...store.job(jobId),activeBotId:botId,task,state:'running'};
  store.save(job);
  const guard=async()=>{};
  approvals.setDurableGuard(guard);
  const facts={
   index:0,permissionFingerprint:createHash('sha256').update(JSON.stringify(core.mergeRules(await core.loadSettings(root)))).digest('hex'),
   settingsRevision:await runtimeIntegrationRevision(),runtimeRevision:await runtimeArtifactRevision(),
  };
  const address={pid:target.pid!,window_id:'22546'};
  const capture={...address,action:'capture',query:'= "'};
  const captureWithApp={...capture,app:'ego lite',query:'kdhr'};
  const click={...address,action:'click',x:944,y:560};
  const scroll={...address,action:'scroll',x:100,y:200,direction:'down',pages:2};
  let prompted:any;
  const onWait=async(row:any)=>{
   const saved=store.operation(row.id);
   prompted=store.saveOperation({...saved,handoffId:'fixture:'+row.id},saved.revision);
  };
  const approvalFor=(batchId:string,input:Record<string,unknown>,variant:Partial<typeof scope>={},policy:Partial<typeof facts>={})=>
   approvals.prepareDurable({...scope,...variant},computerUseTool,input,{...facts,...policy,batchId},'prompt','write',onWait,guard);
  const decide=(decision:string)=>approvals.decide({id:prompted.id,expectedHash:prompted.hash,decision});

  await assert.rejects(approvalFor('one-shot',capture),core.isToolApprovalPause);
  await decide('allow_once');
  assert.equal(await approvalFor('one-shot',capture),true);
  approvals.finishDurable(jobId,'one-shot',0,true);
  await assert.rejects(approvalFor('window',captureWithApp),core.isToolApprovalPause);
  const original=approvals.list(roomId).find(item=>item.id===prompted.id)!;
  assert.equal(original.canAllowWindow,true);
  // Recreate the pending card written by the earlier build and verify upgrade
  // refreshes the offered choice, with no auto-approval and no stale hash.
  store.saveOperation({...prompted,windowApproval:undefined,highRisk:true,hash:'legacy-hash'},prompted.revision);
  store.save({...job,state:'waiting'});
  await approvals.reconcilePendingPolicy();
  prompted=store.operation(original.id);
  const row=approvals.list(roomId).find(item=>item.id===prompted.id)!;
  assert.equal(row.status,'pending');
  assert.notEqual(row.hash,'legacy-hash');
  assert.equal(row.canAllowWindow,true);
  assert.equal(row.canAlways,false);
  assert.notEqual(row.windowAppName,captureWithApp.app,'the model supplied label is not trusted');
  assert.deepEqual(mobileApprovalCard(row).decisions,['deny','allow_window']);
  await assert.rejects(approvals.decide({id:row.id,expectedHash:'legacy-hash',decision:'allow_once'}),/tool_approval_changed/);
  await assert.rejects(decide('allow_always'),/tool_permission_once_required/);
  await assert.rejects(decide('allow_application'),/tool_permission_once_required/);
  await decide('allow_window');
  assert.equal((await decide('allow_window')).reused,true);
  store.save(job);
  assert.equal(await approvalFor('window',captureWithApp),true);
  await assert.rejects(approvalFor('window',captureWithApp),/tool_approval_result_unknown/);
  approvals.finishDurable(jobId,'window',0,true);
  assert.equal(approvals.permissions.list().length,0);

  approvals.close();
  approvals=new ToolApprovals(store);
  approvals.setDurableGuard(guard);
  for(const input of [capture,click,scroll,{...address,action:'screenshot',app:'ego lite'}]){
   assert.equal(await approvalFor('repeat-'+input.action,input),true);
  }
  assert.equal(await approvalFor('repeat-with-app',captureWithApp),true);
  assert.equal(await approvalFor('explicit-defaults',{...click,delivery_mode:'background',button:'left',count:1}),true);

  const dispatches:Record<string,unknown>[]=[];
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=','base64');
  const harness=await createHarness({workspace:root,signal:AbortSignal.timeout(10000),assertCurrent:guard,onPrompt:async()=>assert.fail('unexpected interactive prompt')});
  const [tool]=harness.wrapTools([{
   permission:'write',definition:{name:computerUseTool,description:'isolated dispatch fixture',inputSchema:{type:'object'}},
   execute:async(input:Record<string,unknown>)=>{
    dispatches.push(input);
    if(typeof input.screenshot_out_file!=='string')return 'fixture';
    writeFileSync(input.screenshot_out_file,png);
    return JSON.stringify({ok:true,result:{images:[{filePath:input.screenshot_out_file}]}});
   },
  }]);
  registry=new core.ToolRegistry(harness.registryOptions,[tool]);
  await registry.executeTool(computerUseTool,{...click,app:'ego lite'},{
   signal:AbortSignal.timeout(10000),
   prepareToolApproval:({input,decision,permission}:any)=>approvals.prepareDurable(scope,computerUseTool,input,{...facts,batchId:'registry'},decision,permission,onWait,guard),
  });
  assert.deepEqual(dispatches,[{...click,scope:'window'}]);

  const incompleteField={...address,action:'set_value',app:'browser fixture',element_index:'371',value:'https://example.test/course'};
  // An index without its snapshot can never dispatch to the native driver.
  const invalidResult=await registry.executeTool(computerUseTool,incompleteField);
  assert.match(invalidResult,/missing required field: snapshot_id/);
  assert.match(await registry.executeTool(computerUseTool,{...address,action:'click',element_index:'1'}),/snapshot_id/);
  assert.equal(dispatches.length,1);
  assert.equal(await harness.registryOptions.permissionManager.check(computerUseTool,{
   ...incompleteField,snapshot_id:'s00000001',
  }),'prompt');
  // An older host parked this malformed call before the registry could reject it.
  await assert.rejects(approvalFor('legacy-field',incompleteField),core.isToolApprovalPause);
  const legacyFieldId=prompted.id;
  store.save({...job,state:'waiting'});
  await approvals.reconcilePendingPolicy();
  const retiredField=store.operation(legacyFieldId);
  assert.equal(retiredField.status,'denied');
  assert.equal(retiredField.decision,'policy_invalid_input');
  assert.equal(approvals.list(roomId).some(item=>item.id===legacyFieldId),false);
  store.save(job);
  const resumed=await registry.executeTool(computerUseTool,incompleteField,{
   signal:AbortSignal.timeout(10000),
   prepareToolApproval:()=>assert.fail('an invalid field request must never run through approval'),
  });
  assert.match(resumed,/snapshot_id/);
  assert.equal(dispatches.length,1);

  const other='other-job';
  store.enqueue(other,roomId,'other-origin');
  store.save({...store.job(other),activeBotId:botId,task,state:'running'});
  for(const [index,variant] of [{jobId:other},{botId:'other-bot'},{profileRevision:2},{bindingRevision:2}].entries()){
   await assert.rejects(approvalFor('scope-'+index,click,variant),core.isToolApprovalPause);
  }
  await assert.rejects(approvalFor('policy-change',click,{}, {settingsRevision:'changed'}),core.isToolApprovalPause);
  await assert.rejects(approvalFor('other-window',{...click,window_id:'22547'}),core.isToolApprovalPause);
  for(const [index,input] of [
   {...click,scope:'desktop'},{...click,delivery_mode:'foreground'},{...click,count:2},{...click,button:'right'},
   {...click,target:{kind:'desktop'}},{...click,element_token:'s00000001:1'},
   {action:'capture',app:'ego lite'},{...capture,app:123},{...click,x:undefined},{...scroll,x:undefined,y:undefined},{...capture,javascript:'return 1'},
   {...capture,screenshot_out_file:'output.png'},{...address,action:'type',text:'fixture'},{...address,action:'key',key:'Return'},
  ].entries()){
   await assert.rejects(approvalFor('unscoped-'+index,input),core.isToolApprovalPause);
   assert.equal(approvals.list(roomId).find(item=>item.id===prompted.id)?.canAllowWindow,false);
   await assert.rejects(decide('allow_window'),/tool_permission_once_required/);
  }
  assert.equal(await approvals.prepareDurable(scope,computerUseTool,click,{...facts,batchId:'denied'},'deny','write',onWait,guard),undefined);

  const replacement={...click,window_id:'22548'};
  await assert.rejects(approvalFor('failed-first',replacement),core.isToolApprovalPause);
  await decide('allow_window');
  assert.equal(await approvalFor('failed-first',replacement),true);
  approvals.finishDurable(jobId,'failed-first',0,false);
  await assert.rejects(approvalFor('after-failure',replacement),core.isToolApprovalPause);
  let trustedDevice=true;
  approvals.setApprovalDeviceGuard(()=>{if(!trustedDevice)throw Error('device_revoked');});
  const deviceTarget={...capture,window_id:'22550'};
  await assert.rejects(approvalFor('device-first',deviceTarget),core.isToolApprovalPause);
  await approvals.decide({id:prompted.id,expectedHash:prompted.hash,decision:'allow_window'},undefined,{id:'approved-device',epoch:1});
  assert.equal(await approvalFor('device-first',deviceTarget),true);
  approvals.finishDurable(jobId,'device-first',0,true);
  assert.equal(await approvalFor('device-repeat',deviceTarget),true);
  trustedDevice=false;
  await assert.rejects(approvalFor('device-revoked',deviceTarget),core.isToolApprovalPause);

  store.save({...job,task:{taskRef:'replaced-task'}});
  await assert.rejects(approvalFor('changed-task',click),core.isToolApprovalPause);
  store.save({...job,state:'stopped'});
  await assert.rejects(approvalFor('stopped-task',click),core.isToolApprovalPause);
  store.save(job);
  const expired=store.operation(row.id);
  const authorization={id:toolLifecycle(store,{id:row.id}).record.relatedAuthorizationId};
  const active=toolLifecycle(store,authorization).record;
  assert.equal(active.status,'active');
  assert.deepEqual(active.relatedApprovalIds,[row.id]);
  store.saveOperation({...expired,expiresAt:Date.now()-1},expired.revision);
  await assert.rejects(approvalFor('expired-window',click),core.isToolApprovalPause);
  const ended=toolLifecycle(store,authorization).record;
  assert.equal(ended.status,'expired');
  assert.deepEqual(ended.history.slice(0,-1),active.history);
  assert.equal(ended.history.at(-1)!.reason,'expired');
  assert.deepEqual(toolLifecycle(store,authorization).record,ended);
  const lease=store.operation(expired.id);
  store.saveOperation({...lease,expiresAt:Date.now()+60000},lease.revision);
  assert.deepEqual(toolLifecycle(store,authorization).record,ended);
  await assert.rejects(approvalFor('previously-expired-window',click),core.isToolApprovalPause);
  assert.equal(toolLifecycle(store,{id:row.id}).record.status,'allowed');

  // A pending field write written by the former policy must ask for the new
  // app scope. Its old single-step card and the earlier narrow consent cannot grant it.
  const field={...captureWithApp,action:'set_value',element_index:'371',snapshot_id:'s00000036',value:'fixture'};
  delete (field as Partial<typeof captureWithApp>).query;
  await assert.rejects(approvalFor('ego-field',field),core.isToolApprovalPause);
  const oldCard=prompted;
  parkApproval(store,oldCard.id);
  assert.equal(approvals.list(roomId).find(item=>item.id===oldCard.id)?.canAllowWindow,false);
  approvals.close();
  const egoLite={bundleId:'com.citrolabs.ego.lite',name:'ego lite'};
  const chrome={bundleId:'com.google.Chrome',name:'Google Chrome'};
  let application:typeof egoLite|undefined=egoLite;
  let restartedPid:number|undefined,signer='FIXTURE001';
  const appIdentity=(pid:number)=>pid===target.pid||pid===restartedPid?application??{name:'Unbundled fixture',bundleId:undefined}:computerWindowApplication(pid);
  const appSigning=(pid:number,bundleId:string,expected?:string)=>
   (pid===target.pid||pid===restartedPid)&&appIdentity(pid)?.bundleId===bundleId&&(!expected||expected===signer)?{bundleId,signer}:undefined;
  approvals=new ToolApprovals(store,appIdentity,appSigning);
  approvals.setDurableGuard(guard);
  store.save({...job,state:'waiting'});
  await approvals.reconcilePendingPolicy();
  prompted=store.operation(oldCard.id);
  assert.notEqual(prompted.hash,oldCard.hash);
  assert.equal(prompted.status,'pending');
  assert.equal(approvals.list(roomId).find(item=>item.id===oldCard.id)?.windowAppScope,true);
  await assert.rejects(approvals.decide({id:oldCard.id,expectedHash:oldCard.hash,decision:'allow_window'}),/tool_approval_changed/);
  await decide('allow_window');
  store.save(job);
  assert.equal(await approvalFor('ego-field',field),true);
  approvals.finishDurable(jobId,'ego-field',0,false); // e.g. a stale snapshot after Host restart
  const legacyAppGrant=store.operation(oldCard.id);
  store.saveOperation({...legacyAppGrant,windowApproval:{...legacyAppGrant.windowApproval,appBundleId:undefined,egoLite:true}},legacyAppGrant.revision);
  for(const [index,input] of [
   capture,click,scroll,{...address,action:'type',text:'fixture'},
   {...address,action:'key',key:'Return'},{...address,action:'key',key:'Return',delivery_mode:'foreground'},
   {...field,window_id:'22547',snapshot_id:'s00000037'},
   {...address,action:'set_value',element_token:'s00000038:2',value:'fixture'},
   {...address,action:'click',element_token:'s00000038:2'},
  ].entries())assert.equal(await approvalFor('ego-repeat-'+index,input),true);

  const sessionCapture={...captureWithApp,query:'地址和搜索栏',session:'kteam-sys-1'};
  const largerCapture={...sessionCapture,max_elements:1200,max_depth:15};
  const sessionField={...field,session:'different-session'};
  assert.equal(await harness.registryOptions.permissionManager.check(computerUseTool,{
   action:'list_windows',pid:address.pid,session:'kteam-sys-1',
  }),'allow');
  for(const [index,input] of [sessionCapture,sessionField,largerCapture].entries()){
   await registry.executeTool(computerUseTool,input,{
    signal:AbortSignal.timeout(10000),
    prepareToolApproval:({input,decision,permission}:any)=>approvals.prepareDurable(scope,computerUseTool,input,{...facts,batchId:'session-dispatch-'+index},decision,permission,onWait,guard),
   });
  }
  assert.deepEqual(dispatches.slice(1),[
   {...capture,query:'地址和搜索栏'},
   {...address,action:'set_value',element_index:'371',snapshot_id:'s00000036',value:'fixture'},
   {...capture,query:'地址和搜索栏',max_elements:1200,max_depth:15},
  ]);

  // Restore a capture the old policy parked for an already-authorized app.
  application=undefined;
  await assert.rejects(approvalFor('session-pending',largerCapture),core.isToolApprovalPause);
  const sessionPending=store.saveOperation({...prompted,windowApproval:undefined},prompted.revision);
  await assert.rejects(approvalFor('session-revoked',sessionCapture),core.isToolApprovalPause);
  const sessionRevoked=store.saveOperation({...prompted,windowApproval:undefined},prompted.revision);
  application=egoLite;
  store.save({...job,state:'waiting'});
  await approvals.reconcilePendingPolicy();
  assert.equal(store.operation(sessionPending.id).decision,'policy_cua_grant');
  assert.equal(store.operation(sessionPending.id).status,'allowed');
  assert.equal(store.operation(sessionPending.id).decidedAt,undefined);
  assert.equal(approvals.list(roomId).some(item=>item.id===sessionPending.id),false);
  store.save(job);
  assert.equal(await approvalFor('session-pending',largerCapture),true);
  approvals.finishDurable(jobId,'session-pending',0,true);
  await assert.rejects(approvalFor('session-pending',largerCapture),/tool_approval_result_unknown/);

  for(const [index,input] of [
   {...field,pid:process.pid},{...field,element_token:'s00000036:371'},
   {...field,snapshot_id:'bad'}, {...address,action:'key',key:'Return',scope:'desktop'},
   {...address,action:'key',key:'Return',target:{kind:'desktop'}},
   {...largerCapture,screenshot_out_file:'../outside.png'},{...largerCapture,javascript:'return 1'},
   {...click,debug_image_out:'outside.png'},
  ].entries()){
   await assert.rejects(approvalFor('ego-unscoped-'+index,input),core.isToolApprovalPause);
   assert.equal(approvals.list(roomId).find(item=>item.id===prompted.id)?.canAllowWindow,false);
  }
  await assert.rejects(approvalFor('ego-other-job',field,{jobId:other}),core.isToolApprovalPause);

  const pngPath=join(root,'exact-window.png');
  const outputRequest={...sessionCapture,action:'screenshot',screenshot_out_file:pngPath};
  const exportThroughRegistry=(input:Record<string,unknown>,batchId:string)=>registry.executeTool(computerUseTool,input,{
   signal:AbortSignal.timeout(10000),
   prepareToolApproval:({input,decision,permission}:any)=>approvals.prepareDurable(scope,computerUseTool,input,{...facts,batchId},decision,permission,onWait,guard),
  });
  const saved=JSON.parse(await exportThroughRegistry(outputRequest,'screenshot-export'));
  assert.equal(saved.screenshotPath,pngPath);
  assert.equal(saved.result.images[0].filePath,pngPath);
  assert.deepEqual(readFileSync(pngPath),png);
  const staged=String((dispatches.at(-1) as Record<string,unknown>).screenshot_out_file);
  assert.notEqual(staged,pngPath);
  assert.equal(existsSync(staged),false);
  assert.match(await exportThroughRegistry(outputRequest,'screenshot-existing'),/已存在/);
  const sibling=privateTempDir(join(tmpdir(),'kteam-cua-export-fence-'));
  try{
   symlinkSync(sibling,join(root,'linked'));
   const request={...outputRequest,screenshot_out_file:join(root,'linked','outside.png')};
   assert.match(await exportThroughRegistry(request,'screenshot-linked'),/forbidden|denied|directory_changed|权限不足/i);
   assert.equal(existsSync(join(sibling,'outside.png')),false);
  }finally{rmSync(sibling,{recursive:true,force:true});}

  const appGrant=store.operation(oldCard.id);
  store.saveOperation({...appGrant,expiresAt:Date.now()-1},appGrant.revision);
  await assert.rejects(approvalFor('session-revoked',sessionCapture),/tool_approval_changed/);
  assert.equal(store.operation(sessionRevoked.id).status,'allowed','the expired grant did not claim execution');
  // Another application prompts once under its real name, even with the
  // same caller-supplied app hint. Opening a different window keeps the grant.
  application=chrome;
  const chromeKey={...address,action:'key',app:'ego lite',key:'cmd+t',session:'kteam-sys-2'};
  await assert.rejects(approvalFor('chrome-first',chromeKey),core.isToolApprovalPause);
  const chromeCard=approvals.list(roomId).find(item=>item.id===prompted.id)!;
  assert.equal(chromeCard.windowAppScope,true);
  assert.equal(chromeCard.windowAppName,'Google Chrome');
  await decide('allow_window');
  assert.equal(await approvalFor('chrome-first',chromeKey),true);
  approvals.finishDurable(jobId,'chrome-first',0,true);
  assert.equal(await approvalFor('chrome-next-window',{...sessionCapture,window_id:'22588',max_elements:1200}),true);
  assert.equal(await approvalFor('chrome-next-input',{...field,window_id:'22588'}),true);

  const longJob='long-grant-job';
  store.enqueue(longJob,roomId,'long-grant-origin');
  store.save({...store.job(longJob),activeBotId:botId,task,state:'running'});
  await assert.rejects(approvalFor('persistent-followup',chromeKey,{jobId:other}),core.isToolApprovalPause);
  const waitingChrome=prompted.id;
  store.save({...store.job(other),state:'waiting'});
  await assert.rejects(approvalFor('chrome-long',chromeKey,{jobId:longJob}),core.isToolApprovalPause);
  const longCard=approvals.list(roomId).find(item=>item.id===prompted.id)!;
  assert.equal(longCard.canAlwaysApplication,true);
  await assert.rejects(approvals.decide({id:longCard.id,expectedHash:longCard.hash,decision:'allow_application'},undefined,{id:'approved-device',epoch:1}),/mobile_approval_scope_forbidden/);
  await decide('allow_application');
  assert.equal((await decide('allow_application')).reused,true);
  const permanent=approvals.permissions.list().find(grant=>grant.kind==='application')!;
  assert.equal(permanent.appName,'Google Chrome');
  assert.equal(store.operation(waitingChrome).applicationGrantId,permanent.id);
  assert.equal(store.operation(waitingChrome).status,'allowed');
  assert.equal(await approvalFor('chrome-long',chromeKey,{jobId:longJob}),true);
  approvals.finishDurable(longJob,'chrome-long',0,false);
  approvals.close();
  approvals=new ToolApprovals(store,appIdentity,appSigning);
  approvals.setDurableGuard(guard);
  const restarted=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
  try{
   await once(restarted,'spawn');
   restartedPid=restarted.pid!;
   const restartedChrome={...chromeKey,pid:restartedPid,window_id:'22599'};
   assert.equal(await approvalFor('chrome-reopened',restartedChrome),true);
   signer='REPLACED01';
   await assert.rejects(approvalFor('chrome-different-publisher',restartedChrome),core.isToolApprovalPause);
   signer='FIXTURE001';
   store.save({...store.job(other),state:'running'});
   approvals.permissions.revoke({id:permanent.id});
   assert.equal(approvals.permissions.list().some(grant=>grant.id===permanent.id),false);
   assert.ok(approvals.permissions.revision(scope)>0);
   await assert.rejects(approvalFor('persistent-followup',chromeKey,{jobId:other}),/tool_approval_changed/);
   await assert.rejects(approvalFor('chrome-revoked',restartedChrome),core.isToolApprovalPause);
  }finally{const exit=once(restarted,'exit');restarted.kill();await exit;}
  approvals.close();
  approvals=new ToolApprovals(store);
  approvals.setDurableGuard(guard);

  const stale={...capture,window_id:'22549'};
  await assert.rejects(approvalFor('stale',stale),core.isToolApprovalPause);
  const exit=once(target,'exit');target.kill();await exit;
  await assert.rejects(decide('allow_window'),/tool_approval_changed/);
  await assert.rejects(approvalFor('after-exit',click),core.isToolApprovalPause);
 }finally{
  if(target.exitCode===null&&target.signalCode===null){const exit=once(target,'exit');target.kill();await exit;}
  registry?.dispose();approvals.close();store.close();rmSync(root,{recursive:true,force:true});
 }
});
