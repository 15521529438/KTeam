import {test} from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync,realpathSync,symlinkSync,utimesSync} from 'node:fs';import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';import {execFileSync} from 'node:child_process';import {createHash} from 'node:crypto';
import {directoryAccess} from '../src/service/directory-access.js';
import {sharedRuntime,modelIdentity,runtimeArtifactRevision} from '../src/runtime/native.js';import {createHarness} from '../src/runtime/harness.js';import {TeamStore} from '../src/service/team-store.js';import {ToolApprovals} from '../src/service/tool-approvals.js';import {runtimeIntegrationRevision} from '../src/service/integration-settings.js';
import {realUpstreams} from './helpers/real-upstreams.js';import {TeamCoordinator} from '../src/service/coordination.js';import {WorkHandoffs} from '../src/service/work-handoffs.js';import {PrivateConversations} from '../src/service/private-conversations.js';import {CollaborationService,LOCAL_HUMAN} from '../src/service/collaboration.js';
const pause=()=>new Promise(resolve=>setTimeout(resolve,10));
const refInspection=(repo:string,ref:string)=>`cd "${repo}" && echo "=== refs ==="; git for-each-ref --format='%(refname) %(committerdate:iso8601)' | head -20; echo "=== remote config ==="; git remote -v; git config --get-all remote.origin.fetch; echo "=== branches containing ${ref} ==="; git branch -a --contains ${ref} 2>/dev/null | head; echo "=== log of ${ref} ==="; git log -3 --format='%h %ci %d %s' ${ref}`;
async function fixture(){process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');const root=mkdtempSync(join(tmpdir(),'kteam-git-reads-')),config=join(root,'config'),repo=join(root,'repo');mkdirSync(config);mkdirSync(repo);const previous=process.env.KTEAM_MODEL_CONFIG_DIR;process.env.KTEAM_MODEL_CONFIG_DIR=config;const core=await sharedRuntime(),store=new TeamStore(root),approvals=new ToolApprovals(store);return{root,config,repo,core,store,approvals,close(){approvals.close();store.close();if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previous;rmSync(root,{recursive:true,force:true});}};}
test('dated find executes without approval and searches ordinary home files without following links',{skip:process.platform==='win32'},async()=>{
 const f=await fixture(),home=join(realpathSync(f.root),'fixture home'),oldHome=process.env.HOME,oldProfile=process.env.USERPROFILE;
 let registry:any;
 try{
  process.env.HOME=home;process.env.USERPROFILE=home;
  mkdirSync(home);
  for(const directory of ['notes','Library','.hidden'])mkdirSync(join(home,directory));
  for(const file of ['notes/recent.md','notes/old.md','Library/private.md','.hidden/private.md']){
   const path=join(home,file);
   writeFileSync(path,'fixture');
   const modified=new Date(file.includes('old')?'2026-11-29T12:00:00Z':'2026-12-02T12:00:00Z');
   utimesSync(path,modified,modified);
  }
  writeFileSync(join(f.repo,'external.md'),'outside home');
  symlinkSync(f.repo,join(home,'linked'));
  let prompts=0;
  const harness=await createHarness({workspace:f.repo,recoveryReview:true,signal:AbortSignal.timeout(15000),assertCurrent:async()=>{},onPrompt:async()=>{prompts++;return false;}});
  registry=new f.core.ToolRegistry(harness.registryOptions,harness.tools);
  const command=`find "${home}" -maxdepth 4 -type f -name "*.md" -newermt "2026-12-01" 2>/dev/null | grep -v "/Library/" | head -40`;
  const input={command,workdir:f.repo};
  assert.equal(await harness.registryOptions.permissionManager.check('bash',input),'allow');
  assert.equal(await registry.executeTool('bash',input),join(home,'notes','recent.md'));
  assert.equal(await registry.executeTool('bash',{...input,command:command.split(' | ')[0]}),join(home,'notes','recent.md'));
  assert.equal(prompts,0);
  for(const root of [join(home,'linked'),join(home,'Library'),realpathSync(f.root)])
   assert.equal(await harness.registryOptions.permissionManager.check('bash',{...input,command:command.replace(home,root)}),'deny');
  for(const changed of [command.replace(' | head -40',' | head -40 /etc/hosts'),command.replace(' | grep -v "/Library/"',' | grep -v "/Library/" /etc/hosts'),command.replace(' 2>/dev/null',' > output'),command.replace(' 2>/dev/null',' -delete 2>/dev/null')]){
   assert.notEqual(await harness.registryOptions.permissionManager.check('bash',{...input,command:changed}),'allow');
  }
 }finally{registry?.dispose();if(oldHome===undefined)delete process.env.HOME;else process.env.HOME=oldHome;if(oldProfile===undefined)delete process.env.USERPROFILE;else process.env.USERPROFILE=oldProfile;f.close();}
});
test('both screenshot checks execute through the original registry against real Git history without prompts',{skip:process.platform==='win32'},async()=>{
 const f=await fixture();let registry:any;try{const git=(...args:string[])=>execFileSync('git',args,{cwd:f.repo,encoding:'utf8',env:{...process.env,GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'fixture@example.test',GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'fixture@example.test'}}).trim();git('init','-q');mkdirSync(join(f.repo,'desktop/renderer/src'),{recursive:true});mkdirSync(join(f.repo,'scripts'));const file=join(f.repo,'desktop/renderer/src/main.tsx');writeFileSync(file,'<ComposerAttachmentList fixture="first"/>');git('add','.');git('commit','-qm','first');const first=git('rev-parse','HEAD');writeFileSync(file,'<ComposerAttachmentList fixture="second"/>');git('add','.');git('commit','-qm','second');const second=git('rev-parse','HEAD');writeFileSync(join(f.repo,'scripts/verify-sources.mjs'),Array.from({length:35},(_,i)=>'// source '+i).join('\n'));
  let prompts=0;const h=await createHarness({workspace:f.repo,recoveryReview:true,signal:AbortSignal.timeout(15000),assertCurrent:async()=>{},onPrompt:async()=>{prompts++;return false;}});registry=new f.core.ToolRegistry(h.registryOptions,h.tools);
  const commands=[String.raw`cd "${f.repo}" && for rev in ${first} ${second}; do echo "== $rev =="; git show $rev:desktop/renderer/src/main.tsx | grep -oE 'ComposerAttachmentList[^>]{0,160}' | head -2; done`,String.raw`cd "${f.repo}" && sed -n '15,30p' scripts/verify-sources.mjs; for d in ${f.repo} ${f.root}/missing; do if [ -d "$d" ]; then echo "$d -> $(git -C "$d" rev-parse HEAD 2>/dev/null | cut -c1-7)"; fi; done`];
  for(const command of commands){assert.equal(await h.registryOptions.permissionManager.check('bash',{command,workdir:f.root}),'allow');const result=await registry.executeTool('bash',{command,workdir:f.root});assert.match(result,command===commands[0]?/fixture="first"/:/source 15/);}
  git('remote','add','origin','https://example.test/fixture.git');
  const remoteList='git branch --show-current; git remote -v; git log --oneline -2; git status --short | head';
  assert.match(await registry.executeTool('bash',{command:remoteList,workdir:f.repo}),/origin\s+https:\/\/example\.test\/fixture\.git/);
  const refInput={command:refInspection(f.repo,second),workdir:f.root};
  assert.equal(await h.registryOptions.permissionManager.check('bash',refInput),'allow');
  assert.match(await registry.executeTool('bash',refInput),/\+refs\/heads\/\*:refs\/remotes\/origin\/\*/);
  const equivalent={command:`git --no-pager -C "${f.repo}" for-each-ref --format="%(refname)" | head; git -C "${f.repo}" config --get remote.origin.fetch && git -C "${f.repo}" branch --all --contains HEAD`,workdir:f.root};
  const modifiesConfig={command:refInput.command+'; git config remote.origin.fetch replacement',workdir:f.root};
  for(const options of [{},{discussionOnly:true}]){
   const variant=await createHarness({workspace:f.repo,...options,signal:AbortSignal.timeout(10000),assertCurrent:async()=>{},onPrompt:async()=>{prompts++;return false;}});
   for(const input of [refInput,equivalent])assert.equal(await variant.registryOptions.permissionManager.check('bash',input),'allow',input.command);
   assert.equal(await variant.registryOptions.permissionManager.check('bash',modifiesConfig),options.discussionOnly?'deny':'prompt');
  }
  assert.match(await registry.executeTool('bash',{command:'git remote -v > /dev/stdout 2>/dev/null | grep origin | head -1',workdir:f.repo}),/origin\s+https:\/\/example\.test\/fixture\.git/);
  const logs=`JID=$(gh api repos/example/project/actions/runs/123/jobs --jq '.jobs[0].id') && echo "JOB=$JID" && gh api "repos/example/project/actions/jobs/$JID/logs" > /dev/stdout 2>/dev/null | grep -Ei "floor|coverage" | head -50`;
  assert.equal(await h.registryOptions.permissionManager.check('bash',{command:logs,workdir:f.repo}),'allow');
  assert.equal(prompts,0);assert.match(readFileSync(file,'utf8'),/second/);
  const pending=f.approvals.ask({roomId:'fixture',botId:'bot',jobId:'job',cwd:f.root,bindingRevision:1},'bash',refInput,AbortSignal.timeout(10000),async()=>{});while(!f.approvals.list().length)await pause();const row=f.approvals.list()[0]!;assert.equal(row.canAlways,true,'the persistent approval choice must be available for the complete Git metadata read');await f.approvals.decide({id:row.id,expectedHash:row.hash,decision:'allow_always'});assert.equal(await pending,true);assert.equal(f.approvals.permissions.list().length,1);
  const directory=join(f.repo,'approved-routine'),routine={command:`D=${directory}; mkdir -p "$D"`,workdir:f.root};const granted=await createHarness({workspace:f.repo,permissions:{store:f.approvals.permissions,botId:'bot',bindingRevision:1},signal:AbortSignal.timeout(10000),assertCurrent:async()=>{},onPrompt:async()=>{prompts++;return false;}}),runner=new f.core.ToolRegistry(granted.registryOptions,granted.tools);try{assert.equal(await granted.registryOptions.permissionManager.check('bash',routine),'allow');await runner.executeTool('bash',routine);assert(existsSync(directory));assert.equal(prompts,0);const other=await createHarness({workspace:f.repo,permissions:{store:f.approvals.permissions,botId:'other',bindingRevision:1},signal:AbortSignal.timeout(10000),assertCurrent:async()=>{}});assert.equal(await other.registryOptions.permissionManager.check('bash',routine),'prompt');}finally{runner.dispose();}
 }finally{registry?.dispose();f.close();}
});
test('a previously parked read approval is reconciled by current policy without a human grant; scope and explicit deny remain effective',{skip:process.platform==='win32'},async()=>{
 const f=await fixture(),up=await realUpstreams();let chats:PrivateConversations|undefined;try{const config=await f.core.loadConfig();config.providers.openai={...(config.providers.openai??{}),protocol:'openai_legacy',apiKey:'fixture',baseUrl:'http://127.0.0.1:1/v1'};config.models['git-read-fixture']={provider:'openai',model:'git-read-fixture'};writeFileSync(join(f.config,'config.json'),JSON.stringify(config));const coordinator=new TeamCoordinator(up.upstream,f.store,1,{catalog:async()=>({defaultModelId:'git-read-fixture'}),identity:modelIdentity}),member=await coordinator.createMember({name:'历史只读审批验证员',modelId:'git-read-fixture',requestId:'git-read'},{requestSource:'user'});const sent=await new CollaborationService(up.upstream).send({aimp:'1.0',id:'msg_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',room_id:member.roomId,thread_id:'read',from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'检查源码历史。'});f.store.enqueue('read-owner',member.roomId,String(sent.messageId));const job=f.store.job('read-owner');job.state='running';f.store.save(job);
  chats=new PrivateConversations(up.upstream,f.store,coordinator,()=>{});const handoffs=new WorkHandoffs(up.upstream,f.store,coordinator,chats,async()=>{},()=>{});f.approvals.setDurableGuard(row=>handoffs.guardApproval(row));const guard=async()=>{await coordinator.guardConversation(member.roomId);};const command=refInspection(f.repo,'HEAD'),binding=f.store.binding(member.bot.id)!;
  const facts={batchId:'prior-runtime-batch',index:0,permissionFingerprint:createHash('sha256').update(JSON.stringify(f.core.mergeRules(await f.core.loadSettings(f.repo)))).digest('hex'),settingsRevision:await runtimeIntegrationRevision(),runtimeRevision:'prior-policy-runtime'};const scope={roomId:member.roomId,botId:member.bot.id,jobId:job.id,cwd:f.repo,sessionCwd:f.repo,bindingRevision:binding.revision,modelId:binding.modelId,modelFingerprint:binding.fingerprint,permissionEpoch:f.approvals.permissions.revision({botId:member.bot.id,cwd:f.repo,bindingRevision:binding.revision}),deadline:Date.now()+60000};
  await assert.rejects(f.approvals.prepareDurable(scope,'bash',{command,workdir:f.repo},facts,'prompt','command',row=>handoffs.waitForApproval({roomId:member.roomId,botId:member.bot.id,jobId:job.id,originId:job.originId,admission:{},signal:new AbortController().signal,assertCurrent:guard},job,row),guard));job.state='waiting';f.store.save(job);const pending=f.approvals.list()[0]!;assert(pending);
  writeFileSync(join(f.config,'settings.json'),JSON.stringify({permissions:{deny:['bash:git config*']}}));await f.approvals.reconcilePendingPolicy();assert.equal(f.store.operation(pending.id).status,'pending');writeFileSync(join(f.config,'settings.json'),'{}');await f.approvals.reconcileRuntimeVersion();const resolved=f.store.operation(pending.id);assert.equal(resolved.status,'allowed');assert.equal(resolved.decision,'policy_allow');assert.equal(f.approvals.permissions.list().length,0);await f.approvals.reconcilePendingPolicy();assert.equal(f.store.operation(pending.id).revision,resolved.revision);
  const op=f.store.operation(job.currentHandoffId);f.store.saveOperation({...op,status:'returned'},op.revision);job.state='running';f.store.save(job);
  const currentFacts={...facts,runtimeRevision:await runtimeArtifactRevision()};
  assert.equal(await f.approvals.prepareDurable(scope,'bash',{command,workdir:f.repo},currentFacts,'allow','command',async()=>{throw Error('must not recreate approval');},guard),true);
  await assert.rejects(f.approvals.prepareDurable(scope,'bash',{command,workdir:f.repo},currentFacts,'allow','command',async()=>{},guard),/tool_approval_result_unknown/);
  f.approvals.finishDurable(job.id,facts.batchId,0,true);
  assert.equal(f.approvals.recent(member.roomId,20,true).find(item=>item.id===pending.id)?.execution,'completed');
  const probeOutput='/tmp/kteam-parked-probe-'+process.pid+'.json';
  const probe={command:`curl -s --max-time 8 http://127.0.0.1:1/v1/models | head -c 200; curl -s --max-time 20 -o ${probeOutput} http://127.0.0.1:1/v1/chat/completions -H 'Content-Type: application/json' -d '{"model":"git-read-fixture","messages":[{"role":"user","content":"hi"}],"max_tokens":8}'; head -c 200 ${probeOutput}`,workdir:f.repo};
  const probeFacts={...facts,batchId:'prior-model-probe-batch'};
  await assert.rejects(f.approvals.prepareDurable(scope,'bash',probe,probeFacts,'prompt','command',row=>handoffs.waitForApproval({roomId:member.roomId,botId:member.bot.id,jobId:job.id,originId:job.originId,admission:{},signal:new AbortController().signal,assertCurrent:guard},job,row),guard));
  job.state='waiting';f.store.save(job);
  const parked=f.approvals.list()[0]!;
  f.approvals.setPolicyScope(async()=>({discussionOnly:true}));
  await f.approvals.reconcilePendingPolicy(true);
  assert.equal(f.store.operation(parked.id).status,'pending');
  f.approvals.setPolicyScope(async()=>({}));
  await f.approvals.reconcileRuntimeVersion();
  const reviewed=f.store.operation(parked.id);
  assert.equal(reviewed.status,'allowed');assert.equal(reviewed.decision,'policy_allow');
  assert.equal(f.approvals.permissions.list().length,0);
  assert.equal(existsSync(probeOutput),false,'policy review never executes the probe');
  const probeHandoff=f.store.operation(job.currentHandoffId);
  f.store.saveOperation({...probeHandoff,status:'returned'},probeHandoff.revision);job.state='running';f.store.save(job);
  const resumedFacts={...currentFacts,batchId:probeFacts.batchId};
  await assert.rejects(f.approvals.prepareDurable(scope,'bash',probe,resumedFacts,'prompt','command',async()=>{},guard),/tool_approval_changed/);
  assert.equal(await f.approvals.prepareDurable(scope,'bash',probe,resumedFacts,'allow','command',async()=>{},guard),true);
  f.approvals.finishDurable(job.id,probeFacts.batchId,0,true);

  const scratch=join(realpathSync(f.root),'api-spec.json');
  const filtered={command:`cd ${realpathSync(f.repo)} && curl -sS --max-time 25 -A 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' https://example.org/openapi.json -o ${scratch} -w 'http=%{http_code} bytes=%{size_download}\\n' && grep -o '"/2/[^"]*"' ${scratch} | sort -u | head -40`,workdir:f.repo};
  const single={command:'curl -sS https://api.fxtwitter.com/2/openapi.json -o '+scratch,workdir:f.repo};
  for(const [batchId,request] of [['parked-filter-download',filtered],['parked-single-download',single]] as const){
   const filterFacts={...facts,batchId};
   await assert.rejects(f.approvals.prepareDurable(scope,'bash',request,filterFacts,'prompt','command',
    row=>handoffs.waitForApproval({roomId:member.roomId,botId:member.bot.id,jobId:job.id,originId:job.originId,admission:{},signal:new AbortController().signal,assertCurrent:guard},job,row),guard));
   job.state='waiting';f.store.save(job);
   const filterApproval=f.approvals.list()[0]!;
   writeFileSync(scratch,'existing');
   await f.approvals.reconcilePendingPolicy(true);
   assert.equal(f.store.operation(filterApproval.id).status,'pending');
   rmSync(scratch);
   await f.approvals.reconcileRuntimeVersion();
   assert.equal(f.store.operation(filterApproval.id).decision,'policy_allow');
   const revision=f.store.operation(filterApproval.id).revision;
   await f.approvals.reconcilePendingPolicy(true);
   assert.equal(f.store.operation(filterApproval.id).revision,revision);
   assert.equal(existsSync(scratch),false);
   const filterHandoff=f.store.operation(job.currentHandoffId);
   f.store.saveOperation({...filterHandoff,status:'returned'},filterHandoff.revision);job.state='running';f.store.save(job);
   assert.equal(await f.approvals.prepareDurable(scope,'bash',request,{...currentFacts,batchId:filterFacts.batchId},'allow','command',async()=>{},guard),true);
   f.approvals.finishDurable(job.id,filterFacts.batchId,0,true);
  }

  const opaque={command:'for repo in example/project; do curl -s "https://api.github.com/repos/$repo"; done',workdir:f.repo};
  const opaqueFacts={...facts,batchId:'prior-opaque-public-github'};
  await assert.rejects(f.approvals.prepareDurable(scope,'bash',opaque,opaqueFacts,'prompt','command',
   row=>handoffs.waitForApproval({roomId:member.roomId,botId:member.bot.id,jobId:job.id,originId:job.originId,admission:{},signal:new AbortController().signal,assertCurrent:guard},job,row),guard));
  job.state='waiting';f.store.save(job);
  const deferred=f.approvals.list()[0]!;
  await f.approvals.reconcileRuntimeVersion();
  assert.equal(f.store.operation(deferred.id).decision,'policy_replan');
  assert.equal(f.store.operation(deferred.id).status,'denied');
  assert.equal(f.approvals.list().length,0);
  assert.equal(f.approvals.permissions.list().length,0);
  const deferredWait=f.store.operation(job.currentHandoffId);
  f.store.saveOperation({...deferredWait,status:'returned'},deferredWait.revision);job.state='running';f.store.save(job);
  assert.equal(await f.approvals.prepareDurable(scope,'bash',opaque,{...currentFacts,batchId:opaqueFacts.batchId},'deny','command',async()=>{},guard),false);

  const specialized={command:`curl -s --max-time 20 https://api.fxtwitter.com/2/openapi.json | python3 -c 'import json,sys; d=json.load(sys.stdin); [print(p) for p in d["paths"]]'`,workdir:f.repo};
  const specializedFacts={...facts,batchId:'parked-openapi-paths'};
  await assert.rejects(f.approvals.prepareDurable(scope,'bash',specialized,specializedFacts,'prompt','command',
   row=>handoffs.waitForApproval({roomId:member.roomId,botId:member.bot.id,jobId:job.id,originId:job.originId,admission:{},signal:new AbortController().signal,assertCurrent:guard},job,row),guard));
  job.state='waiting';f.store.save(job);
  const pathsApproval=f.approvals.list()[0]!;
  await f.approvals.reconcileRuntimeVersion();
  assert.equal(f.store.operation(pathsApproval.id).decision,'policy_allow');
  const pathsWait=f.store.operation(job.currentHandoffId);
  f.store.saveOperation({...pathsWait,status:'returned'},pathsWait.revision);job.state='running';f.store.save(job);
  assert.equal(await f.approvals.prepareDurable(scope,'bash',specialized,{...currentFacts,batchId:specializedFacts.batchId},'allow','command',async()=>{},guard),true);
  f.approvals.finishDurable(job.id,specializedFacts.batchId,0,true);

  const directory=join(f.repo,'human-reviewed-directory'),routine={command:`cd ${f.repo} && git checkout -b release/1.1.6 origin/release/1.1.6 2>&1 | tail -1 && git merge origin/main --no-edit 2>&1 | tail -6; echo ===; git status -s | head`,workdir:f.repo};
  await assert.rejects(f.approvals.prepareDurable(scope,'bash',routine,{...facts,runtimeRevision:await runtimeArtifactRevision(),batchId:'prior-routine-batch'},'prompt','command',row=>handoffs.waitForApproval({roomId:member.roomId,botId:member.bot.id,jobId:job.id,originId:job.originId,admission:{},signal:new AbortController().signal,assertCurrent:guard},job,row),guard));job.state='waiting';f.store.save(job);
  const oldChoice=f.approvals.list()[0]!,legacy=f.store.operation(oldChoice.id);f.store.saveOperation({...legacy,canAlways:false},legacy.revision);await f.approvals.reconcilePendingPolicy();const refreshed=f.store.operation(oldChoice.id);assert.equal(refreshed.status,'pending');assert.equal(refreshed.canAlways,true);assert.deepEqual(refreshed.directories,[realpathSync(f.repo)]);assert.equal(f.approvals.permissions.list().length,0);assert.equal(existsSync(directory),false);
  f.approvals.permissions.rememberDirectory({botId:member.bot.id,cwd:f.repo,bindingRevision:binding.revision},directoryAccess(f.core,'write',{file_path:join(f.repo,'ordinary.txt')},f.repo)!,'routine');await f.approvals.reconcilePendingPolicy();assert.equal(f.store.operation(oldChoice.id).status,'allowed');assert.equal(f.store.operation(oldChoice.id).decision,'policy_allow');assert.equal(existsSync(directory),false);
  const settled=f.store.operation(job.currentHandoffId);f.store.saveOperation({...settled,status:'returned'},settled.revision);job.state='running';f.store.save(job);
  await assert.rejects(f.approvals.prepareDurable(scope,'bash',{command:'gh api repos/example/repository -X DELETE',workdir:f.repo},{...facts,batchId:'prior-mutation-runtime-batch'},'prompt','command',row=>handoffs.waitForApproval({roomId:member.roomId,botId:member.bot.id,jobId:job.id,originId:job.originId,admission:{},signal:new AbortController().signal,assertCurrent:guard},job,row),guard));job.state='waiting';f.store.save(job);
  const mutation=f.approvals.list()[0]!;await f.approvals.reconcileRuntimeVersion();assert.equal(f.store.operation(mutation.id).status,'cancelled');assert.equal(f.store.operation(mutation.id).reason,'runtime_changed_before_execution');assert.equal(f.approvals.permissions.list().length,1);

 }finally{chats?.close();f.close();await up.close();}
});


test('the screenshot find and grep check executes without prompts through the real registry; find mutations and explicit deny remain effective',{skip:process.platform==='win32'},async()=>{
 const f=await fixture();let registry:any;try{
  const directory=join(f.repo,'Application Support');mkdirSync(directory);writeFileSync(join(directory,'3bd8bdec-proof.png'),'synthetic');writeFileSync(join(f.repo,'index.html'),'Content-Security-Policy fixture');
  let prompts=0;const h=await createHarness({workspace:f.repo,recoveryReview:true,signal:AbortSignal.timeout(10000),assertCurrent:async()=>{},onPrompt:async()=>{prompts++;return false;}});registry=new f.core.ToolRegistry(h.registryOptions,h.tools);
  const command=`find ${directory.replaceAll(' ','\\ ')} -name "3bd8bdec*" 2>/dev/null | head -3; grep -rn "Content-Security-Policy" "${f.repo}/index.html" 2>/dev/null | head -10`;
  assert.equal(await h.registryOptions.permissionManager.check('bash',{command}),'allow');const result=await registry.executeTool('bash',{command});assert.match(result,/3bd8bdec-proof/);assert.match(result,/Content-Security-Policy fixture/);assert.equal(prompts,0);
  const deletion=`find "${directory}" -name "3bd8bdec*" -delete`;assert.notEqual(await h.registryOptions.permissionManager.check('bash',{command:deletion}),'allow');await registry.executeTool('bash',{command:deletion});assert.equal(existsSync(join(directory,'3bd8bdec-proof.png')),true);
  writeFileSync(join(f.config,'settings.json'),JSON.stringify({permissions:{deny:['bash:find*']}}));const denied=await createHarness({workspace:f.repo,signal:AbortSignal.timeout(10000),assertCurrent:async()=>{}});assert.equal(await denied.registryOptions.permissionManager.check('bash',{command}),'deny');
 }finally{registry?.dispose();f.close();}
});

test('structured Git metadata reads use the existing registry and obey workspace and explicit deny rules',{skip:process.platform==='win32'},async()=>{
 const f=await fixture();let registry:any;
 try{
  const repo=realpathSync(f.repo);
  const git=(...args:string[])=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.test',...args],{cwd:repo,encoding:'utf8'}).trim();
  git('init','-q');git('commit','-qm','structured read fixture','--allow-empty');
  const revision=git('rev-parse','HEAD');
  git('remote','add','origin','https://example.test/git-inspect.git');
  const create=()=>createHarness({workspace:repo,discussionOnly:true,transientReadOnly:true,signal:AbortSignal.timeout(15000),assertCurrent:async()=>{}});
  const harness=await create();
  registry=new f.core.ToolRegistry(harness.registryOptions,harness.tools);
  for(const [input,expected] of [
   [{operation:'refs'},revision],
   [{operation:'history',revision},'structured read fixture'],
   [{operation:'containing_branches',revision},git('branch','--show-current')],
   [{operation:'fetch_refspec'},'+refs/heads/*:refs/remotes/origin/*'],
  ] as const){
   assert.equal(await harness.registryOptions.permissionManager.check('git_inspect',input),'allow',input.operation);
   const result=await registry.executeTool('git_inspect',input);
   assert.ok(result.includes(expected),result);
  }
  const link=join(repo,'external');
  symlinkSync(realpathSync(f.root),link,'dir');
  for(const input of [
   {operation:'history',repository:f.root},
   {operation:'history',repository:link},
   {operation:'history',revision:'--output=elsewhere'},
   {operation:'fetch_refspec',key:'remote.origin.url'},
  ]) {
   assert.equal(await harness.registryOptions.permissionManager.check('git_inspect',input),'deny');
  }
  for(const network of ['inherit','off'] as const){
   const routine=await createHarness({workspace:repo,unattended:true,signal:AbortSignal.timeout(15000),assertCurrent:async()=>{},
    toolScope:{version:1,files:{mode:'inherit',paths:[],write:true},terminal:'inherit',network,mcp:{mode:'inherit',servers:[]}}});
   const tools=new f.core.ToolRegistry(routine.registryOptions,routine.tools);
   try{
    const denied=await tools.executeTool('git_inspect',{operation:'history',repository:f.root});
    assert.match(denied,/本轮未核实/);
    assert.equal(denied.includes('web_fetch'),network==='inherit');
    assert.doesNotMatch(denied,/structured read fixture/);
   }finally{tools.dispose();}
  }
  git('config','include.path',join(f.root,'outside.gitconfig'));
  assert.equal(await harness.registryOptions.permissionManager.check('git_inspect',{operation:'history'}),'deny');
  git('config','--unset','include.path');
  writeFileSync(join(f.config,'settings.json'),JSON.stringify({permissions:{deny:['bash:git config*']}}));
  const denied=await create();
  assert.equal(await denied.registryOptions.permissionManager.check('git_inspect',{operation:'fetch_refspec'}),'deny');
 }finally{registry?.dispose();f.close();}
});
