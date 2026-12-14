import {removeTempRoot} from './helpers/tmp-root.js';
import {htmlPreviews} from '../desktop/html-preview.js';
import {privateTempDir as mkdtempSync} from './helpers/private-temp.js';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {createDesktopAPI} from '../desktop/semantic-api.js';
import {artifactDownloadRoute} from '../src/protocol/artifact-download.js';
import {saveBotProfile} from '../src/service/bot-profile.js';
import {hostArtifactDownload,hostRequest} from '../src/service/client.js';
import {initConfig} from '../src/service/config.js';
import {effectiveWorkspace} from '../src/service/kteam-space.js';
import {startHost} from '../src/service/server.js';
import{test}from'node:test';import assert from'node:assert/strict';import{resolve,join}from'node:path';import{existsSync,readFileSync,writeFileSync,symlinkSync,unlinkSync,linkSync,lstatSync,realpathSync,readdirSync}from'node:fs';import{TeamStore}from'../src/service/team-store.js';import{TeamCoordinator}from'../src/service/coordination.js';import{LocalAgents}from'../src/service/local-agents.js';import{TeamAutomation}from'../src/service/automation.js';import{CollaborationService,LOCAL_HUMAN}from'../src/service/collaboration.js';import{realUpstreams}from'./helpers/real-upstreams.js';import{runLocal}from'../src/runtime/local-process.js';import{KTeamError}from'../src/errors.js';import{randomBytes}from'node:crypto';
function isFixtureProcessAlive(pid:number){
 if(process.platform==='win32'){try{process.kill(pid,0);return true;}catch(error){if((error as NodeJS.ErrnoException).code==='ESRCH')return false;throw error;}}
 try{const state=execFileSync('/bin/ps',['-p',String(pid),'-o','stat='],{encoding:'utf8'}).trim();return !!state&&!state.startsWith('Z');}catch(error){const value=error as any;if(value.status===1&&!String(value.stdout??'').trim()&&!String(value.stderr??'').trim())return false;throw error;}
}
async function setup(launcher?:{path:string;target:string},afterProbe?:(fingerprint:string)=>string){const f=await realUpstreams(),store=new TeamStore(f.root),calls:any[]=[];let mode='normal',fingerprint='installed-fixture',version='codex-cli 1.0.0',path=launcher?.path??resolve('tests/fixtures/local-native-fixture.mjs');const local=new LocalAgents(f.root,store,f.upstream,async id=>({id,label:id,path,target:launcher?.target,fingerprint,version,machine:'fixture'}),async(command,args,input)=>{calls.push({command,args,cwd:input.cwd,mode,stdin:input.stdin});const result=await runLocal(command,args,{...input,env:{...input.env,KTEAM_FIXTURE_MODE:mode,KTEAM_FIXTURE_DRIVER:args.includes('exec')?'codex':args.includes('--input-format')?'antigravity':args.includes('--prompt-file')?'grok':args.includes('--print')?'codebuddy':args.includes('--output-format')?'kimi':'xiaok-cli'}});if(args.includes('--no-session-persistence')&&afterProbe)fingerprint=afterProbe(fingerprint);return result;});const c=new TeamCoordinator(f.upstream,store,1,{catalog:async()=>({defaultModelId:'fixture'}),identity:id=>id.startsWith('local-agent:')?local.identity(id):Promise.resolve({model:'fixture',fingerprint:'fixture'}),boundIdentity:b=>b.modelId.startsWith('local-agent:')?local.boundIdentity(b):Promise.resolve({model:'fixture',fingerprint:'fixture'})});return {...f,store,local,c,calls,setMode:(value:string)=>{mode=value;},changeInstallation:()=>{fingerprint='changed-fixture';},upgrade:()=>{fingerprint='upgraded-fixture';version='codex-cli 1.1.0';},changeLauncher:()=>{path=resolve('synthetic-different-launcher');fingerprint='changed-fixture';},async close(){await local.close();store.close();await f.close();}};}
async function ready(f:Awaited<ReturnType<typeof setup>>,driver='codex'){await f.local.startProbe({driver});for(let n=0;n<(process.platform==='win32'?2000:200);n++){const value=f.local.probeView(driver as any);if(value.state!=='running'){assert.equal(value.state,'ready',JSON.stringify(value));return value;}await new Promise(r=>setTimeout(r,5));}throw Error('probe did not finish');}
async function say(f:any,roomId:string,text='请处理当前合成材料'){return new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_'+randomBytes(16).toString('hex'),room_id:roomId,thread_id:'thread-'+roomId,from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:text});}
test('a local direct Codex reply delivers only the HTML actually created in this member’s managed Space',{skip:process.platform!=='darwin'},async()=>{
 const f=await setup();
 let automation:TeamAutomation|undefined,host:Awaited<ReturnType<typeof startHost>>|undefined;
 try{
  await ready(f);
  const {bot,roomId}=await f.local.create({name:'网页制作者',driver:'codex',requestId:'native-page'},f.c);
  const other=await f.local.create({name:'另一个成员',driver:'codex',requestId:'native-page-other'},f.c);
  const cwd=effectiveWorkspace(f.store,bot.id,roomId);
  assert.equal(cwd,join(f.root+'-space','bots',bot.id));
  const report=join(cwd,'report.html'),stale=join(cwd,'stale.html'),outside=join(cwd,'..','outside.html');
  for(const file of [stale,outside])writeFileSync(file,'<!doctype html><title>历史文件</title>');
  f.setMode('direct-html');
  automation=new TeamAutomation(f.upstream,f.store,1,async()=>{throw Error('SDK substitution forbidden');},f.c,f.local);
  const origin=await say(f,roomId,'请生成可打开的 report.html');
  const id='native-create-report';
  f.store.enqueue(id,roomId,String(origin.messageId));
  await automation.tick();
  const job=f.store.job(id);
  assert.equal(job.state,'delivered',JSON.stringify(job));
  const turn=f.calls.at(-1);
  assert.equal(turn.cwd,cwd);
  const policy=turn.args.find((arg:string)=>arg.startsWith('permissions.kteam-scoped.filesystem='));
  assert.ok(policy.includes(JSON.stringify(cwd)+'="write"'));
  assert.equal(policy.match(/="write"/g)?.length,1);
  assert.ok(turn.args.includes('permissions.kteam-scoped.network.enabled=false'));
  assert.ok(turn.args.includes('approval_policy="never"'));
  const html='<!doctype html><html><body>本轮报告</body></html>';
  assert.equal(readFileSync(report,'utf8'),html);
  const files=f.store.workPage(roomId).jobs.find(row=>row.id===id)!.generatedFiles;
  assert.equal(files.length,1);
  assert.equal(files[0].file.name,'report.html');
  assert.ok(!JSON.stringify(files).includes(cwd));
  const source={roomId,toolCallId:files[0]!.id};
  await automation.tick();
  assert.equal(f.calls.filter(call=>call.mode==='direct-html').length,1);
  await automation.close();automation=undefined;
  f.store.setState('assistant-proactivity',{enabled:false});
  initConfig(f.root,{version:1,brokerUrl:f.upstream.options.brokerUrl,kswarmUrl:f.upstream.options.kswarmUrl});
  host=await startHost({root:f.root,upstream:f.upstream.options});
  const api=createDesktopAPI((route,value)=>hostRequest(f.root,'kteam-main',route,value));
  const page=await api.generatedFiles({roomId});
  assert.equal(page.items.length,1);
  assert.equal(page.items[0].toolCallId,source.toolCallId);
  const messageId=job.results[0].messageId;
  assert.equal(page.items[0].resultMessageId,messageId);
  const reply=await api.conversationMessage({roomId,messageId});
  assert.equal(reply.message.sender.logicalAgentId,bot.id);
  assert.ok(!JSON.stringify([reply,page]).includes(cwd));
  assert.equal((await api.previewGeneratedFile(source)).content,html);
  assert.deepEqual(await hostArtifactDownload(f.root,source),Buffer.from(html));
  const frames=htmlPreviews(f.root),ticket=await frames.prepare(source);
  assert.equal(await (await frames.respond(new Request(ticket.url))).text(),html);
  const old=await frames.prepare(source);
  await assert.rejects(hostArtifactDownload(f.root,{...source,roomId:other.roomId}),/generated_file_not_found/);
  await assert.rejects(hostRequest(f.root,'kteam-companion',artifactDownloadRoute,source),/artifact_download_forbidden/);
  writeFileSync(report,'已被替换');
  await assert.rejects(hostArtifactDownload(f.root,source),/generated_file_changed/);
  assert.equal((await frames.respond(new Request(old.url))).status,404);
 }finally{await host?.close();await automation?.close();await f.close();}
});

test('a direct Codex conversation cannot inherit write access to another member or a custom location',{skip:process.platform!=='darwin'},async()=>{
 const {rmSync}=await import('node:fs');
 const f=await setup();
 const custom=mkdtempSync(join(tmpdir(),'kteam-custom-space-'));
 let automation:TeamAutomation|undefined;
 try{
  await ready(f);
  const {bot,roomId}=await f.local.create({name:'目录使用者',driver:'codex',requestId:'native-path'},f.c);
  const other=await f.local.create({name:'目录所有者',driver:'codex',requestId:'native-path-owner'},f.c);
  const sibling=effectiveWorkspace(f.store,other.bot.id,other.roomId);
  automation=new TeamAutomation(f.upstream,f.store,1,undefined,f.c,f.local);
  let revision=0;
  for(const workspace of [sibling,custom]){
   const saved=await saveBotProfile(f.upstream,f.store,{botId:bot.id,expectedRevision:revision,description:'',instructions:'',participation:'auto',workspace,followup:false});
   revision=saved.profile.revision;
   const origin=await say(f,roomId,'请生成文件，直接在这个工作区写入。');
   const id='native-explicit-path-'+revision;
   f.store.enqueue(id,roomId,String(origin.messageId));
   await automation.tick();
   const job=f.store.job(id);
   assert.equal(job.state,'delivered',JSON.stringify(job));
   const turn=f.calls.at(-1);
   assert.equal(turn.cwd,workspace);
   assert.ok(turn.args.some((arg:string)=>arg.startsWith('permissions.kteam-scoped.filesystem=')&&!arg.includes('="write"')));
   assert.equal(f.store.generatedFilesForJob(roomId,id).length,0);
  }
 }finally{await automation?.close();await f.close();rmSync(custom,{recursive:true,force:true});}
});

test('a Codex upgrade probes once and delivers queued work without switching the Bot binding or resuming the old CLI session',async()=>{
 const f=await setup();let automation:TeamAutomation|undefined;
 try{
  await ready(f);
  const bot=await f.local.create({name:'升级测试',driver:'codex',requestId:'native-upgrade'},f.c);
  const binding=f.store.binding(bot.bot.id)!;
  automation=new TeamAutomation(f.upstream,f.store,1,undefined,f.c,f.local);
  for(let index=0;index<2;index++){
   const source=await say(f,bot.roomId);
   const id='native-upgrade-'+index;
   f.store.enqueue(id,bot.roomId,String(source.messageId));
   if(index===1){
    f.upgrade();
    const beforeGuard=f.calls.length;
    await f.c.guardConversation(bot.roomId);
    assert.equal(f.calls.length,beforeGuard);
   }
   await automation.tick();
   assert.equal(f.store.job(id).state,'delivered',JSON.stringify(f.store.job(id)));
   assert.equal(f.store.job(id).results[0].installationFingerprint,index===0?'installed-fixture':'upgraded-fixture');
  }
  assert.deepEqual(f.store.binding(bot.bot.id),binding);
  assert.equal(f.local.probeView('codex').fingerprint,'upgraded-fixture');
  assert.equal(f.calls.length,4);
  assert.ok(f.calls[2].args.some((arg:string)=>arg.startsWith('permissions.kteam-scoped.filesystem=')&&!arg.includes('=\"write\"')));
  assert.equal(f.calls[3].args.includes('resume'),false);
  assert.equal(f.store.stateEntries('native-session:')[0]?.value.installationFingerprint,'upgraded-fixture');
 }finally{await automation?.close();await f.close();}
});
for(const driver of ['codex','kimi','zcode','xiaok-cli','antigravity','grok'])test(`${driver} refreshes a changed installation at the same launcher with the version unchanged`,async()=>{
 const f=await setup();
 try{
  await ready(f,driver);
  const bot=await f.local.create({name:'安装刷新测试',driver,requestId:'native-refresh'},f.c);
  const binding=f.store.binding(bot.bot.id)!;
  const turn=()=>f.local.turn({binding,botId:bot.bot.id,roomId:bot.roomId,profileRevision:1,system:'fixture',prompt:'fixture',signal:new AbortController().signal,onRequest:()=>{},assertCurrent:()=>{}});
  f.changeInstallation();
  await f.c.guardConversation(bot.roomId);
  assert.equal(f.calls.length,1);
  f.setMode('bad-probe');
  await assert.rejects(turn(),/native_probe_response_invalid/);
  assert.equal(f.calls.length,2);
  f.setMode('normal');
  assert.equal((await turn()).fingerprint,'changed-fixture');
  assert.equal(f.local.probeView(driver as any).version,'codex-cli 1.0.0');
  assert.deepEqual(f.store.binding(bot.bot.id),binding);
  assert.equal(f.calls.length,4);
 }finally{await f.close();}
});
test('Antigravity runs in the owned CLI process and resumes only the recorded Bot conversation',async()=>{
 const f=await setup();let automation:TeamAutomation|undefined;
 try{
  const detected=(await f.local.catalog()).agents.find(agent=>agent.id==='antigravity');
  assert.equal(detected?.state,'unchecked');
  await ready(f,'antigravity');
  const bot=await f.local.create({name:'本机兼容测试',driver:'antigravity',requestId:'native-antigravity'},f.c);
  automation=new TeamAutomation(f.upstream,f.store,1,async()=>{throw Error('SDK substitution forbidden');},f.c,f.local);
  for(let index=0;index<2;index++){
   const origin=await say(f,bot.roomId,'收到这条合成消息 '+index);
   const id='native-antigravity-'+index;
   f.store.enqueue(id,bot.roomId,String(origin.messageId));
   await automation.tick();
   const work=f.store.job(id);
   assert.equal(work.state,'delivered',JSON.stringify(work.failure));
   assert.equal(work.results[0].fingerprint,'installed-fixture');
  }
  const [probe,first,second]=f.calls;
  assert.deepEqual(probe.args.slice(-2),['--mode','plan']);
  assert.ok(first.args.includes('--sandbox')&&!first.args.includes('--continue'));
  assert.ok(!first.args.includes('--conversation'));
  assert.deepEqual(second.args.slice(-2),['--conversation','2cc2f40f-9988-44b0-a20c-a32389045671']);
  assert.match(JSON.parse(second.stdin).message.content,/收到这条合成消息 1/);
  assert.ok(second.args.every((argument:string)=>!argument.includes('合成消息')));
  assert.equal(first.cwd,join(f.root+'-space','bots',bot.bot.id));
  const messages=(await f.upstream.messages(bot.roomId,0,100)).messages;
  assert.equal(messages.filter((message:any)=>message.text==='SYNTHETIC_NATIVE_REPLY').length,2);
  assert.equal(f.broker.listParticipants({projectName:'kteam'})[0]?.kind,'antigravity');
  f.setMode('wrong-native-session');
  const next=await say(f,bot.roomId,'检查会话不匹配时的行为');
  f.store.enqueue('antigravity-wrong-session',bot.roomId,String(next.messageId));
  await automation.tick();
  assert.equal(f.store.job('antigravity-wrong-session').state,'unknown');
  await automation.tick();
  assert.equal(f.calls.length,4);
  const replies=(await f.upstream.messages(bot.roomId,0,100)).messages;
  assert.equal(replies.filter((message:any)=>message.text==='SYNTHETIC_NATIVE_REPLY').length,2);
 }finally{await automation?.close();await f.close();}
});
test('CodeBuddy requires a successful login probe and returns replies only from the selected Bot session',async()=>{
 const f=await setup();
 let automation:TeamAutomation|undefined;
 try{
  f.setMode('login-required');
  await f.local.startProbe({driver:'codebuddy'});
  for(let n=0;n<2000&&f.local.probeView('codebuddy').state==='running';n++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(f.local.probeView('codebuddy').reason,'native_login_required');
  const create=()=>f.local.create({name:'CLI 验证成员',driver:'codebuddy',requestId:'native-codebuddy'},f.c);
  await assert.rejects(create(),/native_login_required/);
  assert.equal((await f.upstream.listTeams()).rooms.length,0);
  f.setMode('normal');
  await ready(f,'codebuddy');
  const bot=await create();
  assert.equal((await create()).bot.id,bot.bot.id);
  automation=new TeamAutomation(f.upstream,f.store,1,async()=>{throw Error('SDK substitution forbidden');},f.c,f.local);
  for(const [index,mode] of ['normal','normal','wrong-native-session'].entries()){
   f.setMode(mode);
   const origin=await say(f,bot.roomId,'合成测试消息 '+index);
   const id='native-codebuddy-turn-'+index;
   f.store.enqueue(id,bot.roomId,String(origin.messageId));
   await automation.tick();
   assert.equal(f.store.job(id).state,index===2?'unknown':'delivered',JSON.stringify(f.store.job(id).failure));
  }
  const [,probe,first,second]=f.calls;
  assert.ok(probe.args.includes('--no-session-persistence')&&probe.args.includes('--strict-mcp-config'));
  assert.equal(probe.args[probe.args.indexOf('--setting-sources')+1],'user');
  assert.equal(probe.args[probe.args.indexOf('--tools')+1],'');
  assert.ok(first.args.includes('dontAsk')&&!first.args.includes('--resume'));
  assert.deepEqual(second.args.slice(-2),['--resume','bc58d476-ef9a-4d49-bedd-5130251c004d']);
  assert.match(second.stdin,/合成测试消息 1/);
  assert.ok(second.args.every((arg:string)=>!arg.includes('合成测试消息')));
  const messages=(await f.upstream.messages(bot.roomId,0,100)).messages;
  assert.equal(messages.filter((message:any)=>message.sender.logicalAgentId===bot.bot.id&&message.text==='SYNTHETIC_NATIVE_REPLY').length,2);
  await automation.tick();
  assert.equal(f.calls.length,5);
 }finally{await automation?.close();await f.close();}
});
test('CodeBuddy retries only the probe when settings change during same-entry verification',async()=>{
 let changes=0;
 const f=await setup(undefined,fingerprint=>{
  if(changes===0)return fingerprint;
  changes--;
  return fingerprint+'-updated';
 });
 try{
  await ready(f,'codebuddy');
  const bot=await f.local.create({name:'配置刷新测试',driver:'codebuddy',requestId:'codebuddy-probe-refresh'},f.c);
  const binding=f.store.binding(bot.bot.id)!;
  const turn=()=>f.local.turn({binding,botId:bot.bot.id,roomId:bot.roomId,profileRevision:1,
   system:'fixture',prompt:'fixture',signal:new AbortController().signal,onRequest:()=>{},assertCurrent:()=>{}});
  f.changeInstallation();
  changes=2;
  await assert.rejects(turn(),/native_installation_refresh_required/);
  assert.equal(f.calls.length,3);
  changes=1;
  const result=await turn();
  assert.equal(result.text,'SYNTHETIC_NATIVE_REPLY');
  assert.equal(result.fingerprint,'changed-fixture-updated-updated-updated');
  assert.deepEqual(f.calls.map(call=>call.args.includes('--no-session-persistence')),[true,true,true,true,true,false]);
  assert.deepEqual(f.store.binding(bot.bot.id),binding);
 }finally{await f.close();}
});
test('Grok Build rejects a probe that used tools and resumes only the Bot session with private prompt files',async()=>{
 const f=await setup();
 try{
  f.setMode('grok-used-tool');
  await f.local.startProbe({driver:'grok'});
  for(let n=0;f.local.probeView('grok').state==='running'&&n<(process.platform==='win32'?2000:200);n++)
   await new Promise(r=>setTimeout(r,5));
  assert.equal(f.local.probeView('grok').reason,'native_probe_response_invalid');
  f.setMode('normal');
  await ready(f,'grok');
  const bot=await f.local.create({name:'本机兼容测试',driver:'grok',requestId:'native-grok'},f.c);
  const binding=f.store.binding(bot.bot.id)!;
  const turn=(readonly=false)=>f.local.turn({binding,botId:bot.bot.id,roomId:bot.roomId,profileRevision:1,readonly,
   system:'fixture',prompt:'private synthetic text',signal:new AbortController().signal,onRequest:()=>{},assertCurrent:()=>{}});
  const sessionId='ea799753-e341-4372-8a92-484355085caa';
  assert.equal((await turn()).sessionId,sessionId);
  const result=await turn();
  assert.equal(result.text,'SYNTHETIC_NATIVE_REPLY');
  assert.deepEqual(result.usage,{inputTokens:10,outputTokens:2});
  const [,probe,first,second]=f.calls;
  assert.ok(probe.args.includes('read-only')&&probe.args.includes('plan'));
  assert.ok(first.args.includes('workspace')&&first.args.includes('dontAsk')&&!first.args.includes('--resume'));
  assert.deepEqual(second.args.slice(-2),['--resume',sessionId]);
  assert.ok(second.args.every((arg:string)=>!arg.includes('private synthetic text')));
  assert.equal(existsSync(second.args[second.args.indexOf('--prompt-file')+1]),false);
  await turn(true);
  assert.ok(f.calls[4].args.includes('read-only')&&!f.calls[4].args.includes('--resume'));
  f.setMode('wrong-native-session');
  await assert.rejects(turn(),error=>error instanceof KTeamError&&error.code==='native_result_unknown'&&
   (error.details as any)?.cause==='native_session_invalid');
  assert.equal(existsSync(f.calls[5].args[f.calls[5].args.indexOf('--prompt-file')+1]),false);
  f.setMode('headless-approval');
  await assert.rejects(turn(),error=>error instanceof KTeamError&&error.code==='native_headless_approval_required');
  f.setMode('unexplained-cancel');
  await assert.rejects(turn(),error=>error instanceof KTeamError&&error.code==='native_result_unknown');
 }finally{await f.close();}
});
test('a different launcher cannot inherit a local Agent binding',async()=>{
 const f=await setup();
 try{
  await ready(f);
  const bot=await f.local.create({name:'入口变更测试',driver:'codex',requestId:'native-new-launcher'},f.c);
  const binding=f.store.binding(bot.bot.id)!;
  f.changeLauncher();
  await assert.rejects(f.local.turn({binding,botId:bot.bot.id,roomId:bot.roomId,profileRevision:1,system:'fixture',prompt:'fixture',signal:new AbortController().signal,onRequest:()=>assert.fail('must not request a model'),assertCurrent:()=>{}}),/native_installation_changed/);
  assert.equal(f.calls.length,1);
 }finally{await f.close();}
});
test('macOS launches the identified Codex target for the probe and subsequent scoped turns', {skip:process.platform!=='darwin'},async()=>{
 const {rmSync}=await import('node:fs');
 const root=realpathSync(mkdtempSync(join(tmpdir(),'kteam-codex-launcher-')));
 const original=realpathSync(resolve('tests/fixtures/local-native-fixture.mjs'));
 const launcher={path:join(root,'codex'),target:original};
 symlinkSync(original,launcher.path);
 const f=await setup(launcher);
 try{
  await ready(f);
  const bot=await f.local.create({name:'软链接测试',driver:'codex',requestId:'symlink-launcher'},f.c);
  const binding=f.store.binding(bot.bot.id)!;
  const turn=()=>f.local.turn({binding,botId:bot.bot.id,roomId:bot.roomId,profileRevision:1,system:'fixture',prompt:'fixture',
   signal:new AbortController().signal,onRequest:()=>{},assertCurrent:()=>{}});
  await turn();
  await turn();
  assert.deepEqual(f.calls.map(call=>call.command),[original,original,original]);
  assert.deepEqual(f.store.binding(bot.bot.id),binding);
  const replacement=join(root,'replacement.mjs');
  writeFileSync(replacement,readFileSync(original));
  unlinkSync(launcher.path);
  symlinkSync(replacement,launcher.path);
  // Reject a changed link even when the caller still holds the old inspection.
  await assert.rejects(turn(),/native_installation_changed/);
  launcher.target=replacement;f.changeInstallation();
  // A fresh inspection detects the new target and refuses the original binding.
  await assert.rejects(turn(),/native_installation_changed/);
  assert.equal(f.calls.length,3);
 }finally{await f.close();rmSync(root,{recursive:true,force:true});}
});
test('known Agent discovery is distinct from generation readiness; concurrent probes share one real process',async()=>{const f=await setup();try{const catalog=await f.local.catalog();assert.ok(catalog.agents.every(a=>a.known));await assert.rejects(f.local.identity('local-agent:codex'),/native_probe_required/);await Promise.all([f.local.startProbe({driver:'codex'}),f.local.startProbe({driver:'codex'})]);await ready(f);assert.equal(f.calls.length,1);const b=await f.local.create({name:'原生开发',driver:'codex',requestId:'native-create'},f.c);assert.equal(f.store.binding(b.bot.id)?.kind,'local-native');assert.equal((await f.upstream.listTeams()).rooms.length,1);f.changeInstallation();await assert.rejects(f.local.bind({botId:b.bot.id,driver:'codex',expectedFingerprint:'installed-fixture'},{} as any),/native_probe_required|native_installation_changed/);assert.equal(f.store.binding(b.bot.id)?.fingerprint,'installed-fixture');}finally{await f.close();}});
test('failed readiness never binds or silently offers a manual connection for a known Agent',async()=>{const f=await setup();try{f.setMode('bad-probe');await f.local.startProbe({driver:'codex'});for(let n=0;n<100&&f.local.probeView('codex').state==='running';n++)await new Promise(r=>setTimeout(r,5));assert.equal(f.local.probeView('codex').reason,'native_probe_response_invalid');await assert.rejects(f.local.create({name:'不能创建',driver:'codex',requestId:'bad-create'},f.c),/native_probe_response_invalid/);assert.equal((await f.upstream.listTeams()).rooms.length,0);assert.throws(()=>f.local.probeView('untrusted-driver' as any),/native_unknown_agent/);}finally{await f.close();}});
test('Bot messages execute the selected original CLI, enroll with Intent Broker, and isolate Codex permission profiles from prior sessions',async()=>{const f=await setup();let automation:TeamAutomation|undefined;try{await ready(f);const b=await f.local.create({name:'本机Codex',driver:'codex',requestId:'native-round'},f.c);automation=new TeamAutomation(f.upstream,f.store,1,async()=>{throw Error('SDK must not substitute the selected Agent');},f.c,f.local);for(let n=0;n<2;n++){const origin=await say(f,b.roomId);f.store.enqueue('native-round-'+n,b.roomId,String(origin.messageId));await automation.tick();assert.equal(f.store.jobs()[0].state,'delivered',JSON.stringify(f.store.jobs()[0]));}const turns=f.calls.slice(1);assert.equal(turns.length,2);assert.equal(turns[1].args.includes('resume'),false);assert.ok(turns.every(turn=>turn.args.includes('--ephemeral')&&turn.args.some((arg:string)=>arg.startsWith('permissions.kteam-scoped.filesystem='))));const messages=(await f.upstream.messages(b.roomId,0,100)).messages;assert.equal(messages.filter((m:any)=>m.sourceRef?.kind==='aimp_reply').length,2);assert.ok(messages.filter((m:any)=>m.sender.kind==='agent').every((m:any)=>m.sender.logicalAgentId===b.bot.id));assert.equal(turns[0].cwd,join(f.root+'-space','bots',b.bot.id));assert.equal(turns[1].cwd,turns[0].cwd);assert.equal(existsSync(join(turns[0].cwd,'KTEAM_CONTEXT.md')),false);assert.ok(readdirSync(join(f.root,'bot-workspaces')).some(name=>existsSync(join(f.root,'bot-workspaces',name,'KTEAM_CONTEXT.md'))));assert.equal(f.broker.listParticipants({projectName:'kteam'}).length,1);}finally{await automation?.close();await f.close();}});
test('pausing an active native process stops its owned process group and prevents publication or automatic replay',async()=>{const f=await setup();let automation:TeamAutomation|undefined;try{await ready(f);const b=await f.local.create({name:'可停止的Agent',driver:'codex',requestId:'native-stop'},f.c);f.setMode('wait');automation=new TeamAutomation(f.upstream,f.store,1,undefined,f.c,f.local);const origin=await say(f,b.roomId);f.store.enqueue('native-stop-job',b.roomId,String(origin.messageId));const running=automation.tick();for(let n=0;n<300&&f.calls.length<2;n++)await new Promise(r=>setTimeout(r,5));assert.equal(f.calls.length,2);await automation.pause(b.roomId);await running;assert.equal(f.store.jobs()[0].state,'stopped');f.store.resume(b.roomId);await automation.tick();assert.equal(f.calls.length,2);assert.equal((await f.upstream.messages(b.roomId,0,100)).messages.some((m:any)=>m.sender.kind==='agent'&&m.sourceRef?.kind!=='bot_introduction'),false);}finally{await automation?.close();await f.close();}});
test('a CLI failure after an action is unknown and is never replayed; managed context cannot overwrite a linked target',async()=>{const f=await setup();let automation:TeamAutomation|undefined;try{await ready(f);const b=await f.local.create({name:'未知结果检查',driver:'codex',requestId:'native-unknown'},f.c);f.setMode('side-effect-then-fail');automation=new TeamAutomation(f.upstream,f.store,1,undefined,f.c,f.local);const origin=await say(f,b.roomId);f.store.enqueue('native-unknown-job',b.roomId,String(origin.messageId));await automation.tick();assert.equal(f.store.jobs()[0].state,'unknown',JSON.stringify(f.store.jobs()[0]));assert.equal(readFileSync(join(f.calls[1].cwd,'effect.txt'),'utf8'),'one synthetic write');await automation.tick();assert.equal(f.calls.length,2);const target=join(f.root,'do-not-overwrite.md');writeFileSync(target,'private-sentinel');const privateRoot=join(f.root,'bot-workspaces'),context=join(privateRoot,readdirSync(privateRoot)[0]!,'KTEAM_CONTEXT.md');unlinkSync(context);try{symlinkSync(target,context);}catch(error){if(process.platform!=='win32'||(error as NodeJS.ErrnoException).code!=='EPERM')throw error;const path=context;let created;try{created=lstatSync(path);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}if(created){assert.equal(created.isSymbolicLink(),true);assert.equal(realpathSync(path),realpathSync(target));}else linkSync(target,path);}f.setMode('normal');const next=await say(f,b.roomId,'新的明确请求');f.store.enqueue('native-symlink-job',b.roomId,String(next.messageId));await automation.tick();assert.equal(readFileSync(target,'utf8'),'private-sentinel');assert.equal(f.calls.length,2);}finally{await automation?.close();await f.close();}});
test('the public host refuses manual pairing for known Agents and permits it only for an unrecognized Agent',async()=>{const f=await realUpstreams();const {initConfig}=await import('../src/service/config.js'),{startHost}=await import('../src/service/server.js'),{hostRequest}=await import('../src/service/client.js');const options=(f.upstream as any).options;initConfig(f.root,{version:1,brokerUrl:options.brokerUrl,kswarmUrl:options.kswarmUrl});const host=await startHost({root:f.root,upstream:options});try{await assert.rejects(hostRequest(f.root,'kteam-main','/v1/agent-links',{name:'Codex',driver:'codex',requestId:'known-must-be-direct'}),/native_known_requires_direct/);const invite:any=await hostRequest(f.root,'kteam-main','/v1/agent-links',{name:'新认识的Agent',driver:'other',requestId:'unknown-fallback'});assert.equal(invite.connection.driver,'other');assert.equal(invite.connection.status,'issued');assert.equal((await f.upstream.listTeams()).rooms.length,0);}finally{await host.close();await f.close();}});
test('close seals a probe before a delayed installation check can start a CLI',async()=>{const f=await realUpstreams(),store=new TeamStore(f.root);let release!:(v:any)=>void,entered!:(v?:unknown)=>void,runs=0;const seen=new Promise(r=>{entered=r;}),local=new LocalAgents(f.root,store,f.upstream,async id=>{entered();return new Promise(r=>{release=r;});},async()=>{runs++;throw Error('must not start after close');});const probe=local.startProbe({driver:'codex'}),rejected=assert.rejects(probe,/host_closing/);await seen;let closed=false;const closing=local.close().then(()=>{closed=true;});await new Promise(r=>setTimeout(r,10));assert.equal(closed,false);release({id:'codex',label:'Codex',path:process.execPath,version:'fixture',fingerprint:'fixture',machine:'fixture'});try{await rejected;await closing;assert.equal(runs,0);assert.notEqual(local.probeView('codex').state,'running');}finally{store.close();await f.close();}});
test('cancellation drains an ignoring-TERM descendant even when the native leader exits',async()=>{const {realpathSync,rmSync}=await import('node:fs');const root=realpathSync(mkdtempSync(join(tmpdir(),'kteam-descendant-'))),controller=new AbortController();const running=runLocal(resolve('tests/fixtures/local-native-fixture.mjs'),['exec','synthetic descendant'],{cwd:root,env:{...process.env,KTEAM_FIXTURE_MODE:'descendant'},signal:controller.signal,timeoutMs:10000}),rejected=assert.rejects(running,/native_cancelled/);try{for(let n=0;n<200&&!existsSync(join(root,'descendant.pid'));n++)await new Promise(r=>setTimeout(r,5));const pid=Number(readFileSync(join(root,'descendant.pid'),'utf8'));await new Promise(r=>setTimeout(r,80));controller.abort();await rejected;assert.equal(isFixtureProcessAlive(pid),false);}finally{controller.abort();await running.catch(()=>{});rmSync(root,{recursive:true,force:true});}});
test('a successful native leader exit also drains background descendants before returning',async()=>{const {realpathSync,rmSync}=await import('node:fs');const root=realpathSync(mkdtempSync(join(tmpdir(),'kteam-success-descendant-')));try{const result=await runLocal(resolve('tests/fixtures/local-native-fixture.mjs'),['exec','synthetic success'],{cwd:root,env:{...process.env,KTEAM_FIXTURE_MODE:'success-descendant'},signal:AbortSignal.timeout(10000)});assert.equal(result.code,0);const pid=Number(readFileSync(join(root,'descendant.pid'),'utf8'));assert.equal(isFixtureProcessAlive(pid),false);}finally{rmSync(root,{recursive:true,force:true});}});
test('a crashed host loses its private IPC lease and the native supervisor stops its descendants',async()=>{const {realpathSync}=await import('node:fs'),{spawn}=await import('node:child_process');const root=realpathSync(mkdtempSync(join(tmpdir(),'kteam-owner-crash-'))),host=spawn(process.execPath,[resolve('tests/fixtures/native-owner-fixture.mjs'),root],{cwd:process.cwd(),stdio:'ignore'});try{for(let n=0;n<300&&!existsSync(join(root,'descendant.pid'));n++)await new Promise(r=>setTimeout(r,5));const pid=Number(readFileSync(join(root,'descendant.pid'),'utf8')),launcher=Number(readFileSync(join(root,'launcher.pid'),'utf8'));await new Promise(r=>setTimeout(r,80));host.kill('SIGKILL');await new Promise(r=>host.once('close',r));let alive=true;for(let n=0;n<100;n++){alive=[pid,launcher].some(isFixtureProcessAlive);if(!alive)break;await new Promise(r=>setTimeout(r,30));}assert.equal(alive,false);}finally{host.kill('SIGTERM');removeTempRoot(root);}});
test('an unmentioned native-only group routes with its selected native Agent and never substitutes an SDK model',async()=>{const f=await setup();let automation:TeamAutomation|undefined;try{await ready(f);const b=await f.local.create({name:'Native PM',driver:'codex',requestId:'native-group-bot'},f.c),group=await f.c.createGroup({title:'原生产品团队',goal:'',memberAgentIds:[b.bot.id],requestId:'native-group'},{requestSource:'user'});const human=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_0123456789abcdef0123456789abcdef',room_id:group.room.roomId,thread_id:'thread-'+group.room.roomId,from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'核对本次产品需求，只依据已有材料回答'});f.store.enqueue('native-group-chat',group.room.roomId,String(human.messageId));automation=new TeamAutomation(f.upstream,f.store,1,async()=>{throw Error('SDK substitution is forbidden');},f.c,f.local);await automation.tick();assert.equal(f.store.jobs()[0].state,'delivered',JSON.stringify(f.store.jobs()[0]));assert.equal(f.calls.length,3);assert.ok(f.calls.slice(1).every(turn=>turn.args.some((arg:string)=>arg.startsWith('permissions.kteam-scoped.filesystem=')&&!arg.includes('=\"write\"'))));}finally{await automation?.close();await f.close();}});
test('Electron embedded Node invokes a real CLI parser with ordinary Node argument semantics', {skip:process.platform!=='darwin'},async()=>{const {execFile}=await import('node:child_process'),{promisify}=await import('node:util');const electron=resolve('node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');assert.ok(existsSync(electron),'desktop Electron distribution must be installed');const result=await promisify(execFile)(electron,[resolve('tests/fixtures/native-electron-owner.mjs')],{cwd:process.cwd(),env:{...process.env,ELECTRON_RUN_AS_NODE:'1',KTEAM_NATIVE_CHILD:resolve('dist/src/runtime/native-child.js')},timeout:15000,maxBuffer:65536});const value=JSON.parse(result.stdout);assert.equal(value.code,0,value.stderr);assert.equal(value.stdout.trim(),'native-fixture-1.0');});
test('an installed CLI whose version check fails remains detected with its diagnosis',async()=>{const f=await realUpstreams(),store=new TeamStore(f.root),local=new LocalAgents(f.root,store,f.upstream,async()=>{throw new KTeamError('native_version_failed',503);});try{const value=await local.catalog();assert.ok(value.agents.every(a=>a.detected&&a.reason==='native_version_failed'));await assert.rejects(local.startProbe({driver:'codex'}),/native_version_failed/);assert.equal((await f.upstream.listTeams()).rooms.length,0);}finally{await local.close();store.close();await f.close();}});

test('selected native CLI asks in its Bot private chat and carries the actual user answer into a fresh read-only session',async()=>{
 const f=await setup();let automation:TeamAutomation|undefined;
 try{await ready(f);const b=await f.local.create({name:'原生确认成员',driver:'codex',requestId:'native-private-relay'},f.c),roomId=b.roomId;f.setMode('private-relay');automation=new TeamAutomation(f.upstream,f.store,1,async()=>{throw Error('SDK substitution forbidden');},f.c,f.local);const origin=await say(f,roomId,'核对后问我验收范围，再继续');f.store.enqueue('native-private-relay',roomId,String(origin.messageId));const running=automation.tick();
  let question:any;const end=Date.now()+10000;while(!question&&Date.now()<end){question=automation.privateChats!.questions()[0];if(!question&&f.store.jobs(roomId)[0]?.state==='blocked')break;await new Promise(r=>setTimeout(r,10));}
  assert.ok(question,JSON.stringify(f.store.jobs(roomId)));await automation.privateChats!.answer({id:question.id,answer:'本轮变更'});await running;
  const job=f.store.jobs(roomId)[0];assert.equal(job.state,'delivered',JSON.stringify(job));const messages=(await f.upstream.messages(roomId,0,100)).messages;assert.ok(messages.some((m:any)=>m.text==='SYNTHETIC_PRIVATE_RELAY_CONTINUED'));assert.equal(f.calls.at(-1).args.includes('native_fixture_session_123'),false);assert.ok(f.calls.at(-1).args.includes('--ephemeral'));assert.ok(f.calls.at(-1).args.some((arg:string)=>arg.includes('本轮变更')));assert.equal(job.calls,2);
 }finally{await automation?.close();await f.close();}
});

test('a Grok routine uses an isolated search turn and never replays an unverified run',async()=>{
 const f=await setup();let now=Date.now(),automation:TeamAutomation|undefined;
 try{
  await ready(f,'grok');
  const member=await f.local.create({name:'公开资料检索',driver:'grok',requestId:'native-routine-grok'},f.c);
  await ready(f);
  const other=await f.local.create({name:'其他本机成员',driver:'codex',requestId:'native-routine-other'},f.c);
  automation=new TeamAutomation(f.upstream,f.store,1,async()=>{throw Error('expected local execution');},f.c,f.local,undefined,undefined,undefined,undefined,()=>now);
  const input={roomId:member.roomId,botId:member.bot.id,name:'每日公开资料',prompt:'找一条公开资料并附原帖链接。',
   schedule:{kind:'interval',startAt:now+60000,minutes:15},timeZone:'Asia/Shanghai',
   maxRuns:4,endAt:null,enabled:true,expectedRevision:0,requestId:'save-native-routine',overlap:'skip'};
  await assert.rejects(automation.routines.save({...input,botId:other.bot.id}),/routine_bot_unavailable/);
  await assert.rejects(automation.routines.save({...input,botId:other.bot.id,roomId:other.roomId}),/routine_bot_unavailable/);
  const saved=await automation.routines.save(input);
  assert.equal((await automation.routines.save(input)).reused,true);
  now=saved.routine.nextAt+1;
  await automation.tick();
  assert.equal(f.store.jobs(member.roomId)[0]?.state,'delivered',JSON.stringify(f.store.jobs(member.roomId)[0]?.failure));
  await automation.tick();
  assert.equal(f.store.jobs(member.roomId).length,1);
  const routineCall=f.calls.at(-1);
  assert.ok(routineCall.args.includes('read-only'));
  assert.ok(routineCall.args.includes('--disallowed-tools'));
  assert.equal(routineCall.args.includes('--resume'),false);
  assert.match(routineCall.cwd,/grok-routine-/);
  assert.equal(existsSync(routineCall.cwd),false);

  f.setMode('grok-unexpected-tools');
  now=f.store.operation(saved.routine.id).nextAt+1;
  await automation.tick();
  const failure=f.store.jobs(member.roomId)[0];
  assert.equal(failure.state,'unknown',JSON.stringify(failure.failure));
  assert.equal(failure.results?.length??0,0);
  now=f.store.operation(saved.routine.id).nextAt+1;
  await automation.tick();
  assert.equal(f.store.operation(saved.routine.id).reason,'routine_result_needs_review');
  assert.equal(f.store.jobs(member.roomId).length,2);
  assert.equal((await f.upstream.messages(member.roomId,0,100)).messages.filter((message:any)=>message.text==='SYNTHETIC_NATIVE_REPLY').length,1);
 }finally{await automation?.close();await f.close();}
});

test('Codex turns use the saved member model and effort without rebinding or changing the permission profile',async()=>{
 const f=await setup();
 try{
  await ready(f);
  const {bot,roomId}=await f.local.create({name:'独立模型',driver:'codex',requestId:'codex-model-choice'},f.c);
  const binding=f.store.binding(bot.id)!;
  const {saveCodexModelSettings}=await import('../src/service/codex-model-settings.js');
  await saveCodexModelSettings(f.store,{botId:bot.id,bindingRevision:binding.revision,expectedRevision:0,model:'fixture-next',effort:'medium'});
  await f.local.turn({binding,botId:bot.id,roomId,profileRevision:1,system:'fixture',prompt:'fixture',
   signal:new AbortController().signal,onRequest:()=>{},assertCurrent:()=>{}});
  const args:string[]=f.calls.at(-1).args;
  assert.deepEqual(args.filter(arg=>/^model(_reasoning_effort)?=/.test(arg)),['model="fixture-next"','model_reasoning_effort="medium"']);
  assert.ok(args.includes('--ignore-user-config')&&args.includes('default_permissions="kteam-scoped"'));
  assert.deepEqual(f.store.binding(bot.id),binding);
 }finally{await f.close();}
});

test('a member can recover from a rejected Codex default without certifying another member or replaying a task',async()=>{
 const f=await setup();
 try{
  await ready(f);
  const {bot,roomId}=await f.local.create({name:'单独选择模型',driver:'codex',requestId:'probe-model-one'},f.c);
  const other=await f.local.create({name:'默认模型',driver:'codex',requestId:'probe-model-other'},f.c);
  const binding=f.store.binding(bot.id)!;
  let sent=0;
  const turn=()=>f.local.turn({binding,botId:bot.id,roomId,profileRevision:1,system:'fixture',prompt:'synthetic-job',
   signal:new AbortController().signal,onRequest:()=>{sent++;},assertCurrent:()=>{}});
  f.changeInstallation();
  f.setMode('model-refused');
  await assert.rejects(turn(),/native_model_unsupported/);
  assert.equal(sent,0);
  const failed=f.local.probeView('codex');
  assert.equal(failed.reason,'native_model_unsupported');
  const {saveCodexModelSettings}=await import('../src/service/codex-model-settings.js');
  const member={botId:bot.id,bindingRevision:binding.revision};
  await saveCodexModelSettings(f.store,{...member,expectedRevision:0,model:'fixture-rescue',effort:'medium'});
  const check=()=>f.local.startProbe({driver:'codex',...member,expectedRevision:1});
  f.setMode('normal');
  const count=f.calls.length;
  const attempts=await Promise.all([check(),check()]);
  assert.ok(attempts.every(x=>x.state==='ready'));
  assert.equal(f.calls.length,count+1);
  const probeArgs:string[]=f.calls.at(-1).args;
  assert.ok(probeArgs.includes('model="fixture-rescue"')&&probeArgs.includes('model_reasoning_effort="medium"'));
  assert.ok(probeArgs.some(a=>a.includes('KTEAM_READY_'))&&!probeArgs.some(a=>a.includes('synthetic-job')||a.includes('="write"')));
  assert.deepEqual(f.local.probeView('codex'),failed);
  await assert.rejects(f.local.identity('local-agent:codex'),/native_model_unsupported/);
  assert.equal(sent,0);
  assert.equal((await turn()).text,'SYNTHETIC_NATIVE_REPLY');
  assert.equal(sent,1);
  assert.equal(f.calls.length,count+2);
  assert.ok(f.calls.at(-1).args.includes('model="fixture-rescue"'));
  f.setMode('model-refused');
  await assert.rejects(f.local.startProbe({driver:'codex',botId:other.bot.id,bindingRevision:f.store.binding(other.bot.id)!.revision,expectedRevision:0}),/native_model_unsupported/);
  assert.ok(!f.calls.at(-1).args.includes('model="fixture-rescue"'));
  await assert.rejects(turn(),e=>e instanceof KTeamError&&e.code==='native_result_unknown'&&(e.details as any)?.causeCode==='native_model_unsupported');
  assert.equal(sent,2);
  await saveCodexModelSettings(f.store,{...member,expectedRevision:1,model:null,effort:null});
  await assert.rejects(check(),/codex_model_changed/);
  await assert.rejects(turn(),/native_model_unsupported/);
  assert.equal(sent,2);
  f.changeLauncher();
  await assert.rejects(turn(),/native_installation_changed/);
  assert.equal(sent,2);
  assert.deepEqual(f.store.binding(bot.id),binding);
 }finally{await f.close();}
});
