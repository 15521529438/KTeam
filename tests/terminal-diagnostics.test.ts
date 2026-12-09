import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'node:http';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdtempSync,mkdirSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {diagnosticShell,enterpriseApprovalTargets,prepareDiagnosticShell,terminalEnterpriseReadRequest} from '../src/service/terminal-diagnostics.js';
import {createHarness} from '../src/runtime/harness.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {readOnlyTerminalCommands} from '../src/service/terminal-permissions.js';
import {verifiableApprovalQuery} from '../src/service/tool-approval-policy.js';
import {defaultToolScope} from '../src/runtime/tool-scope.js';

test('private device inventory compiles the held read and never executes a substitute or pairing command',{skip:process.platform!=='darwin'||process.arch!=='arm64'},async()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'kteam-device-diagnostic-')));
 const oldHome=process.env.HOME,oldProfile=process.env.USERPROFILE;
 try{
  const home=join(root,'home'),workspace=join(root,'workspace'),directory=join(home,'.local','bin');
  mkdirSync(directory,{recursive:true});mkdirSync(workspace);
  process.env.HOME=home;process.env.USERPROFILE=home;
  const binary=join(directory,'iphone-control'),marker=join(root,'unverified-ran');
  writeFileSync(binary,'#!/bin/sh\ntouch "'+marker+'"\n',{mode:0o700});
  const command='P='+binary+"; $P wifi --help 2>&1 | head -25; echo '=== status ==='; $P wifi status 2>&1 | head -20";
  const plan=diagnosticShell(command);
  assert.equal(plan?.device,true);
  const prepared=prepareDiagnosticShell(plan!,workspace,workspace,()=>true)!;
  assert.match(prepared.command,/"query":\["wifi","list"\]/);
  assert.equal(prepared.touched.get(binary),'read');
  const result=spawnSync('/bin/sh',['-c',prepared.command],{cwd:workspace,encoding:'utf8',timeout:5000});
  assert.match(result.stdout,/本机设备工具未经核验/);
  assert.equal(existsSync(marker),false);
  const context={workspace,recoveryReview:true,signal:AbortSignal.timeout(10000),assertCurrent:async()=>{}};
  const permissions=async (extra:Partial<Parameters<typeof createHarness>[0]>)=>(await createHarness({...context,...extra})).registryOptions.permissionManager;
  const invoke=(value:string)=>({command:value,workdir:workspace});
  const allowed=await permissions({deviceDiagnostics:true});
  assert.equal(await allowed.check('bash',invoke(command)),'allow');
  assert.equal(await (await permissions({})).check('bash',invoke(command)),'deny');
  assert.equal(await (await permissions({deviceDiagnostics:true,unattended:true})).check('bash',invoke(command)),'deny');
  assert.equal(await (await permissions({deviceDiagnostics:true,toolScope:{...defaultToolScope(),network:'off'}})).check('bash',invoke(command)),'deny');
  const unbound=invoke('P='+binary+'; $P wifi on 2>&1 | tail -20');
  assert.equal(await allowed.check('bash',unbound),'deny');
  assert.match(allowed.denialMessage('bash',unbound)??'',/已启用但离线时报告离线/);
  assert.equal(await allowed.check('bash',invoke('iphone-control wifi on ABCD1234-0123456789ABCDEF')),'prompt');
  assert.equal(await allowed.check('bash',invoke('iphone-control wifi on ABCD1234-0123456789ABCDEF | tail -1')),'deny');
  for(const unsafe of ['iphone-control wifi on device-id','iphone-control wifi off device-id','iphone-control select device-id',
   'iphone-control --socket /tmp/other.sock wifi list','iphone-control wifi list > output','iphone-control devices && touch marker']){
   assert.equal(diagnosticShell(unsafe),undefined,unsafe);
   assert.notEqual(await allowed.check('bash',invoke(unsafe)),'allow',unsafe);
  }
  rmSync(binary);
  symlinkSync('/bin/sh',binary);
  assert.equal(prepareDiagnosticShell(plan!,workspace,workspace,()=>true),undefined);
 }finally{
  if(oldHome===undefined)delete process.env.HOME;else process.env.HOME=oldHome;
  if(oldProfile===undefined)delete process.env.USERPROFILE;else process.env.USERPROFILE=oldProfile;
  rmSync(root,{recursive:true,force:true});
 }
});

