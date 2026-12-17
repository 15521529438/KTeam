import {WorkRecovery} from '../src/service/work-recovery.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join,dirname} from 'node:path';
import {mkdirSync,writeFileSync,linkSync,unlinkSync} from 'node:fs';
import {realUpstreams} from './helpers/real-upstreams.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {captureGeneratedFile,generatedFilePath} from '../src/runtime/generated-files.js';
import {recordGeneratedFile,generatedFileRecords,backfillGeneratedFiles} from '../src/runtime/generated-file-receipts.js';
import {startHost} from '../src/service/server.js';
import {initConfig} from '../src/service/config.js';
import {hostRequest} from '../src/service/client.js';
import {createDesktopAPI,dispatchDesktop} from '../desktop/semantic-api.js';
async function fixture(){const f=await realUpstreams(),root=join(f.root,'host'),path=join(f.root,'fictional-report.md');mkdirSync(root,{mode:0o700});writeFileSync(path,'# Fictional verified report\n');const store=new TeamStore(root),coordinator=new TeamCoordinator(f.upstream,store,1,{catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'})});try{const member=await coordinator.createMember({name:'产物验收员',modelId:'fixture',requestId:'artifact-reviewer'},{requestSource:'user'}),other=(await coordinator.createGroup({title:'另一合成范围',memberAgentIds:[member.bot.id],requestId:'other-artifact-room'},{requestSource:'user'})).room.roomId;return {...f,root,path,store,coordinator,roomId:member.roomId,botId:member.bot.id,other,close:async()=>{store.close();await f.close();}};}catch(error){store.close();await f.close();throw error;}}
test('all legacy successful file receipts are migrated in bounded pages and remain accessible beyond the recent job and tool-trace windows',async()=>{const f=await fixture();try{for(let n=0;n<125;n++){f.store.enqueue('historical-'+n,f.roomId,'origin-'+n);const job=f.store.job('historical-'+n);job.state='unknown';job.activeBotId=f.botId;job.toolTrace=[{id:'legacy-file-'+n,name:'write',state:'completed',file:captureGeneratedFile(f.path,f.root,f.roomId),finishedAt:new Date(1700000000000+n).toISOString()}];f.store.save(job);}assert.equal(f.store.jobs(f.roomId).length,100);backfillGeneratedFiles(f.store);assert.equal(generatedFilePath(f.store,f.roomId,'legacy-file-0'),f.path);let cursor:string|undefined,all:any[]=[];do{const page=generatedFileRecords(f.store,f.roomId,cursor);assert.ok(page.items.length<=20);all.push(...page.items);cursor=page.nextCursor;}while(cursor);assert.equal(all.length,125);assert.equal(new Set(all.map(file=>file.id)).size,125);assert.ok(all.every(file=>file.workState==='unknown'));assert.ok(!JSON.stringify(all).includes(f.path));const first=f.store.job('historical-0');first.toolTrace=[];f.store.save(first);assert.equal(generatedFilePath(f.store,f.roomId,'legacy-file-0'),f.path);assert.throws(()=>generatedFilePath(f.store,f.other,'legacy-file-0'),/generated_file_not_found/);assert.throws(()=>generatedFileRecords(f.store,f.roomId,'forged'),/generated_file_cursor_invalid/);}finally{await f.close();}});
test('a known file effect survives a failed work state, duplicate receipt events cannot change its bytes, and hardlinks and changed files do not authorize opening',async()=>{const f=await fixture();try{f.store.enqueue('effect-source',f.roomId,'origin');const job=f.store.job('effect-source');job.state='stopped';job.activeBotId=f.botId;f.store.save(job);const recovery=new WorkRecovery(f.upstream,f.store,f.coordinator);assert.equal(recovery.view(f.roomId,[])?.hasGeneratedFiles,false);const event={id:'committed-file',name:'write',state:'committed',file:captureGeneratedFile(f.path,f.root,f.roomId)};recordGeneratedFile(f.store,job,event);assert.equal(recovery.view(f.roomId,[])?.hasGeneratedFiles,true);assert.equal(f.store.hasGeneratedFiles(f.other,job.id),false);recordGeneratedFile(f.store,job,{...event,state:'completed'});assert.equal(generatedFileRecords(f.store,f.roomId).items.length,1);assert.equal(generatedFilePath(f.store,f.roomId,event.id),f.path);assert.throws(()=>recordGeneratedFile(f.store,job,{...event,file:{...event.file,sha256:'a'.repeat(64)}}),/generated_file_receipt_changed/);linkSync(f.path,f.path+'.link');assert.throws(()=>generatedFilePath(f.store,f.roomId,event.id),/generated_file_changed/);unlinkSync(f.path+'.link');writeFileSync(f.path,'changed after generation');assert.throws(()=>generatedFilePath(f.store,f.roomId,event.id),/generated_file_changed/);}finally{await f.close();}});
test('malformed old receipts cannot authorize files or prevent valid historical receipts from loading, and warnings stay within the Room',async()=>{const f=await fixture();try{f.store.enqueue('old-bad',f.roomId,'origin');const job=f.store.job('old-bad'),file=captureGeneratedFile(f.path,f.root,f.roomId);job.toolTrace=[{id:'bad-file',name:'write',state:'completed',file:{...file,path:join(f.root,'private.md'),name:'private.md'}},{id:'valid-file',name:'write',state:'completed',file}];f.store.save(job);const page=generatedFileRecords(f.store,f.roomId);assert.equal(page.items.length,1);assert.equal(page.historyIncomplete,true);assert.equal(generatedFileRecords(f.store,f.other).historyIncomplete,false);assert.throws(()=>generatedFilePath(f.store,f.roomId,'bad-file'),/generated_file_not_found/);}finally{await f.close();}});
test('the authenticated semantic bridge exposes historical file metadata while current Room access and unchanged-byte opening remain enforced after restart',async()=>{const f=await fixture();let host:Awaited<ReturnType<typeof startHost>>|undefined;try{f.store.enqueue('host-file',f.roomId,'origin');const job=f.store.job('host-file');job.state='unknown';job.activeBotId=f.botId;job.toolTrace=[{id:'host-file-call',name:'write',state:'completed',file:captureGeneratedFile(f.path,f.root,f.roomId)}];f.store.save(job);f.store.setState('assistant-proactivity',{enabled:false});initConfig(f.root,{version:1,brokerUrl:f.upstream.options.brokerUrl,kswarmUrl:f.upstream.options.kswarmUrl});host=await startHost({root:f.root,upstream:f.upstream.options});const api=createDesktopAPI((route,value)=>hostRequest(f.root,'kteam-main',route,value)),page:any=await dispatchDesktop(api,'generatedFiles',[{roomId:f.roomId}]);assert.equal(page.items[0].name,'fictional-report.md');assert.equal(page.items[0].workState,'unknown');assert.equal((await api.generatedFiles({roomId:f.other})).items.length,0);await host.close();host=await startHost({root:f.root,upstream:f.upstream.options});assert.equal((await api.generatedFiles({roomId:f.roomId})).items.length,1);const room=(await f.upstream.membership(f.roomId)).room;assert.equal(f.broker.room.archiveRoom({roomId:f.roomId,expectedRoomRevision:room.revision},{sessionId:'file-source-revoked',requestSource:'user',actor:{kind:'user',userId:'user.local'},issuedAt:new Date().toISOString()}).ok,true);await assert.rejects(api.generatedFiles({roomId:f.roomId}),/team_scope_changed/);}finally{await host?.close();await f.close();}});

test('message artifact metadata survives trace eviction and stays scoped after restart',async()=>{const f=await fixture();try{
 f.store.enqueue('message-artifacts',f.roomId,'message-origin');const job=f.store.job('message-artifacts');job.activeBotId=f.botId;job.state='delivered';
 const event={id:'message-file',name:'write',state:'committed',botId:f.botId,file:captureGeneratedFile(f.path,f.root,f.roomId)};
 recordGeneratedFile(f.store,job,event);recordGeneratedFile(f.store,job,{...event,state:'completed'});
 job.toolTrace=Array.from({length:100},(_,n)=>({id:'later-'+n,name:'read',state:'completed'}));f.store.save(job);
 const check=(store:TeamStore)=>{const projected=store.workPage(f.roomId).jobs.find((j:any)=>j.id===job.id)!;assert.equal(projected.toolTrace.length,20);assert.equal(projected.generatedFiles.length,1);assert.equal(projected.generatedFiles[0].id,event.id);assert.equal(projected.generatedFiles[0].file.name,'fictional-report.md');assert.ok(!JSON.stringify(projected.generatedFiles).includes(f.path));assert.equal(store.generatedFilesForJob(f.other,job.id).length,0);};
 check(f.store);const restarted=new TeamStore(f.root);try{check(restarted);}finally{restarted.close();}
 }finally{await f.close();}});

test('message file entries use the last successful save per host and path without weakening receipt checks',async()=>{const f=await fixture();try{
 f.store.enqueue('edited-report',f.roomId,'edited-origin');const job=f.store.job('edited-report');job.activeBotId=f.botId;job.state='delivered';
 const first={id:'first-save',name:'write',state:'completed',botId:f.botId,finishedAt:'2026-11-17T01:00:00Z',file:captureGeneratedFile(f.path,f.root,f.roomId)};
 recordGeneratedFile(f.store,job,first);writeFileSync(f.path,'# Revised report');
 const last={...first,id:'last-save',name:'edit',finishedAt:'2026-11-17T01:00:01Z',file:captureGeneratedFile(f.path,f.root,f.roomId)};recordGeneratedFile(f.store,job,last);
 const otherPath=join(dirname(f.path),'other','fictional-report.md');mkdirSync(join(dirname(f.path),'other'));writeFileSync(otherPath,'# Different file with the same name');
 recordGeneratedFile(f.store,job,{...last,id:'different-path',file:captureGeneratedFile(otherPath,f.root,f.roomId)});
 recordGeneratedFile(f.store,job,{...last,id:'failed-edit',state:'failed'});job.toolTrace=[];f.store.save(job);
 const check=(store:TeamStore)=>{const files=store.generatedFilesForJob(f.roomId,job.id);assert.deepEqual(files.map((file:any)=>file.id).sort(),['different-path','last-save']);assert.ok(!JSON.stringify(files).includes(f.path));assert.equal(store.generatedFilesForJob(f.other,job.id).length,0);assert.throws(()=>generatedFilePath(store,f.roomId,first.id),/generated_file_changed/);assert.equal(generatedFilePath(store,f.roomId,last.id),f.path);assert.equal(generatedFileRecords(store,f.roomId).items.length,3);};
 check(f.store);const restarted=new TeamStore(f.root);try{check(restarted);}finally{restarted.close();}
 }finally{await f.close();}});

test('同一作者同一位置的网页回执跨工作关联，路径不出宿主，旧文件仍校验原始字节',async()=>{
 const f=await fixture();
 try{
  const path=join(dirname(f.path),'report.html'),other=join(dirname(f.path),'another','report.html');
  mkdirSync(dirname(other));
  const save=(jobId:string,target:string,botId:string)=>{
   f.store.enqueue(jobId,f.roomId,'origin-'+jobId);
   const job=f.store.job(jobId);
   writeFileSync(target,'<!doctype html><title>'+jobId+'</title>');
   const file=captureGeneratedFile(target,f.root,f.roomId);
   recordGeneratedFile(f.store,job,{id:jobId,name:'write',state:'completed',botId,file});
   const projected=f.store.generatedFilesForJob(f.roomId,jobId)[0]!.file;
   assert.equal(projected.sha256,file.sha256);
   assert.equal(typeof projected.savedAt,'number');
   assert.match(String(projected.htmlSeries),/^[a-f0-9]{64}$/);
   assert.ok(!JSON.stringify(projected).includes(dirname(f.path)));
   return projected.htmlSeries;
  };
  const series=save('v1',path,f.botId);
  assert.equal(save('v2',path,f.botId),series);
  assert.notEqual(save('other-path',other,f.botId),series);
  assert.notEqual(save('other-author',path,'another-author'),series);
  assert.throws(()=>generatedFilePath(f.store,f.roomId,'v1'),/generated_file_changed/);
 }finally{await f.close();}
});
