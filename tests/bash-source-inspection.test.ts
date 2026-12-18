import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {test} from 'node:test';
import {createHarness} from '../src/runtime/harness.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {isolateRuntimeProfile} from './helpers/private-temp.js';

test('literal driver source queries run through both permission gates without executing the driver',
 {skip:process.platform==='win32'},async t=>{
 isolateRuntimeProfile(t);
 const config=process.env.KTEAM_MODEL_CONFIG_DIR!,root=dirname(config);
 const workspace=join(root,'member'),repo=join(root,'project source'),file='src/service/cua-driver.ts';
 mkdirSync(config);mkdirSync(workspace);mkdirSync(dirname(join(repo,file)),{recursive:true});
 const contents='const cursor = 1;\nconst other = 2;\n';
 writeFileSync(join(repo,file),contents);
 const prompts:string[]=[];
 const context={workspace,signal:AbortSignal.timeout(20000),assertCurrent:async()=>{},
  onPrompt:async(name:string)=>{prompts.push(name);return false;}};
 const core=await sharedRuntime(),h=await createHarness(context),pm=h.registryOptions.permissionManager;
 const registry=new core.ToolRegistry(h.registryOptions,h.tools);
 t.after(()=>registry.dispose());
 const cd='cd "'+repo+'" && ';
 const count=cd+'wc -l '+file;
 const query=count+' && grep -n "get_window_state\\|max_elements\\|truncat\\|accessibility\\|tree\\|cursor" '+file+' | cut -c1-220 | head -40';
 for(const [command,expected] of [
  [count,/2\s+src\/service\/cua-driver\.ts/],
  [cd+'grep -c "" '+file,/^2$/],
  [query,/1:const cursor = 1;/],
  ['head -n 1 "'+join(repo,file)+'"',/^const cursor = 1;$/],
  [query,/1:const cursor = 1;/],
 ] as const){
  const input={command,workdir:workspace};
  assert.equal(core.classifyBashCommand(command).level,'safe');
  assert.equal(await pm.check('bash',input),'allow',command);
  assert.match(await registry.executeTool('bash',input),expected);
 }
 assert.deepEqual(prompts,[]);
 assert.equal(readFileSync(join(repo,file),'utf8'),contents);
 writeFileSync(join(config,'settings.json'),JSON.stringify({permissions:{deny:['bash:wc *']}}));
 assert.equal(await (await createHarness(context)).registryOptions.permissionManager.check('bash',{command:query}),'deny');
});

test('driver execution, dynamic operands and mixed actions retain the shell block',async()=>{
 const core=await sharedRuntime();
 const file='src/service/cua-driver.ts';
 for(const command of [
  'cua-driver call get_window_state','"/usr/local/bin/cua-driver" call click','./cua-driver.ts',
  '/Applications/CuaDriver.app/Contents/MacOS/cua-driver mcp','node '+file,'sh -c "wc -l '+file+'"',
  'wc -l '+file+' && cua-driver call click','wc -l '+file+'; touch changed',
  'grep -c "" '+file+' | sh','wc -l '+file+' > copy','wc -l '+file+' && rm copy',
  'grep "$pattern" '+file,'grep "$(pwd)" '+file,'wc -l src/*/cua-driver.ts',
  'grep -f patterns '+file,'grep -c "unterminated '+file,'wc -l '+file+' | head -5 extra',
  '/untrusted/bin/head -n 1 '+file,'./head -n 1 '+file,
  'cat '+file+' && screencapture image.png','cat '+file+' && cliclick c:1,1',
 ]){
  assert.equal(core.classifyBashCommand(command).level,'block',command);
 }
});
