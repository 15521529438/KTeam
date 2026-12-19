import {privateTempDir as mkdtempSync} from './helpers/private-temp.js';
import {tmpdir} from 'node:os';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {realpathSync,rmSync,readFileSync,writeFileSync,existsSync,mkdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import http from 'node:http';
import {IntegrationSettings,integrationDefaults,readIntegrations} from '../src/service/integration-settings.js';
import {parseModelImport} from '../src/service/model-import.js';
import {ModelSettings} from '../src/service/model-settings.js';
import {createHarness} from '../src/runtime/harness.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {transcribeAudio} from '../src/service/voice.js';
const fixture=()=>{const root=realpathSync(mkdtempSync(join(tmpdir(),'kteam-integrations-'))),before=process.env.KTEAM_MODEL_CONFIG_DIR;process.env.KTEAM_MODEL_CONFIG_DIR=join(root,'config');return {root,settings:new IntegrationSettings(),close(){if(before===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=before;rmSync(root,{recursive:true,force:true});}};};
test('integration owner protects secrets, edits without revealing credentials, preserves unrelated config and recovers a missing vault',async()=>{const f=fixture();try{let state=await f.settings.view();assert.equal(state.settings.web.search.provider,'duckduckgo');state=await f.settings.save({expectedRevision:state.revision,section:'mcp',value:{name:'proof',type:'stdio',enabled:true,command:process.execPath,args:[],env:{PROOF:'FICTIONAL_ENV_SECRET'}}});const id=Object.keys(state.settings.mcp)[0]!;state=await f.settings.save({expectedRevision:state.revision,section:'mail',value:{name:'测试邮箱',enabled:true,username:'fixture@example.invalid',password:'FICTIONAL_MAIL_SECRET',imapHost:'imap.example.invalid',imapPort:993,imapSecure:true,smtpHost:'',smtpPort:465,smtpSecure:true}});assert.equal(state.settings.mail[Object.keys(state.settings.mail)[0]!].hasPassword,true);assert(!JSON.stringify(state).includes('FICTIONAL_'));const raw=readFileSync(join(f.root,'config/integrations.json'),'utf8');assert(!raw.includes('FICTIONAL_'));assert.deepEqual(state.settings.mcp[id].envKeys,['PROOF']);assert.equal((await readIntegrations()).mcp[id].env.PROOF,'FICTIONAL_ENV_SECRET');state=await f.settings.save({expectedRevision:state.revision,section:'mcp',id,value:{name:'proof',type:'stdio',enabled:true,command:process.execPath,args:['--version']}});assert.equal((await readIntegrations()).mcp[id].env.PROOF,'FICTIONAL_ENV_SECRET');const stale=state.revision;state=await f.settings.save({expectedRevision:state.revision,section:'memory',value:{enabled:false,autoCompact:false,retrievalLimit:3}});await assert.rejects(f.settings.save({expectedRevision:stale,section:'memory',value:integrationDefaults().memory}),/integration_changed/);rmSync(join(f.root,'config/credentials'),{recursive:true,force:true});state=await f.settings.view();assert.equal(state.settings.memory.enabled,false);state=await f.settings.save({expectedRevision:state.revision,section:'mcp',id,value:{name:'proof',type:'stdio',enabled:false,command:process.execPath,args:[],env:{PROOF:'FICTIONAL_REPAIRED'}}});assert.deepEqual(state.settings.mcp[id].envKeys,['PROOF']);await assert.rejects(f.settings.save({expectedRevision:state.revision,section:'mcp',value:{name:'proof',type:'http',enabled:true,url:'https://example.invalid'}}),/integration_input_invalid/);await assert.rejects(f.settings.save({expectedRevision:state.revision,section:'memory',value:{enabled:true,autoCompact:true,retrievalLimit:300}}),/integration_input_invalid/);}finally{f.close();}});
test('model imports understand Kimi TOML, DeepSeek desktop and generic API exports while skipping OAuth, preserving duplicates and securing keys',async()=>{const f=fixture();try{const kimi='[providers.api]\ntype="kimi"\nbase_url="https://api.kimi.com/coding/v1"\napi_key="FICTIONAL_IMPORT_KEY"\n[models.test]\nprovider="api"\nmodel="test"\n';assert.equal(parseModelImport(kimi).models[0].model,'test');const oauth=kimi+'[providers.api.oauth]\nstorage="keyring"\n';assert.equal(parseModelImport(oauth).models.length,0);assert.equal(parseModelImport(oauth).skipped.length,1);const deepseek=JSON.stringify({provider:{providers:[{apiKey:'FICTIONAL_DEEPSEEK',baseUrl:'https://api.deepseek.com/v1',models:['one','two']}]}});assert.equal(parseModelImport(deepseek).models.length,2);const settings=new ModelSettings();let state=await settings.view();const first=await settings.importProvider({expectedRevision:state.revision,source:'file',content:kimi});assert.equal(first.importReport.added,1);assert.equal(first.models[0]!.hasKey,true);assert(!JSON.stringify(first).includes('FICTIONAL_'));const second=await settings.importProvider({expectedRevision:first.revision,source:'file',content:kimi});assert.equal(second.importReport.added,0);assert.equal(second.importReport.duplicates,1);const third=await settings.importProvider({expectedRevision:second.revision,source:'file',content:oauth});assert.equal(third.importReport.skippedOAuth,1);assert.equal(third.models.length,1);assert.throws(()=>parseModelImport('{"access_token":"not an API config"}'),/model_import_schema_unsupported/);assert.equal(readFileSync(join(f.root,'config/config.json'),'utf8').includes('FICTIONAL_IMPORT_KEY'),false);}finally{f.close();}});
test('saved MCP configuration connects a real server, feeds the production registry and closes the owned child',async()=>{const f=fixture();let owner:any;try{let state=await f.settings.view();state=await f.settings.save({expectedRevision:state.revision,section:'mcp',value:{name:'configured',type:'stdio',enabled:true,command:process.execPath,args:[resolve('tests/fixtures/harness-mcp-sentinel.mjs'),join(f.root,'pid')]}});const id=Object.keys(state.settings.mcp)[0]!;const test=await f.settings.test({expectedRevision:state.revision,kind:'mcp',id});assert.deepEqual(test.tools,['proof']);const testPid=Number(readFileSync(join(f.root,'pid'),'utf8'));assert.throws(()=>process.kill(testPid,0));const h=await createHarness({workspace:f.root,scope:{root:join(f.root,'state'),botId:'fixture',roomId:'room',bindingRevision:1,fingerprint:'test',profileRevision:1},signal:AbortSignal.timeout(20000),assertCurrent:async()=>{},onPrompt:async()=>true});owner=await h.prepare!({getModelName:()=> 'fixture',getModelPolicy:()=>({contextLimit:200000,compactThreshold:0.85})},'fixture','test',[]);assert.match(await owner.registry.executeTool('mcp__configured__proof',{}),/MCP_REAL_PROCESS_92/);const runtimePid=Number(readFileSync(join(f.root,'pid'),'utf8'));await owner.close();owner=undefined;assert.throws(()=>process.kill(runtimePid,0));state=await f.settings.save({expectedRevision:state.revision,section:'mcp',id,remove:true});assert.equal(Object.keys(state.settings.mcp).length,0);await assert.rejects(f.settings.test({expectedRevision:state.revision,kind:'mcp',id}),/integration_not_found/);}finally{await owner?.close();f.close();}});
test('memory disable removes durable memory tools and live configuration changes fence old execution',async()=>{const f=fixture();let owner:any;try{let state=await f.settings.view();state=await f.settings.save({expectedRevision:state.revision,section:'memory',value:{enabled:false,autoCompact:false,retrievalLimit:2}});const h=await createHarness({workspace:f.root,scope:{root:join(f.root,'state'),botId:'fixture',roomId:'memory-off',bindingRevision:1,fingerprint:'test',profileRevision:1},signal:AbortSignal.timeout(15000),assertCurrent:async()=>{}});owner=await h.prepare!({getModelName:()=> 'fixture',getModelPolicy:()=>({contextLimit:200000,compactThreshold:0.85})},'fixture','test',[]);assert(!owner.registry.getToolDefinitions().some((t:any)=>t.name.startsWith('notebook')));await owner.distill('not persisted');assert.equal(owner.memoryStore.constructor.name,'Object');await f.settings.save({expectedRevision:state.revision,section:'memory',value:{enabled:true,autoCompact:true,retrievalLimit:2}});await assert.rejects(h.assertCurrent(),/integration_changed/);}finally{await owner?.close();f.close();}});
test('voice transcription uses the saved endpoint and secure key, rejects disabled input and never sends messages',async()=>{const f=fixture();let auth='',payload='';const server=http.createServer(async(req,res)=>{auth=String(req.headers.authorization);for await(const part of req)payload+=part;res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({text:'测试转写文字'}));});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));try{await assert.rejects(transcribeAudio({audioBase64:'YWJj',mimeType:'audio/wav'}),/voice_asr_unconfigured/);let state=await f.settings.view();state=await f.settings.save({expectedRevision:state.revision,section:'voice',value:{...integrationDefaults().voice,asrEnabled:true,baseUrl:'http://127.0.0.1:'+(server.address() as any).port+'/v1',model:'fixture-asr',apiKey:'FICTIONAL_ASR_KEY'}});const result=await transcribeAudio({audioBase64:'YWJj',mimeType:'audio/wav'});assert.equal(result.text,'测试转写文字');assert.equal(auth,'Bearer FICTIONAL_ASR_KEY');assert.match(payload,/fixture-asr/);assert(!JSON.stringify(state).includes('FICTIONAL_ASR_KEY'));await assert.rejects(transcribeAudio({audioBase64:'not-valid',mimeType:'audio/wav'}),/voice_audio_invalid/);}finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));f.close();}});
test('saved web provider drives the real tool HTTP request and stale configurations cannot execute',async()=>{const f=fixture();let requests=0,auth='';const server=http.createServer(async(req,res)=>{requests++;auth=String(req.headers.authorization);for await(const _ of req){}res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({success:true,data:{markdown:'FIRECRAWL_CONFIGURED_REAL_HTTP'}}));});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));try{let state=await f.settings.view();state=await f.settings.save({expectedRevision:state.revision,section:'web',value:{search:{provider:'duckduckgo'},fetch:{provider:'firecrawl',firecrawlBaseUrl:'http://127.0.0.1:'+(server.address() as any).port,firecrawlApiKey:'FICTIONAL_FETCH_KEY'}}});const h=await createHarness({workspace:f.root,signal:AbortSignal.timeout(10000),assertCurrent:async()=>{}}),core=await sharedRuntime(),registry=new core.ToolRegistry(h.registryOptions,h.tools);try{assert.match(await registry.executeTool('web_fetch',{url:'https://example.invalid'}),/FIRECRAWL_CONFIGURED_REAL_HTTP/);assert.equal(requests,1);assert.equal(auth,'Bearer FICTIONAL_FETCH_KEY');state=await f.settings.save({expectedRevision:state.revision,section:'voice',value:{...integrationDefaults().voice,rate:200}});await h.assertCurrent();state=await f.settings.save({expectedRevision:state.revision,section:'web',value:{search:{provider:'duckduckgo'},fetch:{provider:'basic'}}});await assert.rejects(h.assertCurrent(),/integration_changed/);}finally{registry.dispose();}}finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));f.close();}});
test('memory embedding settings reach the production memory store and changing models keeps notes while replacing vector cache',async()=>{const f=fixture();let owner:any;const seen:string[]=[];const server=http.createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;seen.push(JSON.parse(body).model);res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({data:[{embedding:[1,0,0]}]}));});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const scope={root:join(f.root,'state'),botId:'fixture',roomId:'vectors',bindingRevision:1,fingerprint:'test',profileRevision:1};const open=async()=>{const h=await createHarness({workspace:f.root,scope,signal:AbortSignal.timeout(15000),assertCurrent:async()=>{}});return h.prepare!({getModelName:()=> 'fixture',getModelPolicy:()=>({contextLimit:200000,compactThreshold:0.85})},'fixture','test',[]);};try{let state=await f.settings.view();const memory={enabled:true,autoCompact:false,retrievalLimit:3,embedding:{provider:'api',model:'embedding-one',apiUrl:'http://127.0.0.1:'+(server.address() as any).port+'/v1',dimensions:3}};state=await f.settings.save({expectedRevision:state.revision,section:'memory',value:memory});owner=await open();assert.equal(owner.memoryStore.constructor.name,'LayeredMemoryStore');await owner.memoryStore.save({id:'fixture-note',scope:'global',title:'Team preference fixture',summary:'Fictional long term note',tags:[],updatedAt:Date.now()});await owner.close();owner=undefined;assert(seen.includes('embedding-one'));state=await f.settings.save({expectedRevision:state.revision,section:'memory',value:{...memory,embedding:{...memory.embedding,model:'embedding-two'}}});owner=await open();const notes=await owner.memoryStore.search('',10);assert(notes.some((n:any)=>n.title.includes('Team preference fixture')));await owner.memoryStore.search('preference',10);assert(seen.includes('embedding-two'));await owner.close();owner=undefined;}finally{await owner?.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));f.close();}});

