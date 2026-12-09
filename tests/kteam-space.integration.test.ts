import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import os,{homedir,tmpdir} from 'node:os';import {join,resolve} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {createDesktopAPI,dispatchDesktop} from '../desktop/semantic-api.js';
import {harnessLocation} from '../src/runtime/harness-storage.js';
import {createHarness} from '../src/runtime/harness.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {hostRequest} from '../src/service/client.js';
import {initConfig} from '../src/service/config.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {defaultWorkspaceRoot,effectiveWorkspace} from '../src/service/kteam-space.js';
import {startHost} from '../src/service/server.js';
import {TeamStore} from '../src/service/team-store.js';
import {realUpstreams} from './helpers/real-upstreams.js';
import {fixtureLink} from './helpers/fixture-link.js';
import {privateTempDir} from './helpers/private-temp.js';

test('a renamed built-in space recovers existing member folders without moving custom or unverified workspaces',()=>{
 const home=privateTempDir(join(tmpdir(),'kteam-space-rename-'));
 const homeKey=process.platform==='win32'?'USERPROFILE':'HOME',previous=process.env[homeKey];
 process.env[homeKey]=home;
 const root=join(home,'.kteam'),legacy=join(home,'KTeam Space'),current=join(home,'KTeamSpace');
 mkdirSync(root,{mode:0o700});
 const store=new TeamStore(root);
 const key=(botId:string)=>'kteam-space-workspace:'+JSON.stringify([null,botId]);
 try{
  const old={path:legacy,revision:0},next={path:current,revision:1};
  store.setState('kteam-space-settings',next);
  for(const botId of ['writer','missing','redirected'])store.setState(key(botId),old);
  const original=join(legacy,'bots','writer');
  mkdirSync(original,{recursive:true,mode:0o700});
  writeFileSync(join(original,'draft.md'),'existing work');
  mkdirSync(join(current,'bots','writer'),{recursive:true,mode:0o700});
  assert.equal(effectiveWorkspace(store,'writer'),original);
  assert.deepEqual(store.state(key('writer')),old);

  renameSync(current,join(home,'separate'));
  renameSync(legacy,current);
  const relocated=join(current,'bots','writer');
  const unrelated=join(home,'unrelated');
  mkdirSync(unrelated,{mode:0o700});
  fixtureLink(unrelated,join(current,'bots','redirected'));
  assert.throws(()=>effectiveWorkspace(store,'redirected'),/space_unavailable/);
  assert.throws(()=>effectiveWorkspace(store,'missing'),/space_unavailable/);
  assert.deepEqual(store.state(key('missing')),old);
  assert.deepEqual(store.state(key('redirected')),old);
  assert.equal(existsSync(join(current,'bots','missing')),false);

  const custom={path:join(home,'old-custom'),revision:3};
  store.setState(key('custom'),custom);
  mkdirSync(join(current,'bots','custom'),{mode:0o700});
  assert.throws(()=>effectiveWorkspace(store,'custom'),/space_unavailable/);
  assert.deepEqual(store.state(key('custom')),custom);

  assert.equal(effectiveWorkspace(store,'writer'),relocated);
  assert.deepEqual(store.state(key('writer')),next);
  assert.equal(effectiveWorkspace(store,'writer'),relocated);
  assert.equal(readFileSync(join(relocated,'draft.md'),'utf8'),'existing work');
 }finally{
  store.close();
  if(previous===undefined)delete process.env[homeKey];else process.env[homeKey]=previous;
  rmSync(home,{recursive:true,force:true});
 }
});

