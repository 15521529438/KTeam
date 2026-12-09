import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {privateTempDir} from './helpers/private-temp.js';
import {startHost} from '../src/service/server.js';
import {initConfig} from '../src/service/config.js';
import {hostRequest} from '../src/service/client.js';
import {createDesktopAPI,dispatchDesktop} from '../desktop/semantic-api.js';
import type {LocalDiscoveryCatalog} from '../src/service/local-discovery.js';

test('desktop cold start lists installed Agents and model metadata without running or importing them',async()=>{
 const root=privateTempDir(join(tmpdir(),'kteam-discovery-'));
 const home=join(root,'home'),bin=join(root,'bin'),runtime=join(root,'runtime');
 const env={HOME:home,USERPROFILE:home,PATH:bin,PATHEXT:'.EXE',CODEX_HOME:join(home,'codex'),NVM_DIR:join(home,'nvm'),APPDATA:join(home,'appdata'),KTEAM_MODEL_CONFIG_DIR:runtime};
 const previous=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));
 Object.assign(process.env,env);
 const write=(file:string,content:string,mode=0o600)=>{mkdirSync(dirname(file),{recursive:true});writeFileSync(file,content,{mode});};
 const sentinel=join(root,'agent-was-executed');
 const codex=join(env.CODEX_HOME,'config.toml');
 const upstream={brokerUrl:'http://127.0.0.1:1',kswarmUrl:'http://127.0.0.1:1'};
 let host:Awaited<ReturnType<typeof startHost>>|undefined;
 try{
  for(const id of ['codex','kimi','zcode']){
   const executable=join(bin,id+(process.platform==='win32'?'.exe':''));
   write(executable,`#!/bin/sh\n: > '${sentinel}'\nprintf 'fixture version\\n'\n`,0o700);
  }
  const codexConfig='model = "fixture-configured"\n[profiles.review]\nmodel = "fixture-review"\n';
  write(codex,codexConfig);
  write(join(env.CODEX_HOME,'models_cache.json'),JSON.stringify({identity:{credential:'not-for-renderer'},models:[
   {slug:'fixture-cached',visibility:'list'},{slug:'fixture-hidden',visibility:'hide'},{slug:'fixture-configured',visibility:'list'},
  ]}));
  write(join(home,'.kimi-code','config.toml'),'default_model = "main"\n[models.main]\nmodel = "fixture-kimi"\nprovider = "api"\n[providers.api]\nbase_url = "https://example.invalid/v1"\napi_key = "fixture-api-secret"\n');
  write(join(home,'.zcode','settings.json'),'{}');
  write(join(home,'.zcode','config.json'),JSON.stringify({model:'fixture-zcode'}));
  const unsupported=join(home,'Library','Application Support','deepseek-gui','deepseek-gui-settings.json');
  if(process.platform==='win32')write(unsupported,' '.repeat(1024*1024+1));
  else{
   const target=join(root,'linked-config.json');
   write(target,JSON.stringify({models:[{model:'fixture-linked',baseUrl:'https://example.invalid/v1'}]}));
   mkdirSync(dirname(unsupported),{recursive:true});
   symlinkSync(target,unsupported);
  }
  initConfig(root,{version:1,...upstream});
  host=await startHost({root,upstream});
  const api=createDesktopAPI((route,value)=>hostRequest(root,'kteam-main',route,value));
  const [result,again]=await Promise.all([api.localDiscovery(),dispatchDesktop(api,'localDiscovery',[])]);
  assert.deepEqual(result,again);
  const catalog=result as LocalDiscoveryCatalog;
  const byId=Object.fromEntries(catalog.agents.map(agent=>[agent.id,agent.models]));
  assert.deepEqual(byId.codex,['fixture-configured','fixture-review','fixture-cached']);
  assert.deepEqual(byId.kimi,['fixture-kimi']);
  assert.deepEqual(byId.zcode,['fixture-zcode']);
  assert.deepEqual(catalog.modelSources,[{id:'kimi',models:['fixture-kimi']}]);
  assert.doesNotMatch(JSON.stringify(result),/fixture-api-secret|not-for-renderer|fixture-hidden|fixture-linked|example\.invalid/);
  assert.equal(existsSync(sentinel),false);
  assert.equal(existsSync(join(runtime,'config.json')),false);
  assert.equal(readFileSync(codex,'utf8'),codexConfig);
  assert.equal((await api.onboarding()).onboarding.assistantConfigured,false);
  await assert.rejects(hostRequest(root,'kteam-companion','/v1/app/local-discovery'),/app_settings_forbidden/);
 }finally{
  await host?.close();
  for(const [name,value] of Object.entries(previous))if(value===undefined)delete process.env[name];else process.env[name]=value;
  rmSync(root,{recursive:true,force:true});
 }
});
