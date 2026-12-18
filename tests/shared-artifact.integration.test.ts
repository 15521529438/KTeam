import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {randomUUID,sign,generateKeyPairSync} from 'node:crypto';
import {mkdirSync,symlinkSync,renameSync,unlinkSync,readFileSync,linkSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {networkInterfaces} from 'node:os';
import {join,resolve} from 'node:path';
import {realUpstreams} from './helpers/real-upstreams.js';
import {TeamStore} from '../src/service/team-store.js';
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
import {auditText,capability,workRoute,sha256,stamp,receiptStatement,validateBlock} from '../src/service/shared-artifact-contract.js';
import {captureGeneratedFile} from '../src/runtime/generated-files.js';
import {recordGeneratedFile} from '../src/runtime/generated-file-receipts.js';

async function setup(){
 const f=await realUpstreams();
 const root=join(f.root,'host'),remoteRoot=join(f.root,'remote');
 for(const dir of [root,remoteRoot])mkdirSync(dir,{mode:0o700});
 const before=process.env.KTEAM_MODEL_CONFIG_DIR;
 process.env.KTEAM_MODEL_CONFIG_DIR=join(f.root,'runtime');
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 initConfig(root,{version:1,brokerUrl:f.upstream.options.brokerUrl,kswarmUrl:f.upstream.options.kswarmUrl});
 const store=new TeamStore(root),remoteStore=new TeamStore(remoteRoot);
 const owner=new TeamCoordinator(f.upstream,store,1,{catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'})});
 const {roomId,bot}=await owner.createMember({name:'材料检查员',modelId:'fixture',requestId:randomUUID()},{requestSource:'user'});
 // Generate actual bytes outside the host, persist the same successful tool receipt used by the review panel.
 const path=join(f.root,'input.md'),toolCallId=randomUUID();
 execFileSync(process.execPath,['-e','require("node:fs").writeFileSync(process.argv[1],"TODO  \\n"+"x".repeat(66000)+"\\n<<<<<<< head\\n")',path],
  {cwd:f.root,timeout:10_000});
 const file=captureGeneratedFile(path,root,roomId);
 const id=randomUUID();
 store.enqueue(id,roomId,randomUUID());
 const job={...store.job(id),activeBotId:bot.id,state:'delivered',results:[{botId:bot.id,messageId:randomUUID()}]};
 store.save(job);
 recordGeneratedFile(store,job,{state:'completed',name:'write',id:toolCallId,file});
 const source={roomId,toolCallId,expectedSha256:file.sha256};
 store.setState('assistant-proactivity',{enabled:false});
 return {root,path,store,remoteStore,source,upstream:f.upstream,async close(){
  store.close();remoteStore.close();
  if(before===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=before;
  await f.close();
 }};
}

test('D01/D02/D03/D04 主端登记与 HTTPS 设备执行，真实分块、原件变更、双端回执和协调端重启',{timeout:90_000},async()=>{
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
  let counter=0,boot=randomUUID();
  const headers={'x-kteam-shared-api':'1','x-kteam-shared-schema':'1'};
  const send=(action:string,value:Record<string,unknown>={}):Promise<any>=>{
   const body=JSON.stringify({action,schema:1,boot,...value});
   const signature=sign(null,Buffer.from(sharedRequestStatement(credential.token,++counter,'POST',workRoute,body)),key.privateKey).toString('base64url');
   return gateway.call('POST',workRoute,body,{...headers,'x-kteam-shared-proof':JSON.stringify({credential,counter,signature})});
  };
  const profile={capability,programDigest:sha256(auditText.toString()),pathDigest:sha256(process.execPath),available:true};
  const routes=()=>work.admin({action:'artifact-routes',...f.source}) as Promise<any>;
  const assign=async()=>{
   const options=await routes();
   await work.admin({action:'artifact-assign',requestId:randomUUID(),deviceId:credential.deviceId,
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
  const last=await assign();
  await send('claim',last);
  devices.revoke(credential.deviceId);
  await assert.rejects(send('block',{...last,index:0}),/shared_device_unauthorized/);
  assert.equal((await routes()).transfers[0].cleanupPending,true);
  await purge(last);
  await purge(last);
  assert.equal((await routes()).transfers[0].cleanupPending,false);
  writeFileSync(f.path,'changed');
  await assert.rejects(routes(),/generated_file_changed/);
 }finally{await f.close();}
});