test('MCP settings checks reap an uncooperative server launched by a wrapper',async()=>{
 const f=fixture();
 const pidFile=join(f.root,'mcp-pid'),wrapper=join(f.root,'wrapper.mjs');
 const childPid=()=>{
  const pid=Number(readFileSync(pidFile,'utf8'));
  assert.ok(Number.isSafeInteger(pid)&&pid>1&&pid!==process.pid,'expected a child process ID');
  return pid;
 };
 try{
  writeFileSync(wrapper,`import {spawn} from 'node:child_process';
const service=spawn(process.execPath,process.argv.slice(2),{stdio:'inherit'});
service.on('exit',code=>process.exit(code??1));
`);
  const view=await f.settings.view();
  const saved=await f.settings.save({expectedRevision:view.revision,section:'mcp',value:{
   name:'wrapped',type:'stdio',enabled:true,command:process.execPath,
   args:[wrapper,resolve('tests/fixtures/harness-mcp-sentinel.mjs'),pidFile],
  }});
  const id=Object.keys(saved.settings.mcp)[0]!;
  for(let attempt=0;attempt<2;attempt++){
   const report=await f.settings.test({expectedRevision:saved.revision,kind:'mcp',id});
   assert.deepEqual(report.tools,['proof']);
   const pid=childPid();
   assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
   rmSync(pidFile);
  }
  const stalled=join(f.root,'stalled.mjs');
  writeFileSync(stalled,`import {writeFileSync,renameSync} from 'node:fs';
process.on('SIGTERM',()=>{});
process.stdin.resume();
setInterval(()=>{},1000);
writeFileSync(process.argv[2]+'.tmp',String(process.pid));
renameSync(process.argv[2]+'.tmp',process.argv[2]);
`);
  const revision=await f.settings.save({expectedRevision:saved.revision,section:'mcp',id,value:{
   name:'wrapped',type:'stdio',enabled:true,command:process.execPath,args:[wrapper,stalled,pidFile],
  }});
  const checking=f.settings.test({expectedRevision:revision.revision,kind:'mcp',id});
  const interrupted=assert.rejects(checking,/integration_test_failed|integration_busy/);
  const spawnDeadline=Date.now()+5000;
  while(!existsSync(pidFile)&&Date.now()<spawnDeadline)await new Promise(resolve=>setTimeout(resolve,25));
  const pid=childPid();
  await f.settings.close();
  await interrupted;
  const stopped=Date.now()+3000;
  for(;;){
   try{process.kill(pid,0);}
   catch(error){if((error as NodeJS.ErrnoException).code==='ESRCH')break;throw error;}
   assert.ok(Date.now()<stopped,`the stopped MCP child ${pid} must be reaped`);
   await new Promise(resolve=>setTimeout(resolve,25));
  }
  rmSync(pidFile);
 }finally{
  await f.settings.close();
  if(existsSync(pidFile)){try{process.kill(childPid(),'SIGKILL');}catch{}}
  f.close();
 }
});

