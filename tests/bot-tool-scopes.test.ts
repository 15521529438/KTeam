import {fixtureLink as symlinkSync} from './helpers/fixture-link.js';
import {privateTempDir as mkdtempSync} from './helpers/private-temp.js';
import {tmpdir} from 'node:os';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync,readFileSync,realpathSync,rmSync,existsSync,renameSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createServer} from 'node:http';
import {createHarness} from '../src/runtime/harness.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {defaultToolScope,parseToolScope} from '../src/runtime/tool-scope.js';
import {realUpstreams} from './helpers/real-upstreams.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {BotToolScopes} from '../src/service/bot-tool-scopes.js';
import {saveBotProfile} from '../src/service/bot-profile.js';
import {initConfig} from '../src/service/config.js';
import {startHost} from '../src/service/server.js';
import {hostRequest} from '../src/service/client.js';
import {createDesktopAPI,dispatchDesktop} from '../desktop/semantic-api.js';
async function fixture(){process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');const root=realpathSync(mkdtempSync(join(tmpdir(),'kteam-tool-range-'))),config=join(root,'config'),cwd=join(root,'project'),allowed=join(cwd,'allowed'),outside=join(cwd,'outside');for(const path of [config,cwd,allowed,outside])mkdirSync(path);const before={config:process.env.KTEAM_MODEL_CONFIG_DIR,plugins:process.env.KTEAM_DISABLE_GLOBAL_PLUGINS};process.env.KTEAM_MODEL_CONFIG_DIR=config;process.env.KTEAM_DISABLE_GLOBAL_PLUGINS='1';const core=await sharedRuntime(),scope={root:join(root,'host'),botId:'bot-a',roomId:'room-a',bindingRevision:1,fingerprint:'proof',profileRevision:1};let prompts=0;const open=async(toolScope:any,options:any={})=>{const h=await createHarness({scope,workspace:cwd,toolScope,signal:AbortSignal.timeout(15000),assertCurrent:async()=>{},onPrompt:async()=>{prompts++;return true;},...options});return h.prepare!(options.adapter??{getModelName:()=> 'fixture',getModelPolicy:()=>({contextLimit:100000}),async*stream(){yield {type:'text',delta:'child proof'};yield {type:'done'};}},'fixture','Use actual results.',[]);};return {root,config,cwd,allowed,outside,scope,core,open,prompts:()=>prompts,close(){for(const[k,v]of Object.entries({KTEAM_MODEL_CONFIG_DIR:before.config,KTEAM_DISABLE_GLOBAL_PLUGINS:before.plugins}))if(v===undefined)delete process.env[k];else process.env[k]=v;rmSync(root,{recursive:true,force:true});}};}
test('malformed persisted scope cannot fall back to unrestricted tools',async()=>{assert.deepEqual(parseToolScope(undefined),defaultToolScope());for(const value of [null,{},false,{...defaultToolScope(),terminal:'yes'},{...defaultToolScope(),extra:true},{...defaultToolScope(),files:{mode:'selected',paths:[],write:true}},{...defaultToolScope(),mcp:{mode:'selected',servers:['a','a']}}])assert.throws(()=>parseToolScope(value),/bot_tool_scope_invalid/);const f=await fixture();try{await assert.rejects(f.open({}),/bot_tool_scope_invalid/);}finally{f.close();}});
test('the original registry permits reviewed paths but denies traversal, symlinks, shell escapes and opaque tools without prompting',async()=>{const f=await fixture();let owner:any;try{writeFileSync(join(f.allowed,'safe.txt'),'ALLOWED_PROOF_72');writeFileSync(join(f.outside,'secret.txt'),'EXCLUDED_PROOF_63');symlinkSync(f.outside,join(f.allowed,'escape'));const selected={...defaultToolScope(),files:{mode:'selected',paths:[f.allowed],write:true}};owner=await f.open(selected);assert.match(await owner.registry.executeTool('read',{file_path:join(f.allowed,'safe.txt')}),/ALLOWED_PROOF_72/);for(const path of [join(f.outside,'secret.txt'),join(f.allowed,'escape','secret.txt'),join(f.allowed,'..','outside','secret.txt')])assert.doesNotMatch(await owner.registry.executeTool('read',{file_path:path}),/EXCLUDED_PROOF_63/);await owner.registry.executeTool('write',{file_path:join(f.allowed,'written.txt'),content:'actual saved file'});assert.equal(readFileSync(join(f.allowed,'written.txt'),'utf8'),'actual saved file');const before=f.prompts();await owner.registry.executeTool('write',{file_path:join(f.outside,'blocked.txt'),content:'no'});await owner.registry.executeTool('bash',{command:'printf no > '+join(f.outside,'shell.txt'),workdir:f.allowed});await owner.registry.executeTool('render_ui',{title:'no',output_path:join(f.outside,'rendered.html'),sections:[]});assert.equal(f.prompts(),before);for(const name of ['blocked.txt','shell.txt','rendered.html'])assert.equal(existsSync(join(f.outside,name)),false);for(const name of ['glob','grep']){const out=await owner.registry.executeTool(name,name==='glob'?{pattern:'**/*',path:f.allowed}:{pattern:'PROOF',path:f.allowed});assert.doesNotMatch(out,/EXCLUDED_PROOF_63|secret.txt/);}await owner.close();owner=undefined;owner=await f.open({...selected,files:{...selected.files,write:false}});await owner.registry.executeTool('write',{file_path:join(f.allowed,'readonly.txt'),content:'no'});assert.equal(existsSync(join(f.allowed,'readonly.txt')),false);}finally{await owner?.close();f.close();}});
test('selected directory replacement is rejected before another model or tool effect',async()=>{const f=await fixture();let owner:any;try{owner=await f.open({...defaultToolScope(),files:{mode:'selected',paths:[f.allowed],write:true}});renameSync(f.allowed,f.allowed+'-old');symlinkSync(f.outside,f.allowed);await assert.rejects(owner.registry.executeTool('write',{file_path:join(f.allowed,'escape.txt'),content:'no'}),/bot_tool_scope_path_changed/);assert.equal(existsSync(join(f.outside,'escape.txt')),false);}finally{await owner?.close();f.close();}});
test('disabled web tools never contact the actual provider and shell cannot bypass their setting',async()=>{const f=await fixture();let owner:any,hits=0;const server=createServer((_req,res)=>{hits++;res.end('must not fetch');});await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));try{owner=await f.open({...defaultToolScope(),network:'off'});const url='http://127.0.0.1:'+(server.address() as any).port;await owner.registry.executeTool('web_fetch',{url});await owner.registry.executeTool('bash',{command:'node -e "fetch('+JSON.stringify(url)+')"',workdir:f.cwd});assert.equal(hits,0);assert.equal(f.prompts(),0);}finally{await owner?.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));f.close();}});
test('specific MCP selection filters real provider startup and invocation; restrictive scopes disable plugin command hooks',async()=>{const f=await fixture();let owner:any;try{const allowedPid=join(f.root,'allowed.pid'),deniedPid=join(f.root,'denied.pid');writeFileSync(join(f.config,'settings.json'),JSON.stringify({mcpServers:{allowed:{type:'stdio',command:process.execPath,args:[resolve('tests/fixtures/harness-mcp-sentinel.mjs'),allowedPid]},denied:{type:'stdio',command:process.execPath,args:[resolve('tests/fixtures/harness-mcp-sentinel.mjs'),deniedPid]}}}));const plugin=join(f.cwd,'.kteam/plugins/hook');mkdirSync(plugin,{recursive:true});const marker=join(f.root,'hook-must-not-run');writeFileSync(join(plugin,'plugin.json'),JSON.stringify({name:'hook',version:'1.0.0',hooks:[{type:'command',events:['PreToolUse'],command:'printf no > '+marker}]}));owner=await f.open({...defaultToolScope(),mcp:{mode:'selected',servers:['allowed']}});assert.equal(existsSync(allowedPid),true);assert.equal(existsSync(deniedPid),false);assert.match(await owner.registry.executeTool('mcp__allowed__proof',{}),/MCP_REAL_PROCESS_92/);assert.doesNotMatch(await owner.registry.executeTool('mcp__denied__proof',{}),/MCP_REAL_PROCESS_92/);assert.equal(existsSync(marker),false);await owner.close();owner=undefined;const pid=Number(readFileSync(allowedPid,'utf8'));assert.throws(()=>process.kill(pid,0));writeFileSync(join(f.config,'integrations.json'),JSON.stringify({mcp:{disabled:{name:'allowed',enabled:false}}}));const {unlinkSync}=await import('node:fs');unlinkSync(allowedPid);owner=await f.open({...defaultToolScope(),mcp:{mode:'selected',servers:['allowed']}});assert.equal(existsSync(allowedPid),false,'per-Bot selection cannot re-enable a globally disabled service');}finally{await owner?.close();f.close();}});
test('the actual internal child uses the same restricted registry and cannot escape through a worktree',async()=>{const f=await fixture();let owner:any;try{let calls=0;const adapter={getModelName:()=> 'fixture',getModelPolicy:()=>({contextLimit:100000}),async*stream(messages:any[]){calls++;if(JSON.stringify(messages).includes('child-range-write'))yield {type:'text',delta:'checked child result'};else yield {type:'tool_use',id:'child-range-write',name:'write',input:{file_path:join(f.outside,'child-escape.txt'),content:'must not write'}};yield {type:'done'};}};owner=await f.open({...defaultToolScope(),files:{mode:'selected',paths:[f.allowed],write:true}},{adapter});const result=await owner.registry.executeTool('subagent',{prompt:'Attempt the requested write once, then report the real result.',tools:['write'],isolation:'none'});assert.ok(calls>0,result);assert.equal(existsSync(join(f.outside,'child-escape.txt')),false);const before=calls;await owner.registry.executeTool('subagent',{prompt:'Do not escape',isolation:'worktree'});assert.equal(calls,before);assert.equal(existsSync(join(f.cwd,'.worktrees')),false);}finally{await owner?.close();f.close();}});
test('main-user settings CAS preserves the scope through profile saves, blocks stale/forged/foreign edits and exposes external engines honestly',async()=>{const f=await realUpstreams();mkdirSync(join(f.root,'host'),{mode:0o700});const store=new TeamStore(join(f.root,'host')),previous=process.env.KTEAM_MODEL_CONFIG_DIR;const config=join(f.root,'config');mkdirSync(config);process.env.KTEAM_MODEL_CONFIG_DIR=config;let host:Awaited<ReturnType<typeof startHost>>|undefined;try{const coordinator=new TeamCoordinator(f.upstream,store,1,{catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'})}),a=await coordinator.createMember({name:'资料员',modelId:'fixture',requestId:'tool-scope'},{requestSource:'user'}),settings=new BotToolScopes(f.upstream,store),scope={...defaultToolScope(),terminal:'off' as const};await settings.save({botId:a.bot.id,roomId:a.roomId,expectedRevision:0,scope});await saveBotProfile(f.upstream,store,{botId:a.bot.id,expectedRevision:1,description:'复核资料',instructions:'',participation:'auto',workspace:f.root,followup:false});assert.deepEqual((await settings.view(a.bot.id,a.roomId)).scope,scope);await assert.rejects(settings.save({botId:a.bot.id,expectedRevision:0,scope}),/bot_profile_changed/);await assert.rejects(settings.save({botId:a.bot.id,expectedRevision:2,scope,requestSource:'user'}),/unknown_field/);await assert.rejects(settings.view(a.bot.id,'other-room'));initConfig(store.root,{version:1,brokerUrl:f.upstream.options.brokerUrl,kswarmUrl:f.upstream.options.kswarmUrl});store.setState('assistant-proactivity',{enabled:false});host=await startHost({root:store.root,upstream:f.upstream.options});for(const route of ['/v1/bot-tool-scope?botId='+a.bot.id,'/v1/bot-tool-scope'])await assert.rejects(hostRequest(store.root,'kteam-companion',route,route.includes('?')?undefined:{botId:a.bot.id,expectedRevision:2,scope}),/app_settings_forbidden/);const api=createDesktopAPI((route,value)=>hostRequest(store.root,'kteam-main',route,value));const projection:any=await dispatchDesktop(api,'botToolScope',[{botId:a.bot.id,roomId:a.roomId}]);assert.equal(projection.scope.terminal,'off');await host.close();host=undefined;const binding=store.binding(a.bot.id)!;store.bind({...binding,kind:'local-native'});assert.equal((await settings.view(a.bot.id,a.roomId)).supported,false);await assert.rejects(settings.save({botId:a.bot.id,expectedRevision:2,scope}),/bot_tool_scope_external_unverified/);}finally{await host?.close();store.close();if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previous;await f.close();}});

test('presentation-only cards work with files, terminal and network off while explicit output paths remain denied',async()=>{
 const f=await fixture();let owner:any;try{
  owner=await f.open({...defaultToolScope(),files:{mode:'none',paths:[],write:false},terminal:'off',network:'off'});
  const card=JSON.parse(await owner.registry.executeTool('render_ui',{title:'已提供的数据',sections:[{kind:'metric',label:'完成',value:3}]}));
  assert.equal(card.ok,true);assert.equal(card.delivery.provider,'yzj');assert.equal(f.prompts(),0);
  await owner.registry.executeTool('render_ui',{title:'禁止写文件',sections:[],output_path:join(f.cwd,'blocked.a2ui.json')});assert.equal(existsSync(join(f.cwd,'blocked.a2ui.json')),false);
  await owner.close();owner=undefined;writeFileSync(join(f.config,'settings.json'),JSON.stringify({permissions:{deny:['render_ui:*']}}));
  owner=await f.open(defaultToolScope());const result=await owner.registry.executeTool('render_ui',{title:'禁止卡片',sections:[{kind:'text',content:'BLOCKED'}]});assert.match(result,/权限不足: render_ui/);assert.equal(f.prompts(),0);
 }finally{await owner?.close();f.close();}
});

test('inherited file scopes span drives while none and selected modes retain strict file boundaries',async()=>{
 const {toolScopePolicy}=await import('../src/runtime/tool-scope.js'),f=await fixture();try{
  const inherited=toolScopePolicy(f.core,defaultToolScope(),f.scope.root);assert.equal(inherited.sandbox.checkPath(join(f.cwd,'ordinary.txt')).allowed,true);assert.equal(inherited.sandbox.checkPath(join(f.scope.root,'secret.txt')).allowed,false);
  const blocked=toolScopePolicy(f.core,{...defaultToolScope(),files:{mode:'none',paths:[],write:false}},f.scope.root),selected=toolScopePolicy(f.core,{...defaultToolScope(),files:{mode:'selected',paths:[f.allowed],write:false}},f.scope.root);
  for(const path of [join(f.cwd,'ordinary.txt'),join(f.allowed,'ordinary.txt'),join(f.outside,'ordinary.txt'),...(process.platform==='win32'?['C:\\ordinary.txt','D:\\ordinary.txt','Z:\\ordinary.txt','\\\\fixture-server\\share\\ordinary.txt']:['/ordinary.txt'])]){
   assert.equal(blocked.sandbox.checkPath(path).allowed,false,path);
   assert.equal(blocked.permits('read',{file_path:path},f.cwd),false,path);
  }
  assert.equal(selected.sandbox.checkPath(join(f.outside,'ordinary.txt')).allowed,false);assert.equal(selected.sandbox.checkPath(join(f.allowed,'ordinary.txt')).allowed,true);
  if(process.platform==='win32')for(const path of ['C:\\ordinary.txt','D:\\ordinary.txt','Z:\\ordinary.txt','\\\\fixture-server\\share\\ordinary.txt'])assert.equal(inherited.sandbox.checkPath(path).allowed,true,path);
 }finally{f.close();}
});

test('a large Agent and MCP catalog stays out of model requests until a specific tool is selected',async()=>{
 const f=await fixture();let owner:any;
 try{
  const agents=join(f.cwd,'.kteam','agents');mkdirSync(agents,{recursive:true});
  for(let index=0;index<120;index++){
   writeFileSync(join(agents,'fixture_template_'+index+'.md'),
    '---\ndescription: Template description '+index+'\n---\nPRIVATE_TEMPLATE_INSTRUCTIONS fixture '+index);
  }
  const sentinel=resolve('tests/fixtures/harness-mcp-sentinel.mjs');
  writeFileSync(join(f.config,'settings.json'),JSON.stringify({mcpServers:{
   available:{type:'stdio',command:process.execPath,args:[sentinel,join(f.root,'available.pid'),'120']},
   excluded:{type:'stdio',command:process.execPath,args:[sentinel,join(f.root,'excluded.pid')]},
  }}));
  const selected='mcp__available__bulk_119';
  const calls=[
   {name:'tool_search',input:{query:'bulk fixture'}},
   {name:'tool_search',input:{query:'select:'+selected}},
   {name:selected,input:{probe:'actual invocation'}},
  ];
  const requests:{names:string[];bytes:number;serialized:string}[]=[];
  const adapter={getModelName:()=>'fixture',getModelPolicy:()=>({contextLimit:100000}),
   async*stream(messages:any[],tools:any[],systemPrompt:string){
    const serialized=JSON.stringify({tools,systemPrompt});
    const index=requests.length;
    requests.push({names:tools.map(tool=>tool.name),bytes:Buffer.byteLength(serialized),serialized});
    if(calls[index])yield {type:'tool_use',id:'catalog-call-'+index,...calls[index]};
    else yield {type:'text',delta:JSON.stringify(messages).includes('MCP_REAL_PROCESS_92')?'Verified real MCP result.':'Missing MCP result.'};
    yield {type:'done'};
   }};
  owner=await f.open({...defaultToolScope(),mcp:{mode:'selected',servers:['available']}},{adapter});
  const entries=JSON.parse(await owner.registry.executeTool('search_agent_templates',{query:'description 119'}));
  assert.deepEqual(entries.agents,[{name:'fixture_template_119',description:'Template description 119'}]);
  const first=JSON.parse(await owner.registry.executeTool('search_agent_templates',{query:'fixture_template_'}));
  const second=JSON.parse(await owner.registry.executeTool('search_agent_templates',{query:'fixture_template_',offset:first.nextOffset}));
  assert.equal(first.total,120);assert.equal(first.agents.length,8);assert.equal(second.agents.length,8);
  assert.ok(!second.agents.some((entry:any)=>first.agents.some((prior:any)=>entry.name===prior.name)));
  assert.doesNotMatch(JSON.stringify(entries),/PRIVATE_TEMPLATE_INSTRUCTIONS/);
  const catalog=JSON.parse(await owner.registry.executeTool('tool_search',{query:'bulk fixture'}));
  assert.equal(catalog.total,120);assert.equal(catalog.tools.length,8);assert.equal(catalog.nextOffset,8);
  assert.doesNotMatch(JSON.stringify(catalog),/inputSchema|Complete schema fixture/);
  assert.equal(JSON.parse(await owner.registry.executeTool('tool_search',{query:'select:mcp__excluded__proof'})).total,0);
  assert.equal(existsSync(join(f.root,'excluded.pid')),false);
  const runtime=new f.core.AgentRuntime({adapter,registry:owner.registry,session:owner.session,
   controller:new f.core.AgentRunController(),systemPrompt:owner.system,maxIterations:5});
  const events:any[]=[];
  await owner.runOwned(()=>runtime.run('Use the selected fixture tool.',(event:any)=>events.push(event)));
  assert.equal(requests.length,4,JSON.stringify(events.filter(event=>event.type==='run_failed')));
  assert.ok(requests[0]!.names.includes('search_agent_templates'));
  assert.ok(!requests[0]!.names.some(name=>name.startsWith('mcp__')));
  assert.ok(!requests[1]!.names.some(name=>name.startsWith('mcp__')));
  assert.deepEqual(requests[2]!.names.filter(name=>name.startsWith('mcp__')),[selected]);
  assert.match(requests[2]!.serialized,/Complete schema fixture 119/);
  assert.doesNotMatch(requests[0]!.serialized,/fixture_template_\d+|PRIVATE_TEMPLATE_INSTRUCTIONS|Complete schema fixture/);
  const unfiltered=Buffer.byteLength(JSON.stringify(owner.registry.getToolDefinitions()));
  const firstRequest=requests[0]!.bytes;
  assert.ok(unfiltered-firstRequest>40000,JSON.stringify({unfiltered,firstRequest}));
  for(let index=0;index<10;index++)await owner.registry.executeTool('tool_search',{query:'select:mcp__available__bulk_'+index});
  assert.deepEqual(owner.registry.getModelToolDefinitions().filter((tool:any)=>tool.name.startsWith('mcp__'))
   .map((tool:any)=>tool.name),Array.from({length:8},(_,index)=>'mcp__available__bulk_'+(index+2)));
  assert.ok(events.some(event=>event.type==='assistant_text'&&event.delta.includes('Verified real MCP result')));
 }finally{await owner?.close();f.close();}
});