test('automatic public GitHub reads require a literal GET pipeline and retain tool scope',{skip:process.platform==='win32'},async()=>{
 const workspace=realpathSync(mkdtempSync(join(tmpdir(),'kteam-github-query-test-')));
 try{
  const home=realpathSync(homedir()),url='https://api.github.com/repos/example/project/releases/latest';
  const pipeline=String.raw`curl -s ${url} | jq -r '"\(.tag_name) published=\(.published_at) created=\(.created_at)", (.body)' | head -c 7000`;
  const command=`cd "${home}" && echo "== latest release ==" && ${pipeline}`;
  const invocation={command,workdir:workspace};
  const core=await sharedRuntime(),context={workspace,signal:AbortSignal.timeout(15000),assertCurrent:async()=>{}};
  const harness=await createHarness({...context,recoveryReview:true});
  const policy=(value:string)=>harness.registryOptions.permissionManager.check('bash',{command:value,workdir:workspace});
  assert.equal(await policy(command),'allow');
  assert.equal(verifiableApprovalQuery(core,'bash',invocation),true);
  assert.equal(await policy(`curl --request GET -fsS "${url.replace('/releases/latest','/commits?per_page=5&page=2')}" | jq -r '.[].sha' | head -n 2`),'allow');
  assert.equal(await policy(String.raw`curl -s 'https://api.github.com/users/example/repos?per_page=20&sort=pushed' | jq -r '.[] | "\(.name)\t\(.pushed_at)"' | head -n 3`),'allow');
  assert.equal(await policy("curl -s '"+url+"?per_page=1' | jq -r '.[0].body' | head -40"),'allow');
  assert.equal(await policy("curl -s https://api.github.com/rate_limit | jq -r '.rate'"),'allow');
  assert.equal(await policy("curl -s "+url+" | jq -r '.tag_name' | cut -c 1-8"),'allow');
  const plan=diagnosticShell(command)!;
  const prepared=prepareDiagnosticShell(plan,workspace,workspace,()=>true)!;
  assert.deepEqual([...prepared.touched],[[home,'read']]);
  assert.match(prepared.command,/\/usr\/bin\/env -i ELECTRON_RUN_AS_NODE=1/);
  assert.equal(prepareDiagnosticShell(plan,workspace,workspace,path=>path!==home),undefined);

  const restricted=await createHarness({...context,toolScope:{...defaultToolScope(),network:'off'}});
  assert.equal(await restricted.registryOptions.permissionManager.check('bash',invocation),'deny');
  const explicitDeny=new (harness.registryOptions.permissionManager.constructor as any)({
   mode:'default',cwd:workspace,denyRules:['bash:jq *'],
  });
  assert.equal(await explicitDeny.check('bash',invocation),'deny');

  const unsafe=[
   command.replace('https:','http:'),
   command.replace('api.github.com','api.github.com.example.test'),
   command.replace('api.github.com','api.github.com@127.0.0.1'),
   command.replace('/releases/latest','/releases/assets/42'),
   'curl -s "https://api.github.com/rate_limit?per_page=5"',
   "curl -s "+url+" | cut -c 1-8 fixture",
   "curl -s "+url+" | grep -F status fixture",
   command.replace(url,`"${url}?access_token=fixture"`),
   command.replace('-s ',"-s -H 'Authorization: Bearer fixture' "),
   command.replace('-s ',"-s -K fixture "),
   command.replace('-s ','-s -X POST '),
   command.replace('-s ','-s --data @private.txt '),
   command.replace('-s ','-sL '),
   command.replace('jq -r','jq --slurpfile private fixture -r'),
   `curl -s ${url} | jq -r 'include "private"; .'`,
   `curl -s ${url} | jq -r 'env'`,
   `curl -s ${url} | head -c 7 fixture`,
   `${pipeline} > fixture`,
   `${pipeline} && rm fixture`,
  ];
  for(const candidate of unsafe){
   assert.equal(diagnosticShell(candidate)?.publicGitHub,undefined,candidate);
   assert.notEqual(await policy(candidate),'allow',candidate);
   assert.equal(verifiableApprovalQuery(core,'bash',{...invocation,command:candidate}),false,candidate);
  }
 }finally{rmSync(workspace,{recursive:true,force:true});}
});

test('unverified public terminal requests return a replan result with no approval card',{skip:process.platform==='win32'},async()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'kteam-replan-query-')));
 const scopeRoot=join(root,'state'),workspace=join(root,'workspace');
 mkdirSync(scopeRoot);mkdirSync(workspace);
 let registry:any;
 try{
  const core=await sharedRuntime();
  const url='https://api.github.com/repos/example/project';
  const command=`for repo in example/project; do curl -s "https://api.github.com/repos/$repo" | jq '.open_issues_count'; done`;
  const draft=join(workspace,'draft.txt'),outside=join(root,'outside.txt');
  const recoverable=join(workspace,'old.txt');
  for(const path of [draft,outside,recoverable])writeFileSync(path,'fixture');
  let prompts=0;
  const errors:any[]=[];
  const h=await createHarness({workspace,unattended:true,recoveryReview:true,automationRun:'test-run',managedCreateWorkspace:workspace,
   scope:{root:scopeRoot,roomId:'fixture',botId:'fixture',profileRevision:1,bindingRevision:1,fingerprint:'fixture',managedWorkspace:true},
   signal:AbortSignal.timeout(10000),assertCurrent:async()=>{},onPrompt:async()=>{prompts++;return false;},onTool:event=>errors.push(event)});
  const pm=h.registryOptions.permissionManager;
  registry=new core.ToolRegistry(h.registryOptions,h.tools);
  assert.equal(await pm.check('web_fetch',{url:'https://api.github.com/rate_limit'}),'allow');
  assert.match(await registry.executeTool('bash',{command,workdir:workspace}),/automation_action_unverified/);
  assert.match(await registry.executeTool('bash',{command,workdir:workspace}),/automation_action_unverified/);
  assert.equal(errors.filter(event=>event.type==='tool_policy_deferred').length,1);
  assert.equal(prompts,0);
  assert.match(await registry.executeTool('write',{file_path:draft,content:'updated'},{toolInvocationId:'write'}),/已写入/);
  assert.equal(await pm.check('write',{file_path:outside,content:'out of scope'}),'deny');
  const result=await registry.executeTool('bash',{command:'rm -f -- old.txt',workdir:workspace});
  assert.match(result,/已移入 KTeam 文件恢复目录/);
  assert.equal(readFileSync(result.split('目录 ')[1]!.trim(),'utf8'),'fixture');
  assert.equal(existsSync(recoverable),false);
  mkdirSync(join(workspace,'old-folder'));
  assert.equal(await pm.check('bash',{command:'rm -rf -- old-folder',workdir:workspace}),'prompt');
  assert.equal(await pm.check('bash',{command:'rm -rf -- old-*',workdir:workspace}),'deny');
  assert.equal(await pm.check('bash',{command:'curl -s -X POST '+url,workdir:workspace}),'deny');
  assert.equal(await pm.check('bash',{command:'rm -rf -- '+root,workdir:workspace}),'deny');
  assert.equal(prompts,0);
 }finally{registry?.dispose();rmSync(root,{recursive:true,force:true});}
});

