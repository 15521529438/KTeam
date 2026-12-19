import assert from 'node:assert/strict';
import {mkdirSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {createDesktopAPI,dispatchDesktop} from '../desktop/semantic-api.js';
import {hostRequest} from '../src/service/client.js';
import {initConfig} from '../src/service/config.js';
import {startHost} from '../src/service/server.js';
import {TeamStore} from '../src/service/team-store.js';
import {ToolApprovals} from '../src/service/tool-approvals.js';
import {toolLifecycle} from '../src/service/tool-lifecycle.js';
import {privateTempDir} from './helpers/private-temp.js';

const pause=()=>new Promise(resolve=>setTimeout(resolve,5));
const scope={botId:'member',roomId:'room',jobId:'job'};
function fixture(){
 const root=realpathSync(privateTempDir(join(tmpdir(),'kteam-lifecycle-'))),config=join(root,'config');
 const before=process.env.KTEAM_MODEL_CONFIG_DIR;
 mkdirSync(config);process.env.KTEAM_MODEL_CONFIG_DIR=config;
 const store=new TeamStore(root),approvals=new ToolApprovals(store),controller=new AbortController();
 store.enqueue(scope.jobId,scope.roomId,'source');store.save({...store.job(scope.jobId),state:'delivered'});
 return {root,store,approvals,controller,
  ask:(name:string)=>approvals.ask({...scope,cwd:root},'write',
   {file_path:join(root,name),content:'PRIVATE_PAYLOAD'},controller.signal,async()=>{}),
  async pending(count=1){
   for(let n=0;n<1200;n++){
    const list=approvals.list();
    if(list.reduce((sum,card)=>sum+card.pendingOperationCount,0)>=count)return list;
    await pause();
   }
   throw Error('approval not available');
  },
  read:(id:string)=>toolLifecycle(store,{id}).record,
  close(){
   controller.abort();approvals.close();store.close();
   if(before===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=before;
   rmSync(root,{recursive:true,force:true});
  }};
}

test('a directory approval links both waiting calls to the same real grant and preserves both decisions after revoke',async()=>{
 const f=fixture();
 try{
  const first=f.ask('one.txt'),[p]=await f.pending(),second=f.ask('two.txt'),[group]=await f.pending(2);
  const sibling=group!.relatedApprovalIds[0]!;
  const before=f.read(p!.id);
  assert.equal(before.status,'pending');assert.equal(before.originId,'source');
  const input={id:p!.id,expectedHash:p!.hash,decision:'allow_directory'};
  await f.approvals.decide(input);
  assert.deepEqual(await Promise.all([first,second]),[true,true]);
  const [grant]=f.approvals.permissions.list(),allowed=f.read(p!.id),automatic=f.read(sibling);
  assert.equal(allowed.status,'allowed');assert.ok(allowed.decidedAt);assert.equal(allowed.execution,'allowed');
  assert.deepEqual(allowed.history.map((e:any)=>e.to),['pending','allowed']);
  assert.deepEqual(allowed.history.slice(0,1),before.history);
  assert.equal(allowed.relatedAuthorizationId,grant.id);assert.equal(automatic.relatedAuthorizationId,grant.id);
  assert.equal(automatic.history[1]!.actor,'policy');
  assert.equal((await f.approvals.decide(input)).reused,true);
  const active=f.read(grant.id);
  assert.equal(active.status,'active');assert.deepEqual(active.relatedApprovalIds,[p!.id,sibling]);
  assert.throws(()=>f.store.transaction(()=>{f.approvals.permissions.revoke({id:grant.id});throw Error('rollback');}),/rollback/);
  assert.deepEqual(f.read(grant.id),active);assert.equal(f.approvals.permissions.list().length,1);
  f.approvals.permissions.revoke({id:grant.id});
  const revoked=f.read(grant.id);
  assert.equal(revoked.status,'revoked');assert.deepEqual(revoked.history.slice(0,1),active.history);
  assert.throws(()=>f.approvals.permissions.revoke({id:grant.id}),/tool_permission_changed/);
  assert.deepEqual(f.read(grant.id),revoked);
  assert.deepEqual(f.read(p!.id),allowed);assert.deepEqual(f.read(sibling),automatic);
  const next=f.ask('third.txt'),[card]=await f.pending();
  await f.approvals.decide({id:card!.id,expectedHash:card!.hash,decision:'deny'});
  assert.equal(await next,false);
  const denied=f.read(card!.id);
  assert.equal(denied.status,'denied');assert.equal(denied.history.at(-1)!.actor,'user.local');
  assert.equal(denied.relatedAuthorizationId,null);assert.equal(denied.execution,undefined);
 }finally{f.close();}
});

test('superseded authorizations remain queryable without granting authority or rewriting the old approval',async()=>{
 const f=fixture();
 try{
  const pending=f.ask('new.txt'),[p]=await f.pending();
  await f.approvals.decide({id:p!.id,expectedHash:p!.hash,decision:'allow_directory'});
  assert.equal(await pending,true);
  const [old]=f.approvals.permissions.list();
  const replacement=f.approvals.permissions.rememberDirectory({...scope,cwd:f.root},old.access,'routine');
  assert.notEqual(replacement.id,old.id);
  assert.equal(f.read(old.id).status,'withdrawn');assert.equal(f.read(old.id).history.at(-1)!.reason,'superseded');
  assert.equal(f.read(replacement.id).status,'active');
  assert.equal(f.read(p!.id).relatedAuthorizationId,old.id);assert.equal(f.read(p!.id).status,'allowed');
  assert.deepEqual(f.approvals.permissions.list().map(g=>g.id),[replacement.id]);
 }finally{f.close();}
});

test('timeouts, explicit cancellations and execution outcomes remain distinct with immutable history',()=>{
 const f=fixture();
 try{
  const now=Date.now(),base={...scope,createdAt:now-5000,expiresAt:now+60000,status:'pending',durable:true};
  const timeout=f.store.saveOperation({...base,id:'tool-approval:timeout',expiresAt:now-1000},0);
  const expired=f.read(timeout.id);
  assert.equal(expired.status,'expired');assert.equal(expired.history.at(-1)!.at,timeout.expiresAt);
  const frozen=f.store.operation(timeout.id);
  assert.equal(frozen.approvalHistory.at(-1).to,'expired');
  f.store.saveOperation({...frozen,status:'cancelled',reason:'handoff_wait_expired'},frozen.revision);
  assert.deepEqual(f.read(timeout.id),expired);
  for(const reason of ['host_restarted','scope_changed','tool_command_changed','aborted','expired','runtime_changed_before_execution','handoff_wait_expired','stale_harness_owner']){
   const row=f.store.saveOperation({...base,id:'tool-approval:'+reason},0);
   const prior=f.read(row.id);
   const cancelled=f.store.saveOperation({...row,status:'cancelled',reason,approvalHistory:[]},row.revision);
   const receipt=f.read(row.id);
   assert.equal(receipt.status,'cancelled');assert.equal(receipt.reason,reason);assert.ok(receipt.cancelledAt);
   assert.deepEqual(receipt.history.slice(0,1),prior.history);
   f.store.saveOperation({...cancelled,expiresAt:now-100},cancelled.revision);
   assert.equal(f.read(row.id).status,'cancelled');
  }
  const row=f.store.saveOperation({...base,id:'tool-approval:execute'},0);
  const allowed=f.store.saveOperation({...row,status:'allowed',decision:'allow_once',decidedAt:now},row.revision);
  const executing=f.store.saveOperation({...allowed,status:'executing'},allowed.revision);
  assert.equal(f.read(row.id).status,'allowed');assert.equal(f.read(row.id).execution,'unknown');
  f.store.saveOperation({...executing,status:'completed',executionResult:'failed'},executing.revision);
  assert.equal(f.read(row.id).status,'allowed');assert.equal(f.read(row.id).execution,'failed');
  assert.deepEqual(f.read(row.id).history,allowed.approvalHistory);
 }finally{f.close();}
});

test('a new authenticated host looks up archived approvals by ID with no transcript and scopes records to their owner',async()=>{
 const f=fixture(),upstream={brokerUrl:'http://127.0.0.1:1',kswarmUrl:'http://127.0.0.1:1'};
 let host:Awaited<ReturnType<typeof startHost>>|undefined;
 try{
  initConfig(f.root,{version:1,...upstream});
  const work=f.ask('receipt.txt'),[card]=await f.pending();
  await f.approvals.decide({id:card!.id,expectedHash:card!.hash,decision:'allow_directory'});
  assert.equal(await work,true);
  const allowed=f.read(card!.id);assert.ok(allowed.relatedAuthorizationId);
  const authorization=f.read(allowed.relatedAuthorizationId);
  const now=Date.now(),id='tool-approval:orphan';
  f.store.saveOperation({...scope,id,status:'pending',createdAt:now-3000,expiresAt:now+60000},0);
  f.store.saveOperation({...scope,id:id+'-unparked',durable:true,status:'pending',createdAt:now-3000,expiresAt:now+60000},0);
  f.store.saveOperation({...scope,id:id+'-dangling',durable:true,handoffId:'work-handoff:missing',status:'pending',createdAt:now-3000,expiresAt:now+60000},0);
  for(let i=0;i<110;i++)f.store.saveOperation({id:'noise:'+i},0);
  assert.ok(!f.store.operations().some(item=>item.id===id));
  host=await startHost({root:f.root,upstream});
  const call=(client:'kteam-main'|'kteam-companion')=>createDesktopAPI((route,input)=>hostRequest(f.root,client,route,input));
  const api=call('kteam-main');
  const found=await dispatchDesktop(api,'toolLifecycle',[{id,roomId:'room'}]) as any;
  assert.equal(found.record.status,'cancelled');assert.equal(found.record.reason,'host_restarted');
  assert.equal(found.record.originId,'source');assert.equal(found.record.roomId,'room');
  assert.equal((await api.toolApprovals()).approvals.length,0);
  assert.equal((await api.toolLifecycle({id:id+'-unparked'})).record.reason,'host_restarted');
  assert.equal((await api.toolLifecycle({id:id+'-dangling'})).record.reason,'host_restarted');
  await assert.rejects(api.toolLifecycle({id,roomId:'other'}),/room_actor_forbidden/);
  await assert.rejects(api.toolLifecycle({id:'noise:1'}),/room_actor_forbidden/);
  await assert.rejects(api.toolLifecycle({id,requestSource:'user'}),/unknown_field/);
  await assert.rejects(call('kteam-companion').toolLifecycle({id}),/app_settings_forbidden/);
  await assert.rejects(call('kteam-companion').toolLifecycle({id:authorization.id}),/app_settings_forbidden/);
  const saved=await api.toolLifecycle({id:card!.id});
  assert.equal(JSON.stringify(saved).includes('PRIVATE_PAYLOAD'),false);
  assert.equal(saved.record.relatedAuthorizationId,authorization.id);
  assert.deepEqual((await api.toolLifecycle({id:authorization.id})).record.relatedApprovalIds,[card!.id]);
  await api.revokeToolPermission({id:authorization.id});
  await host.close();host=await startHost({root:f.root,upstream});
  assert.equal((await api.toolLifecycle({id:authorization.id})).record.status,'revoked');
  assert.deepEqual(await api.toolLifecycle({id:card!.id}),saved);
  assert.deepEqual(await api.toolLifecycle({id}),found);
 }finally{await host?.close();f.close();}
});

test('legacy authorization indexing uses exact grant IDs and keeps revoked grants out of the permissions list',()=>{
 const root=realpathSync(privateTempDir(join(tmpdir(),'kteam-lifecycle-old-'))),store=new TeamStore(root);
 try{
  const id='legacy-file-grant',createdAt=new Date(Date.now()-1000).toISOString();
  store.setState('tool-file-permission:old',{id,botId:scope.botId,createdAt,revokedAt:new Date().toISOString()});
  const card=store.saveOperation({...scope,id:'tool-approval:legacy',fileGrantId:id,status:'completed',decision:'allow_file',createdAt:Date.parse(createdAt)},0);
  store.saveOperation({...card,id:'tool-approval:unrelated',fileGrantId:undefined},0);
  const approvals=new ToolApprovals(store);
  assert.deepEqual(approvals.permissions.list(),[]);
  const entry=toolLifecycle(store,{id}).record;
  assert.equal(entry.status,'revoked');assert.deepEqual(entry.relatedApprovalIds,[card.id]);
  assert.equal(toolLifecycle(store,{id:card.id}).record.relatedAuthorizationId,id);
  assert.equal(toolLifecycle(store,{id:'tool-approval:unrelated'}).record.relatedAuthorizationId,null);
  approvals.close();
 }finally{store.close();rmSync(root,{recursive:true,force:true});}
});

test('only an in-scope lookup seals a deadline and clock rollback cannot reopen the decision',()=>{
 const f=fixture(),clock=Date.now;
 try{
  const now=clock(),id='tool-approval:clock';
  const row=f.store.saveOperation({...scope,id,hash:'proof',createdAt:now,expiresAt:now+50,status:'pending',durable:true},0);
  Date.now=()=>now+500;
  assert.throws(()=>toolLifecycle(f.store,{id,roomId:'other'}),/room_actor_forbidden/);
  assert.equal(f.store.operation(id).revision,row.revision);
  const end=f.read(id);assert.equal(end.status,'expired');
  const observed=f.store.operation(id);
  assert.equal(observed.approvalHistory.at(-1).at,now+50);
  Date.now=()=>now;
  assert.deepEqual(f.read(id),end);
  assert.equal(f.store.operation(id).revision,observed.revision);
  assert.equal(f.approvals.recent('room')[0]?.status,'expired');
  assert.throws(()=>f.store.saveOperation({...row,status:'allowed',decision:'allow_once'},row.revision));
 }finally{Date.now=clock;f.close();}
});
