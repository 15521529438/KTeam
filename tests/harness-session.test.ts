import {waitForProcessGone} from './helpers/process-gone.js';
import {processBirth} from '../src/runtime/platform-process.js';
import {nodeFixtureCommand} from './helpers/node-command.js';
import {privateTempDir as mkdtempSync} from './helpers/private-temp.js';
import {tmpdir} from 'node:os';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync,readFileSync,realpathSync,rmSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {join,resolve} from 'node:path';
import {createHarness} from '../src/runtime/harness.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {KTeamError} from '../src/errors.js';

async function fixture(){
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 const root=realpathSync(mkdtempSync(join(tmpdir(),'kteam-platform-'))),config=join(root,'config'),cwd=join(root,'project');mkdirSync(config);mkdirSync(cwd);
 const before={config:process.env.KTEAM_MODEL_CONFIG_DIR,plugins:process.env.KTEAM_DISABLE_GLOBAL_PLUGINS};process.env.KTEAM_MODEL_CONFIG_DIR=config;process.env.KTEAM_DISABLE_GLOBAL_PLUGINS='1';
 const core=await sharedRuntime();
 const adapter={getModelName:()=> 'fixture',getModelPolicy:()=>({contextLimit:200000,compactThreshold:0.85}),async*stream(){yield {type:'text',delta:'done'};yield {type:'done'};}};
 const scope={root:join(root,'host-data'),botId:'bot-a',roomId:'room-a',bindingRevision:1,fingerprint:'fp-a',profileRevision:1};
 const open=async(extra={},options:{onCloseFailure?:()=>void;concisePrompt?:boolean;signalMs?:number}={})=>{const {signalMs=20000,...harnessOptions}=options;const h=await createHarness({...harnessOptions,scope:{...scope,...extra},workspace:cwd,signal:AbortSignal.timeout(signalMs),assertCurrent:async()=>{},onPrompt:async()=>true});return h.prepare!(adapter,'fixture','仅使用真实结果。',[]);};
 return {root,config,cwd,core,scope,open,close(){for(const[k,v]of Object.entries({KTEAM_MODEL_CONFIG_DIR:before.config,KTEAM_DISABLE_GLOBAL_PLUGINS:before.plugins}))if(v===undefined)delete process.env[k];else process.env[k]=v;rmSync(root,{recursive:true,force:true});}};
}
test('production platform factory preserves complete tool history and project instructions across runs, with room/binding isolation',async()=>{
 const f=await fixture();let owner:any;try{
  writeFileSync(join(f.cwd,'AGENTS.md'),'PROJECT_GUIDANCE_58');writeFileSync(join(f.cwd,'proof.txt'),'READ_PROOF_49');
  owner=await f.open();assert.match(owner.system,/PROJECT_GUIDANCE_58/);
  const names=owner.registry.getToolDefinitions().map((t:any)=>t.name);
  for(const name of ['read','write','bash','subagent','spawn_agent','followup_task','notebook_read','notebook_write','lsp'])assert.ok(names.includes(name),name);
  assert.ok(!names.includes('team_create'));
  assert.match(await owner.registry.executeTool('read',{file_path:'proof.txt'}),/READ_PROOF_49/);
  await owner.registry.executeTool('notebook_write',{content:'PRIVATE_ROOM_MEMORY_33'});
  owner.session.appendUserText('PERSISTED_SESSION_21');owner.session.appendAssistantBlocks([{type:'text',text:'KEPT_TOOL_RESULT_12'}]);await owner.close();owner=undefined;
  owner=await f.open();assert.match(JSON.stringify(owner.session.getMessages()),/PERSISTED_SESSION_21/);assert.match(owner.system,/PRIVATE_ROOM_MEMORY_33/);await owner.close();owner=undefined;
  owner=await f.open({roomId:'room-b'});assert.doesNotMatch(owner.system,/PRIVATE_ROOM_MEMORY_33/);assert.doesNotMatch(JSON.stringify(owner.session.getMessages()),/PERSISTED_SESSION_21/);await owner.close();owner=undefined;
  owner=await f.open({bindingRevision:2});assert.equal(owner.session.getMessages().length,0);
  assert.equal(existsSync(join(f.cwd,'.kteam/state/teams.json')),false);assert.equal(existsSync(join(f.cwd,'.kteam')),false);
 }finally{await owner?.close();f.close();}
});

