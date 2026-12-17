import assert from 'node:assert/strict';
import {mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {test} from 'node:test';
import {createHarness} from '../src/runtime/harness.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {defaultToolScope} from '../src/runtime/tool-scope.js';
import {applicationDiscovery,diagnosticShell,prepareDiagnosticShell} from '../src/service/terminal-diagnostics.js';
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
 return {core,context,events,prompts,configure,workspace,root};
}

test('bounded process and multi-name lookups run through fixed binaries without directory grants',
 {skip:!['linux','darwin'].includes(process.platform)},async t=>{
 const {core,context,prompts,workspace,configure}=await fixture(t);
 const h=await createHarness(context),pm=h.registryOptions.permissionManager;
 const registry=new core.ToolRegistry(h.registryOptions,h.tools);
 t.after(()=>registry.dispose());
 const query='ps -p '+process.pid+' -o pid=,comm=';
 for(const command of [query,'command -v ls cat','type -a ls cat','pgrep -x node']){
  const plan=diagnosticShell(command);
  assert.ok(plan,command);
  const compiled=prepareDiagnosticShell(plan,workspace,workspace,()=>true);
  assert.ok(compiled,command);
  assert.match(compiled.command,/^\/(?:bin\/ps|usr\/bin\/(?:pgrep|env)) /);
  assert.equal(await pm.check('bash',{command,workdir:workspace}),'allow',command);
  const result=await registry.executeTool('bash',{command,workdir:workspace});
  if(command===query)assert.ok(result.includes(String(process.pid)),result);
  if(command.includes('ls cat')){assert.match(result,/\/ls\b/);assert.match(result,/\/cat\b/);}
 }
 assert.deepEqual(prompts,[]);
 for(const command of ['ps aux','ps -p 3 -o args','ps -p 3 -o command','ps -p 3 -o pid=,args','ps -p 0 -o pid','ps -p 3 -o pid -E',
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
 const {core,context,events,prompts,configure,workspace,root}=await fixture(t);
 configure();
 const actor={botId:context.permissions.botId,cwd:workspace,bindingRevision:1};
 context.permissions.store.remember(actor,'bash');
 const [access]=toolDirectoryAccesses(core,'bash',{command:'ls',workdir:workspace},workspace);
 assert.ok(access);
 context.permissions.store.rememberDirectory(actor,access,'routine');
 const h=await createHarness({...context,scope:{root:join(root,'host'),botId:'member',roomId:'room',fingerprint:'fixture',bindingRevision:1,profileRevision:1,managedWorkspace:true}});
 const owner=await h.prepare!({getModelName:()=> 'fixture'},'fixture','fixture',[]);
 t.after(async()=>{await owner.close();});
 const pm=h.registryOptions.permissionManager;
 assert.ok(owner.registry.getToolDefinitions().some((tool:any)=>tool.name==='kteam_computer_use'));
 for(const action of ['list_apps','list_windows'])assert.equal(await pm.check('kteam_computer_use',{action}),'allow');
 for(const command of [...probes,probes[0]!]){
  assert.equal(applicationDiscovery(command),true,command);
  assert.deepEqual(toolDirectoryAccesses(core,'bash',{command},workspace),[]);
  const input={command,workdir:workspace};
  assert.equal(await pm.check('bash',input),'deny',command);
  const result=await owner.registry.executeTool('bash',input);
  assert.match(result,/未运行.*kteam_computer_use.*list_apps.*list_windows.*capture/);
 }
 const glob=await owner.registry.executeTool('glob',{pattern:'*Notes*',path:'/Applications',type:'directory'});
 assert.match(glob,/sandbox denied path.*list_apps/);
 assert.equal(events.filter(e=>e.type==='tool_policy_deferred').length,probes.length);
 assert.deepEqual(prompts,[]);
 for(const command of ['ps aux','lsof -p 4321','command ps aux','LANG=C ps aux','env ps aux','if true; then ps aux; fi',
  'which node; ps aux; grep ok local.txt','plutil -p "'+bundle+'/Contents/Info.plist" | grep -i version',
  probes[0]+'; rm -rf ./folder',probes[4]+'; curl -X POST https://example.org',
  probes[6]+' > output',probes[7]+'; touch note',probes[7]+'; echo "$(id)"']){
  assert.equal(applicationDiscovery(command),false,command);
  assert.notEqual(await pm.check('bash',{command,workdir:workspace}),'allow',command);
 }
 assert.match(terminalConfirmation(core,'ps aux')!.reason,/系统进程/);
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