test('the real harness scopes minimal model probes to a configured endpoint and advertised model',{skip:process.platform==='win32'},async()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'kteam-model-probe-test-')));
 const workspace=join(root,'workspace'),destination='/tmp/kteam-model-probe-'+randomUUID()+'.json';
 const swapped=destination+'.swapped',privateFile=join(root,'private');
 const savedConfig=process.env.KTEAM_MODEL_CONFIG_DIR;
 mkdirSync(workspace);writeFileSync(privateFile,'private-fixture');process.env.KTEAM_MODEL_CONFIG_DIR=root;
 let posts=0,received:unknown,swapOutput=false;
 const server=createServer(async(request,response)=>{
  response.setHeader('Content-Type','application/json');
  if(request.url==='/v1/models'&&request.method==='GET'){response.end(JSON.stringify({data:[{id:'fixture'}]}));return;}
  if(request.url==='/v1/chat/completions'&&request.method==='POST'){
   posts++;
   let text='';for await(const chunk of request)text+=chunk;
   received=JSON.parse(text);
   if(swapOutput)symlinkSync(privateFile,swapped);
   response.end(JSON.stringify({choices:[{message:{content:'probe-ok'}}]}));return;
  }
  response.writeHead(404).end();
 });
 await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
 const url='http://127.0.0.1:'+(server.address() as {port:number}).port+'/v1';
 let registry:any,prompts=0;
 try{
  const core=await sharedRuntime(),config=await core.loadConfig();
  config.providers.probe={protocol:'openai_legacy',baseUrl:url,apiKey:''};
  writeFileSync(join(root,'config.json'),JSON.stringify(config));
  const harness=await createHarness({workspace,signal:AbortSignal.timeout(18000),assertCurrent:async()=>{},onPrompt:async()=>{prompts++;return false;}});
  registry=new core.ToolRegistry(harness.registryOptions,harness.tools);
  const body=JSON.stringify({model:'fixture',messages:[{role:'user',content:'hi'}],max_tokens:8});
  const command=`echo reachability; curl -s -o /dev/null -w "models HTTP %{http_code}\\n" --max-time 8 ${url}/models; curl -s --max-time 8 ${url}/models 2>&1 | head -c 1200; echo; curl -s --max-time 20 -o ${destination} -w "chat HTTP %{http_code}\\n" ${url}/chat/completions -H 'Content-Type: application/json' -d '${body}'; head -c 400 ${destination}`;
  const policy=(value:string)=>harness.registryOptions.permissionManager.check('bash',{command:value,workdir:workspace});
  assert.equal(await policy(command),'allow');
  assert.equal(readOnlyTerminalCommands(core,command),undefined);
  for(const unsafe of [command.replaceAll('127.0.0.1','127.0.0.2'),command.replace('"hi"','"upload this"'),command.replace('-d ','--upload-file '),command.replace('-H ','-L -H ')])
   assert.notEqual(await policy(unsafe),'allow');
  const unknown=await registry.executeTool('bash',{command:command.replace('"fixture"','"missing"'),workdir:workspace});
  assert.match(unknown,/不在服务列表中/);assert.equal(posts,0);
  const output=await registry.executeTool('bash',{command,workdir:workspace});
  assert.match(output,/models HTTP 200/);assert.match(output,/chat HTTP 200/);assert.match(output,/probe-ok/);
  assert.equal(prompts,0);
  assert.equal(posts,1);assert.deepEqual(received,JSON.parse(body));
  assert.notEqual(await policy(command),'allow','a later request may not overwrite a file');
  swapOutput=true;
  const raced=await registry.executeTool('bash',{command:command.replaceAll(destination,swapped),workdir:workspace});
  assert.match(raced,/Error \(exit 1\)/);assert.doesNotMatch(raced,/private-fixture/);assert.equal(prompts,0);
 }finally{
  registry?.dispose();
  server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));
  if(savedConfig===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=savedConfig;
  rmSync(destination,{force:true});rmSync(swapped,{force:true});rmSync(root,{recursive:true,force:true});
 }
});