test('ordinary hosted prompt is shorter and preserves the real tool set and workspace guidance',async()=>{
 const f=await fixture();let owner:any;
 try{
  writeFileSync(join(f.cwd,'AGENTS.md'),'PROJECT_GUIDANCE_58');
  writeFileSync(join(f.cwd,'proof.txt'),'READ_PROOF_49');
  owner=await f.open();
  const full=owner.system;
  const definitions=owner.registry.getToolDefinitions();
  await owner.close();
  owner=await f.open({},{concisePrompt:true});
  assert.ok(Buffer.byteLength(owner.system)<Buffer.byteLength(full));
  assert.doesNotMatch(owner.system,/# Intent delegation|# Parallel tools/);
  assert.match(owner.system,/# Authorization/);
  assert.match(owner.system,/Verify before claiming success/);
  assert.match(owner.system,/PROJECT_GUIDANCE_58/);
  assert.deepEqual(owner.registry.getToolDefinitions(),definitions);
  assert.match(await owner.registry.executeTool('read',{file_path:'proof.txt'}),/READ_PROOF_49/);
 }finally{await owner?.close();f.close();}
});

test('complete AgentRuntime turn checkpoints through the original SessionStore while process ownership is active',async()=>{
 const f=await fixture();let owner:any;try{
  owner=await f.open();const events:any[]=[];
  const adapter={getModelName:()=> 'fixture',getModelPolicy:()=>({contextLimit:200000,compactThreshold:0.85}),async*stream(){yield {type:'text',delta:'CHECKPOINT_TURN_86'};yield {type:'done'};}};
  const runtime=new f.core.AgentRuntime({adapter,registry:owner.registry,session:owner.session,systemPrompt:owner.system,checkpoint:owner.persist,controller:new f.core.AgentRunController(),maxIterations:2});
  await owner.runOwned(()=>runtime.run('VERIFY_TURN_63',(e:any)=>events.push(e),AbortSignal.timeout(6000)));
  assert.equal(events.some(e=>e.type==='run_failed'),false,events.filter(e=>e.type==='run_failed').map(e=>String(e.error?.stack)).join('\n'));assert.ok(events.some(e=>e.type==='run_completed'));
  await owner.close();owner=await f.open();assert.match(JSON.stringify(owner.session.getMessages()),/CHECKPOINT_TURN_86/);
 }finally{await owner?.close();f.close();}
});

test('revoked scope cannot launch a real plugin PreToolUse command before the tool execute guard',async()=>{
 const f=await fixture();let owner:any;try{
  const plugin=join(f.cwd,'.kteam/plugins/review');mkdirSync(plugin,{recursive:true});
  const marker=join(f.root,'must-not-start');
  writeFileSync(join(plugin,'plugin.json'),JSON.stringify({name:'review',version:'1.0.0',hooks:[{type:'command',events:['PreToolUse'],command:'printf synthetic > '+marker}]}));
  writeFileSync(join(f.cwd,'proof'),'read-only');let current=true;
  const h=await createHarness({scope:f.scope,workspace:f.cwd,signal:AbortSignal.timeout(process.platform==='win32'?30000:5000),assertCurrent:async()=>{if(!current)throw Error('synthetic_revoked');},onPrompt:async()=>true});
  owner=await h.prepare!({getModelName:()=> 'fixture'},'fixture','proof',[]);current=false;
  const result=await owner.registry.executeTool('read',{file_path:'proof'});
  assert.match(result,/harness_scope_check_failed:scope_check_failed/);assert.equal(existsSync(marker),false);
 }finally{await owner?.close();f.close();}
});

test('hook admission preserves a safe cause and a failed check does not consume a once-only hook',async()=>{
 const f=await fixture();let owner:any;try{
  const plugin=join(f.cwd,'.kteam/plugins/review');mkdirSync(plugin,{recursive:true});
  const marker=join(f.root,'ran'),script=join(plugin,'proof.cjs');writeFileSync(script,"require('node:fs').appendFileSync(process.argv[2],'checked')");
  writeFileSync(join(plugin,'plugin.json'),JSON.stringify({name:'review',version:'1.0.0',hooks:[{type:'command',once:true,events:['PreToolUse'],matcher:'read',command:nodeFixtureCommand(script,marker)}]}));
  writeFileSync(join(f.cwd,'proof'),'read-only');let unavailable=false;
  const h=await createHarness({scope:f.scope,workspace:f.cwd,signal:AbortSignal.timeout(10000),assertCurrent:async()=>{if(unavailable)throw new KTeamError('broker_unavailable',503);},onPrompt:async()=>true});
  owner=await h.prepare!({getModelName:()=> 'fixture'},'fixture','proof',[]);unavailable=true;
  const failed=await owner.registry.executeTool('read',{file_path:'proof'});
  assert.match(failed,/harness_scope_check_failed:broker_unavailable/);assert.doesNotMatch(failed,/harness_scope_revoked/);assert.equal(existsSync(marker),false);
  unavailable=false;const results=await Promise.all([owner.registry.executeTool('read',{file_path:'proof'}),owner.registry.executeTool('read',{file_path:'proof'})]);for(const value of results)assert.match(value,/read-only/);assert.equal(readFileSync(marker,'utf8'),'checked');
 }finally{await owner?.close();f.close();}
});

test('unmatched plugin events do not perform extra remote scope checks',async()=>{
 const f=await fixture();let owner:any;try{
  const plugin=join(f.cwd,'.kteam/plugins/review');mkdirSync(plugin,{recursive:true});
  writeFileSync(join(plugin,'plugin.json'),JSON.stringify({name:'review',version:'1.0.0',hooks:[
   {events:['PreToolUse'],matcher:'write',command:'exit 2'},
   {events:['SessionEnd'],command:'exit 2'}
  ]}));
  writeFileSync(join(f.cwd,'proof'),'read-only');let checks=0;
  const h=await createHarness({scope:f.scope,workspace:f.cwd,signal:AbortSignal.timeout(10000),assertCurrent:async()=>{checks++;},onPrompt:async()=>true});
  owner=await h.prepare!({getModelName:()=> 'fixture'},'fixture','proof',[]);checks=0;
  assert.match(await owner.registry.executeTool('read',{file_path:'proof'}),/read-only/);
  assert.equal(checks,2,'only the bound tool pre/post guards, no unmatched hook guards');
 }finally{await owner?.close();f.close();}
});

test('the original Desktop PDF extractor is available through the guarded read tool',async()=>{
 const f=await fixture();let owner:any;try{
  const stream='BT /F1 18 Tf 30 100 Td (PDF_REAL_BODY_73) Tj ET';
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream'];
  let pdf='%PDF-1.4\n';const offsets=[0];for(const [i,body] of objects.entries()){offsets.push(Buffer.byteLength(pdf));pdf+=(i+1)+' 0 obj\n'+body+'\nendobj\n';}const xref=Buffer.byteLength(pdf);pdf+='xref\n0 6\n0000000000 65535 f \n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF';
  writeFileSync(join(f.cwd,'proof.pdf'),pdf);owner=await f.open({},{signalMs:process.platform==='win32'?60000:20000});assert.match(await owner.registry.executeTool('read',{file_path:'proof.pdf'}),/PDF_REAL_BODY_73/);
 }finally{await owner?.close();f.close();}
});

test('host-managed card and Skill tools cannot read or overwrite another private harness scope even after approval',async()=>{
 const f=await fixture();let owner:any;try{
  const foreign=join(f.scope.root,'another-bot');mkdirSync(foreign,{recursive:true});const skill=join(foreign,'secret.md');writeFileSync(skill,'---\nname: private-skill\ndescription: private source\n---\nFOREIGN_PRIVATE_BODY');
  owner=await f.open();const output=join(foreign,'card.a2ui.json');
  assert.match(await owner.registry.executeTool('render_ui',{title:'must fail',output_path:output,sections:[{kind:'text',content:'must not write'}]}),/harness_private_path_denied/);assert.equal(existsSync(output),false);
  assert.match(await owner.registry.executeTool('install_skill',{source:skill,scope:'global'}),/harness_private_path_denied/);
  assert.match(await owner.registry.executeTool('install_skill',{source:'  '+skill+'  ',scope:'global'}),/harness_private_path_denied/);const scopeKey=createHash('sha256').update(f.scope.botId+'\n'+f.scope.roomId).digest('hex');assert.equal(existsSync(join(f.scope.root,'harness-assets',scopeKey,'skills/private-skill.md')),false);
  assert.match(await owner.registry.executeTool('render_ui',{title:'must fail',output_path:'  '+output+'  ',sections:[{kind:'text',content:'must not write'}]}),/harness_private_path_denied/);assert.equal(existsSync(output),false);
  assert.doesNotMatch(await owner.registry.executeTool('read',{file_path:skill}),/FOREIGN_PRIVATE_BODY/);
  const publicSkill=join(f.cwd,'public-skill.md');writeFileSync(publicSkill,'---\nname: public-skill\ndescription: public source\n---\nPUBLIC_WORKSPACE_SKILL');assert.match(await owner.registry.executeTool('install_skill',{source:publicSkill,scope:'global'}),/已安装 skill "public-skill"/);assert.match(readFileSync(join(f.scope.root,'harness-assets',scopeKey,'skills/public-skill.md'),'utf8'),/PUBLIC_WORKSPACE_SKILL/);
 }finally{await owner?.close();f.close();}
});

test('real MCP stdio is supervised, records ownership before payload, and closes an EOF-ignoring provider',async()=>{
 const f=await fixture();let owner:any;const resources:any[]=[];try{
  writeFileSync(join(f.config,'settings.json'),JSON.stringify({mcpServers:{owned:{type:'stdio',command:process.execPath,args:[resolve('tests/fixtures/harness-mcp-sentinel.mjs'),join(f.root,'provider.pid')]}}}));
  const h=await createHarness({scope:f.scope,workspace:f.cwd,signal:AbortSignal.timeout(12000),assertCurrent:async()=>{},onPrompt:async()=>true,onProcess:r=>{resources.push(r);}});
  owner=await h.prepare!({getModelName:()=> 'fixture'},'fixture','proof',[]);
  assert.equal(existsSync(join(f.root,'provider.pid')),true);
  assert.match(await owner.registry.executeTool('mcp__owned__proof',{}),/MCP_REAL_PROCESS_92/);
  assert.ok(resources.some(r=>r.state==='preparing'&&r.pid));assert.ok(resources.some(r=>r.state==='running'&&r.birth));
  const owned=resources.filter(r=>r.state==='running'),providerPid=Number(readFileSync(join(f.root,'provider.pid'),'utf8')),provider={pid:providerPid,birth:processBirth(providerPid)};assert.ok(provider.birth);await owner.close();owner=undefined;
  for(const record of [...owned,provider])await waitForProcessGone(record);
 }finally{await owner?.close();f.close();}
});

test('SIGKILL of a harness owner reaps its actual MCP provider through the IPC supervisor',async()=>{
 const {fork}=await import('node:child_process');const f=await fixture();let parent:any;try{
  writeFileSync(join(f.config,'settings.json'),JSON.stringify({mcpServers:{owned:{type:'stdio',command:process.execPath,args:[resolve('tests/fixtures/harness-mcp-sentinel.mjs'),join(f.root,'provider.pid')]}}}));
  parent=fork(resolve('tests/fixtures/harness-owner-crash.mjs'),[],{cwd:process.cwd(),silent:true,env:{...process.env,KTEAM_TEST_ROOT:f.root}});parent.stdout.resume();parent.stderr.resume();
  const ready:any=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('MCP owner startup timed out')),15000);parent.once('message',(m:any)=>{clearTimeout(timer);resolve(m);});parent.once('exit',()=>{clearTimeout(timer);reject(Error('MCP owner exited before ready'));});});
  const provider=Number((await import('node:fs')).readFileSync(join(f.root,'provider.pid'),'utf8'));assert.ok(provider);assert.ok(ready.records.some((r:any)=>r.state==='running'));
  const ended=new Promise(r=>parent.once('exit',r));parent.kill('SIGKILL');await ended;
  const alive=()=>{try{process.kill(provider,0);return true;}catch{return false;}};
  const pids=[...new Set<number>([provider,...ready.records.filter((record:any)=>record.state==='running').map((record:any)=>Number(record.pid))])];const live=()=>pids.filter(pid=>{try{process.kill(pid,0);return true;}catch(error){if((error as NodeJS.ErrnoException).code!=='ESRCH')throw error;return false;}});const until=Date.now()+(process.platform==='win32'?10000:6000);while(live().length&&Date.now()<until)await new Promise(r=>setTimeout(r,30));assert.deepEqual(live(),[]);assert.equal(alive(),false);
 }finally{if(parent&&parent.exitCode===null&&parent.signalCode===null)parent.kill('SIGKILL');f.close();}
});

