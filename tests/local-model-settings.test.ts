import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {test} from 'node:test';
import {sharedRuntime} from '../src/runtime/native.js';
import {ModelSettings} from '../src/service/model-settings.js';
import {isolateRuntimeProfile} from './helpers/private-temp.js';

const local={
 providerLabel:'本地模型',label:'演示',model:'demo',protocol:'openai_legacy',
 baseUrl:'http://127.0.0.1:18080/v1',makeDefault:false,
};

test('a keyless first local model stays in the shared catalog without assigning a default or storing a credential',async t=>{
 isolateRuntimeProfile(t);
 const settings=new ModelSettings(),start=await settings.view();
 const model='/'+('a'.repeat(4095));
 const saved=await settings.save({...local,expectedRevision:start.revision,model,apiKey:''});
 const row=saved.models[0]!;
 assert.equal(saved.models.length,1);
 assert.equal(saved.defaultModelId,'');
 assert.equal(row.model,model);
 assert.equal(row.local,true);
 assert.equal(row.hasKey,false);
 const core=await sharedRuntime();
 const raw=JSON.parse(readFileSync(join(core.getConfigDir(),'config.json'),'utf8'));
 assert.equal(raw.models[row.id].provider,row.providerId);
 assert.equal(Object.hasOwn(raw.providers[row.providerId],'apiKey'),false);
 assert.equal(Object.hasOwn(raw.models[row.id],'local'),false);
 await assert.rejects(settings.save({...local,expectedRevision:saved.revision,model:model+'x'}),/invalid_wire_model/);
 await assert.rejects(settings.save({...local,expectedRevision:saved.revision,model:'a\nb'}),/invalid_wire_model/);
 await assert.rejects(settings.save({...local,expectedRevision:saved.revision,local:true}),/unknown_field/);
 assert.equal((await settings.view()).revision,saved.revision);
 const updated=await settings.save({...local,expectedRevision:saved.revision,model,id:row.id,makeDefault:true});
 assert.equal(updated.defaultModelId,row.id);
 assert.equal(updated.models.length,1);
});

test('local status depends on endpoint and protocol and adding a local model preserves an existing default and key',async t=>{
 isolateRuntimeProfile(t);
 const settings=new ModelSettings(),start=await settings.view();
 const remote={...local,baseUrl:'https://localhost.example.invalid/v1',model:'cloud',makeDefault:true};
 const first=await settings.save({...remote,expectedRevision:start.revision,apiKey:'SYNTHETIC_CLOUD_KEY'});
 const cloud=first.models[0]!;
 assert.equal(cloud.local,false);
 const second=await settings.save({...local,expectedRevision:first.revision,baseUrl:'http://[::1]:8080/v1'});
 assert.equal(second.models[1]!.local,true);
 assert.equal(second.models[1]!.hasKey,false);
 assert.equal(second.defaultModelId,cloud.id);
 const third=await settings.save({...local,expectedRevision:second.revision,protocol:'openai_responses'});
 assert.equal(third.models[2]!.local,false);
 const fourth=await settings.save({...remote,expectedRevision:third.revision,id:cloud.id,apiKey:''});
 assert.equal(fourth.models[0]!.hasKey,true);
 assert.equal(fourth.models.length,3);
 assert.equal(JSON.stringify(fourth).includes('SYNTHETIC_CLOUD_KEY'),false);
 await assert.rejects(settings.save({...remote,expectedRevision:fourth.revision,model:'m'.repeat(257)}),/invalid_wire_model/);
});

test('loopback discovery preserves long paths, blocks redirects, and never borrows another endpoint’s credential',async t=>{
 isolateRuntimeProfile(t);
 const model='/models/'+'目录/'.repeat(100)+'示例.gguf';
 const requests:{path:string|undefined;authorization:string|undefined}[]=[];
 const server=createServer((req,res)=>{
  requests.push({path:req.url,authorization:req.headers.authorization});
  if(req.url==='/redirect/models'){res.writeHead(307,{location:'/v1/models'});res.end();return;}
  res.setHeader('Content-Type','application/json');
  res.end(JSON.stringify({data:[model,model,'b','x'.repeat(4097),'a\nb',' '].map(id=>({id}))}));
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{
  server.closeAllConnections();
  await new Promise<void>(resolve=>server.close(()=>resolve()));
 });
 const address=server.address();
 assert(address&&typeof address!=='string');
 const origin='http://127.0.0.1:'+address.port;
 const settings=new ModelSettings(),start=await settings.view();
 const old=await settings.save({...local,expectedRevision:start.revision,baseUrl:'https://cloud.example.invalid/v1',apiKey:'SYNTHETIC_STORED_KEY'});
 const query={expectedRevision:old.revision,protocol:local.protocol,baseUrl:origin+'/v1'};
 const found=await settings.discover({...query,providerId:old.models[0]!.providerId});
 assert.deepEqual(found.models,[model,'b']);
 await assert.rejects(settings.discover({...query,baseUrl:origin+'/redirect'}),/model_discovery_failed/);
 const saved=await settings.save({...local,...query,model:found.models[0]});
 assert.equal(saved.models[1]!.model,model);
 assert.equal(saved.models[1]!.hasKey,false);
 await assert.rejects(settings.discover(query),/model_settings_changed/);
 const again=await settings.discover({providerId:saved.models[1]!.providerId,expectedRevision:saved.revision});
 assert.deepEqual(again,found);
 assert.deepEqual(requests,['/v1/models','/redirect/models','/v1/models'].map(path=>({path,authorization:undefined})));
});

test('an existing credential cannot be rebound across hosts, loopback ports, or paths by editing or adding a sibling',async t=>{
 isolateRuntimeProfile(t);
 const settings=new ModelSettings();
 const original='https://api.example.invalid/v1';
 let state=await settings.view();
 for(const baseUrl of [original,local.baseUrl]){
  const start={...local,baseUrl,model:'one',apiKey:'SYNTHETIC_SAVED_KEY'};
  state=await settings.save({...start,expectedRevision:state.revision});
  const row=state.models.at(-1)!;
  for(const target of baseUrl===original?[local.baseUrl]:[original,'http://127.0.0.1:18081/v1',baseUrl+'/other']){
   const update={...local,baseUrl:target,expectedRevision:state.revision};
   await assert.rejects(settings.save({...update,id:row.id}),/model_credential_endpoint_changed/);
   await assert.rejects(settings.save({...update,providerId:row.providerId,apiKey:''}),/model_credential_endpoint_changed/);
  }
  assert.equal((await settings.view()).revision,state.revision);
  state=await settings.save({...local,expectedRevision:state.revision,id:row.id,baseUrl:baseUrl+'/',label:'新名称'});
  assert.equal(state.models.at(-1)!.hasKey,true);
  assert.equal(state.models.at(-1)!.baseUrl,baseUrl);
  assert.equal(state.models.at(-1)!.label,'新名称');
 }
});