test('read-only report pipelines project temporary data and list backups without approval',{skip:process.platform!=='darwin'},async()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'kteam-report-format-')));
 const reports='/tmp/kteam-groups-'+randomUUID()+'.txt',workspace=join(root,'workspace');
 const backups=join(root,'runtime','tools','yzj-cli','darwin-'+process.arch,'backups');
 const oldConfig=process.env.KTEAM_MODEL_CONFIG_DIR;
 mkdirSync(backups,{recursive:true});mkdirSync(workspace);
 writeFileSync(join(backups,'verified-old'),'fixture');writeFileSync(reports,'F_a | /Users/test/dependency | 21\nG_a | /Users/test/runtime | 42\n');
 process.env.KTEAM_MODEL_CONFIG_DIR=join(root,'runtime');
 let prompts=0,registry:any;
 try{
  const core=await sharedRuntime(),harness=await createHarness({workspace,signal:AbortSignal.timeout(12000),assertCurrent:async()=>{},onPrompt:async()=>{prompts++;return false;}});
  registry=new core.ToolRegistry(harness.registryOptions,harness.tools);
  const column=(group:string)=>'grep '+group+' '+reports+String.raw` | awk -F'|' '{printf "%s | %s\n", $2, $3}' | sed 's#/Users/test/#~/#' | sort`;
  const command=`echo 'F'; ${column("'^F_'")}; echo 'G'; ${column("'^G_'")}; ls -l '${backups}' 2>/dev/null | awk '{print $5, $9}'`;
  const input={command,workdir:workspace};
  assert.equal(await harness.registryOptions.permissionManager.check('bash',input),'allow');
  const output=await registry.executeTool('bash',input);
  assert.match(output,/~\/dependency.*21/);assert.match(output,/~\/runtime.*42/);assert.match(output,/7 verified-old/);
  assert.equal(prompts,0);
  for(const changed of [
   command.replace("{print $5, $9}","{print $5, $9 > \"out\"}"),
   command.replace("{print $5, $9}","{system(\"ls\")}"),
   command.replace("s#/Users/test/#~/#","s#/Users/test/#~/#w out"),
   command.replace("'^F_'","'-f'"),
   command.replace(reports,'/etc/passwd'),
  ]) assert.notEqual(await harness.registryOptions.permissionManager.check('bash',{...input,command:changed}),'allow');
 }finally{
  registry?.dispose();rmSync(reports,{force:true});rmSync(root,{recursive:true,force:true});
  if(oldConfig===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=oldConfig;
 }
});

test('launcher and temporary-file diagnostics use the actual permission manager and fixed commands',{skip:process.platform!=='darwin'},async()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'kteam-terminal-diagnostic-')));
 const oldHome=process.env.HOME,oldProfile=process.env.USERPROFILE,oldConfig=process.env.KTEAM_MODEL_CONFIG_DIR;
 const workspace=join(root,'workspace'),config=join(root,'.kteam','runtime');
 const runtime=join(config,'tools','yzj-cli','darwin-'+process.arch),launcher=join(runtime,'launchers','7ae9d1b6abdeab7d','yzj-cli');
 const localPkg=join(root,'.local/node/lib/node_modules/@yunzhijia/cli'),local=join(root,'.local/node/bin/yzj-cli');
 let registry:any;
 try{
  process.env.HOME=root;process.env.USERPROFILE=root;process.env.KTEAM_MODEL_CONFIG_DIR=config;
  process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
  for(const path of [workspace,join(runtime,'backups'),join(launcher,'..'),join(localPkg,'scripts'),join(local,'..')])mkdirSync(path,{recursive:true});
  writeFileSync(join(runtime,'yzj-cli'),'fixture native CLI');
  writeFileSync(launcher,'#!/bin/sh\nexec "'+runtime+'/yzj-cli" "$@"\n');
  writeFileSync(join(localPkg,'package.json'),JSON.stringify({name:'@yunzhijia/cli',version:'0.1.11-beta'}));
  writeFileSync(join(localPkg,'scripts/run.js'),'#!/bin/sh\nexit 23\n',{mode:0o755});
  symlinkSync('../lib/node_modules/@yunzhijia/cli/scripts/run.js',local);
  const tmpManifest=join(root,'update.json');writeFileSync(tmpManifest,'{"version":"fixture"}');
  const unknown=join(root,'yzj-cli');writeFileSync(unknown,'#!/bin/sh\nexit 97\n',{mode:0o755});
  let prompts=0;
  const harness=await createHarness({workspace,recoveryReview:true,signal:AbortSignal.timeout(15000),assertCurrent:async()=>{},onPrompt:async()=>{prompts++;return false;}});
  const core=await sharedRuntime();registry=new core.ToolRegistry(harness.registryOptions,harness.tools);
  const glob=join(runtime,'launchers','*','yzj-cli');
  const out=await Promise.all([
   'ls -la "'+runtime+'/backups/"; echo "launchers"; ls -la "'+runtime+'/launchers/"; ls -la "'+local+'"; "'+local+'" --version 2>&1 | head -3',
   'ls -la "'+join(launcher,'..')+'/"; file "'+join(launcher,'..')+'"/* 2>/dev/null | head; echo; stat -f \'%i %l %N\' "'+runtime+'/yzj-cli" "'+join(launcher,'..')+'"/* 2>/dev/null',
   'cat "'+launcher+'"; echo; grep -ho \'/[^"]*yzj-cli[^"]*\' '+glob+' 2>/dev/null | sort | uniq -c',
   'cat "'+tmpManifest+'"; file "'+unknown+'"; shasum -a 256 "'+unknown+'"',
   'D="'+runtime+'"\nls -l "$D/yzj-cli"; shasum -a 256 "$D/yzj-cli"; ls -l "$D/backups/"; ls -la "$D" | grep -c "yzj-cli.new" || true',
  ].map(async command=>{
   const input={command,workdir:workspace};
   assert.equal(await harness.registryOptions.permissionManager.check('bash',input),'allow',command);
   return registry.executeTool('bash',input);
  }));
  assert.match(out[0],/yzj-cli 0\.1\.11-beta/);
  assert.match(out[1],/shell script/i);
  assert.match(out[2],/1 .*\/yzj-cli/);
  assert.match(out[3],/{"version":"fixture"}/);
  assert.match(out[3],/[a-f0-9]{64}.*\/yzj-cli/);
  assert.match(out[4],/[a-f0-9]{64}.*\/yzj-cli/);
  assert.match(out[4],/\n0$/);
  assert.equal(prompts,0);
  const denied=[unknown+' --version 2>&1 | head -5','Y='+join(runtime,'yzj-cli')+'\n$Y whoami 2>&1 | head -20','Y='+unknown+'\n$Y --help','Y='+join(runtime,'yzj-cli')+'\n$Y im group recent 2>&1 | head -30','ls -l "'+join(root,'.kteam')+'"','file "'+join(runtime,'launchers','..','..','auth.json')+'"'];
  for(const command of denied)assert.notEqual(await harness.registryOptions.permissionManager.check('bash',{command,workdir:workspace}),'allow',command);
 }finally{
  registry?.dispose();
  if(oldHome===undefined)delete process.env.HOME;else process.env.HOME=oldHome;
  if(oldProfile===undefined)delete process.env.USERPROFILE;else process.env.USERPROFILE=oldProfile;
  if(oldConfig===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=oldConfig;
  rmSync(root,{recursive:true,force:true});
 }
});