test('an intact workspace follows the renamed default while existing and missing roots keep their assignments',t=>{
 const home=realpathSync(mkdtempSync(join(tmpdir(),'kteam-space-rename-')));
 t.mock.method(os,'homedir',()=>home);
 syncBuiltinESMExports();
 const data=join(home,'.kteam'),before=join(home,'KTeam Space'),after=join(home,'KTeamSpace');
 mkdirSync(data);
 const store=new TeamStore(data);
 try{
  const room='fixture-group';
  store.configure({roomId:room,goal:'',mode:'mentions',paused:false,quiet:false,revision:0,maxRuns:8,dailyCalls:20,kind:'group'},0);
  const assigned=(roomId:string|null,botId:string)=>'kteam-space-workspace:'+JSON.stringify([roomId,botId]);
  const grouped=assigned(room,'developer'),direct=assigned(null,'quality'),missing=assigned(room,'missing'),custom=assigned(room,'custom');
  for(const key of [grouped,direct,missing])store.setState(key,{path:before,revision:0});
  const customRoot=join(home,'Custom Work'),customTarget=join(customRoot,'groups',room,'custom');
  mkdirSync(customTarget,{recursive:true});
  store.setState(custom,{path:customRoot,revision:2});
  const oldGroup=join(before,'groups',room,'developer'),oldBot=join(before,'bots','quality');
  mkdirSync(oldGroup,{recursive:true});mkdirSync(oldBot,{recursive:true});
  writeFileSync(join(oldGroup,'draft.md'),'existing draft');
  assert.equal(effectiveWorkspace(store,'developer',room),oldGroup);
  renameSync(before,after);
  store.setState('kteam-space-settings',{path:after,revision:1});

  const newGroup=join(after,'groups',room,'developer');
  assert.equal(effectiveWorkspace(store,'developer',room),newGroup);
  assert.equal(effectiveWorkspace(store,'developer',room),newGroup);
  assert.deepEqual(store.state(grouped),{path:after,revision:1});
  assert.equal(readFileSync(join(newGroup,'draft.md'),'utf8'),'existing draft');
  assert.equal(effectiveWorkspace(store,'quality'),join(after,'bots','quality'));
  assert.equal(effectiveWorkspace(store,'custom',room),customTarget);
  assert.throws(()=>effectiveWorkspace(store,'missing',room),/space_unavailable/);
  assert.equal(existsSync(join(after,'groups',room,'missing')),false);
  fixtureLink(customTarget,join(after,'groups',room,'missing'));
  assert.throws(()=>effectiveWorkspace(store,'missing',room),/space_unavailable/);
  assert.deepEqual(store.state(missing),{path:before,revision:0});
 }finally{
  store.close();t.mock.restoreAll();syncBuiltinESMExports();
  rmSync(home,{recursive:true,force:true});
 }
});

