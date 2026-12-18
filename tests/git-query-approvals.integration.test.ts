import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {createHarness} from '../src/runtime/harness.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {directoryGrantAccess} from '../src/service/directory-access.js';
import {TeamStore} from '../src/service/team-store.js';
import {toolDirectoryAccesses} from '../src/service/tool-access.js';
import {ToolPermissions} from '../src/service/tool-permissions.js';
import {isolateRuntimeProfile} from './helpers/private-temp.js';

async function fixture(t:TestContext){
 isolateRuntimeProfile(t);
 const config=process.env.KTEAM_MODEL_CONFIG_DIR!,root=dirname(config);
 const workspace=join(root,'member'),repo=join(root,'project repo');
 for(const dir of [config,workspace,repo])mkdirSync(dir);
 const git=(...args:string[])=>execFileSync('git',args,{cwd:repo,encoding:'utf8',env:{
  PATH:process.env.PATH,HOME:root,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',
  GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'fixture@example.invalid',
  GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'fixture@example.invalid',
 }}).trim();
 git('init','-q','-b','main');
 writeFileSync(join(repo,'sample.txt'),'first');
 git('add','sample.txt');git('commit','-qm','initial fixture');
 git('branch','second');
 writeFileSync(join(repo,'sample.txt'),'second');
 git('stash','push','-qm','saved fixture');
 const core=await sharedRuntime(),prompts:string[]=[];
 const context={workspace,defaultWorkspaceRoot:workspace,signal:AbortSignal.timeout(30000),
  assertCurrent:async()=>{},onPrompt:async(_name:string,input:Record<string,unknown>)=>{
   prompts.push(String(input.command));return false;
  }};
 const prefix=`git -C "${repo}"`;
 return {core,config,root,workspace,repo,git,context,prompts,prefix};
}

test('Git list queries run in the selected repository without an approval or a grant during normal and recovery turns',
 {skip:process.platform==='win32'},async t=>{
 const {core,context,workspace,repo,prefix,prompts,git}=await fixture(t);
 const stash=`${prefix} stash list`,trees=`${prefix} worktree list --porcelain`;
 const history=`cd "${repo}" && git log -3 --format='%h %ad %s' --date=iso && git log -1 --format='%h %ad %s' --date=iso main && git worktree list && git stash list`;
 for(const command of [stash,trees,history]){
  const accesses=toolDirectoryAccesses(core,'bash',{command,workdir:workspace},workspace);
  assert.deepEqual(accesses.map(a=>a.directory),[repo],command);
 }
 for(const recoveryReview of [false,true]){
  const h=await createHarness({...context,recoveryReview});
  const registry=new core.ToolRegistry(h.registryOptions,h.tools);
  try{
   const execute=(command:string)=>registry.executeTool('bash',{command,workdir:workspace});
   assert.match(await execute(stash),/stash@\{0\}.*saved fixture/);
   assert.match(await execute(trees),/branch refs\/heads\/main/);
   const branches=await execute(`cd "${repo}" && git branch -a --contains HEAD | head; git for-each-ref --format='%(refname:short) %(objectname:short) %(subject)' refs/heads | head -20 | cut -c1-140`);
   assert.match(branches,/second [0-9a-f]+ initial fixture/);
   const result=await execute(history);
   assert.equal(result.match(/initial fixture/g)?.length,2,result);
   assert.match(result,/\[main\]/);
   assert.match(result,/saved fixture/);
   assert.match(await execute(stash),/saved fixture/);
  }finally{registry.dispose();}
 }
 assert.deepEqual(prompts,[]);
 assert.equal(git('status','--porcelain'),'');
});