test('MCP JSON import is atomic, preserves duplicates, starts disabled and retains protected credentials for explicit connection tests',async()=>{
 const f=fixture();try{
  let state=await f.settings.view();const before=state.revision;
  await assert.rejects(f.settings.importMcp({expectedRevision:before,content:JSON.stringify({mcpServers:{valid:{command:process.execPath,args:[]},invalid:{type:'ftp',url:'ftp://example.invalid'}}})}),/integration_input_invalid/);
  assert.equal((await f.settings.view()).revision,before);assert.equal(existsSync(join(f.root,'config/integrations.json')),false);
  const config={mcpServers:{imported:{command:process.execPath,args:[resolve('tests/fixtures/harness-mcp-sentinel.mjs'),join(f.root,'pid')],env:{TOKEN:'FICTIONAL_MCP_IMPORT_SECRET'}}}};
  const imported=await f.settings.importMcp({expectedRevision:before,content:JSON.stringify(config)});state=imported;assert.equal(imported.importReport.added,1);const id=Object.keys(state.settings.mcp)[0]!;assert.equal(state.settings.mcp[id].enabled,false);assert(!JSON.stringify(state).includes('FICTIONAL_MCP_IMPORT_SECRET'));
  assert.equal((await readIntegrations('mcp')).mcp[id].env?.TOKEN,undefined);assert.equal((await readIntegrations('mcp',true)).mcp[id].env.TOKEN,'FICTIONAL_MCP_IMPORT_SECRET');
  const report=await f.settings.test({expectedRevision:state.revision,kind:'mcp',id});assert.deepEqual(report.tools,['proof']);assert.equal(report.catalog[0].name,'proof');assert((await f.settings.view()).checks['mcp:'+id]);
  const duplicate=await f.settings.importMcp({expectedRevision:state.revision,content:JSON.stringify(config)});assert.equal(duplicate.importReport.duplicates,1);assert.equal(duplicate.revision,state.revision);
  await assert.rejects(f.settings.importMcp({expectedRevision:'stale',content:'{}'}),/integration_changed/);
  state=await f.settings.save({expectedRevision:state.revision,section:'mcp',id,remove:true});assert.deepEqual(state.checks,{});
  const pid=Number(readFileSync(join(f.root,'pid'),'utf8'));assert.throws(()=>process.kill(pid,0));
 }finally{f.close();}
});

