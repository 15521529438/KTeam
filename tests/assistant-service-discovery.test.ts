import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {existsSync,mkdirSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {createHarness} from '../src/runtime/harness.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {assistantServiceDiscovery} from '../src/service/terminal-diagnostics.js';
import {isolateRuntimeProfile} from './helpers/private-temp.js';

test('only an available assistant settings query redirects mobile listener discovery without network or file effects',
 {skip:process.platform==='win32'},async t=>{
 isolateRuntimeProfile(t);
 const dir=process.env.KTEAM_MODEL_CONFIG_DIR!,workspace=join(dirname(dir),'member');
 mkdirSync(dir);mkdirSync(workspace);
 let hits=0,prompts=0;
 const server=createServer((_,res)=>{hits++;res.end('unreachable');});
 await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
 t.after(()=>{server.closeAllConnections();server.close();});
 const port=(server.address() as {port:number}).port,root='http://127.0.0.1:'+port+'/';
 const destination='/tmp/fixture-'+randomUUID()+'.out',query='curl -s -m 8 '+root+'v1/model-settings';
 const listeners='lsof -iTCP -sTCP:LISTEN -P -n 2>/dev/null | head -40';
 const context={workspace,defaultWorkspaceRoot:workspace,mobilePort:()=>port,signal:AbortSignal.timeout(30000),
  assertCurrent:async()=>{},onPrompt:async()=>{prompts++;return false;}};
 const core=await sharedRuntime(),h=await createHarness(context);
 const state={permission:'safe',definition:{name:'get_execution_state',inputSchema:{type:'object',properties:{includeModels:{type:'boolean'}}}},
  execute:async()=>{throw Error('no implicit settings read');}};
 const registry=new core.ToolRegistry(h.registryOptions,[...h.tools,...h.wrapTools([state])]);
 t.after(()=>registry.dispose());
 for(const command of [listeners,query+' | head -c 2000; echo',
  'curl -s -m 5 -o '+destination+' -w "%{http_code}\\n" '+root+' ; head -c 500 '+destination,
  'curl -s -m 8 -o '+destination+' -w "code=%{http_code}\\n" '+root+'v1/model-settings; head -c 800 '+destination+'; echo; wc -c '+destination,query]){
  assert.ok(assistantServiceDiscovery(command,port),command);
  const result=await registry.executeTool('bash',{command,workdir:workspace});
  assert.match(result,/未执行.*get_execution_state.*includeModels/,command+' => '+result);
 }
 assert.equal(existsSync(destination),false);assert.equal(hits,0);assert.equal(prompts,0);
 for(const command of [query+' -d data',query+' -H Bearer',query+'; rm -f local',query+' | head -c 100 private',
  query+'?x',query.replace('127.0.0.1','127.0.0.2'),listeners+'; touch file','lsof -iTCP:8080 | head -40']){
  assert.equal(assistantServiceDiscovery(command,port),false);
  assert.notEqual(await h.registryOptions.permissionManager.check('bash',{command,workdir:workspace}),'allow');
 }
 assert.equal(assistantServiceDiscovery(query,port+1),false);
 assert.equal(assistantServiceDiscovery(query,undefined),false);
 for(const [index,settings] of [{},{tools:{disabled:['get_execution_state'],descriptions:{}}},
  {approval:{mode:'auto-review',rules:[{action:'terminal',target:query,decision:'ask',id:'review'}]}}].entries()){
  writeFileSync(join(dir,'integrations.json'),JSON.stringify(settings));
  const other=await createHarness(context);
  if(index)other.wrapTools([state]);
  const pm=other.registryOptions.permissionManager,input={command:query,workdir:workspace};
  assert.equal(await pm.check('bash',input),'prompt');
  assert.equal(pm.denialMessage('bash',input),undefined);
 }
});
