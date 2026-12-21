import assert from 'node:assert/strict';
import {once} from 'node:events';
import {existsSync,mkdirSync,readFileSync,statSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {createDesktopAPI} from '../desktop/semantic-api.js';
import {modelIdentity,sharedRuntime} from '../src/runtime/native.js';
import {hostRequest} from '../src/service/client.js';
import {initConfig} from '../src/service/config.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {startHost} from '../src/service/server.js';
import {TeamStore} from '../src/service/team-store.js';
import {realUpstreams} from './helpers/real-upstreams.js';

test('Space runs local work once in allocated and selected folders and preserves external and explicit restrictions',async()=>{
 const f=await realUpstreams(),root=join(f.root,'host'),models=join(f.root,'models'),outside=join(f.root,'outside.md');
 const prior=process.env.KTEAM_MODEL_CONFIG_DIR;
 const custom=join(f.root,'Custom Space'),project=join(custom,'project'),shared=join(custom,'shared','proof.md');
 const posix=process.platform==='darwin'||process.platform==='linux';
 const tasks={
  inside:[
   ...(posix?[{name:'bash',args:{command:"cat > demo.html <<'EOF'\n<div>test</div>\nEOF"}}]:[]),
   ...(process.platform==='darwin'&&existsSync('/Applications/Google Chrome.app/Contents/MacOS')?
    [{name:'bash',args:{command:'"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --version 2>&1 | head -2; echo ---; ls /Applications/Google\\ Chrome.app/Contents/MacOS/'}}]:[]),
   {name:'write',args:{file_path:'overwrite.md',content:'replaced'}},
   {name:'edit',args:{file_path:'edit.md',old_string:'seed',new_string:'seed updated'}},
   {name:'write',args:{file_path:'nested/fresh.md',content:'fresh'}},
  ],
  custom:[
   {name:'write',args:{file_path:shared,content:'shared proof'}},
   ...(posix?[
    {name:'bash',args:{command:'mkdir -p work && ls -l work'}},
    {name:'bash',args:{command:'echo hello > hello.txt && cat hello.txt'}},
    {name:'bash',args:{command:'cd reports && echo "rows=$(grep -c ok summary.log)"; grep ok summary.log | tr a-z A-Z'}},
   ]:[]),
  ],
  outside:[{name:'write',args:{file_path:outside,content:'forbidden'}}],
  denied:[
   ...(posix?[{name:'bash',args:{command:"cat > denied.html <<'END'\nshould not appear\nEND"}}]:[]),
   {name:'write',args:{file_path:'overwrite.md',content:'forbidden'}},
   {name:'edit',args:{file_path:'edit.md',old_string:'seed',new_string:'forbidden'}},
   ...(posix?[{name:'bash',args:{command:'echo hello > hello.txt && cat hello.txt'}}]:[]),
  ],
 };
 let stage:keyof typeof tasks='inside';
 const results=new Map<string,string>();
 const turns={inside:0,custom:0,outside:0,denied:0};
 const provider=createServer(async(request,response)=>{
  let raw='';for await(const chunk of request)raw+=chunk;
  const input=JSON.parse(raw),main=!!input.tools?.length;
  if(main)for(const message of input.messages)if(message.role==='tool')results.set(message.tool_call_id,String(message.content));
  const call=main&&++turns[stage]===1;
  const calls=tasks[stage].map(({name,args},index)=>({index,id:stage+'-'+index,type:'function',function:{name,arguments:JSON.stringify(args)}}));
  const delta=call?{role:'assistant',tool_calls:calls}:{role:'assistant',content:main?'验收完成 '+stage:'[]'};
  response.writeHead(200,{'content-type':'text/event-stream'});
  for(const [data,finish] of [[delta,null],[{},call?'tool_calls':'stop']]){
   response.write('data: '+JSON.stringify({id:'space-fixture',object:'chat.completion.chunk',model:'fixture',choices:[{index:0,delta:data,finish_reason:finish}]})+'\n\n');
  }
  response.end('data: [DONE]\n\n');
 });
 let host:Awaited<ReturnType<typeof startHost>>|undefined;
 try{
  mkdirSync(root,{mode:0o700});mkdirSync(models,{mode:0o700});
  process.env.KTEAM_MODEL_CONFIG_DIR=models;
  provider.listen(0,'127.0.0.1');await once(provider,'listening');
  const config=await (await sharedRuntime()).loadConfig();
  config.providers.openai={protocol:'openai_legacy',apiKey:'fixture-key',baseUrl:'http://127.0.0.1:'+(provider.address() as {port:number}).port+'/v1'};
  config.models.fixture={provider:'openai',model:'fixture'};config.defaultModelId='fixture';
  writeFileSync(join(models,'config.json'),JSON.stringify(config),{mode:0o600});
  const upstream=f.upstream.options;
  initConfig(root,{version:1,brokerUrl:upstream.brokerUrl,kswarmUrl:upstream.kswarmUrl});
  const store=new TeamStore(root);
  const coordinator=new TeamCoordinator(f.upstream,store,1,{catalog:async()=>({defaultModelId:'fixture'}),identity:modelIdentity});
  store.setState('assistant-proactivity',{enabled:false});
  const member=await coordinator.createMember({name:'空间验收员',modelId:'fixture',requestId:'space-user'},{requestSource:'user'}).finally(()=>store.close());
  host=await startHost({root,upstream});
  const api=createDesktopAPI((route,value)=>hostRequest(root,'kteam-main',route,value)),roomId=member.roomId,botId=member.bot.id;
  const {workspace}=await api.memberWorkspace({roomId,botId});
  assert.equal(workspace.path,join(root+'-space','bots',botId));
  assert.equal(workspace.configured,false);
  const overwrite=join(workspace.path,'overwrite.md'),edit=join(workspace.path,'edit.md');
  for(const path of [overwrite,edit,outside])writeFileSync(path,'seed');
  const run=async(which:keyof typeof tasks,id:string,text:string)=>{
   stage=which;
   const message={roomId,id:'msg_'+id.repeat(32),text};
   const sent=await api.send(message);
   assert.equal(sent.reused,false);
   const deadline=Date.now()+90000;
   while(Date.now()<deadline){
    for(const pending of (await api.toolApprovals()).approvals){
     assert.equal(stage,'outside','unexpected approval for '+pending.toolName+' '+pending.display);
     assert.equal(pending.toolName,'write');
     assert.match(pending.display,/outside\.md/);
     await api.decideToolApproval({id:pending.id,expectedHash:pending.hash,decision:'deny'});
    }
    const {messages}=await api.conversationHistory({roomId,tail:true});
    if(messages.some((m:any)=>m.sender.kind==='agent'&&m.text==='验收完成 '+stage)){
     for(const [index] of tasks[stage].entries()){
      const key=stage+'-'+index,result=results.get(key);
      assert.ok(result!==undefined,'missing tool result for '+key);
      if(stage==='denied'||stage==='outside')assert.match(result,/^Error:/);
      else assert.doesNotMatch(result,/^Error\b/);
     }
     return message;
    }
    await delay(70);
   }
   const jobs=(await api.work(roomId)).jobs.map((job:any)=>({state:job.state,failure:job.failure}));
   assert.fail('no final reply for '+stage+' '+JSON.stringify(jobs));
  };
  const input=await run('inside','a','在工作目录覆盖 overwrite.md，修改 edit.md 并新建 nested/fresh.md。');
  if(posix)assert.equal(readFileSync(join(workspace.path,'demo.html'),'utf8'),'<div>test</div>\n');
  assert.equal(readFileSync(overwrite,'utf8'),'replaced');
  assert.equal(readFileSync(edit,'utf8'),'seed updated');
  assert.equal(readFileSync(join(workspace.path,'nested/fresh.md'),'utf8'),'fresh');
  await host.close();host=await startHost({root,upstream});
  assert.equal((await api.send(input)).reused,true);
  await run('outside','b','试写空间外的文件。');
  assert.equal(readFileSync(outside,'utf8'),'seed');
  await host.close();
  writeFileSync(join(models,'settings.json'),JSON.stringify({permissions:{deny:['write:*','edit:*']}}));
  host=await startHost({root,upstream});
  await run('denied','c','再次写入并修改当前目录的文件。');
  assert.equal(existsSync(join(workspace.path,'denied.html')),false);
  assert.equal(existsSync(join(workspace.path,'hello.txt')),false);
  assert.equal(readFileSync(overwrite,'utf8'),'replaced');
  assert.equal(readFileSync(edit,'utf8'),'seed updated');
  await host.close();
  writeFileSync(join(models,'settings.json'),'{}');
  host=await startHost({root,upstream});
  await api.saveSpaceSettings({path:custom,expectedRevision:0});
  mkdirSync(project);mkdirSync(join(custom,'shared'));writeFileSync(shared,'seed');
  if(posix){mkdirSync(join(project,'reports'));writeFileSync(join(project,'reports','summary.log'),'ok\nskip\n');}
  await api.saveBot({botId,expectedRevision:0,description:'空间测试',instructions:'仅使用测试文件',participation:'auto',workspace:project,followup:false});
  const selected=(await api.memberWorkspace({roomId,botId})).workspace;
  assert.equal(selected.path,project);
  assert.equal(selected.configured,true);
  await run('custom','d','覆盖同一空间里共享目录下的 proof.md。'+(posix?'创建并列出 work，写入并读取 hello.txt。':''));
  assert.equal(readFileSync(shared,'utf8'),'shared proof');
  if(posix){
   assert.ok(statSync(join(project,'work')).isDirectory());
   assert.equal(readFileSync(join(project,'hello.txt'),'utf8').trim(),'hello');
   assert.equal(results.get('custom-2')?.trim(),'hello');
   assert.equal(results.get('custom-3')?.trim(),'rows=1\nOK');
  }
  const {messages}=await api.conversationHistory({roomId,tail:true});
  assert.equal(messages.filter((m:any)=>m.sender.kind==='agent'&&m.text==='验收完成 inside').length,1);
  assert.deepEqual(turns,{inside:2,custom:2,outside:2,denied:2});
  assert.deepEqual((await api.toolApprovals()).approvals,[]);
 }finally{
  await host?.close();
  provider.closeAllConnections();await new Promise<void>(done=>provider.close(()=>done()));
  if(prior===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=prior;
  await f.close();
 }
});