test('local changes require a current routine grant for the actual Git repository',
 {skip:process.platform==='win32'},async t=>{
 const {core,context,workspace,repo,prefix,prompts,git,root}=await fixture(t);
 const store=new TeamStore(root);
 try{
  const permissions={store:new ToolPermissions(store),botId:'member',bindingRevision:1};
  const stash={workdir:workspace,command:prefix+' stash push -u -m "local changes"'};
  const change={workdir:workspace,command:prefix+' switch second'};
  const plain=await createHarness({...context,permissions});
  for(const input of [stash,change])assert.equal(await plain.registryOptions.permissionManager.check('bash',input),'prompt');
  const grant=permissions.store.rememberDirectory({botId:'member',bindingRevision:1,cwd:workspace},directoryGrantAccess(core,repo)!,'routine');
  const h=await createHarness({...context,permissions}),pm=h.registryOptions.permissionManager;
  const registry=new core.ToolRegistry(h.registryOptions,h.tools);
  try{
   const other=await createHarness({...context,permissions:{...permissions,botId:'other'}});
   for(const input of [stash,change]){
    assert.equal(await other.registryOptions.permissionManager.check('bash',input),'prompt');
    assert.equal(await pm.check('bash',input),'allow');
   }
   for(const suffix of ['stash clear','stash drop','stash pop','stash apply','stash push --all','stash list --out=generated',
    'switch --discard-changes second','worktree remove child','branch -f second HEAD','log --output=generated','diff --out=generated']){
    assert.notEqual(await pm.check('bash',{workdir:workspace,command:prefix+' '+suffix}),'allow',suffix);
   }
   writeFileSync(join(repo,'new file.txt'),'local work');
   await registry.executeTool('bash',stash);
   assert.match(git('stash','list','-1'),/local changes/);
   assert.equal(git('show','stash@{0}^3:new file.txt'),'local work');
   await registry.executeTool('bash',change);
   assert.equal(git('branch','--show-current'),'second');
   assert.deepEqual(prompts,[]);
   permissions.store.revoke({id:grant.id});
   await assert.rejects(h.assertCurrent(),/harness_permissions_changed/);
   const restored=await createHarness({...context,permissions});
   assert.equal(await restored.registryOptions.permissionManager.check('bash',stash),'prompt');
   assert.equal(await restored.registryOptions.permissionManager.check('bash',{command:prefix+' stash list'}),'allow');
  }finally{registry.dispose();}
 }finally{store.close();}
});

test('Git list queries respect explicit review and denial, and a directory grant cannot authorize destructive suffixes',
 {skip:process.platform==='win32'},async t=>{
 const {core,config,root,workspace,repo,context,prefix,git,prompts}=await fixture(t);
 const store=new TeamStore(root);
 try{
  const permissions={store:new ToolPermissions(store),botId:'member',bindingRevision:1};
  for(const cwd of [workspace,repo])
   permissions.store.rememberDirectory({botId:permissions.botId,bindingRevision:1,cwd},directoryGrantAccess(core,cwd)!,'routine');
  const query={command:`${prefix} stash list`,workdir:workspace};
  const discussion=await createHarness({...context,permissions,discussionOnly:true});
  const read=discussion.registryOptions.permissionManager;
  assert.equal(await read.check('bash',query),'allow');
  for(const suffix of ['switch second','stash push -u','stash clear','worktree add sibling']){
   assert.equal(await read.check('bash',{...query,command:`${prefix} ${suffix}`}), 'deny',suffix);
  }
  const h=await createHarness({...context,permissions});
  const registry=new core.ToolRegistry(h.registryOptions,h.tools);
  try{
   for(const command of [`${query.command} && ${prefix} stash clear`,`${query.command} --output=unexpected.txt`]){
    assert.equal(await h.registryOptions.permissionManager.check('bash',{command,workdir:workspace}),'prompt',command);
    await registry.executeTool('bash',{command,workdir:workspace});
    assert.equal(prompts.at(-1),command);
   }
   assert.equal(prompts.length,2);
   assert.match(await registry.executeTool('bash',query),/saved fixture/);
   assert.equal(prompts.length,2);
  }finally{registry.dispose();}
  assert.equal(git('branch','--show-current'),'main');
  assert.match(git('stash','list'),/saved fixture/);
  for(const dir of [workspace,repo])assert.equal(existsSync(join(dir,'unexpected.txt')),false);
  writeFileSync(join(config,'integrations.json'),JSON.stringify({approval:{mode:'auto-review',rules:[
   {id:'query-review',action:'terminal',decision:'ask',target:query.command},
  ]}}));
  const ask=await createHarness({...context,permissions});
  assert.equal(await ask.registryOptions.permissionManager.check('bash',query),'prompt');
  assert.equal(await ask.registryOptions.permissionManager.check('bash',{...query,command:'pwd && '+query.command}),'prompt');
  writeFileSync(join(config,'settings.json'),JSON.stringify({permissions:{deny:['bash:git*']}}));
  const denied=await createHarness({...context,permissions});
  assert.equal(await denied.registryOptions.permissionManager.check('bash',query),'deny');
 }finally{store.close();}
});
