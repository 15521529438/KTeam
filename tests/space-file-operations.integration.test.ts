import assert from 'node:assert/strict';
import {existsSync,linkSync,mkdirSync,readFileSync,readdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {createHarness,type HarnessContext} from '../src/runtime/harness.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {TeamStore} from '../src/service/team-store.js';
import {ToolPermissions} from '../src/service/tool-permissions.js';
import {privateTempDir} from './helpers/private-temp.js';

const posix={skip:!['darwin','linux'].includes(process.platform)};
const moves=[['draft.md','05-report-index.md'],['page.html','05-report-page.html'],['notes.txt','05-report-notes.txt']] as const;
const scratch=['a.applescript','b.js','c.out','d.err','e.sdef'];
const cleanup='rm -f '+scratch.join(' ');
const batch=[...moves.map(([from,to])=>'mv '+from+' '+to),cleanup,'ls -la 05-report-*'].join('; ');

async function fixture(t:TestContext){
 const root=privateTempDir(join(tmpdir(),'kteam-space-file-ops-')),space=join(root,'space'),workspace=join(space,'member');
 const host=join(root,'host'),config=join(root,'config'),prior=process.env.KTEAM_MODEL_CONFIG_DIR;
 mkdirSync(workspace,{recursive:true});mkdirSync(host,{mode:0o700});mkdirSync(config);
 process.env.KTEAM_MODEL_CONFIG_DIR=config;
 const store=new TeamStore(host);
 t.after(()=>{
  store.close();
  if(prior===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=prior;
  rmSync(root,{recursive:true,force:true});
 });
 const core=await sharedRuntime(),prompts:boolean[]=[];
 const permissions={botId:'member',bindingRevision:1,store:new ToolPermissions(store)};
 const make=async(overrides:Partial<HarnessContext>={})=>{
  const harness=await createHarness({
   workspace,defaultWorkspaceRoot:space,permissions,signal:AbortSignal.timeout(30000),assertCurrent:async()=>{},
   scope:{root:host,botId:'member',roomId:'room',fingerprint:'fixture',bindingRevision:1,profileRevision:1,managedWorkspace:true},
   onPrompt:async(_name,_args,meta)=>{prompts.push(meta.customAsk);return false;},...overrides,
  });
  const registry=new core.ToolRegistry(harness.registryOptions,harness.tools);
  t.after(()=>registry.dispose());
  const request=(command:string)=>({command,workdir:workspace});
  return {
   check:(command=batch)=>harness.registryOptions.permissionManager.check('bash',request(command)),
   run:(command=batch)=>registry.executeTool('bash',request(command)),
  };
 };
 const file=(name:string)=>join(workspace,name);
 for(const name of [...moves.map(([from])=>from),...scratch])writeFileSync(file(name),'contents of '+name);
 const unchanged=()=>{
  for(const [from,to] of moves){
   assert.equal(readFileSync(file(from),'utf8'),'contents of '+from);
   assert.equal(existsSync(file(to)),false);
  }
  for(const name of scratch)assert.equal(readFileSync(file(name),'utf8'),'contents of '+name);
 };
 return {root,host,config,file,permissions,prompts,make,unchanged};
}

test('Space runs a local rename, recoverable cleanup and listing batch without prompting or saving a grant',posix,async t=>{
 const {file,make,prompts,permissions,host}=await fixture(t);
 const {check,run}=await make();
 assert.equal(await check(),'allow');
 const output=await run();
 assert.match(output,/已移入 KTeam 文件恢复目录/);
 for(const [from,to] of moves){
  assert.ok(output.includes(to),output);
  assert.equal(existsSync(file(from)),false);
  assert.equal(readFileSync(file(to),'utf8'),'contents of '+from);
 }
 const recovery=join(host,'recovered-workspace-files');
 const archived=readdirSync(recovery,{encoding:'utf8',recursive:true}).filter(path=>scratch.includes(basename(path)));
 assert.equal(archived.length,scratch.length);
 for(const name of scratch){
  assert.equal(existsSync(file(name)),false);
  const saved=archived.find(path=>basename(path)===name);
  assert.ok(saved,name);
  assert.equal(readFileSync(join(recovery,saved),'utf8'),'contents of '+name);
 }
 assert.notEqual(await check(),'allow');
 assert.deepEqual(prompts,[]);
 assert.deepEqual(permissions.store.list(),[]);
});

test('Space accepts a standalone list of disposable files and does not archive the same file twice',posix,async t=>{
 const {file,make,prompts,host}=await fixture(t);
 const {run,check}=await make();
 const command='rm -f a.applescript b.js missing.out';
 assert.equal(await check(command),'allow');
 assert.match(await run(command),/已移入 KTeam 文件恢复目录/);
 assert.equal(existsSync(file('a.applescript')),false);
 assert.equal(existsSync(file('b.js')),false);
 assert.equal(await check(command),'allow');
 assert.doesNotMatch(await run(command),/已移入 KTeam 文件恢复目录|Error:/);
 const saved=readdirSync(join(host,'recovered-workspace-files'),{encoding:'utf8',recursive:true});
 assert.deepEqual(saved.map(path=>basename(path)).filter(name=>scratch.includes(name)).sort(),['a.applescript','b.js']);
 assert.equal(readFileSync(file('c.out'),'utf8'),'contents of c.out');
 assert.deepEqual(prompts,[]);
});

test('Space rechecks the whole batch when a target appears after admission',posix,async t=>{
 const {file,make,prompts}=await fixture(t);
 let changed=false;
 const {run}=await make({onTool:event=>{
  if(!changed&&event.name==='bash'&&event.state==='running'){
   changed=true;
   writeFileSync(file('05-report-notes.txt'),'new content');
  }
 }});
 const output=await run();
 assert.equal(changed,true);
 assert.match(output,/tool_file_changed|tool_directory_changed/);
 assert.equal(readFileSync(file('05-report-notes.txt'),'utf8'),'new content');
 for(const [from] of moves)assert.equal(readFileSync(file(from),'utf8'),'contents of '+from);
 for(const name of scratch)assert.equal(readFileSync(file(name),'utf8'),'contents of '+name);
 assert.deepEqual(prompts,[]);
});

test('Space refuses to auto-run a batch with linked files, existing destinations, escapes or unsafe cleanup',posix,async t=>{
 const {file,make,root,unchanged}=await fixture(t);
 const outside=join(root,'outside.txt');
 writeFileSync(outside,'protected');
 symlinkSync(outside,file('alias.txt'));
 linkSync(outside,file('hard.txt'));
 writeFileSync(file('existing.txt'),'preserve');
 writeFileSync(file('.env'),'private');
 mkdirSync(file('folder'));
 const {check,run}=await make();
 for(const path of ['alias.txt','hard.txt','.env','folder','../../outside.txt',outside]){
  for(const operand of ['draft.md','05-report-index.md','d.err']){
   const command=batch.replace(operand,path);
   assert.notEqual(await check(command),'allow',command);
  }
 }
 const collision=batch.replace('05-report-notes.txt','existing.txt');
 for(const command of [
  collision,collision.split('; ls')[0]!,batch.replace('05-report-notes.txt','05-report-index.md'),batch.replace('05-report-notes.txt','../../escape.txt'),
  batch.replace(cleanup,'rm -rf folder'),batch.replace(cleanup,'rm -f *.js'),batch.replace(cleanup,'rm -f "$target"'),
  batch+'; touch extra',batch+' > listing.txt',
 ])assert.notEqual(await check(command),'allow',command);
 await run(collision);
 unchanged();
 assert.equal(readFileSync(file('existing.txt'),'utf8'),'preserve');
 assert.equal(readFileSync(outside,'utf8'),'protected');
 assert.equal(existsSync(join(root,'escape.txt')),false);
});

test('Space checks explicit confirmation and denial rules for the whole batch before touching a file',posix,async t=>{
 const {file,make,config,prompts,unchanged}=await fixture(t);
 const integrations=join(config,'integrations.json');
 for(const [action,target] of [['terminal',cleanup],['file',file('05-report-notes.txt')]]){
  writeFileSync(integrations,JSON.stringify({approval:{mode:'auto-review',rules:[{id:'ask',decision:'ask',action,target}]}}));
  const {check,run}=await make();
  assert.equal(await check(),'prompt',target);
  assert.match(await run(),/已取消: bash/);
  unchanged();
 }
 assert.deepEqual(prompts,[true,true]);
 writeFileSync(integrations,'{}');
 writeFileSync(join(config,'settings.json'),JSON.stringify({permissions:{deny:['bash:rm *']}}));
 const denied=await make();
 assert.equal(await denied.check(),'deny');
 await denied.run();
 assert.deepEqual(prompts,[true,true]);
 unchanged();
});