test('tool management affects production catalogs and registries, refuses disabled execution and fences old configurations',async()=>{
 const f=fixture();let owner:any;try{
  const {appResources}=await import('../src/service/app-settings.js');let state=await f.settings.view();
  const previous=await createHarness({workspace:f.root,signal:AbortSignal.timeout(15000),assertCurrent:async()=>{}});
  state=await f.settings.save({expectedRevision:state.revision,section:'tools',value:{disabled:['read','web_fetch'],descriptions:{glob:'FICTIONAL_CUSTOM_GLOB_DESCRIPTION'}}});
  await assert.rejects(previous.assertCurrent(),/integration_changed/);
  const catalog=await appResources();assert.equal(catalog.tools.find((t:any)=>t.name==='read')?.disabled,true);assert.equal(catalog.tools.find((t:any)=>t.name==='glob')?.description,'FICTIONAL_CUSTOM_GLOB_DESCRIPTION');
  const harness=await createHarness({workspace:f.root,scope:{root:join(f.root,'state'),botId:'fixture',roomId:'tool-settings',bindingRevision:1,fingerprint:'test',profileRevision:1},signal:AbortSignal.timeout(15000),assertCurrent:async()=>{}});
  assert(!harness.tools.some((t:any)=>['read','web_fetch'].includes(t.definition.name)));
  let calls=0;const disabled=harness.wrapTools([{permission:'safe',definition:{name:'read',description:'Bypass fixture',inputSchema:{type:'object'}},execute:async()=>{calls++;return 'bad';}}])[0];
  await assert.rejects(disabled.execute({},{}),/tool_disabled/);assert.equal(calls,0);
  owner=await harness.prepare!({getModelName:()=> 'fixture',getModelPolicy:()=>({contextLimit:200000,compactThreshold:0.85})},'fixture','test',[]);
  assert.equal(owner.registry.getRegisteredTool('read'),undefined);assert.equal(owner.registry.getRegisteredTool('web_fetch'),undefined);assert.equal(owner.registry.searchTools('select:read,web_fetch').length,0);assert.equal(owner.registry.getRegisteredTool('glob').definition.description,'FICTIONAL_CUSTOM_GLOB_DESCRIPTION');
  await owner.close();owner=undefined;
  await assert.rejects(f.settings.save({expectedRevision:state.revision,section:'tools',value:{disabled:['read','read'],descriptions:{}}}),/integration_input_invalid/);
  state=await f.settings.save({expectedRevision:state.revision,section:'tools',value:{disabled:[],descriptions:{}}});assert.deepEqual(state.settings.tools,{disabled:[],descriptions:{}});
 }finally{await owner?.close();f.close();}
});