test('KTeam Space initializes, serves real work, and preserves allocated workspaces and explicit overrides after restart',async()=>{
 const fixture=await realUpstreams(),root=join(fixture.root,'host'),models=join(fixture.root,'models');
 mkdirSync(root,{mode:0o700});mkdirSync(models,{mode:0o700});
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 process.env.KTEAM_MODEL_CONFIG_DIR=models;
 let legacyMemoryRead=false;
 const removal=process.platform==='win32'?'rmdir /s /q protected-directory':'rm -r protected-directory';
 const provider=createServer(async(request,response)=>{
  let raw='';for await(const chunk of request)raw+=chunk;
  const input=JSON.parse(raw);
  if(input.messages.some((message:any)=>message.role==='system'&&String(message.content).includes('spacelegacyfixture')))legacyMemoryRead=true;
  const willWrite=input.tools?.some((tool:any)=>tool.function?.name==='write')&&!input.messages.some((message:any)=>message.role==='tool');
  const calls=[
   {index:0,id:'space-write',type:'function',function:{name:'write',arguments:JSON.stringify({file_path:'space-proof.md',content:'isolated workspace proof'})}},
   {index:1,id:'space-mkdir',type:'function',function:{name:'bash',arguments:JSON.stringify({command:'mkdir kept'})}},
   {index:2,id:'space-remove-file',type:'function',function:{name:'bash',arguments:JSON.stringify({command:process.platform==='win32'?'del discarded.txt':'rm discarded.txt'})}},
   {index:3,id:'space-shared-write',type:'function',function:{name:'write',arguments:JSON.stringify({file_path:join(root+'-space','shared','proof.md'),content:'shared workspace proof'})}},
   {index:4,id:'space-root-mkdir',type:'function',function:{name:'bash',arguments:JSON.stringify({command:'mkdir shared-output',workdir:root+'-space'})}},
   {index:5,id:'space-remove-directory',type:'function',function:{name:'bash',arguments:JSON.stringify({command:removal})}},
  ];
  const delta=willWrite?{role:'assistant',tool_calls:calls}:{role:'assistant',content:'工作目录已核对。'};
  response.writeHead(200,{'content-type':'text/event-stream'});
  for(const [data,finish] of [[delta,null],[{},willWrite?'tool_calls':'stop']]){
   response.write('data: '+JSON.stringify({id:'space-fixture',object:'chat.completion.chunk',model:'space-fixture',choices:[{index:0,delta:data,finish_reason:finish}]})+'\n\n');
  }
  response.end('data: [DONE]\n\n');
 });
 provider.listen(0,'127.0.0.1');await once(provider,'listening');
 let host:Awaited<ReturnType<typeof startHost>>|undefined;
 let store:TeamStore|undefined;
 try{
  const options=fixture.upstream.options;
  initConfig(root,{version:1,brokerUrl:options.brokerUrl,kswarmUrl:options.kswarmUrl});
  const core=await sharedRuntime(),configuration=await core.loadConfig();
  configuration.providers.openai={protocol:'openai_legacy',apiKey:'fixture-key',baseUrl:'http://127.0.0.1:'+(provider.address() as {port:number}).port+'/v1'};
  configuration.models.fixture={provider:'openai',model:'space-fixture'};
  configuration.defaultModelId='fixture';
  writeFileSync(join(models,'config.json'),JSON.stringify(configuration),{mode:0o600});
  host=await startHost({root,upstream:options});
  const api=createDesktopAPI((route,value)=>hostRequest(root,'kteam-main',route,value));
  const initial=(await dispatchDesktop(api,'spaceSettings',[]) as any).space;
  assert.deepEqual(initial,{path:root+'-space',defaultPath:root+'-space',revision:0,available:true});
  assert.ok(existsSync(initial.path));
  await assert.rejects(hostRequest(root,'kteam-companion','/v1/app/space'),/app_settings_forbidden/);
  await assert.rejects(hostRequest(root,'kteam-companion','/v1/app/space',{path:join(fixture.root,'denied'),expectedRevision:0}),/app_settings_forbidden/);
  assert.equal(existsSync(join(fixture.root,'denied')),false);
  for(const path of [root,join(root,'credential'),fixture.root,'workspace-relative']){
   await assert.rejects(api.saveSpaceSettings({path,expectedRevision:0}),/space_path_invalid/);
  }
  const assistant=await api.ensureAssistant();
  store=new TeamStore(root);
  const binding=store.binding(assistant.botId)!;
  const legacy=harnessLocation({root,botId:assistant.botId,roomId:assistant.roomId,bindingRevision:binding.revision,fingerprint:binding.fingerprint},realpathSync(homedir()));
  mkdirSync(legacy.directory,{recursive:true,mode:0o700});
  const memory=new core.LayeredMemoryStore(core.resolveLayeredConfig({dbPath:join(legacy.directory,'memory.sqlite'),compaction:{autoCompact:false}}));
  await memory.save({id:'spacelegacyfixture',scope:'global',title:'spacelegacyfixture',summary:'A synthetic memory from the original workspace.',tags:[],updatedAt:Date.now()});
  await memory.close();
  const view=await api.memberWorkspace({roomId:assistant.roomId,botId:assistant.botId});
  const botPath=join(initial.path,'bots',assistant.botId);
  assert.equal(view.workspace.path,botPath);
  assert.equal(view.workspace.configured,false);
  assert.equal(defaultWorkspaceRoot(store,botPath),initial.path);
  mkdirSync(join(initial.path,'shared'));
  writeFileSync(join(initial.path,'root-proof.md'),'root workspace proof');
  writeFileSync(join(botPath,'discarded.txt'),'synthetic file to remove');
  const oldNotes=join(fixture.root,'outside');mkdirSync(oldNotes);
  fixtureLink(oldNotes,join(botPath,'linked'));
  const harness=await createHarness({workspace:botPath,signal:new AbortController().signal,assertCurrent:async()=>{},
   scope:{root,roomId:assistant.roomId,botId:assistant.botId,bindingRevision:binding.revision,fingerprint:binding.fingerprint,profileRevision:0,managedWorkspace:true}});
  const permission=harness.registryOptions.permissionManager;
  for(const path of ['../outside.md','linked/escaped.md','.env'])
   assert.notEqual(await permission.check('write',{file_path:path,content:'must not be allowed'}),'allow',path);
  mkdirSync(join(botPath,'protected-directory'));
  const moving=process.platform==='win32'?'move protected-directory renamed-directory':'mv protected-directory renamed-directory';
  assert.equal(await permission.check('bash',{command:moving}),'allow');
  const copying=process.platform==='win32'?'copy discarded.txt protected-directory':'cp discarded.txt protected-directory';
  assert.equal(await permission.check('bash',{command:copying}),'allow');
  assert.equal(await permission.check('bash',{command:removal}),'prompt');
  const symlinkWrite=process.platform==='win32'?'echo value>linked\\escaped.md':'echo value >linked/escaped.md';
  assert.notEqual(await permission.check('bash',{command:symlinkWrite}),'allow');
  const dynamic=process.platform==='win32'?'mkdir "%USERPROFILE%\\escaped"':'mkdir "$HOME/escaped"';
  assert.notEqual(await permission.check('bash',{command:dynamic}),'allow');
  if(process.platform!=='win32'){
   const shared=await createHarness({workspace:botPath,defaultWorkspaceRoot:initial.path,signal:AbortSignal.timeout(10000),assertCurrent:async()=>{}});
   const registry=new core.ToolRegistry(shared.registryOptions,shared.tools);
   try{
    const command='cd "'+initial.path+'" && wc -c root-proof.md && shasum -a 256 root-proof.md && cat root-proof.md';
    assert.equal(await shared.registryOptions.permissionManager.check('bash',{command}),'allow');
    assert.match(await registry.executeTool('bash',{command}),/root workspace proof/);
    for(const workdir of [oldNotes,join(botPath,'linked')])
     assert.notEqual(await shared.registryOptions.permissionManager.check('bash',{command:'mkdir escaped',workdir}),'allow');
    assert.notEqual(await shared.registryOptions.permissionManager.check('write',{file_path:join(botPath,'linked','escaped.md'),content:'outside'}),'allow');
   }finally{registry.dispose();}
  }
  await api.send({roomId:assistant.roomId,id:'msg_'+'c'.repeat(32),text:'请在当前工作目录生成一份验收文件。'});
  const deadline=Date.now()+30000;
  let completed=false,checkedDirectoryApproval=false;
  while(Date.now()<deadline){
   const {approvals}=await api.toolApprovals();
   for(const pending of approvals){
    assert.equal(checkedDirectoryApproval,false,'only directory removal may ask for approval');
    assert.equal(pending.toolName,'bash');
    assert.match(pending.display,/protected-directory/);
    assert.equal(pending.canAlways,false);
    assert.equal(existsSync(join(botPath,'protected-directory')),true);
    await api.decideToolApproval({id:pending.id,expectedHash:pending.hash,decision:'deny'});
    checkedDirectoryApproval=true;
   }
   const {messages}=await api.conversationHistory({roomId:assistant.roomId,tail:true});
   if(messages.some((message:any)=>message.sender.kind==='agent'&&message.text==='工作目录已核对。')){completed=true;break;}
   await delay(70);
  }
  const jobs=(await api.work(assistant.roomId)).jobs;
  assert.ok(completed,'the original hosted runner must deliver after the real file tool: '+JSON.stringify(jobs.map((job:any)=>({state:job.state,failure:job.failure,trace:job.toolTrace?.map((event:any)=>[event.name,event.state,event.code])}))));
  assert.equal(readFileSync(join(botPath,'space-proof.md'),'utf8'),'isolated workspace proof');
  const sharedProof=join(initial.path,'shared','proof.md');
  assert.ok(existsSync(sharedProof),JSON.stringify(jobs.flatMap((job:any)=>job.toolTrace??[]).filter((event:any)=>event.name==='write')));
  assert.equal(readFileSync(sharedProof,'utf8'),'shared workspace proof');
  assert.equal(existsSync(join(initial.path,'shared-output')),true);
  assert.equal(existsSync(join(botPath,'discarded.txt')),false);
  assert.equal(existsSync(join(botPath,'kept')),true);
  assert.equal(checkedDirectoryApproval,true);
  assert.equal(existsSync(join(botPath,'protected-directory')),true);
  assert.equal(legacyMemoryRead,true);

  const nextRoot=join(fixture.root,'custom','Space');
  const saved=(await dispatchDesktop(api,'saveSpaceSettings',[{path:nextRoot,expectedRevision:0}]) as any).space;
  assert.equal(defaultWorkspaceRoot(store,botPath),undefined);
  assert.deepEqual(saved,{...initial,path:nextRoot,revision:1});
  assert.equal((await api.saveSpaceSettings({path:nextRoot,expectedRevision:1})).space.revision,1);
  await assert.rejects(api.saveSpaceSettings({path:join(fixture.root,'stale'),expectedRevision:0}),/space_settings_changed/);
  assert.equal(existsSync(join(fixture.root,'stale')),false);

  const coordinator=new TeamCoordinator(fixture.upstream,store,host.epoch);
  const member=await coordinator.createMember({name:'新成员',modelId:'fixture',requestId:'space-member'},{requestSource:'user'});
  const created=await coordinator.createGroup({title:'验收群',memberAgentIds:[member.bot.id],requestId:'space-group'},{requestSource:'user'});
  const group=created.room.roomId,memberId=member.bot.id;
  const newBot=join(nextRoot,'bots',memberId),newGroup=join(nextRoot,'groups',group,memberId);
  assert.equal((await api.memberWorkspace({roomId:member.roomId,botId:memberId})).workspace.path,newBot);
  assert.equal((await api.memberWorkspace({roomId:group,botId:memberId})).workspace.path,newGroup);
  assert.equal((await api.memberWorkspace({roomId:assistant.roomId,botId:assistant.botId})).workspace.path,botPath);
  const project=join(fixture.root,'existing-project');mkdirSync(project);
  assert.equal(effectiveWorkspace(store,memberId,group,project),project);
  assert.equal(effectiveWorkspace(store,memberId,group),newGroup);
  const oldGroup=newGroup+'-old';renameSync(newGroup,oldGroup);
  fixtureLink(project,newGroup);
  assert.throws(()=>effectiveWorkspace(store!,memberId,group),/space_directory_changed/);

  store.close();store=undefined;
  await host.close();
  host=await startHost({root,upstream:options});
  assert.equal((await api.spaceSettings()).space.path,nextRoot);
  assert.equal((await api.memberWorkspace({roomId:member.roomId,botId:memberId})).workspace.path,newBot);
  const reset=await api.saveSpaceSettings({path:'',expectedRevision:1});
  assert.equal(reset.space.path,initial.path);
  assert.equal((await api.memberWorkspace({roomId:member.roomId,botId:memberId})).workspace.path,newBot);
  assert.equal(readFileSync(join(botPath,'space-proof.md'),'utf8'),'isolated workspace proof');
 }finally{
  store?.close();await host?.close();
  provider.closeAllConnections();await new Promise<void>(done=>provider.close(()=>done()));
  await fixture.close();
 }
});
