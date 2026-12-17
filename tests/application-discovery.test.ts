import assert from 'node:assert/strict';
import {existsSync,mkdirSync,readFileSync,rmSync,symlinkSync,utimesSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {test} from 'node:test';
import {createHarness} from '../src/runtime/harness.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {defaultToolScope} from '../src/runtime/tool-scope.js';
import {spaceFileInspection,applicationDeclaration,applicationDiscovery,diagnosticShell,prepareDiagnosticShell} from '../src/service/terminal-diagnostics.js';
import {terminalConfirmation} from '../src/service/terminal-permissions.js';
import {toolDirectoryAccesses} from '../src/service/tool-access.js';
import {TeamStore} from '../src/service/team-store.js';
import {ToolPermissions} from '../src/service/tool-permissions.js';
import {privateTempDir} from './helpers/private-temp.js';

async function fixture(t:import('node:test').TestContext){
 const root=privateTempDir(join(tmpdir(),'kteam-app-inventory-')),space=join(root,'space'),workspace=join(space,'member'),config=join(root,'config');
 mkdirSync(workspace,{recursive:true});mkdirSync(config);
 const prior=process.env.KTEAM_MODEL_CONFIG_DIR;
 process.env.KTEAM_MODEL_CONFIG_DIR=config;
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 const store=new TeamStore(root);
 t.after(()=>{
  store.close();
  if(prior===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=prior;
  rmSync(root,{recursive:true,force:true});
 });
 const core=await sharedRuntime(),events:any[]=[],prompts:any[]=[];
 const permissions={botId:'member',bindingRevision:1,store:new ToolPermissions(store)};
 const context={workspace,defaultWorkspaceRoot:space,permissions,signal:AbortSignal.timeout(30000),assertCurrent:async()=>{},
  onTool:(event:any)=>events.push(event),onPrompt:async(name:string)=>{prompts.push(name);return false;}};
 const configure=(overrides={})=>writeFileSync(join(config,'integrations.json'),JSON.stringify({cua:{enabled:true,command:'cua-driver',args:['mcp']},...overrides}));
 return {core,context,events,prompts,configure,workspace,root,config};
}

test('a bound model config directory stays visible while the process environment changes',async()=>{
 const core=await sharedRuntime(),dir=join(tmpdir(),'kteam-bound-model-config'),stolen=join(tmpdir(),'kteam-stolen-model-config');
 const previous=process.env.KTEAM_MODEL_CONFIG_DIR;
 process.env.KTEAM_MODEL_CONFIG_DIR=stolen;
 try{
  await core.bindModelConfigDir(dir,async()=>{
   process.env.KTEAM_MODEL_CONFIG_DIR=stolen;
   await new Promise(resolve=>setTimeout(resolve,0));
   assert.equal(core.getConfigDir(),dir);
  });
  assert.equal(core.getConfigDir(),stolen);
 }finally{
  if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previous;
 }
});

test('bounded process and multi-name lookups run through fixed binaries without directory grants',
 {skip:!['linux','darwin'].includes(process.platform)},async t=>{
 const {core,context,prompts,workspace,configure}=await fixture(t);
 const h=await createHarness(context),pm=h.registryOptions.permissionManager;
 const registry=new core.ToolRegistry(h.registryOptions,h.tools);
 t.after(()=>registry.dispose());
 const query='ps -p '+process.pid+' -o pid=,comm=';
 const summary='ps -o pid,state,%cpu,etime -p '+process.pid;
 const appStatus='lsappinfo info -only pid,name,isHidden -app "Notes Helper" 2>&1 | head';
 for(const command of [query,summary,'command -v ls cat','type -a ls cat','pgrep -x node',...(process.platform==='darwin'?[summary+'; '+appStatus]:[])]){
  const plan=diagnosticShell(command);
  assert.ok(plan,command);
  const compiled=prepareDiagnosticShell(plan,workspace,workspace,()=>true);
  assert.ok(compiled,command);
  assert.match(compiled.command,/^\/(?:bin\/ps|usr\/bin\/(?:pgrep|env)) /);
  assert.equal(await pm.check('bash',{command,workdir:workspace}),'allow',command);
  const result=await registry.executeTool('bash',{command,workdir:workspace});
  if(command.startsWith('ps '))assert.ok(result.includes(String(process.pid)),result);
  if(command.includes('ls cat')){assert.match(result,/\/ls\b/);assert.match(result,/\/cat\b/);}
 }
 assert.deepEqual(prompts,[]);
 for(const command of ['ps aux','ps -p 3 -o args','ps -p 3 -o command','ps -p 3 -o pid=,args','ps -p 0 -o pid','ps -p 3 -o pid -E',
  'ps -o pid,command -p 123','ps -o ppid,args -p 31','lsappinfo info -only environment -app Notes',
  'lsappinfo info -only pid -app "$(id)"','lsappinfo info -only pid -app Notes -all','lsappinfo launch Notes',
  'pgrep -f node','pgrep -x ".*"','pgrep -x --help','pgrep -x "$USER"','pgrep -x "$(id)"','ps -p 3 -o comm > file',
  'command -v ls ./program','type -a a b c d e f g h i','command -v a "$(touch bad)"',query+'; rm -rf .']){
  assert.equal(diagnosticShell(command),undefined,command);
  assert.notEqual(await pm.check('bash',{command,workdir:workspace}),'allow',command);
 }
 const restricted=new (pm.constructor as any)({mode:'default',cwd:workspace,denyRules:['bash:/bin/ps *']});
 assert.equal(await restricted.check('bash',{command:query,workdir:workspace}),'deny');
 for(const overrides of [{unattended:true},{discussionOnly:true},{defaultWorkspaceRoot:undefined}]){
  const limited=await createHarness({...context,...overrides});
  assert.notEqual(await limited.registryOptions.permissionManager.check('bash',{command:query,workdir:workspace}),'allow');
 }
 for(const [target,command] of [[query,query+'; echo done'],['command -v cat','command -v ls cat']] as const){
  configure({approval:{mode:'auto-review',rules:[{id:'confirm',decision:'ask',action:'terminal',target}]}});
  const policy=(await createHarness(context)).registryOptions.permissionManager;
  assert.equal(await policy.check('bash',{command,workdir:workspace}),'prompt');
  assert.equal(policy.requiresHumanApproval('bash',{command,workdir:workspace}),true);
 }
});

const bundle='/Applications/Notes Helper.app';
const staged='sdef "'+bundle+'" > lookup.sdef 2>/dev/null; grep -n -A30 \'command name="save"\' lookup.sdef | head -60; echo ----; grep -n -A25 \'command name="view source"\' lookup.sdef | head -40';
const probes=[
 'ps aux | grep -i Notes | head -10',
 'echo "$PATH"; command -v notes notes-helper noteshelper 2>/dev/null; ps aux | grep -i -E "notes" | grep -v grep | head -20',
 'lsof -Pan -p 4321 -i 2>/dev/null | head -20; echo ---; ls "'+bundle+'/Contents/MacOS" 2>&1; ls ~/Library/Application\\ Support/notes* 2>&1 | head -40',
 'ls "'+bundle+'/Contents/Resources" | grep -v lproj | head; lsof -nP -iTCP -sTCP:LISTEN 2>/dev/null | head',
 'lsof -U -p 4321 2>/dev/null | head; strings "'+bundle+'/Contents/Resources/notes.manifest" 2>&1 | head; strings "'+bundle+'/Contents/MacOS/notes" | grep -E "mcp|appleevent" | sort -u | head -40',
 'lsof -a -p 4321 -U 2>/dev/null | head; plutil -p "'+bundle+'/Contents/Info.plist" | grep -i -E "url|bundleidentifier"; sdef "'+bundle+'" 2>&1 | head',
 'sdef "'+bundle+'" 2>/dev/null | grep -E "class|command" | sed -E \'s/.*name="([^"]+)".*/\\1/\' | sort -u | head -120',
 'strings "'+bundle+'/Contents/MacOS/notes" 2>/dev/null | grep -i -E "cli|automation|server" | sort -u | head -60',
];

test('Space app discovery gives inventory guidance without running the shell, even after a routine grant',
 {skip:process.platform!=='darwin'},async t=>{
 const {core,context,events,prompts,configure,workspace,root,config}=await fixture(t);
 // Parallel suites rewrite KTEAM_MODEL_CONFIG_DIR. Session writes must stay on this test's directory.
 await core.bindModelConfigDir(config,async()=>{
 configure();
 const actor={botId:context.permissions.botId,cwd:workspace,bindingRevision:1};
 context.permissions.store.remember(actor,'bash');
 const [access]=toolDirectoryAccesses(core,'bash',{command:'ls',workdir:workspace},workspace);
 assert.ok(access);
 context.permissions.store.rememberDirectory(actor,access,'routine');
 const h=await createHarness({...context,scope:{root:join(root,'host'),botId:'member',roomId:'room',fingerprint:'fixture',bindingRevision:1,profileRevision:1,managedWorkspace:true}});
 const owner=await h.prepare!({getModelName:()=> 'fixture'},'fixture','fixture',[]);
 t.after(()=>core.bindModelConfigDir(config,()=>owner.close()));
 const pm=h.registryOptions.permissionManager;
 assert.ok(owner.registry.getToolDefinitions().some((tool:any)=>tool.name==='kteam_computer_use'));
 for(const action of ['list_apps','list_windows'])assert.equal(await pm.check('kteam_computer_use',{action}),'allow');
 for(const command of [...probes,staged,probes[0]!]){
  assert.equal(applicationDiscovery(command,workspace),true,command);
  assert.deepEqual(toolDirectoryAccesses(core,'bash',{command},workspace),[]);
  const input={command,workdir:workspace};
  assert.equal(await pm.check('bash',input),'deny',command);
  const result=await owner.registry.executeTool('bash',input);
  assert.match(result,/未运行.*kteam_computer_use.*list_apps.*list_windows.*capture/);
 }
 const glob=await owner.registry.executeTool('glob',{pattern:'*Notes*',path:'/Applications',type:'directory'});
 assert.match(glob,/sandbox denied path.*list_apps/);
 assert.equal(events.filter(e=>e.type==='tool_policy_deferred').length,probes.length+1);
 assert.deepEqual(prompts,[]);
 for(const command of ['ps aux','lsof -p 4321','command ps aux','LANG=C ps aux','env ps aux','if true; then ps aux; fi',
  'which node; ps aux; grep ok local.txt','plutil -p "'+bundle+'/Contents/Info.plist" | grep -i version',
  probes[0]+'; rm -rf ./folder',probes[4]+'; curl -X POST https://example.org',
  probes[6]+' > output',probes[7]+'; touch note',probes[7]+'; echo "$(id)"']){
  assert.equal(applicationDiscovery(command),false,command);
  assert.notEqual(await pm.check('bash',{command,workdir:workspace}),'allow',command);
 }
 for(const command of [staged.replace('> lookup','> ../lookup'),staged.replace('> lookup','>> lookup'),
  staged.replace('lookup.sdef |','unrelated.sdef |'),staged+'; rm old.txt']){
  assert.equal(applicationDiscovery(command,workspace),false);
  assert.notEqual(await pm.check('bash',{command,workdir:workspace}),'allow');
 }
 writeFileSync(join(workspace,'lookup.sdef'),'existing');
 assert.equal(applicationDiscovery(staged,workspace),false);
 assert.equal(await pm.check('bash',{command:staged,workdir:workspace}),'prompt');
 assert.match(terminalConfirmation(core,'ps aux')!.reason,/系统进程/);
 });
});

test('Space routing respects unavailable tools, scope, explicit denial and required approvals',
 {skip:process.platform!=='darwin'},async t=>{
 const {context,workspace,configure}=await fixture(t);
 const query={command:probes[0]!,workdir:workspace};
 for(const overrides of [{cua:{enabled:false,command:'',args:[]}},{tools:{disabled:['kteam_computer_use'],descriptions:{}}},
  {approval:{mode:'auto-review',rules:[{id:'review',action:'terminal',decision:'ask',target:query.command}]}}]){
  configure(overrides);
  const h=await createHarness(context),pm=h.registryOptions.permissionManager;
  assert.equal(await pm.check('bash',query),'prompt');
  assert.equal(pm.denialMessage('bash',query),undefined);
 }
 configure();
 for(const overrides of [{defaultWorkspaceRoot:undefined},{toolScope:{...defaultToolScope(),mcp:{mode:'selected',servers:[]}}}]){
  const h=await createHarness({...context,...overrides});
  assert.equal(await h.registryOptions.permissionManager.check('bash',query),'prompt');
 }
 const pm=(await createHarness(context)).registryOptions.permissionManager;
 const restricted=new (pm.constructor as any)({mode:'default',cwd:workspace,denyRules:['bash:ps *']});
 assert.equal(await restricted.check('bash',query),'deny');
 assert.equal(restricted.denialMessage('bash',query),undefined);
});

test('Space reads system application declarations and saves a fresh dictionary without executing the shell',
 {skip:process.platform!=='darwin'||!existsSync('/System/Applications/Notes.app')||
  !existsSync('/Applications/Xcode.app/Contents/Developer/usr/bin/sdef')},async t=>{
 const {context,workspace,core,prompts}=await fixture(t);
 const h=await createHarness(context),pm=h.registryOptions.permissionManager;
 const registry=new core.ToolRegistry(h.registryOptions,h.tools);
 t.after(()=>registry.dispose());
 const app='/System/Applications/Notes.app',save=staged.replace(bundle,app);
 const commands=[
  'plutil -p "'+app+'/Contents/Info.plist" | grep -i -E "bundleidentifier" | head -10',
  probes[6]!.replace(bundle,app),save,
 ];
 for(const command of commands){
  const input={command,workdir:workspace};
  assert.ok(applicationDeclaration(command,workspace),command);
  assert.equal(await pm.check('bash',input),'allow');
  assert.ok(h.spaceReceipt(command,workspace));
  const result=await registry.executeTool('bash',input);
  if(command.startsWith('plutil'))assert.match(result,/CFBundleIdentifier/);
  else if(command!==save)assert.match(result,/\w+/);
  else assert.match(result,/----/);
 }
 const output=join(workspace,'lookup.sdef');
 assert.match(readFileSync(output,'utf8'),/<dictionary/);
 for(const command of [save,save.replace('> lookup','>> lookup'),save.replaceAll('lookup.sdef','../other.sdef'),
  save.replaceAll('lookup.sdef','untrusted.js'),save.replaceAll('lookup.sdef','fresh.sdef')+'; rm -f old',
  commands[0]!.replace('grep -i','grep --file=other'),commands[1]!.replace(app,'/tmp/Other.app')]){
  assert.equal(applicationDeclaration(command,workspace),undefined);
  assert.notEqual(await pm.check('bash',{command,workdir:workspace}),'allow');
 }
 assert.deepEqual(prompts,[]);
});

test('Space checksums and formatted file metadata honor the resolved read targets',
 {skip:process.platform!=='darwin'},async t=>{
 const {workspace,context,core,prompts,configure}=await fixture(t);
 const shared=join(workspace,'..','other member');
 mkdirSync(shared);
 const file=join(shared,'result-01.txt');
 writeFileSync(file,'abc');
 const command='cd "'+shared+'" && shasum -a 256 result-* && stat -f \'%N | %z | %Sm\' result-*';
 const a={command,workdir:workspace},h=await createHarness(context);
 const registry=new core.ToolRegistry(h.registryOptions,h.tools);
 t.after(()=>registry.dispose());
 assert.equal(await h.registryOptions.permissionManager.check('bash',a),'allow');
 const result=await registry.executeTool('bash',a);
 assert.match(result,/ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad/);
 assert.match(result,/result-01\.txt \| 3 \| /);
 assert.deepEqual(prompts,[]);
 assert.equal(diagnosticShell(command.replace('%Sm','%9999999X')),undefined);
 configure({approval:{mode:'auto-review',rules:[{action:'tool',target:'read',decision:'ask',id:'read-ask'}]}});
 const asked=await createHarness(context);
 assert.equal(await asked.registryOptions.permissionManager.check('bash',a),'prompt');
 configure({tools:{disabled:['read'],descriptions:{}}});
 assert.equal(await (await createHarness(context)).registryOptions.permissionManager.check('bash',a),'deny');
});

test('Space separates bounded name searches from content reads and never follows a traversal into private data',
 {skip:process.platform==='win32'},async t=>{
 const {workspace,context,core,prompts,root}=await fixture(t);
 const shared=join(workspace,'..','shared'),other=join(workspace,'..','other');
 mkdirSync(shared);mkdirSync(other);
 const file=join(shared,'reference.txt');
 writeFileSync(file,'abc');utimesSync(file,1,1);
 writeFileSync(join(other,'status.log'),'must not appear');
 writeFileSync(join(other,'credentials.json'),'must not appear');
 mkdirSync(join(other,'.private'));writeFileSync(join(other,'.private','hidden.log'),'hidden');
 const outside=join(root,'unshared.txt');
 writeFileSync(outside,'outside');
 symlinkSync(root,join(other,'alias'));
 const command='cd "'+shared+'" && cat reference.txt; echo ===; shasum -a 256 reference.txt; '+
  'find "'+shared+'" "'+other+'" -maxdepth 2 -newer reference.txt \\( -name \'*.log\' -o -name \'*.json\' \\) 2>/dev/null; '+
  "echo ===; grep -n -i -E 'abc|text' reference.txt | head -20";
 const a={command,workdir:workspace},h=await createHarness(context);
 const registry=new core.ToolRegistry(h.registryOptions,h.tools);
 t.after(()=>registry.dispose());
 assert.ok(spaceFileInspection(command));
 assert.equal(await h.registryOptions.permissionManager.check('bash',a),'allow');
 const result=await registry.executeTool('bash',a);
 assert.match(result,/status\.log/);assert.match(result,/1:abc/);
 assert.doesNotMatch(result,/hidden|credentials|must not appear/);
 assert.deepEqual(prompts,[]);
 for(const unsafe of [command.replace('-maxdepth 2','-maxdepth 1000'),command.replace('-o','-exec'),command.replace('-newer','-delete'),
  command.replace('cat reference.txt','cat "'+outside+'"'),command.replace('reference.txt; echo','../unshared.txt; echo'),
  command.replace('grep -n','grep --file=.env'),command.replace(' -o ',' -o -delete '),command+'; rm reference.txt']){
  assert.notEqual(await h.registryOptions.permissionManager.check('bash',{...a,command:unsafe}),'allow',unsafe);
 }
});