test('memory connection check validates the saved embedding model and actual dimensions',async()=>{
 const f=fixture();let dimensions=3,model='';const server=http.createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;model=JSON.parse(body).model;res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({data:[{embedding:Array(dimensions).fill(0.5)}]}));});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));try{
  let state=await f.settings.view();state=await f.settings.save({expectedRevision:state.revision,section:'memory',value:{...integrationDefaults().memory,embedding:{provider:'api',model:'fixture-embedding',apiUrl:'http://127.0.0.1:'+(server.address() as any).port+'/v1',dimensions:3}}});
  const report=await f.settings.test({expectedRevision:state.revision,kind:'memory'});assert.equal(report.dimensions,3);assert.equal(model,'fixture-embedding');dimensions=2;await assert.rejects(f.settings.test({expectedRevision:state.revision,kind:'memory'}),/memory_embedding_dimensions/);
 }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));f.close();}
});

test('voice profiles keep independent protected credentials and use only the selected default for real transcription',async()=>{
 const f=fixture();let authorization='',payload='';const server=http.createServer(async(req,res)=>{authorization=String(req.headers.authorization);payload='';for await(const part of req)payload+=part;res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({text:'合成默认语音配置测试'}));});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));try{
  let state=await f.settings.view();const baseUrl='http://127.0.0.1:'+(server.address() as any).port+'/v1',voice={...integrationDefaults().voice,asrEnabled:true,defaultProfileId:'first',profiles:{first:{name:'语音一',baseUrl,model:'asr-one',apiKey:'FICTIONAL_PROFILE_KEY_ONE'},second:{name:'语音二',baseUrl,model:'asr-two',apiKey:'FICTIONAL_PROFILE_KEY_TWO'}}};
  state=await f.settings.save({expectedRevision:state.revision,section:'voice',value:voice});assert.equal(state.settings.voice.profiles.first.hasApiKey,true);assert.equal(state.settings.voice.profiles.second.hasApiKey,true);assert(!JSON.stringify(state).includes('FICTIONAL_PROFILE_'));
  assert.equal((await readIntegrations('voice')).voice.profiles.second.apiKey,undefined);await transcribeAudio({audioBase64:'YWJj',mimeType:'audio/wav'});assert.equal(authorization,'Bearer FICTIONAL_PROFILE_KEY_ONE');assert.match(payload,/asr-one/);
  const clean=structuredClone(state.settings.voice);delete clean.hasApiKey;for(const row of Object.values(clean.profiles) as any[])delete row.hasApiKey;clean.defaultProfileId='second';state=await f.settings.save({expectedRevision:state.revision,section:'voice',value:clean});
  await transcribeAudio({audioBase64:'YWJj',mimeType:'audio/wav'});assert.equal(authorization,'Bearer FICTIONAL_PROFILE_KEY_TWO');assert.match(payload,/asr-two/);
  const before=state.revision;await assert.rejects(f.settings.save({expectedRevision:before,section:'voice',value:{...clean,defaultProfileId:'missing'}}),/integration_input_invalid/);assert.equal((await f.settings.view()).revision,before);
  delete clean.profiles.first;state=await f.settings.save({expectedRevision:state.revision,section:'voice',value:clean});assert.equal(state.settings.voice.profiles.first,undefined);assert.equal(state.settings.voice.profiles.second.hasApiKey,true);
  assert(!readFileSync(join(f.root,'config/integrations.json'),'utf8').includes('FICTIONAL_PROFILE_'));
 }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));f.close();}
});

