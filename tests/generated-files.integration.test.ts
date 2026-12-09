import {fixtureLink as symlinkSync} from './helpers/fixture-link.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {mkdirSync,readFileSync,writeFileSync,unlinkSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {privateTempDir} from './helpers/private-temp.js';
import {captureGeneratedFile,generatedFilePreview} from '../src/runtime/generated-files.js';
import {recordGeneratedFile} from '../src/runtime/generated-file-receipts.js';
import {observeTerminalFileOutputs,changedTerminalFileOutputs} from '../src/runtime/terminal-file-outputs.js';
import {realUpstreams} from './helpers/real-upstreams.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {startHost} from '../src/service/server.js';
import {initConfig} from '../src/service/config.js';
import {hostRequest} from '../src/service/client.js';
import {saveArtifact} from '../desktop/artifact-download.js';
import {artifactLocationRoute} from '../src/protocol/artifact-download.js';

test('terminal output receipts require changed regular files in the readable work directory',async()=>{
 const root=privateTempDir(join(tmpdir(),'kteam-terminal-files-'));
 const cwd=join(root,'workspace'),privateRoot=join(cwd,'host'),scope={root:privateRoot,roomId:'fixture'};
 const changed=join(cwd,'updated.md'),same=join(cwd,'unchanged.md'),created=join(cwd,'new.md');
 const outside=join(root,'outside.md'),denied=join(cwd,'denied.md'),internal=join(privateRoot,'private.md'),alias=join(cwd,'alias.md');
 try{
  mkdirSync(privateRoot,{recursive:true});
  for(const path of [changed,same,outside,denied,internal])writeFileSync(path,'before');
  symlinkSync(outside,alias);
  const command=[changed,same,created,outside,denied,internal,alias].map(path=>'echo after >> "'+path+'"').join(' && ');
  const canRead=async(path:string)=>path!==denied;
  const candidates=await observeTerminalFileOutputs({command},cwd,scope,canRead);
  assert.ok(candidates.every(row=>[changed,same,created].includes(row.path)));
  for(const path of [changed,created,outside,denied,internal])writeFileSync(path,'after');
  assert.deepEqual((await changedTerminalFileOutputs(candidates,scope,canRead)).map(file=>file.name),['updated.md','new.md']);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('real authenticated host opens only unchanged generated HTML receipts in the current Room, including after restart',async()=>{
 const f=await realUpstreams(),root=join(f.root,'host'),path=join(f.root,'fictional-report.html');mkdirSync(root,{mode:0o700});writeFileSync(path,'<!doctype html><title>虚构测试报告</title>');
 const largePath=join(f.root,'fictional-large.pdf'),largeBytes=Buffer.alloc(3*1024*1024,0xff);
 writeFileSync(largePath,largeBytes);
 const store=new TeamStore(root),coordinator=new TeamCoordinator(f.upstream,store,1,{catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'})});let host:any;
 try{
  const a=await coordinator.bootstrap({requestSource:'user'}),b=await coordinator.createGroup({title:'隔离测试群',memberAgentIds:[a.botId],requestId:'other-room'},{requestSource:'user'});
  store.enqueue('generated-proof',a.roomId,'fictional-origin');const job=store.jobs(a.roomId)[0];job.state='delivered';job.toolTrace=[{id:'render-proof',name:'mcp__report-renderer__render_report',state:'completed',file:captureGeneratedFile(path,root,a.roomId)},{id:'large-proof',name:'write',state:'completed',file:captureGeneratedFile(largePath,root,a.roomId)}];store.save(job);store.close();
  initConfig(root,{version:1,brokerUrl:f.upstream.options.brokerUrl,kswarmUrl:f.upstream.options.kswarmUrl});host=await startHost({root,upstream:f.upstream.options});
  const route=(room:string,id='render-proof')=>`/v1/teams/${encodeURIComponent(room)}/generated-file-open?toolCallId=${id}`;
  assert.equal((await hostRequest(root,'kteam-main',route(a.roomId))).path,path);
  const artifactSource={roomId:a.roomId,toolCallId:'render-proof'};
  assert.equal((await hostRequest(root,'kteam-main',artifactLocationRoute,artifactSource)).path,path);
  await assert.rejects(hostRequest(root,'kteam-main',artifactLocationRoute,{...artifactSource,roomId:b.room.roomId}),/generated_file_not_found/);
  const previewRoute=route(a.roomId).replace('generated-file-open','generated-file-preview');const preview=await hostRequest(root,'kteam-main',previewRoute);assert.equal(preview.kind,'html');assert.equal(preview.content,'<!doctype html><title>虚构测试报告</title>');assert.equal(preview.name,'fictional-report.html');assert.equal('path' in preview,false);assert.equal('content' in captureGeneratedFile(path,root,a.roomId),false);
  await assert.rejects(hostRequest(root,'kteam-companion',previewRoute),/generated_file_forbidden/);await assert.rejects(hostRequest(root,'kteam-main',route(b.room.roomId).replace('generated-file-open','generated-file-preview')),/generated_file_not_found/);
  await assert.rejects(hostRequest(root,'kteam-companion',route(a.roomId)),/generated_file_forbidden/);
  await assert.rejects(hostRequest(root,'kteam-main',route(b.room.roomId)),/generated_file_not_found/);
  await assert.rejects(hostRequest(root,'kteam-main',route(a.roomId,'forged')),/generated_file_not_found/);
  await host.close();host=await startHost({root,upstream:f.upstream.options});assert.equal((await hostRequest(root,'kteam-main',route(a.roomId))).path,path);
  const again=await hostRequest(root,'kteam-main',previewRoute);assert.equal(again.content,preview.content);
  const largePreview=await hostRequest(root,'kteam-main',route(a.roomId,'large-proof').replace('generated-file-open','generated-file-preview'));
  assert.equal(largePreview.kind,'unsupported');
  const destination=join(f.root,'downloaded.pdf'),source={roomId:a.roomId,toolCallId:'large-proof'};
  await assert.rejects(saveArtifact(root,{...source,roomId:b.room.roomId},async()=>assert.fail('chooser opened for another Room')),/generated_file_not_found/);
  assert.deepEqual(await saveArtifact(root,source,async name=>{assert.equal(name,'fictional-large.pdf');return destination;}),{ok:true,cancelled:false});
  assert.deepEqual(readFileSync(destination),largeBytes);
  writeFileSync(path,'changed');await assert.rejects(hostRequest(root,'kteam-main',previewRoute),/generated_file_changed/);await assert.rejects(hostRequest(root,'kteam-main',route(a.roomId)),/generated_file_changed/);
  await assert.rejects(hostRequest(root,'kteam-main',artifactLocationRoute,artifactSource),/generated_file_changed/);
  unlinkSync(path);symlinkSync(join(root,'host.log'),path);await assert.rejects(hostRequest(root,'kteam-main',route(a.roomId)),/generated_file_changed/);
  writeFileSync(join(root,'private.html'),'private');assert.throws(()=>captureGeneratedFile(join(root,'private.html'),root,a.roomId),/generated_file_forbidden/);
 }finally{await host?.close();try{store.close();}catch{}await f.close();}
});


test('verified previews preserve UTF-8 and image bytes while large or unsupported formats retain external opening',async()=>{
 const f=await realUpstreams(),root=join(f.root,'preview-host');mkdirSync(root,{mode:0o700});const store=new TeamStore(root);
 try{
  const samples=[{name:'分析.md',content:Buffer.from('# 中文分析\n已完成'),kind:'markdown'}, {name:'result.json',content:Buffer.from('{"result":"正确"}'),kind:'text'}, {name:'chart.png',content:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB','base64'),kind:'image'}, {name:'large.html',content:Buffer.from('x'.repeat(1600*1024)),kind:'unsupported'}, {name:'report.pdf',content:Buffer.from('%PDF-1.7'),kind:'unsupported'}];
  for(const [index,sample]of samples.entries()){
   const path=join(f.root,sample.name),toolCallId='preview-'+index;writeFileSync(path,sample.content);store.enqueue('job-'+index,'room','origin-'+index);const job=store.job('job-'+index);job.state='delivered';job.toolTrace=[{id:toolCallId,name:'write',state:'completed',file:captureGeneratedFile(path,root,'room')}];store.save(job);recordGeneratedFile(store,job,job.toolTrace[0]);
   const preview=generatedFilePreview(store,'room',toolCallId);assert.equal(preview.kind,sample.kind);assert.equal(preview.name,sample.name);assert.equal(preview.bytes,sample.content.length);assert.equal('path'in preview,false);
   if(sample.kind==='image')assert.deepEqual(Buffer.from(preview.content,'base64'),sample.content);else if(sample.kind==='unsupported')assert.equal(preview.content,'');else assert.equal(preview.content,sample.content.toString('utf8'));
   if(sample.name==='large.html')assert.equal('reason'in preview?preview.reason:undefined,'preview_too_large');
  }
 }finally{store.close();await f.close();}
});

test('a network hostname change does not invalidate a local successful receipt or bypass byte and Room checks',async()=>{
 const f=await realUpstreams(),root=join(f.root,'renamed-host'),path=join(f.root,'report.md');mkdirSync(root,{mode:0o700});writeFileSync(path,'# Saved locally');const store=new TeamStore(root);
 try{store.enqueue('renamed-machine-job','room','origin');const job=store.job('renamed-machine-job');const file={...captureGeneratedFile(path,root,'room'),hostId:'previous-bonjour-name.local'};recordGeneratedFile(store,job,{id:'local-save',name:'write',state:'completed',file});
 assert.equal(generatedFilePreview(store,'room','local-save').content,'# Saved locally');assert.throws(()=>generatedFilePreview(store,'other-room','local-save'),/generated_file_not_found/);assert.throws(()=>generatedFilePreview(store,'room','unrecorded-model-link'),/generated_file_not_found/);
 writeFileSync(path,'# Changed outside the saved effect');assert.throws(()=>generatedFilePreview(store,'room','local-save'),/generated_file_changed/);
 }finally{store.close();await f.close();}
});
