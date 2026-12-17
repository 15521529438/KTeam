import assert from 'node:assert/strict';
import {existsSync,mkdirSync,symlinkSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {test} from 'node:test';
import {createHarness} from '../src/runtime/harness.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {diagnosticShell,prepareDiagnosticShell} from '../src/service/terminal-diagnostics.js';
import {isolateRuntimeProfile} from './helpers/private-temp.js';

const app='/System/Applications/Notes.app',contents=join(app,'Contents');
test('literal application directory listings use fixed ls with per-target read policy',
 {skip:process.platform!=='darwin'||!existsSync(contents)},async t=>{
 isolateRuntimeProfile(t);
 const config=process.env.KTEAM_MODEL_CONFIG_DIR!,workspace=join(dirname(config),'member');
 mkdirSync(config);mkdirSync(workspace);
 const alias=join(workspace,'alias.app');
 symlinkSync(app,alias);
 const prompts:string[]=[];
 const context={workspace,defaultWorkspaceRoot:workspace,signal:AbortSignal.timeout(30000),assertCurrent:async()=>{},
  onPrompt:async(name:string)=>{prompts.push(name);return false;}};
 const core=await sharedRuntime(),h=await createHarness(context),pm=h.registryOptions.permissionManager;
 const registry=new core.ToolRegistry(h.registryOptions,h.tools);
 t.after(()=>registry.dispose());
 const input={command:'ls -la',workdir:contents};
 for(const [query,path,expected] of [
  [input,contents,/Info\.plist/],
  [{command:'ls -1 "'+app+'"',workdir:workspace},app,/Contents/],
  [{command:'ls -la "'+contents+'"',workdir:workspace},contents,/Info\.plist/],
  [{command:'ls -la Contents',workdir:app},contents,/Info\.plist/],
  [input,contents,/Info\.plist/],
 ] as const){
  const plan=diagnosticShell(query.command);
  assert.ok(plan);
  const compiled=prepareDiagnosticShell(plan,query.workdir,workspace,()=>false,undefined,'',undefined,file=>file===path);
  assert.ok(compiled);
  assert.match(compiled.command,/^\/bin\/ls /);
  assert.deepEqual([...compiled.touched],[[path,'read']]);
  assert.equal(await pm.check('bash',query),'allow');
  assert.match(await registry.executeTool('bash',query),expected);
 }
 assert.deepEqual(prompts,[]);
 assert.notEqual(await pm.check('bash',{...input,workdir:join(alias,'Contents')}),'allow');
 const plan=diagnosticShell(input.command)!;
 assert.equal(prepareDiagnosticShell(plan,contents,workspace,()=>false),undefined);
 assert.equal(prepareDiagnosticShell(plan,contents,workspace,()=>true,app),undefined);
 for(const command of ['ls -R','ls -L','ls -H','ls Resources','ls Info.plist','ls ../Contents',
  'ls /System/Applications/N*tes.app','ls /Applications/Absent-Listing-Fixture.app','ls '+alias,
  'ls -la; cat Info.plist','ls -la; touch forbidden']){
  const query=diagnosticShell(command);
  if(query)assert.equal(prepareDiagnosticShell(query,contents,workspace,()=>true),undefined,command);
  assert.notEqual(await pm.check('bash',{command,workdir:contents}),'allow',command);
 }
 const settings=join(config,'integrations.json');
 writeFileSync(settings,JSON.stringify({approval:{mode:'auto-review',rules:[{action:'tool',target:'read',decision:'ask',id:'read-ask'}]}}));
 assert.equal(await (await createHarness(context)).registryOptions.permissionManager.check('bash',input),'prompt');
 writeFileSync(settings,JSON.stringify({tools:{disabled:['read'],descriptions:{}}}));
 assert.equal(await (await createHarness(context)).registryOptions.permissionManager.check('bash',input),'deny');
});
