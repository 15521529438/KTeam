import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdtempSync,mkdirSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {localTerminalObservation,prepareLocalTerminalObservation} from '../src/service/local-terminal-observation.js';
import {createHarness} from '../src/runtime/harness.js';
import {sharedRuntime} from '../src/runtime/native.js';

test('compound terminal observations execute in a sandbox and preserve filesystem and execution boundaries',
 {skip:process.platform!=='darwin'||!existsSync('/usr/bin/sandbox-exec')},async()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'kteam-local-observation-')));
 const home=join(root,'home'),workspace=join(home,'workspace'),other=join(root,'outside');
 const runtime=join(home,'.kteam','runtime'),tools=join(runtime,'tools','yzj-cli');
 const oldHome=process.env.HOME,oldProfile=process.env.USERPROFILE,oldConfig=process.env.KTEAM_MODEL_CONFIG_DIR;
 let registry:any;
 try{
  process.env.HOME=home;process.env.USERPROFILE=home;process.env.KTEAM_MODEL_CONFIG_DIR=runtime;
  process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
  for(const path of [workspace,other,tools])mkdirSync(path,{recursive:true});
  const binary=join(tools,'yzj-cli');
  writeFileSync(binary,Buffer.alloc(1100000,'A'));
  writeFileSync(join(tools,'credentials.json'),'private-token-marker');
  writeFileSync(join(other,'outside.txt'),'outside-marker');
  symlinkSync(join(other,'outside.txt'),join(tools,'outside-link'));
  const command='for p in "'+tools+'" "'+join(home,'ordinary')+'"; do [ -d "$p" ] && find "$p" -name \'yzj-cli*\' -type f -size +1M 2>/dev/null | while read f; do printf \'%s | %s | %s\\n\' "$(file -b "$f" | cut -c1-30)" "$(du -h "$f" | cut -f1)" "$f"; done; done\nls -la "'+tools+'" | head -20';
  const observation=localTerminalObservation(command)!;
  assert(observation);
  const prepared=prepareLocalTerminalObservation(observation,command,workspace,workspace,()=>true,join(home,'.kteam'))!;
  assert(prepared);
  const blocked='cat "'+join(tools,'credentials.json')+'" "'+join(tools,'outside-link')+'" 2>/dev/null; echo denied > "'+join(workspace,'denied')+'"; /usr/bin/touch "'+join(workspace,'touched')+'"; true';
  const fenced=execFileSync(prepared.command,[...prepared.args.slice(0,-1),blocked],{env:prepared.env,cwd:workspace,encoding:'utf8',stdio:['ignore','pipe','pipe']});
  assert.doesNotMatch(fenced,/private-token-marker|outside-marker/);
  assert.equal(existsSync(join(workspace,'denied')),false);
  assert.equal(existsSync(join(workspace,'touched')),false);
  for(const unsafe of [command.replace('-size +1M','-delete'),command+'; /bin/rm item',command+'; echo hello > item',command+'; sed -i s/a/b/ item',command+'; curl https://example.com'])
   assert.equal(localTerminalObservation(unsafe),undefined,unsafe);
  let prompts=0;
  const harness=await createHarness({workspace,recoveryReview:true,signal:AbortSignal.timeout(12000),assertCurrent:async()=>{},onPrompt:async()=>{prompts++;return false;}});
  const core=await sharedRuntime();registry=new core.ToolRegistry(harness.registryOptions,harness.tools);
  assert.equal(await harness.registryOptions.permissionManager.check('bash',{command,workdir:workspace}),'allow');
  const result=await registry.executeTool('bash',{command,workdir:workspace});
  assert(result.includes(' | ')&&result.includes(binary),result);
  assert.equal(prompts,0);
  const nodeBins=join(home,'.local','node','bin');
  mkdirSync(nodeBins,{recursive:true});
  const additional=join(nodeBins,'yzj-cli');
  symlinkSync(binary,additional);
  const inventory=[
   'for d in "'+join(runtime,'tools')+'" "'+nodeBins+'" "'+join(home,'missing')+'"; do',
   '  [ -d "$d" ] || continue',
   `  find "$d" -name 'yzj-cli' -not -path '*/backups/*' 2>/dev/null | head -40 | while read f; do`,
   String.raw`    printf '%s\t%s\t%s\n' "$(stat -f '%Sm' -t '%Y-%m-%d %H:%M' "$f")" "$(du -h "$f" 2>/dev/null | cut -f1)" "$f"`,
   '  done',
   'done',
  ].join('\n');
  assert(localTerminalObservation(inventory)?.connectorInventory);
  assert.equal(await harness.registryOptions.permissionManager.check('bash',{command:inventory,workdir:workspace}),'allow');
  const inventoried=await registry.executeTool('bash',{command:inventory,workdir:workspace});
  assert(inventoried.includes(binary)&&inventoried.includes(additional),inventoried);
  assert.equal(prompts,0);
  for(const unknown of [inventory.replace("'yzj-cli'","'credentials.json'"),inventory+'\ncat "'+join(tools,'credentials.json')+'"',inventory.replace('head -40','head -40 example-file')])
   assert.equal(localTerminalObservation(unknown)?.connectorInventory,false);
  const forbidden=command.replace('"'+join(home,'ordinary')+'"','"/etc"');
  assert.notEqual(await harness.registryOptions.permissionManager.check('bash',{command:forbidden,workdir:workspace}),'allow');
 }finally{
  registry?.dispose();
  if(oldHome===undefined)delete process.env.HOME;else process.env.HOME=oldHome;
  if(oldProfile===undefined)delete process.env.USERPROFILE;else process.env.USERPROFILE=oldProfile;
  if(oldConfig===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=oldConfig;
  rmSync(root,{recursive:true,force:true});
 }
});