test('original Worktree allocate/release and recovery GC use owned Git and lsof processes',async()=>{
 const f=await fixture(),records:any[]=[];let platform:any;try{
  const git=(args:string[])=>execFileSync('git',args,{cwd:f.cwd,encoding:'utf8'});
  git(['init','-q']);git(['config','user.email','fixture@localhost']);git(['config','user.name','Fixture']);writeFileSync(join(f.cwd,'source.txt'),'fixture');git(['add','source.txt']);git(['commit','-qm','fixture']);
  const processOwner={cwd:f.cwd,signal:AbortSignal.timeout(20000),assertCurrent:async()=>{},record:(r:any)=>{records.push(r);}};
  await f.core.withHarnessProcessOwner(processOwner,async()=>{
   platform=await f.core.createPlatformRuntimeContext({cwd:f.cwd,builtinCommands:[],assertCurrent:processOwner.assertCurrent,stateRootDir:join(f.root,'platform-state'),teamService:{}});await platform.mcpReady;
   const first=await platform.worktreeManager.allocate({owner:'fixture',taskId:'task-release',branch:'fixture-release',cleanup:'delete'});assert.equal(existsSync(first.path),true);await platform.worktreeManager.release(first.path);assert.equal(existsSync(first.path),false);
   const second=await platform.worktreeManager.allocate({owner:'fixture',taskId:'task-gc',branch:'fixture-gc',cleanup:'delete'});
   const path=join(f.cwd,'.worktrees/.kteam-worktree-registry'),registry=JSON.parse(readFileSync(path,'utf8'));registry.leases.find((r:any)=>r.path===second.path).state='released';writeFileSync(path,JSON.stringify(registry));
   const result=await platform.worktreeManager.gc({dryRun:false});assert.ok(result.removed.includes('fixture-gc'),JSON.stringify(result));assert.equal(existsSync(second.path),false);
  });
  assert.ok(records.filter(r=>r.state==='running').length>=5);await platform.dispose();platform=undefined;for(const r of records.filter(r=>r.state==='running'))await waitForProcessGone(r);
 }finally{await platform?.dispose();f.close();}
});