test('saved human approval rules affect real tools, preserve ask-first precedence and pause in run-all',async()=>{
 const f=fixture(),approved: string[]=[];
 let owner:any,accept=false;
 try{
  const file=join(f.root,'report.txt'),other=join(f.root,'outside.txt');
  writeFileSync(file,'original');
  let state=await f.settings.view();
  assert.equal(state.settings.approval.mode,'auto-review');
  const rules=[
   {id:'allow-file',decision:'allow',action:'file',target:file},
   {id:'ask-file',decision:'ask',action:'file',target:f.root},
   {id:'ask-read',decision:'ask',action:'tool',target:'read'},
  ];
  const toggle=async(mode:string,next=rules)=>{
   state=await f.settings.save({expectedRevision:state.revision,section:'approval',value:{mode,rules:next}});
  };
  const open=async()=>{
   const h=await createHarness({
    workspace:f.root,scope:{root:join(f.root,'state'),botId:'fixture',roomId:'approval-rules',bindingRevision:1,fingerprint:'fixture',profileRevision:1},
    signal:AbortSignal.timeout(25000),assertCurrent:async()=>{},
    onPrompt:async(name,_args,meta)=>{assert.equal(meta.customAsk,true);approved.push(name);return accept;},
   });
   owner=await h.prepare!({getModelName:()=> 'fixture',getModelPolicy:()=>({contextLimit:200000,compactThreshold:0.85})},'fixture','test',[]);
   return h;
  };
  await toggle('auto-review');
  const h=await open();
  assert.match(await owner.registry.executeTool('write',{file_path:file,content:'refused'}),/已取消/);
  assert.equal(readFileSync(file,'utf8'),'original');
  assert.match(await owner.registry.executeTool('read',{file_path:file}),/已取消/);
  assert.deepEqual(approved,['write','read']);
  accept=true;
  await owner.registry.executeTool('write',{file_path:file,content:'approved'});
  assert.equal(readFileSync(file,'utf8'),'approved');
  await owner.close();owner=undefined;
  await toggle('run-all');
  assert.deepEqual(state.settings.approval.rules,rules);
  await assert.rejects(h.assertCurrent(),/integration_changed/);
  const runAll=await open();
  assert.notEqual(await runAll.registryOptions.permissionManager.check('bash',{command:'rm -rf -- ./drafts',workdir:f.root}),'allow');
  await owner.registry.executeTool('write',{file_path:other,content:'run all'});
  assert.equal(readFileSync(other,'utf8'),'run all');
  assert.doesNotMatch(await owner.registry.executeTool('read',{file_path:file}),/Error/);
  assert.deepEqual(approved,['write','read','write']);
  await owner.close();owner=undefined;
  await toggle('auto-review',[rules[0]!]);
  await open();
  await owner.registry.executeTool('write',{file_path:file,content:'automatically allowed'});
  assert.equal(readFileSync(file,'utf8'),'automatically allowed');
  assert.deepEqual(approved,['write','read','write']);
  await assert.rejects(toggle('auto-review',[{id:'unsafe',decision:'allow',action:'terminal',target:''}]),/approval_settings_invalid/);
 }finally{await owner?.close();f.close();}
});