test('anonymous curl GET is scoped to a new temporary file and excludes other curl modes',{skip:process.platform==='win32'},()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'kteam-terminal-download-')));
 try{
  const command='cd "'+root+'" && curl -sSL -o artifact.pak -w \'http=%{http_code} size=%{size_download} type=%{content_type}\\n\' "https://example.com/artifact.pak" 2>&1 | tail -3; file "'+join(root,'artifact.pak')+'"; ls -l "'+join(root,'artifact.pak')+'"';
  const plan=diagnosticShell(command)!;
  assert.equal(plan.download,true);
  const prepared=prepareDiagnosticShell(plan,root,root,()=>true);
  assert.equal(prepared?.touched.get(join(root,'artifact.pak')),'write');
  assert.match(prepared?.command??'',/fs\.link/);
  for(const invalid of [
   command.replace('-sSL','-sSL -H "Authorization: fixture"'),
   command.replace('-sSL','-sSL -X POST'),
   command.replace('-sSL','-sSL -T file'),
   command.replace('-sSL','-sSL --config file'),
   command.replace('artifact.pak" 2>&1','artifact.pak?token=secret" 2>&1'),
   command.replace('-sSL','-sSL -K file'),
  ])assert.equal(diagnosticShell(invalid),undefined,invalid);
  writeFileSync(join(root,'artifact.pak'),'preserve');
  assert.equal(prepareDiagnosticShell(plan,root,root,()=>true),undefined);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('a literal CLI alias only expands at the command position for fixed diagnostic arguments',{skip:process.platform==='win32'},()=>{
 const path='/fixture/runtime/tools/yzj-cli/darwin-arm64/yzj-cli';
 const command='Y='+path+'\necho "=== whoami ==="; $Y whoami 2>&1 | head -20\necho; echo "=== help ==="; "$Y" --help 2>&1 | head -25';
 const plan=diagnosticShell(command);
 assert.equal(plan?.download,false);
 assert.deepEqual(plan?.stages.filter(stage=>stage.words[0]?.value===path).map(stage=>stage.words[1]?.value),['whoami','--help']);
 for(const invalid of [
  command.replace('$Y whoami','$Y update'),
  command.replace('$Y whoami','$Y whoami --endpoint https://example.com'),
  command.replace('$Y whoami','$Q whoami'),
  command.replace('echo "=== whoami ==="','echo "$Y"'),
  command.replace('Y='+path,'Y=$(which yzj-cli)'),
  command.replace('Y='+path,'Y='+path+'; Y=/tmp/yzj-cli'),
  command.replace('Y='+path,'PATH='+path).replaceAll('$Y','$PATH'),
 ])assert.equal(diagnosticShell(invalid),undefined,invalid);
});

test('literal directory aliases expand only as inspected paths and support a count from stdin',{skip:process.platform==='win32'},()=>{
 const root='/fixture/runtime/tools/yzj-cli/darwin-arm64';
 const request='D='+root+'\necho "current"; ls -l "$D/yzj-cli"; shasum -a 256 "$D/yzj-cli"\necho "version"; "$D/yzj-cli" --version\necho "backup"; ls -l "$D/backups/"\necho "temporary"; ls -la "$D" | grep -c "yzj-cli.new" || true';
 const plan=diagnosticShell(request);
 assert.equal(plan?.download,false);
 assert.deepEqual(plan?.stages.filter(stage=>stage.words[0]?.value==='ls').map(stage=>stage.words.at(-1)?.value),[root+'/yzj-cli',root+'/backups/',root]);
 assert(plan?.stages.some(stage=>stage.words[0]?.value===root+'/yzj-cli'&&stage.words[1]?.value==='--version'));
 for(const invalid of [
  request.replace('grep -c "yzj-cli.new"','grep -c "$D"'),
  request.replace('"$D/yzj-cli" --version','"$D/yzj-cli" update'),
  request.replace('echo "current"','echo "$D"'),
  request.replace('ls -l "$D/backups/"','ls -l "$X/backups/"'),
  request.replace('|| true','|| true "$D"'),
  request.replace('D='+root,'D='+root+'; D=/tmp'),
 ])assert.equal(diagnosticShell(invalid),undefined,invalid);
});

test('signed connector help accepts documented command groups and a literal sed line range',{skip:process.platform==='win32'},()=>{
 const path='/fixture/runtime/tools/yzj-cli/darwin-arm64/yzj-cli';
 const command='Y='+path+'\necho "=== whoami ==="; $Y whoami 2>&1 | head -12\necho; echo "=== im ==="; $Y im --help 2>&1 | sed -n \'1,25p\'';
 const plan=diagnosticShell(command);
 assert.equal(plan?.download,false);
 assert(plan?.stages.some(stage=>stage.words.map(word=>word.value).join(' ')===path+' im --help'));
 assert(plan?.stages.some(stage=>stage.words.map(word=>word.value).join(' ')==='sed -n 1,25p'));
 assert(diagnosticShell(command.replace('im --help','im group.members --help')));
 for(const invalid of [
  command.replace('im --help','im message send'),
  command.replace('im --help','im --endpoint https://example.com --help'),
  command.replace('im --help','unknown --help'),
  command.replace('1,25p','1w result'),
  command.replace('1,25p','1e touch out'),
  command+' /etc/hosts',
 ])assert.equal(diagnosticShell(invalid),undefined,invalid);
});

test('connector help and current account alias use the read-only route with a literal directory change',{skip:process.platform==='win32'},async()=>{
 const home=realpathSync(homedir());
 const prefix=`cd "${home}" && yzj-cli `;
 const command=prefix+'skills list 2>&1 | head -60';
 const plan=diagnosticShell(command);
 assert.equal(plan?.enterprise,false);
 assert.deepEqual(plan?.stages.map(stage=>stage.words.map(word=>word.value)),[
  ['cd',home],['yzj-cli','skills','list'],['head','-60'],
 ]);
 const core=await sharedRuntime();
 const reviewable=(command:string)=>verifiableApprovalQuery(core,'bash',{command,workdir:home});
 assert.equal(reviewable(command),true);
 for(const query of ['skills read','skills read im','skills read im/workflows','contact me',
  'contact me 2>&1 | head -30 && echo recent && yzj-cli im group recent --limit 20 --page 1 2>&1 | head -120']){
  assert.equal(diagnosticShell(prefix+query)?.enterprise,false,query);
  assert.equal(reviewable(prefix+query),true,query);
 }
 for(const action of ['skills install','skills list --profile alternate','skills list --endpoint https://fixture.invalid',
  'skills list > output','skills list && touch output','skills list | head -60 > /etc/hosts',
  'skills read ../private','skills read /etc/hosts','skills read im --endpoint https://fixture.invalid',
  'skills read im extra','contact me --debug','contact me --profile alternate','contact me && yzj-cli im message send']){
  const candidate=prefix+action;
  assert.equal(diagnosticShell(candidate),undefined,candidate);
  assert.equal(reviewable(candidate),false,candidate);
 }
});

test('a connector read inside shell control flow replans without asking for approval',{skip:process.platform==='win32'},async()=>{
 const workspace=realpathSync(mkdtempSync(join(tmpdir(),'kteam-connector-replan-')));
 let registry:any;
 try{
  const command=`cd "${realpathSync(homedir())}" && for k in "产品" "竞品" "KT"; do echo "=== $k ==="; yzj-cli im group search --keyword "$k" 2>&1 | head -40; done`;
  assert.equal(diagnosticShell(command),undefined);
  assert.equal(terminalEnterpriseReadRequest(command),true);
  assert.equal(terminalEnterpriseReadRequest("echo 'yzj-cli im group search --keyword product'"),false);
  assert.equal(terminalEnterpriseReadRequest('yzj-cli im message send --group-id fixture'),false);
  assert.equal(terminalEnterpriseReadRequest("true; value=$(yzj-cli im group search --keyword fixture)"),true);
  let prompts=0;
  const harness=await createHarness({workspace,enterpriseAccountReads:true,recoveryReview:true,
   signal:AbortSignal.timeout(10000),assertCurrent:async()=>{},onPrompt:async()=>{prompts++;return false;}});
  const core=await sharedRuntime();
  registry=new core.ToolRegistry(harness.registryOptions,harness.tools);
  assert.match(await registry.executeTool('bash',{command,workdir:workspace}),/automation_action_unverified/);
  assert.equal(prompts,0);
 }finally{registry?.dispose();rmSync(workspace,{recursive:true,force:true});}
});

test('recent groups uses the managed CLI read path and accepts only bounded pagination',{skip:process.platform==='win32'},()=>{
 const path='/fixture/runtime/tools/yzj-cli/darwin-arm64/yzj-cli';
 const command='Y='+path+'\n$Y im group recent 2>&1 | head -30';
 const sequence=(request:string)=>diagnosticShell(request)?.stages[0]?.words.map(word=>word.value);
 assert.deepEqual(sequence(command),[path,'im','group','recent']);
 assert.deepEqual(sequence(command.replace('im group recent','chat group recent --page 2 --limit 20')),
  [path,'chat','group','recent','--page','2','--limit','20']);
 for(const invalid of [
  command.replace('group recent','group create'),
  command.replace('group recent','message send'),
  command.replace('recent','recent --endpoint https://example.com'),
  command.replace('recent','recent --profile another'),
  command.replace('recent','recent --jq .'),
  command.replace('recent','recent --debug'),
  command.replace('recent','recent --page 1 --page 2'),
  command.replace('recent','recent --limit 101'),
  command.replace('recent','recent --limit -1'),
  command.replace('recent','recent --page'),
 ])assert.equal(diagnosticShell(invalid),undefined,invalid);
});

test('an account lookup uses the signed connector path and excludes writes or account overrides',{skip:process.platform==='win32'},async()=>{
 const exact="Y=/Users/fixture/.kteam/runtime/tools/yzj-cli/darwin-arm64/yzj-cli; $Y approval flow list --type todo --limit 50 2>&1 | head -120";
 assert.equal(diagnosticShell(exact)?.enterprise,true);
 for(const command of [
  'yzj-cli approval flow list --type myflow --page 2 --start 2026-12-01',
  "yzj-cli approval flow get --form-def-id definition --form-inst-id record --jq '.data.formStatus'",
  'yzj-cli contact user search --keyword 测试',
  'yzj-cli doc get --id doc-1',
  'yzj-cli chat message list --group-id group-1 --limit 20',
 ])assert.equal(diagnosticShell(command)?.enterprise,true,command);
 for(const command of [
  exact.replace('--type todo','--endpoint https://fixture.invalid'),exact.replace('--type todo','--profile alternate'),
  exact.replace('--limit 50','--limit 1000'),exact.replace('--limit 50','--debug'),
  exact.replace('--limit 50',"--jq 'include \"private\"; .'"),
  exact.replace('--limit 50','--output private.json'),exact+'; rm draft',
  "yzj-cli approval flow list --jq 'env'",
  'yzj-cli approval flow get --form-def-id definition',
  'yzj-cli im message send --group-id group-1',
 ])assert.equal(diagnosticShell(command)?.enterprise,undefined,command);
 const approve=(id:string)=>'yzj-cli approval flow approve --form-def-id def --form-inst-id '+id+' --flow-inst-id flow-'+id+' --yes';
 const batch=approve('one')+' && '+approve('two');
 assert.deepEqual(enterpriseApprovalTargets(batch),['one','two']);
 assert.equal(enterpriseApprovalTargets(approve('one')+' && '+approve('one')),undefined);
 assert.equal(enterpriseApprovalTargets(batch+'; rm draft'),undefined);
 assert.equal(enterpriseApprovalTargets(batch+' --profile alternate'),undefined);
 const workspace=realpathSync(mkdtempSync(join(tmpdir(),'kteam-enterprise-policy-')));
 try{
  const context={workspace,signal:AbortSignal.timeout(10000),assertCurrent:async()=>{}};
  const check=async(extra:Partial<Parameters<typeof createHarness>[0]>,command:string)=>
   (await createHarness({...context,...extra})).registryOptions.permissionManager.check('bash',{command,workdir:workspace});
  assert.equal(await check({},exact),'deny');
  assert.equal(await check({enterpriseAccountReads:true,discussionOnly:true},exact),'deny');
  assert.equal(await check({enterpriseAccountReads:true},batch),'prompt');
  assert.equal(await check({enterpriseAccountReads:true,unattended:true},batch),'deny');
  const mixed=exact.split(' 2>&1')[0]+String.raw` 2>/dev/null | jq -r '.data.list[] | [.createTime, .creatorName] | @tsv' | sort -n | awk '{cmd="date -r "int($1/1000); cmd|getline d; close(cmd); print d}'`;
  assert.equal(diagnosticShell(mixed),undefined);
  const permission=(await createHarness({...context,enterpriseAccountReads:true})).registryOptions.permissionManager;
  const inputs={command:mixed,workdir:workspace};
  assert.equal(await permission.check('bash',inputs),'deny');
  assert.match(permission.denialMessage('bash',inputs)??'',/max_chars/);
  assert.equal(diagnosticShell("yzj-cli approval flow list --jq '[.data.list[] | [.createTime,.creatorName,.title]]'")?.enterprise,true);
 }finally{rmSync(workspace,{recursive:true,force:true});}
});

test('PATH diagnostics only expose the effective PATH through a scoped pipeline',{skip:process.platform==='win32'},async()=>{
 const command='ls -l file; echo "$PATH" | tr \':\' \'\\n\' | grep -n \'kteam\\|node/bin\'';
 const plan=diagnosticShell(command);
 assert(plan);
 assert.deepEqual(plan.stages.map(stage=>stage.words[0]?.value),['ls','echo','tr','grep']);
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 const core=await sharedRuntime();
 assert.equal(core.classifyBashCommand(command).reason,'pipe to interpreter');
 assert(readOnlyTerminalCommands(core,command));
 for(const invalid of [command.replace('$PATH','$TOKEN'),command.replace('tr \':\' \'\\n\'','tr "$TOKEN" \'\\n\''),command.replace('grep -n','grep -n -r')])
  assert.equal(diagnosticShell(invalid),undefined);
});

test('scheduled clock checks compose with bare managed CLI queries and extended stdout filtering',{skip:process.platform==='win32'},()=>{
 const command='echo "本机时间: $(date \'+%Y-%m-%d %H:%M:%S %Z (%z)\')"; echo "UTC: $(date -u \'+%H:%M:%S\')"; yzj-cli im group recent 2>&1 | head -6';
 const plan=diagnosticShell(command);
 assert(plan);
 assert.equal(plan.download,false);
 assert.deepEqual(plan.stages[2]?.words.map(word=>word.value),['yzj-cli','im','group','recent']);
 assert(diagnosticShell('yzj-cli --version; yzj-cli whoami 2>&1 | grep -E \'"name"|"expiresAt"|"success"\''));
 for(const unsafe of [
  command.replace("date -u '+%H:%M:%S'","date -u 12020956"),
  command.replace("date -u '+%H:%M:%S'","cat /etc/hosts"),
  command.replace("im group recent","im message send"),
  'yzj-cli whoami | grep -E "success" /etc/hosts',
 ])assert.equal(diagnosticShell(unsafe),undefined,unsafe);
});

test('checking installed commands and the Applications directory is read-only, including during recovery',{skip:process.platform!=='darwin'},async()=>{
 const workspace=realpathSync(mkdtempSync(join(tmpdir(),'kteam-command-discovery-')));
 let registry:any;
 try{
  const command='command -v kteam; command -v kteam-cli; ls /Applications | head -5';
  const harness=await createHarness({workspace,recoveryReview:true,signal:AbortSignal.timeout(10000),assertCurrent:async()=>{}});
  const core=await sharedRuntime();
  const invocation={command,workdir:workspace};
  assert.equal(verifiableApprovalQuery(core,'bash',invocation),true);
  assert.equal(await harness.registryOptions.permissionManager.check('bash',invocation),'allow');
  assert.equal(await harness.registryOptions.permissionManager.check('bash',{command:'command -v ls',workdir:workspace}),'allow');
  registry=new core.ToolRegistry(harness.registryOptions,harness.tools);
  const result=await registry.executeTool('bash',{command:command.replace('command -v kteam;','command -v ls;'),workdir:workspace});
  assert.match(result,/\/bin\/ls/);
  const denied=(path:string)=>path!=='/Applications';
  assert.equal(prepareDiagnosticShell(diagnosticShell(command)!,workspace,workspace,denied),undefined);
  for(const command of ['command kteam','command -p -v kteam','command -v "$(touch fixture)"',
   'command -v kteam; ls -R /Applications','command -v kteam; cat /Applications/KTeam.app/Contents/Info.plist',
   'command -v kteam > fixture','command -v kteam; ls /Applications | head -5 && touch fixture'])
   assert.notEqual(await harness.registryOptions.permissionManager.check('bash',{command,workdir:workspace}),'allow',command);
 }finally{registry?.dispose();rmSync(workspace,{recursive:true,force:true});}
});

test('PATH lookup and filtering are one literal read-only diagnostic',{skip:process.platform==='win32'},async()=>{
 const command=String.raw`echo '=== PATH 解析顺序 ==='; which -a yzj-cli 2>/dev/null; echo; echo '=== type ==='; type -a yzj-cli 2>/dev/null; echo; echo '=== PATH 中相关目录 ==='; echo "$PATH" | tr ':' '\n' | grep -n 'yzj\|kteam\|node/bin\|homebrew\|\.local'`;
 const plan=diagnosticShell(command);
 assert(plan);
 const cwd=realpathSync(process.cwd()),compiled=prepareDiagnosticShell(plan,cwd,cwd,()=>true);
 assert(compiled);
 assert.match(compiled.command,/\/usr\/bin\/which -a 'yzj-cli'/);
 assert.match(compiled.command,/builtin type -a/);
 const core=await sharedRuntime();
 assert(readOnlyTerminalCommands(core,command));
 for(const unsafe of [command.replace('which -a yzj-cli','which -a "$TOKEN"'),command.replace('type -a yzj-cli','type -a /tmp/anything'),command.replace('grep -n','grep -n -r')])
  assert.equal(diagnosticShell(unsafe),undefined,unsafe);
});

test('the media capability check runs without a directory approval or executing a workspace binary',{skip:process.platform!=='darwin'},async()=>{
 const workspace=realpathSync(mkdtempSync(join(tmpdir(),'kteam-media-probe-')));
 let registry:any;
 try{
  const marker=join(workspace,'unexpected-execution');
  writeFileSync(join(workspace,'ffmpeg'),'#!/bin/sh\ntouch "'+marker+'"\n',{mode:0o700});
  const command='which ffmpeg ffprobe 2>&1; echo "---VER---"; ffmpeg -version 2>&1 | head -3; echo "---ARCH---"; uname -m; sw_vers 2>&1';
  const core=await sharedRuntime();
  const harness=await createHarness({workspace,recoveryReview:true,signal:AbortSignal.timeout(10000),assertCurrent:async()=>{}});
  assert(verifiableApprovalQuery(core,'bash',{command,workdir:workspace}));
  assert.equal(await harness.registryOptions.permissionManager.check('bash',{command,workdir:workspace}),'allow');
  registry=new core.ToolRegistry(harness.registryOptions,harness.tools);
  assert.match(await registry.executeTool('bash',{command,workdir:workspace}),/---ARCH---\s+(?:arm64|x86_64)\s+ProductName:/);
  assert.equal(existsSync(marker),false);
  for(const unsafe of [command.replace('ffmpeg -version','ffmpeg -i input.mp4 output.mp4'),command+'; touch output',
   command.replace('which ffmpeg ffprobe','which ./ffmpeg'),command.replace('ffmpeg -version','./ffmpeg -version')])
   assert.notEqual(await harness.registryOptions.permissionManager.check('bash',{command:unsafe,workdir:workspace}),'allow',unsafe);
 }finally{registry?.dispose();rmSync(workspace,{recursive:true,force:true});}
});

test('two fixed aliases and a specific app version plist read keep all operations in one diagnosis',{skip:process.platform==='win32'},()=>{
 const app='/fixture/KTeam.app/Contents',a=app+'/Resources/yzj-cli/package/bin/yzj-cli',b=app+'/Resources/app.asar.unpacked/node_modules/@yunzhijia/cli/bin/yzj-cli';
 const command='A='+a+'\nB='+b+'\nfile -b "$A"; shasum -a 256 "$A"; "$A" --version 2>&1 | head -2\nshasum -a 256 "$B"; "$B" --version 2>&1 | head -2\ndefaults read '+app+'/Info.plist CFBundleShortVersionString 2>/dev/null; ls -ld /fixture/KTeam.app';
 const plan=diagnosticShell(command);
 assert(plan);
 assert.deepEqual(plan.stages.filter(stage=>stage.words[1]?.value==='--version').map(stage=>stage.words[0]?.value),[a,b]);
 assert.equal(diagnosticShell(command.replace('defaults read','defaults write')),undefined);
 assert.equal(diagnosticShell(command.replace('CFBundleShortVersionString','SecretKey')),undefined);
});