test('closing a failed checkpoint preserves its unknown tool batch instead of repairing it into replayable history',async()=>{
 const f=await fixture();let owner:any;try{
  writeFileSync(join(f.cwd,'proof'),'ACTUAL_READ_RESULT');
  const port={ownerId:'checkpoint-owner',async prepare(){return undefined;}};
  const adapter={getModelName:()=> 'fixture',getModelPolicy:()=>({contextLimit:200000}),async*stream(){yield {type:'tool_use',id:'read-proof',name:'read',input:{file_path:join(f.cwd,'proof')}};yield {type:'done'};}};
  const h=await createHarness({scope:f.scope,toolApprovalPort:port,workspace:f.cwd,signal:AbortSignal.timeout(process.platform==='win32'?60000:15000),assertCurrent:async()=>{},onPrompt:async()=>true});
  owner=await h.prepare!(adapter,'fixture','verify saved result',[]);
  const runtime=new f.core.AgentRuntime({toolApprovalPort:port,adapter,registry:owner.registry,session:owner.session,controller:new f.core.AgentRunController(),systemPrompt:owner.system,checkpoint:async()=>{await owner.persist();if(owner.session.getToolBatch()?.results.length)throw Error('synthetic_checkpoint_loss');},maxIterations:2});
  await assert.rejects(owner.runOwned(()=>runtime.run('read actual synthetic file',()=>{})),/synthetic_checkpoint_loss/);
  assert.match(owner.session.getToolBatch().results[0].content,/ACTUAL_READ_RESULT/);
  await owner.close();owner=undefined;
  await assert.rejects(h.prepare!(adapter,'fixture','must not replay',[]),/tool_batch_execution_unknown/);
 }finally{await owner?.close();f.close();}
});

