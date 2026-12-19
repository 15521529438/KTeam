import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {randomUUID,sign,generateKeyPairSync} from 'node:crypto';
import {mkdirSync,readdirSync,symlinkSync,renameSync,unlinkSync,readFileSync,linkSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {networkInterfaces} from 'node:os';
import {join,resolve} from 'node:path';
import {realUpstreams} from './helpers/real-upstreams.js';
import {mobileClient} from './helpers/mobile-client.js';
import {mobilePairConfirmation} from '../src/protocol/mobile-pairing.js';
import {KTeamError} from '../src/errors.js';
import {TeamStore} from '../src/service/team-store.js';
import {agentAddress,LOCAL_HUMAN} from '../src/service/collaboration.js';
import {ProjectReview} from '../src/service/project-review.js';
import {sharedRuntime,modelIdentity} from '../src/runtime/native.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {initConfig} from '../src/service/config.js';
import {hostRequest} from '../src/service/client.js';
import {startHost} from '../src/service/server.js';
import {createDesktopAPI} from '../desktop/semantic-api.js';
import {SharedDesktopClient} from '../src/service/shared-client.js';
import {privateSharedEndpoint,SharedDevices,sharedPairStatement,sharedRequestStatement} from '../src/service/shared-devices.js';
import {SharedGateway} from '../src/service/shared-gateway.js';
import {SharedArtifactWork} from '../src/service/shared-artifact-work.js';
import {ConversationService} from '../src/service/conversation.js';
import {auditText,capability,normalizeMode,normalizeText,workRoute,sha256,stamp,receiptStatement,validateBlock} from '../src/service/shared-artifact-contract.js';
import {initializeSpace,spaceSettings} from '../src/service/kteam-space.js';
import {generatedFileBytes,generatedFilePath,captureGeneratedFile} from '../src/runtime/generated-files.js';
import {recordGeneratedFile} from '../src/runtime/generated-file-receipts.js';

async function checkPhone(root:string,attempt:string){
 const settings=(input?:Record<string,unknown>):Promise<any>=>hostRequest(root,'kteam-main','/v1/mobile/settings',input);
 const {port}=await settings({action:'enable'});
 const {payload}=await settings({action:'invite',confirmation:mobilePairConfirmation});
 const url='ws://127.0.0.1:'+port+'/mobile/connect';
 const pair=await mobileClient(url,{credentialId:payload.inviteId,secret:payload.secret,publicKey:payload.publicKey});
 let phone:Awaited<ReturnType<typeof mobileClient>>|undefined;
 try{
  const input={name:'隔离验收移动端',confirmation:mobilePairConfirmation};
  await pair.call('pair',input);
  const {id,claimId}=(await settings()).requests[0];
  await settings({action:'approve',id,claimId,allowApprovals:false});
  const credential=await pair.call('pair',input);
  await pair.call('pair',{action:'finish'});
  phone=await mobileClient(url,{credentialId:credential.deviceId,secret:credential.secret,publicKey:credential.publicKey},pair.key);
  await phone.call('hello');
  for(const method of ['artifact-receive','sharedGroupClient','changeSharedGroupSettings'])
   await assert.rejects(phone.call(method,{action:'artifact-revoke',attempt,expectedRevision:1}),/mobile_method_forbidden/);
 }finally{phone?.close();pair.close();}
}

async function setup(group=false){
 const f=await realUpstreams();
 const root=join(f.root,'host'),remoteRoot=join(f.root,'remote');
 for(const dir of [root,remoteRoot])mkdirSync(dir,{mode:0o700});
 const before=process.env.KTEAM_MODEL_CONFIG_DIR;
 process.env.KTEAM_MODEL_CONFIG_DIR=join(f.root,'runtime');
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 initConfig(root,{version:1,brokerUrl:f.upstream.options.brokerUrl,kswarmUrl:f.upstream.options.kswarmUrl});
 const store=new TeamStore(root),remoteStore=new TeamStore(remoteRoot);
 initializeSpace(store);
 if(group){
  const core=await sharedRuntime(),config=await core.loadConfig();
  config.providers.fixture={protocol:'openai_legacy',apiKey:'fixture',baseUrl:'http://127.0.0.1:1/v1'};
  config.models.fixture={provider:'fixture',model:'fixture'};
  config.defaultModelId='fixture';
  await core.saveConfig(config);
 }
 const owner=new TeamCoordinator(f.upstream,store,1,{catalog:async()=>({defaultModelId:'fixture'}),
  identity:group?modelIdentity:async()=>({model:'fixture',fingerprint:'fixture'})});
 const {roomId:direct,bot}=await owner.createMember({name:'材料检查员',modelId:'fixture',requestId:randomUUID()},{requestSource:'user'});
 let roomId=direct,reviewerId='',messageId:string=randomUUID();
 if(group){
  reviewerId=(await owner.createMember({name:'复验员',modelId:'fixture',requestId:randomUUID()},{requestSource:'user'})).bot.id;
  roomId=(await owner.createGroup({title:'交付与复验',memberAgentIds:[bot.id,reviewerId],requestId:randomUUID()},{requestSource:'user'})).room.roomId;
  const msg=()=>'msg_'+randomUUID().replaceAll('-',''),logicalAgentId=bot.id;
  let task=(await f.upstream.aimp(roomId,'event',{id:msg(),threadId:'audit',act:'request',body:'核对文本',
   payload:{kind:'task.request@1',must_understand:true,description:'核对文本',deadline:new Date(Date.now()+3600000).toISOString(),
    expires:new Date(Date.now()+300000).toISOString(),budget:'none',acceptance:{predicates:['artifact_hash']},
    assignee:agentAddress(logicalAgentId),reviewer:LOCAL_HUMAN}})).task;
  task=(await f.upstream.aimp(roomId,'agent-event',{logicalAgentId,id:msg(),threadId:task.threadId,taskRef:task.taskRef,
   act:'accept',body:'接收',targetEvent:{id:task.headId,hash:task.headHash},
   payload:{kind:'task.accept@1',must_understand:true,terms_hash:task.termsHash,caveats:[]}})).task;
  task=(await f.upstream.aimp(roomId,'begin-execution',{logicalAgentId,taskRef:task.taskRef,requestId:msg(),
   expectedRevision:task.revision,bindingRevision:1,hostFence:1})).task;
  const {message}=await f.upstream.aimp(roomId,'chat',{logicalAgentId,taskRef:task.taskRef,epoch:task.epoch,
   bindingRevision:1,hostFence:1,text:'请审阅测试文本。'});
  messageId=message.messageId;
 }
 // Generate actual bytes outside the host, persist the same successful tool receipt used by the review panel.
 const path=join(f.root,'input.md'),toolCallId=randomUUID();
 execFileSync(process.execPath,['-e','require("node:fs").writeFileSync(process.argv[1],"TODO  \\n"+"x".repeat(66000)+"\\n<<<<<<< head\\n")',path],
  {cwd:f.root,timeout:10_000});
 const file=captureGeneratedFile(path,root,roomId);
 const id=randomUUID();
 store.enqueue(id,roomId,randomUUID());
 const job={...store.job(id),activeBotId:bot.id,state:'delivered',results:[{botId:bot.id,messageId}]};
 store.save(job);
 recordGeneratedFile(store,job,{state:'completed',name:'write',id:toolCallId,file});
 const source={roomId,toolCallId,expectedSha256:file.sha256};
 store.setState('assistant-proactivity',{enabled:false});
 return {root,path,store,remoteStore,source,reviewerId,jobId:id,upstream:f.upstream,kswarmRequest:f.kswarmRequest,botId:bot.id,async close(){
  store.close();remoteStore.close();
  if(before===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=before;
  await f.close();
 }};
}

test('D01/D02/D03/D04 主端登记与 HTTPS 设备执行，分块、隔离写入、撤销、另存修订稿和重启',{timeout:90_000},async()=>{
 const f=await setup();
 let host:Awaited<ReturnType<typeof startHost>>|undefined;
 const remote=new SharedDesktopClient(f.remoteStore);
 try{
  const address=Object.values(networkInterfaces()).flat().find(item=>{
   if(item?.family!=='IPv4'||item.internal)return false;
   try{privateSharedEndpoint('https://'+item.address);return true;}catch{return false;}
  })?.address;
  assert.ok(address,'需要可用的私网地址');
  const server=createServer();
  await new Promise<void>((ok,fail)=>{server.once('error',fail);server.listen(0,address,ok);});
  const actual=server.address();
  assert.ok(actual&&typeof actual!=='string');
  await new Promise<void>((ok,fail)=>server.close(error=>error?fail(error):ok()));
  const endpoint='https://'+address+':'+actual.port;
  const launch=()=>startHost({root:f.root,upstream:f.upstream.options,managedSharedListener:true});
  host=await launch();
  const api=createDesktopAPI((route,value)=>hostRequest(f.root,'kteam-main',route,value));
  const admin=(action:string,data:Record<string,unknown>={})=>api.changeSharedGroupSettings({action,...data});
  const other=(action:string,data:Record<string,unknown>={})=>remote.run({action,...data});
  await admin('enable',{endpoint});
  await assert.rejects(hostRequest(f.root,'kteam-companion','/v1/shared-groups/settings',{action:'artifact-routes',...f.source}),/shared_admin_forbidden/);
  const {trust,inviteId,secret,challenge}=await admin('invite');
  const invite={inviteId,secret,challenge};
  const {publicKey}=await other('pair',{invite,trust});
  await admin('approve',{inviteId,publicKey});
  await other('pair-check');
  const deviceId=(await other('state')).connection.deviceId;
  const thiefStore=new TeamStore(f.root),thief=new SharedDesktopClient(thiefStore);
  try{await assert.rejects(thief.run({action:'pair',invite,trust}),/shared_pair_conflict/);}finally{thief.close();thiefStore.close();}
  const options=()=>admin('artifact-routes',f.source);
  assert.equal((await options()).routes[0].reason,'unregistered');
  await assert.rejects(other('artifact-receive',{command:'not allowed'}),/unknown_field/);
  await assert.rejects(admin('artifact-routes',{...f.source,requestSource:'agent'}),/unknown_field/);
  assert.equal((await other('artifact-probe')).pending,false);
  const routes=await options();
  assert.equal(routes.routes[0].reason,null);
  const assign={...f.source,deviceId,requestId:randomUUID(),expectedAuthority:routes.routes[0].authority,expectedScope:routes.scope};
  await assert.rejects(admin('artifact-assign',{...assign,expectedScope:'0'.repeat(64)}),/shared_artifact_route_changed/);
  const pending=await admin('artifact-assign',assign);
  await checkPhone(f.root,pending.attempt);
  assert.deepEqual(await admin('artifact-assign',assign),pending);
  await assert.rejects(admin('artifact-assign',{...assign,requestId:randomUUID()}),/shared_artifact_route_changed/);
  const offer=await other('artifact-probe');
  assert.equal(offer.pending,true);
  const receive=()=>other('artifact-receive',{expectedManifestHash:offer.manifestHash});
  await assert.rejects(other('artifact-receive',{expectedManifestHash:'0'.repeat(64)}),/shared_artifact_workspace_changed/);
  assert.equal((await options()).transfers[0].verifiedAt,undefined);
  const saved=f.path+'.saved';
  renameSync(f.path,saved);
  if(process.platform!=='win32')symlinkSync(saved,f.path);else linkSync(saved,f.path);
  await assert.rejects(receive(),/generated_file_changed/);
  assert.equal(f.remoteStore.state('artifact-worker-stage:v1'),null);
  unlinkSync(f.path);renameSync(saved,f.path);
  const result=await receive();
  assert.equal(result.confirmed,true);
  assert.equal(f.remoteStore.state('artifact-worker-stage:v1'),null);
  await host.close();host=await launch();
  const verified=(await options()).transfers[0];
  assert.deepEqual(verified.report.conflicts,[3]);
  assert.deepEqual(verified.report.placeholders,[1]);
  assert.deepEqual(verified.report.whitespace,[1]);
  assert.equal(verified.resultDigest,result.resultDigest);
  assert.ok(verified.storedAt<=verified.verifiedAt&&verified.verifiedAt<=verified.cleanedAt);
  assert.equal(verified.cleanupPending,false);
  await assert.rejects(receive(),/shared_artifact_workspace_changed/);
  assert.equal((await admin('artifact-assign',assign)).attempt,pending.attempt);
  assert.equal((await admin('artifact-transfers')).recent.length,1);
  // A separate grant creates a real encrypted revision, returns every block over TLS,
  // and writes nothing at the source until the local owner has reviewed the digest.
  await assert.rejects(admin('artifact-assign',{...assign,requestId:randomUUID(),output:'arbitrary'}),/shared_artifact_mode_invalid/);
  const revise=async()=>{
   await admin('artifact-assign',{...assign,requestId:randomUUID(),output:normalizeMode});
   const offer=await other('artifact-probe');
   assert.equal(offer.output,normalizeMode);
   const result=await other('artifact-receive',{expectedManifestHash:offer.manifestHash});
   const row=(await options()).transfers[0];
   assert.equal(row.resultDigest,result.resultDigest);
   assert.equal(row.candidateDigest,sha256(normalizeText(readFileSync(f.path))));
   assert.equal(row.publication,undefined);
   assert.equal(row.cleanupPending,false);
   assert.equal(readdirSync(f.remoteStore.root).some(n=>n.startsWith('.kteam-revision-')),false);
   assert.equal(f.store.generatedFileCount(f.source.roomId,f.botId),1);
   return {attempt:row.attempt,expectedRevision:row.revision,expectedResult:row.resultDigest,expectedCandidate:row.candidateDigest};
  };
  const withdrawn=await revise();
  await admin('artifact-revoke',{attempt:withdrawn.attempt,expectedRevision:withdrawn.expectedRevision});
  await assert.rejects(admin('artifact-publish',withdrawn),/shared_artifact_stale/);
  const proposal=await revise();
  await assert.rejects(admin('artifact-publish',{...proposal,expectedCandidate:'0'.repeat(64)}),/shared_artifact_stale/);
  await assert.rejects(admin('artifact-publish',{...proposal,path:f.path}),/unknown_field/);
  const outputDir=join(spaceSettings(f.store).path,'Revisions');
  const outside=join(f.root,'outside');
  mkdirSync(outside);
  symlinkSync(outside,outputDir,process.platform==='win32'?'junction':'dir');
  await assert.rejects(admin('artifact-publish',proposal),/shared_artifact_workspace_changed/);
  assert.deepEqual(readdirSync(outside),[]);
  unlinkSync(outputDir);
  const published=await admin('artifact-publish',proposal);
  assert.deepEqual(await admin('artifact-publish',proposal),published);
  const newFile=generatedFileBytes(f.store,f.source.roomId,published.publication.toolCallId);
  assert.equal(newFile.data.toString(),'TODO\n'+'x'.repeat(66000)+'\n<<<<<<< head\n');
  assert.equal(generatedFilePath(f.store,f.source.roomId,published.publication.toolCallId),join(spaceSettings(f.store).path,'Revisions',published.publication.name));
  assert.equal(f.store.generatedFileCount(f.source.roomId,f.botId),2);
  await assert.rejects(admin('artifact-assign',{...assign,requestId:randomUUID(),output:normalizeMode}),/shared_artifact_revision_conflict/);
  assert.equal(sha256(readFileSync(f.path)),f.source.expectedSha256);
  await admin('revoke',{deviceId});
  await assert.rejects(other('artifact-probe'),/shared_device_unauthorized/);
 }finally{remote.close();await host?.close();await f.close();}
});

test('D02–D06 资格、设备重启、旧缓冲、过期、破损块、撤权后的签名清理与伪回执',{timeout:60_000},async()=>{
 const f=await setup();
 try{
  let time=Date.now();
  const devices=new SharedDevices(f.store),identity=devices.identity();
  devices.configureTrust({endpoint:'https://10.0.0.1:8080',coordinatorId:identity.coordinatorId,publicKey:identity.publicKey,certificateSha256:'0'.repeat(64)});
  const work=new SharedArtifactWork(f.store,devices,new ConversationService(f.root,f.upstream,f.store),f.upstream,()=>time);
  const gateway=new SharedGateway(devices,f.upstream,work);
  const key=generateKeyPairSync('ed25519'),publicKey=key.publicKey.export({format:'pem',type:'spki'}).toString();
  const invite=devices.invite();
  const pair={inviteId:invite.inviteId,secret:invite.secret,coordinatorId:identity.coordinatorId,publicKey,
   signature:sign(null,Buffer.from(sharedPairStatement(invite.inviteId,invite.challenge,identity.coordinatorId,publicKey)),key.privateKey).toString('base64url')};
  devices.pair(pair);devices.approve(invite.inviteId,publicKey);
  const credential=devices.pair(pair).credential!;
  assert.throws(()=>new SharedDevices(f.store,()=>Date.now()+180_000).pair(pair),/shared_invite_unavailable/);
  let counter=0,boot=randomUUID();
  const headers={'x-kteam-shared-api':'1','x-kteam-shared-schema':'1'};
  const send=(action:string,value:Record<string,unknown>={}):Promise<any>=>{
   const body=JSON.stringify({action,schema:1,boot,...value});
   const signature=sign(null,Buffer.from(sharedRequestStatement(credential.token,++counter,'POST',workRoute,body)),key.privateKey).toString('base64url');
   return gateway.call('POST',workRoute,body,{...headers,'x-kteam-shared-proof':JSON.stringify({credential,counter,signature})});
  };
  const profile={capability,programDigest:sha256(auditText.toString()),pathDigest:sha256(process.execPath),available:true};
  const routes=()=>work.admin({action:'artifact-routes',...f.source}) as Promise<any>;
  const assign=async(revision=false)=>{
   const options=await routes();
   await work.admin({action:'artifact-assign',...(revision?{output:normalizeMode}:{}),requestId:randomUUID(),deviceId:credential.deviceId,
    expectedScope:options.scope,expectedAuthority:options.routes[0].authority,...f.source});
   const {offer:{attempt,manifestHash}}=await send('probe',profile);
   return {attempt,manifestHash};
  };
  const purge=(lease:{attempt:string;manifestHash:string},signature=sign(null,receiptStatement('cleaned',lease.manifestHash),key.privateKey).toString('base64url'))=>
   gateway.call('POST',workRoute+'/cleaned',JSON.stringify({attempt:lease.attempt,signature}),headers);
  await assert.rejects(send('probe',{...profile,capability:{...capability,domain:'public'}}),/shared_artifact_incompatible/);
  await send('probe',profile);
  time+=121_000;
  assert.equal((await routes()).routes[0].reason,'probe_required');
  await send('probe',profile);
  const first=await assign();
  await send('probe',{...profile,available:false});
  await assert.rejects(send('claim',first),/shared_artifact_stale/);
  await send('probe',profile);
  const {manifest}=await send('claim',first);
  await assert.rejects(send('block',{...first,index:1}),/shared_artifact_cursor_gap/);
  const block=await send('block',{...first,index:0});
  assert.throws(()=>validateBlock(manifest,0,Buffer.from('bad')),/shared_artifact_block_invalid/);
  validateBlock(manifest,0,Buffer.from(block.data,'base64'));
  await assert.rejects(send('stored',{...first,signature:'A'.repeat(86)}),/shared_artifact_cursor_gap/);
  for(let index=1;index<manifest.blocks.length;index++)await send('block',{...first,index});
  await assert.rejects(send('stored',{...first,signature:'A'.repeat(86)}),/shared_artifact_receipt_invalid/);
  boot=randomUUID();
  const afterRestart=await send('probe',profile);
  assert.equal(afterRestart.offer,null);
  assert.equal(afterRestart.cleanup.length,1);
  await assert.rejects(send('block',{...first,index:0,boot:manifest.boot}),/shared_artifact_stale/);
  assert.equal((await routes()).routes[0].reason,'cleanup_pending');
  await assert.rejects(purge(first,'A'.repeat(86)),/shared_artifact_receipt_invalid/);
  await purge(first);
  const next=await assign();
  const claimed=await send('claim',next);
  assert.notEqual(stamp(claimed.manifest),first.manifestHash);
  const stored=sign(null,receiptStatement('stored',next.manifestHash),key.privateKey).toString('base64url');
  for(let index=0;index<claimed.manifest.blocks.length;index++)await send('block',{...next,index});
  await send('stored',{...next,signature:stored});
  const fake=auditText(Buffer.from('no issues'));
  await assert.rejects(send('verified',{...next,report:fake,signature:stored}),/shared_artifact_report_mismatch/);
  const op=(await routes()).transfers[0];
  await assert.rejects(work.admin({action:'artifact-revoke',attempt:op.attempt,expectedRevision:op.revision-1}),/shared_artifact_stale/);
  await work.admin({action:'artifact-revoke',attempt:op.attempt,expectedRevision:op.revision});
  await assert.rejects(send('block',{...next,index:0}),/shared_artifact_stale/);
  await purge(next);
  const last=await assign(true);
  const {manifest:edit}=await send('claim',last);
  for(let index=0;index<edit.blocks.length;index++)await send('block',{...last,index});
  const proof=sign(null,receiptStatement('stored',last.manifestHash),key.privateKey).toString('base64url');
  await send('stored',{...last,signature:proof});
  await assert.rejects(send('output',{...last,index:1,data:'AAAA'}),/shared_artifact_cursor_gap/);
  await assert.rejects(send('output',{...last,index:0,data:'AAAA'}),/shared_artifact_candidate_changed/);
  await assert.rejects(send('verified',{...last,report:fake,signature:proof}),/shared_artifact_cursor_gap/);
  devices.revoke(credential.deviceId);
  await assert.rejects(send('block',{...last,index:0}),/shared_device_unauthorized/);
  await assert.rejects(send('output',{...last,index:0,data:'AAAA'}),/shared_device_unauthorized/);
  assert.equal((await routes()).transfers[0].cleanupPending,true);
  await purge(last);
  await purge(last);
  assert.equal((await routes()).transfers[0].cleanupPending,false);
  writeFileSync(f.path,'changed');
  await assert.rejects(routes(),/generated_file_changed/);
 }finally{await f.close();}
});

test('D04/D05/D06 分块重连先重验，已回传响应丢失只查证，离线撤权只允许清理回执',{timeout:60_000},async()=>{
 const f=await setup();
 const devices=new SharedDevices(f.store),identity=devices.identity();
 const trust=devices.configureTrust({endpoint:'https://10.0.0.1:8080',coordinatorId:identity.coordinatorId,publicKey:identity.publicKey,certificateSha256:'0'.repeat(64)});
 const work=new SharedArtifactWork(f.store,devices,new ConversationService(f.root,f.upstream,f.store),f.upstream);
 const gateway=new SharedGateway(devices,f.upstream,work);
 let failure='block',reports=0;
 const blockRequests:number[]=[],outputRequests:number[]=[];
 const stage='artifact-worker-stage:v1';
 // Run the real signed gateway and encrypted workspace. Drop exactly one selected response.
 const remote=new SharedDesktopClient(f.remoteStore,Date.now,async(_trust,method,path,body,proof)=>{
  const response=await gateway.call(method,path,body,{'x-kteam-shared-api':'1','x-kteam-shared-schema':'1','x-kteam-shared-proof':proof});
  const sent=JSON.parse(body);
  if(sent.action==='block'){
   blockRequests.push(sent.index);
   if(failure==='block'&&sent.index===1)throw new KTeamError('shared_coordinator_unreachable',503);
  }
  if(sent.action==='output'){
   outputRequests.push(sent.index);
   if(failure==='output'&&sent.index===0)throw new KTeamError('shared_coordinator_unreachable',503);
  }
  if(sent.action==='stored'&&failure==='storage')f.remoteStore.setState(stage,null);
  if(sent.action==='verified'){
   reports++;
   if(failure==='reply')throw new KTeamError('shared_coordinator_unreachable',503);
  }
  return response;
 });
 try{
  const {inviteId,secret,challenge}=devices.invite();
  const {publicKey}=await remote.run({action:'pair',invite:{inviteId,secret,challenge},trust});
  devices.approve(inviteId,publicKey);await remote.run({action:'pair-check'});
  const deviceId=(await remote.run({action:'state'})).connection.deviceId;
  const routes=()=>work.admin({action:'artifact-routes',...f.source}) as Promise<any>;
  const probe=()=>remote.run({action:'artifact-probe'});
  const assign=async(revision=false)=>{
   await probe();
   const options=await routes();
   await work.admin({action:'artifact-assign',...(revision?{output:normalizeMode}:{}),requestId:randomUUID(),deviceId,expectedScope:options.scope,
    expectedAuthority:options.routes[0].authority,...f.source});
   const {manifestHash}=await probe();
   return ()=>remote.run({action:'artifact-receive',expectedManifestHash:manifestHash});
  };
  const first=await assign();
  await assert.rejects(first(),/shared_coordinator_unreachable/);
  assert.deepEqual(blockRequests,[0,1]);
  assert.doesNotMatch(JSON.stringify(f.remoteStore.state(stage)),/TODO|xxxxxxxxxxxx/);
  assert.equal(Object.keys(f.remoteStore.state(stage).blocks).length,1);
  failure='reply';
  await assert.rejects(first(),/shared_coordinator_unreachable/);
  assert.deepEqual(blockRequests,[0,1,1,2]);
  assert.equal(reports,1);
  assert.equal((await probe()).confirmed,true);
  assert.equal(f.remoteStore.state(stage),null);
  assert.equal((await routes()).transfers[0].cleanupPending,false);
  assert.equal(reports,1);
  failure='storage';
  const second=await assign();
  await assert.rejects(second(),/shared_artifact_workspace_changed/);
  assert.equal(reports,1);
  const interrupted=(await routes()).transfers[0];
  assert.equal(interrupted.verifiedAt,undefined);
  await work.admin({action:'artifact-revoke',attempt:interrupted.attempt,expectedRevision:interrupted.revision});
  await probe();
  assert.ok((await routes()).transfers[0].cleanedAt);
  failure='output';
  const revision=await assign(true);
  await assert.rejects(revision(),/shared_coordinator_unreachable/);
  assert.deepEqual(outputRequests,[0]);
  assert.equal((await revision()).confirmed,true);
  assert.deepEqual(outputRequests,[0,1,2]);
  const proposal=(await routes()).transfers[0];
  assert.ok(proposal.candidateDigest);
  failure='block';
  const third=await assign();
  await assert.rejects(third(),/shared_coordinator_unreachable/);
  assert.ok(f.remoteStore.state(stage));
  devices.revoke(deviceId);
  assert.equal((await routes()).transfers[0].cleanupPending,true);
  await assert.rejects(third(),/shared_device_unauthorized/);
  assert.equal(f.remoteStore.state(stage),null);
  assert.equal((await routes()).transfers[0].cleanupPending,false);
  assert.equal(reports,2);
  await assert.rejects(work.admin({action:'artifact-publish',attempt:proposal.attempt,expectedRevision:proposal.revision,
   expectedResult:proposal.resultDigest,expectedCandidate:proposal.candidateDigest}),/shared_artifact_stale/);
  assert.equal(f.store.generatedFileCount(f.source.roomId,f.botId),1);
 }finally{remote.close();await f.close();}
});

test('D02/D05 关联项目真实领取单限定设备、输入、成员与运行代次，项目停止后不给下一块',{timeout:60_000},async()=>{
 const f=await setup();
 try{
  const devices=new SharedDevices(f.store),identity=devices.identity();
  devices.configureTrust({endpoint:'https://10.0.0.1:8080',coordinatorId:identity.coordinatorId,publicKey:identity.publicKey,certificateSha256:'0'.repeat(64)});
  const work=new SharedArtifactWork(f.store,devices,new ConversationService(f.root,f.upstream,f.store),f.upstream);
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const {credential}=devices.enrollLocal(publicKey.export({format:'pem',type:'spki'}).toString());
  const path='/shared/v1/status',signature=sign(null,Buffer.from(sharedRequestStatement(credential.token,1,'GET',path,'')),privateKey).toString('base64url');
  const session=devices.authenticate({credential,counter:1,signature},'GET',path,'');
  const boot=randomUUID(),probe=()=>work.call(session,{action:'probe',schema:1,boot,capability,available:true,
   programDigest:sha256(auditText.toString()),pathDigest:sha256(process.execPath)}) as Promise<any>;
  await probe();
  const api=f.upstream;
  await api.collaborationReady();
  const created=await api.createCollaboration({requestId:randomUUID(),poAgent:'po',members:[f.botId],name:'检查任务',goal:'只读核对'});
  const projectId=created.project.id;
  const added=await f.kswarmRequest('/projects/'+projectId+'/tasks/human','POST',
   {tasks:[{id:'audit',title:'Read text',assignedAgent:f.botId}]});
  assert.equal(added.body.ok,true,added.body.error);
  const taskId=added.body.taskIds[0];
  const mutate=async(action:string,body:Record<string,unknown>)=>{
   const {collaboration}=await api.projectCollaboration(projectId);
   const result=await api.changeCollaboration(projectId,collaboration.revision,randomUUID(),action,{scopeDigest:collaboration.scopeDigest,...body});
   assert.equal(result.ok,true,result.error);
   return result;
  };
  const inputDigest=f.source.expectedSha256;
  await mutate('configure',{mode:'division',producerId:f.botId,inputDigest,candidateDigest:stamp(auditText(readFileSync(f.path))),
   budget:{limits:{calls:10},final:{calls:1},concurrency:2,deadlineAt:Date.now()+90_000}});
  await mutate('activate',{});
  const readOnlyProbe=await work.probeForClaim(f.source,credential.deviceId,f.botId);
  const claim=await mutate('claim',{taskId,inputDigest,agentId:f.botId,endpointId:credential.deviceId,readOnlyProbe,
   bindingVersion:f.store.binding(f.botId)!.revision,amount:{calls:1},reservationId:randomUUID()});
  const project={projectId,taskId,runId:claim.receipt.claim.runId};
  const options=()=>work.admin({action:'artifact-routes',...f.source,project}) as Promise<any>;
  await assert.rejects(options(),/shared_artifact_project_required/);
  f.store.setState('collaboration-link:'+f.source.roomId,{projectId});
  assert.equal((await work.admin({action:'artifact-projects',...f.source}) as any).claims[0].runId,project.runId);
  await assert.rejects(work.admin({action:'artifact-routes',...f.source,project:{...project,runId:randomUUID()}}),/shared_artifact_project_lease_invalid/);
  const routes=await options();
  await assert.rejects(work.admin({action:'artifact-assign',...f.source,project,output:normalizeMode,requestId:randomUUID(),
   expectedScope:routes.scope,deviceId:credential.deviceId,expectedAuthority:routes.routes[0].authority}),/shared_artifact_mode_invalid/);
  await work.admin({action:'artifact-assign',...f.source,project,requestId:randomUUID(),expectedScope:routes.scope,
   deviceId:credential.deviceId,expectedAuthority:routes.routes[0].authority});
  const {offer:{attempt,manifestHash}}=await probe();
  const ref={attempt,boot,schema:1,manifestHash};
  await work.call(session,{...ref,action:'claim'});
  await work.call(session,{...ref,action:'block',index:0});
  await mutate('stop',{});
  await assert.rejects(work.call(session,{...ref,action:'block',index:1}),/shared_artifact_project_lease_invalid/);
 }finally{await f.close();}
});

test('显式创建关联检查项目，领取、报表提交、主端确认不误改原项目资格，停止后拒绝新传输',{timeout:60000},async()=>{
 const f=await setup(true);
 const devices=new SharedDevices(f.store),identity=devices.identity();
 const trust=devices.configureTrust({endpoint:'https://10.0.0.1:8080',coordinatorId:identity.coordinatorId,publicKey:identity.publicKey,certificateSha256:'0'.repeat(64)});
 const work=new SharedArtifactWork(f.store,devices,new ConversationService(f.root,f.upstream,f.store),f.upstream);
 const gateway=new SharedGateway(devices,f.upstream,work);
 const remote=new SharedDesktopClient(f.remoteStore,Date.now,(_trust,method,path,body,proof)=>
  gateway.call(method,path,body,{'x-kteam-shared-api':'1','x-kteam-shared-schema':'1','x-kteam-shared-proof':proof}));
 try{
  const {inviteId,secret,challenge}=devices.invite();
  const {publicKey}=await remote.run({action:'pair',invite:{inviteId,secret,challenge},trust});
  devices.approve(inviteId,publicKey);await remote.run({action:'pair-check'});
  const deviceId=(await remote.run({action:'state'})).connection.deviceId;
  const {roomId}=f.source;
  const owner=new ProjectReview(f.upstream,f.store);
  const state=await owner.view(roomId);
  const parent=await owner.change(roomId,{action:'configure',requestId:randomUUID(),roomRevision:state.roomRevision,
   linkRevision:state.linkRevision,expectedRevision:state.revision,mode:'division',goal:'复核文本交付',
   producerId:f.botId,reviewerIds:[f.reviewerId],jobId:f.jobId}) as any;
  const routes=()=>work.admin({action:'artifact-routes',...f.source});
  const probe=()=>remote.run({action:'artifact-probe'});
  const assign=async()=>{
   await probe();
   const {parent:expectedParent}=await work.admin({action:'artifact-projects',...f.source});
   assert.ok(expectedParent);
   const options=await routes();
   const command={action:'artifact-claim',...f.source,expectedParent,requestId:randomUUID(),expectedScope:options.scope,
    deviceId,expectedAuthority:options.routes[0].authority};
   const ticket=await work.admin(command);
   assert.ok(ticket.projectId&&ticket.projectId!==parent.projectId);
   assert.deepEqual(await work.admin(command),ticket);
   const {manifestHash}=await probe();
   return {ticket,receive:()=>remote.run({action:'artifact-receive',expectedManifestHash:manifestHash})};
  };
  const {ticket,receive}=await assign();
  const child=async()=>(await f.upstream.projectCollaboration(ticket.projectId)).collaboration;
  assert.equal((await child()).claims[0].active,true);
  assert.equal((await receive()).confirmed,true);
  const checked=(await routes()).transfers[0];
  assert.equal((await child()).claims[0].status,'submitted');
  assert.equal((await child()).accepted,false);
  assert.equal(checked.projectSubmitted,true);
  assert.equal((await child()).budget.spent.tools,1);
  const confirm={action:'artifact-confirm',attempt:checked.attempt,expectedRevision:checked.revision,expectedResult:checked.resultDigest};
  await assert.rejects(work.admin({...confirm,expectedResult:'0'.repeat(64)}),/shared_artifact_stale/);
  await work.admin(confirm);
  assert.equal((await work.admin(confirm)).projectConfirmed,true);
  assert.equal((await child()).accepted,true);
  assert.equal((await owner.view(roomId)).revision,parent.revision);
  const later=await assign();
  await owner.change(roomId,{action:'stop',requestId:randomUUID(),roomRevision:parent.roomRevision,
   linkRevision:parent.linkRevision,expectedRevision:parent.revision});
  await assert.rejects(later.receive(),/shared_artifact_project_changed/);
  assert.equal((await routes()).transfers[0].retired,'shared_artifact_project_changed');
  assert.equal((await f.upstream.projectCollaboration(later.ticket.projectId)).collaboration.stopped,true);
  assert.equal((await routes()).transfers[0].verifiedAt,undefined);
 }finally{remote.close();await f.close();}
});
