import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {privateTempDir} from './helpers/private-temp.js';
import {initConfig} from '../src/service/config.js';
import {hostRequest} from '../src/service/client.js';
import {startHost} from '../src/service/server.js';
import {TeamStore} from '../src/service/team-store.js';
import {codexTaskArgs} from '../src/runtime/codex-task-policy.js';
import {createDesktopAPI,dispatchDesktop} from '../desktop/semantic-api.js';

test('Codex member choices survive reopening, fence stale edits and inherit each local default independently',async()=>{
 const root=privateTempDir(join(tmpdir(),'kteam-codex-settings-'));
 const home=join(root,'codex'),file=join(home,'config.toml'),previous=process.env.CODEX_HOME;
 const upstream={brokerUrl:'http://127.0.0.1:1',kswarmUrl:'http://127.0.0.1:1'};
 let host:Awaited<ReturnType<typeof startHost>>|undefined;
 try{
  mkdirSync(home);process.env.CODEX_HOME=home;
  const config='model = "local-model"\nmodel_reasoning_effort = "high"\nprivate_value = "fixture-secret"\n';
  writeFileSync(file,config);
  writeFileSync(join(home,'models_cache.json'),JSON.stringify({models:[
   {slug:'listed-model',visibility:'list',supported_reasoning_levels:[{effort:'low'},{effort:'high'}]},
   {slug:'hidden-model',visibility:'hide'},
  ]}));
  initConfig(root,{version:1,...upstream});
  const store=new TeamStore(root);
  try{
   for(const botId of ['one','two','other'])store.bind({botId,modelId:'local-agent:'+(botId==='other'?'kimi':'codex'),model:'fixture',kind:'local-native',revision:4,fingerprint:'fixture'});
  }finally{store.close();}
  host=await startHost({root,upstream});
  const api=createDesktopAPI((route,value)=>hostRequest(root,'kteam-main',route,value));
  const first=await api.codexModelSettings('one');
  assert.deepEqual(first.defaults,{model:'local-model',effort:'high'});
  assert.deepEqual(first.models[1],{id:'listed-model',efforts:['low','high']});
  assert.doesNotMatch(JSON.stringify(first),/fixture-secret|hidden-model/);
  const input={botId:'one',model:'listed-model',effort:'low',bindingRevision:4,expectedRevision:0};
  await assert.rejects(hostRequest(root,'kteam-companion','/v1/codex/model-settings',input),/user_action_required/);
  await assert.rejects(api.saveCodexModelSettings({...input,botId:'other'}),/codex_member_required/);
  await assert.rejects(api.saveCodexModelSettings({...input,model:'a"\nfoo=true'}),/codex_model_invalid/);
  await assert.rejects(api.saveCodexModelSettings({...input,effort:'xhigh'}),/codex_effort_invalid/);
  await assert.rejects(api.saveCodexModelSettings({...input,bindingRevision:3}),/codex_model_changed/);
  await assert.rejects(api.saveCodexModelSettings({...input,provider:'override'}),/unknown_field/);
  const probe={driver:'codex',botId:'one',bindingRevision:4,expectedRevision:0};
  await assert.rejects(hostRequest(root,'kteam-companion','/v1/local-agents/probe',probe),/user_action_required/);
  await assert.rejects(api.probeLocalAgent({...probe,botId:'other'}),/codex_member_required/);
  await assert.rejects(api.probeLocalAgent({...probe,model:'inject'}),/unknown_field/);
  await assert.rejects(api.probeLocalAgent({...probe,bindingRevision:5}),/codex_model_changed/);
  await dispatchDesktop(api,'saveCodexModelSettings',[input]);
  await assert.rejects(api.probeLocalAgent(probe),/codex_model_changed/);
  await assert.rejects(api.saveCodexModelSettings(input),/codex_model_changed/);
  await host.close();host=await startHost({root,upstream});
  const saved=await api.codexModelSettings('one'),other=await api.codexModelSettings('two');
  const args=(settings:typeof first.settings)=>codexTaskArgs(root,'test',{CODEX_HOME:home},undefined,settings).filter(arg=>/^model(_reasoning_effort)?=/.test(arg));
  assert.deepEqual(args(saved.settings),['model="listed-model"','model_reasoning_effort="low"']);
  assert.deepEqual(args(other.settings),['model="local-model"','model_reasoning_effort="high"']);
  const inherit=await api.saveCodexModelSettings({...input,expectedRevision:1,model:null});
  assert.deepEqual(args(inherit.settings),['model="local-model"','model_reasoning_effort="low"']);
  const reset=await api.saveCodexModelSettings({...input,expectedRevision:2,model:null,effort:null});
  assert.equal(readFileSync(file,'utf8'),config);
  writeFileSync(file,'model = "next"\nmodel_reasoning_effort = "medium"\n');
  assert.deepEqual(args(reset.settings),['model="next"','model_reasoning_effort="medium"']);
 }finally{
  await host?.close();
  if(previous===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=previous;
  rmSync(root,{recursive:true,force:true});
 }
});