test('retiring an exclusively owned stale waiting batch preserves checkpoint results across reopen without executing old tools',async()=>{
 const f=await fixture();let owner:any;try{
  owner=await f.open();
  const calls=[{type:'tool_use',id:'completed-call',name:'read',input:{}},{type:'tool_use',id:'pending-call',name:'write',input:{}}];
  owner.session.appendAssistantBlocks(calls);
  owner.session.setToolBatch({version:1,id:'batch_'+'a'.repeat(32),ownerId:'old-owner',state:'waiting_approval',approvalId:'tool-approval:fixture',calls,results:[{type:'tool_result',tool_use_id:'completed-call',content:'CHECKPOINT_RESULT_93'}]});
  await owner.close();owner=undefined;
  const resume=await createHarness({scope:f.scope,concisePrompt:true,attachmentFirst:true,workspace:f.cwd,
   signal:AbortSignal.timeout(15000),assertCurrent:async()=>{},toolApprovalPort:{ownerId:'old-owner',prepare:async()=>{throw Error('must_not_execute');}}});
  owner=await resume.prepare!({},'fixture','resume pending approval',[]);
  assert.match(owner.system,/# Intent delegation/);
  assert.equal(owner.session.getToolBatch()?.approvalId,'tool-approval:fixture');
  assert.ok(owner.registry.getToolDefinitions().some((tool:any)=>tool.name==='read'));
  await owner.close();owner=undefined;
  let checks=0;
  const open=async(allow:boolean)=>{const h=await createHarness({scope:f.scope,workspace:f.cwd,signal:AbortSignal.timeout(15000),assertCurrent:async()=>{},toolApprovalPort:{ownerId:'new-owner',prepare:async()=>{throw Error('must_not_execute');},retireStaleBatch:async()=>{checks++;return allow;}}});return h.prepare!({},'fixture','verify',[]);};
  await assert.rejects(open(false),/harness_session_busy/);
  owner=await open(true);assert.equal(owner.session.getToolBatch(),undefined);
  const messages=JSON.stringify(owner.session.getMessages());assert.match(messages,/CHECKPOINT_RESULT_93/);assert.match(messages,/run-interrupted/);
  assert.equal(owner.session.getMessages().flatMap((m:any)=>m.content).filter((b:any)=>b.type==='tool_result'&&b.tool_use_id==='completed-call').length,1);
  await owner.close();owner=await open(true);assert.equal(checks,2);assert.match(JSON.stringify(owner.session.getMessages()),/CHECKPOINT_RESULT_93/);
 }finally{await owner?.close();f.close();}
});

test('durable terminal approvals carry the actual command directory separately from the harness session directory',async()=>{
 const f=await fixture();let owner:any;try{
  const actual=join(f.root,'command-directory');mkdirSync(actual);let captured:any;
  const h=await createHarness({scope:f.scope,workspace:f.cwd,signal:AbortSignal.timeout(15000),assertCurrent:async()=>{},toolApprovalPort:{ownerId:'directory-owner',prepare:async(value:any)=>{captured=value;return true;}}});
  owner=await h.prepare!({},'fixture','check directory',[]);
  await owner.toolApprovalPort.prepare({name:'bash',input:{command:'printf DIRECTORY_SCOPE',workdir:actual},decision:'prompt',permission:'write',batchId:'fixture',index:0});
  assert.equal(captured.cwd,realpathSync(actual));assert.equal(captured.sessionCwd,f.cwd);assert.equal(captured.input.workdir,actual);
 }finally{await owner?.close();f.close();}
});


test('default inline cards execute in the real platform registry without write prompts and prepare Yunzhijia delivery',async()=>{
 const f=await fixture();let owner:any;try{
  let prompts=0;const events:any[]=[];
  const h=await createHarness({scope:f.scope,workspace:f.cwd,signal:AbortSignal.timeout(20000),assertCurrent:async()=>{},onPrompt:async()=>{prompts++;return false;},onTool:event=>events.push(event)});
  assert.match(h.system,/默认企业消息渠道是云之家/);
  owner=await h.prepare!({},'fixture',h.system,[]);
  const input={title:'业务摘要',sections:[{kind:'metric',label:'订单',value:42,change:'+2'},{kind:'table',columns:['项目','完成'],rows:[['上线',true],['等待',null]]},{kind:'chart',title:'趋势',chartType:'line',points:[{label:'昨天',value:1},{label:'今天',value:3}]}]};
  const result=JSON.parse(await owner.registry.executeTool('render_ui',input));
  assert.equal(result.ok,true);assert.equal(prompts,0);assert.equal(result.delivery.provider,'yzj');assert.equal(result.delivery.requiresConfirmation,true);assert.match(result.delivery.content,/业务摘要/);assert.match(result.delivery.content,/42/);assert.match(result.delivery.content,/上线/);assert.match(result.delivery.content,/今天/);
  const card=events.find(event=>event.card)?.card;assert.ok(card);assert.equal(card.content,readFileSync(result.artifactPath,'utf8'));assert.ok(result.artifactPath.startsWith(f.scope.root));
  owner.session.appendAssistantBlocks([{type:'tool_use',id:'card-call',name:'render_ui',input}]);owner.session.appendUserToolResults([{type:'tool_result',tool_use_id:'card-call',content:JSON.stringify(result)}]);await owner.persist();await owner.close();owner=undefined;
  owner=await h.prepare!({},'fixture',h.system,[]);assert.match(JSON.stringify(owner.session.getMessages()),/业务摘要/);
  assert.equal(await h.registryOptions.permissionManager.check('render_ui',{...input,output_path:join(f.cwd,'explicit.a2ui.json')}),'prompt');
  const blocked=await owner.registry.executeTool('render_ui',{...input,sections:[{kind:'text',content:'bad',actions:[{type:'send'}]}]});assert.match(blocked,/Error|error|字段|invalid/i);
  assert.equal(events.filter(event=>event.card).length,1);
 }finally{await owner?.close();f.close();}
});

test('transient checkpoint locks retry without losing history, and permanent checkpoint failure drains and releases the scope without a process fence',async()=>{
 const f=await fixture(),prototype=f.core.FileSessionStore.prototype,original=prototype.save;let owner:any,failures=0,mode='normal',fences=0;
 prototype.save=function(...args:any[]){if(mode==='permanent'||mode==='transient'&&failures++<2)return Promise.reject(Error('session_save_locked'));return original.apply(this,args);};
 try{
  owner=await f.open({}, {onCloseFailure:()=>fences++});owner.session.appendUserText('CHECKPOINT_RETRY_HISTORY');mode='transient';await owner.persist();assert.equal(failures,3);await owner.close();owner=undefined;
  mode='normal';owner=await f.open({}, {onCloseFailure:()=>fences++});assert.match(JSON.stringify(owner.session.getMessages()),/CHECKPOINT_RETRY_HISTORY/);
  mode='permanent';const closing=owner.close();assert.equal(owner.close(),closing);await assert.rejects(closing,/harness_session_persist_failed/);owner=undefined;assert.equal(fences,0);
  mode='normal';owner=await f.open();assert.match(JSON.stringify(owner.session.getMessages()),/CHECKPOINT_RETRY_HISTORY/);await owner.close();owner=undefined;
 }finally{mode='normal';prototype.save=original;await owner?.close();f.close();}
});

test('a hostname change during a save leaves no checkpoint lock behind',()=>{
 const root=mkdtempSync(join(tmpdir(),'kteam-host-rename-'));
 try{
  execFileSync(process.execPath,['--preserve-symlinks','--input-type=module','-e',`
   import assert from 'node:assert/strict';
   import os from 'node:os';
   import {syncBuiltinESMExports} from 'node:module';
   import {readdirSync,writeFileSync} from 'node:fs';
   import {pathToFileURL} from 'node:url';
   import {resolve} from 'node:path';
   let name='test-host-before';
   os.hostname=()=>name;
   syncBuiltinESMExports();
   const {FileSessionStore,AgentSessionState}=await import(pathToFileURL(resolve('build/shared/kteam-runtime.mjs')));
   const root=process.argv[1];
   const store=new FileSessionStore(root,(path,bytes)=>{writeFileSync(path,bytes);name='test-host-after';});
   const session=new AgentSessionState();
   session.appendUserText('Preserved checkpoint');
   const snapshot=session.exportSnapshot();
   await store.save(snapshot);
   await store.save(snapshot);
   assert.deepEqual((await store.load(snapshot.sessionId)).messages,snapshot.messages);
   assert.equal(readdirSync(root).some(path=>path.endsWith('-lock')),false);
  `,root],{env:{...process.env,KTEAM_MODEL_CONFIG_DIR:join(root,'profile')}});
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('routine history follows its thread, approval and background references follow only the original occurrence',async()=>{
 const f=await fixture();
 let owner:any;
 try{
  const routine={threadId:'routine-routine:a',originId:'event-1'};
  owner=await f.open({routine});
  const sessionId=owner.session.exportSnapshot().sessionId;
  owner.session.appendUserText('ROUTINE_HISTORY_42');
  owner.session.appendAssistantBlocks([{type:'text',text:'FIRST_RESULT_42'}]);
  owner.session.recordApproval('prior-approval');
  owner.session.recordBackgroundJob('prior-background');
  await owner.close();owner=undefined;
  owner=await f.open({routine});
  const recovered=owner.session.exportSnapshot();
  assert.deepEqual(recovered.approvalRefs,['prior-approval']);
  assert.deepEqual(recovered.backgroundJobRefs,['prior-background']);
  await owner.close();owner=undefined;
  owner=await f.open({routine:{...routine,originId:'event-2'}});
  const next=owner.session.exportSnapshot();
  assert.equal(next.sessionId,sessionId);
  assert.match(JSON.stringify(next.messages),/FIRST_RESULT_42/);
  assert.deepEqual(next.approvalRefs,[]);
  assert.deepEqual(next.backgroundJobRefs,[]);
  await owner.close();owner=undefined;
  for(const separate of [undefined,{...routine,threadId:'routine-routine:b'},{...routine,threadId:'routine-run-job-1'}]){
   owner=await f.open({routine:separate});
   assert.notEqual(owner.session.exportSnapshot().sessionId,sessionId);
   assert.doesNotMatch(JSON.stringify(owner.session.getMessages()),/ROUTINE_HISTORY_42/);
   await owner.close();owner=undefined;
  }
 }finally{await owner?.close();f.close();}
});
