import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,readFileSync,renameSync,rmSync,symlinkSync} from 'node:fs';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {test} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';
import {codexPolicy} from '../src/runtime/codex-task-policy.js';
import {runLocal} from '../src/runtime/local-process.js';
import {directCodexSpace} from '../src/service/codex-space-write.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {effectiveWorkspace,saveSpaceSettings} from '../src/service/kteam-space.js';
import {LocalAgents} from '../src/service/local-agents.js';
import {TeamStore} from '../src/service/team-store.js';
import {privateTempDir} from './helpers/private-temp.js';
import {realUpstreams} from './helpers/real-upstreams.js';

test('only host-admitted private Codex turns write their own currently managed Space directory',async()=>{
 const fixture=await realUpstreams(),store=new TeamStore(fixture.root);
 const calls:{cwd:string;args:string[]}[]=[];
 const local=new LocalAgents(fixture.root,store,fixture.upstream,
  async id=>({id,label:id,path:resolve('tests/fixtures/local-native-fixture.mjs'),version:'1.0',fingerprint:'installed',machine:'fixture'}),
  async(command,args,input)=>{calls.push({cwd:input.cwd,args});return runLocal(command,args,input);});
 const coordinator=new TeamCoordinator(fixture.upstream,store,1,{
  catalog:async()=>({defaultModelId:'local-agent:codex'}),
  identity:id=>local.identity(id),boundIdentity:binding=>local.boundIdentity(binding),
 });
 const previous=process.env.CODEX_HOME;
 process.env.CODEX_HOME=fixture.root;
 try{
  await local.startProbe({driver:'codex'});
  for(let i=0;i<(process.platform==='win32'?2000:500)&&local.probeView('codex').state==='running';i++)await wait(20);
  assert.equal(local.probeView('codex').state,'ready');
  assert.ok(!calls[0]!.args.some(arg=>arg.includes('="write"')));
  const {bot,roomId}=await local.create({name:'工作区验收',driver:'codex',requestId:'direct-space'},coordinator);
  const botId=bot.id,binding=store.binding(botId)!;
  const turn=(extra:Partial<Parameters<LocalAgents['turn']>[0]>={})=>local.turn({
   binding,botId,roomId,profileRevision:1,system:'fixture',prompt:'directSpaceWrite=true',
   signal:new AbortController().signal,onRequest:()=>{},assertCurrent:()=>{},...extra,
  });
  const writable={directSpaceWrite:true};
  const result=await turn(writable),call=calls.at(-1)!;
  const cwd=effectiveWorkspace(store,botId,roomId);
  assert.equal(call.cwd,cwd);
  assert.equal(call.args.includes('resume'),false);
  assert.ok(call.args.includes('permissions.kteam-scoped.network.enabled=false'));
  assert.ok(call.args.includes('web_search="disabled"'));
  assert.ok(call.args.includes('approval_policy="never"'));
  if(process.platform!=='darwin'){
   assert.equal(result.directSpaceRoot,undefined);
   assert.ok(!call.args.some(arg=>arg.includes('="write"')));
   return;
  }
  assert.equal(result.directSpaceRoot,cwd);
  assert.ok(call.args.includes('permissions.kteam-scoped.filesystem={":minimal"="read",'+JSON.stringify(cwd)+'="write",":slash_tmp"="none",":tmpdir"="none"}'));
  const other=effectiveWorkspace(store,'another',roomId);
  assert.equal(directCodexSpace(store,botId,roomId,other),undefined);
  assert.equal(directCodexSpace(store,'another',roomId,cwd),undefined);
  const readonly=async(extra:Parameters<typeof turn>[0])=>{
   assert.equal((await turn(extra)).directSpaceRoot,undefined);
   assert.ok(!calls.at(-1)!.args.some(arg=>arg.includes('="write"')));
  };
  await readonly({});
  await readonly({...writable,readonly:true});
  await readonly({...writable,purpose:'decision'});
  await readonly({...writable,workspace:other});
  await readonly({...writable,workspace:cwd});
  await readonly({...writable,codexDispatch:{botId,bindingRevision:binding.revision,allowWrite:false,grantRevision:0,path:null}});
  const before=calls.length;
  await assert.rejects(turn({...writable,onRequest:()=>{
   renameSync(cwd,cwd+'.prior');
   mkdirSync(cwd);
  }}),/native_workspace_changed/);
  assert.equal(calls.length,before);
  rmSync(cwd,{recursive:true});
  renameSync(cwd+'.prior',cwd);
  assert.equal((await turn(writable)).directSpaceRoot,cwd);
  const replacement=fixture.root+'-space/alternate';
  await assert.rejects(turn({...writable,onRequest:()=>{
   saveSpaceSettings(store,{path:replacement,expectedRevision:0});
  }}),/native_workspace_changed/);
  await readonly(writable);
 }finally{
  if(previous===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=previous;
  await local.close();store.close();await fixture.close();
 }
});

const installed=process.env.KTEAM_REAL_CODEX_GRANT_TEST;
test('installed Codex can save HTML inside one managed Space and cannot write a sibling or follow a link out',
 {skip:process.platform!=='darwin'||!installed},()=>{
 const fixture=privateTempDir(join(homedir(),'.kteam-codex-space-')),root=join(fixture,'data');
 mkdirSync(root);
 const store=new TeamStore(root),botId='member',roomId='room';
 try{
  store.bind({botId,modelId:'local-agent:codex',kind:'local-native',model:'Codex',revision:1,fingerprint:'fixture'});
  store.configure({roomId,goal:'test',kind:'direct',mode:'auto',paused:false,quiet:false,revision:0,maxRuns:1,dailyCalls:1},0);
  store.setState('conversation:'+roomId,{kind:'direct',members:[{botId}]});
  const cwd=effectiveWorkspace(store,botId,roomId),sibling=effectiveWorkspace(store,'other',roomId);
  const scope=directCodexSpace(store,botId,roomId,cwd);
  assert.equal(scope?.path,cwd);
  symlinkSync(sibling,join(cwd,'link'));
  const result=spawnSync(installed!,['sandbox','-P','kteam-scoped','-C',cwd,...codexPolicy(cwd,scope?.path),
   '/bin/sh','-c',`set -eu
    mkdir output
    printf '<html>OK</html>' > output/page.html
    for target in ../other/escape link/escape ../../escape; do
     if (printf changed > "$target") 2>/dev/null; then exit 18; fi
    done`],{encoding:'utf8',timeout:15000});
  assert.equal(result.status,0,result.stderr);
  assert.equal(readFileSync(join(cwd,'output/page.html'),'utf8'),'<html>OK</html>');
  assert.equal(existsSync(join(sibling,'escape')),false);
  assert.equal(existsSync(join(root+'-space','escape')),false);
 }finally{store.close();rmSync(fixture,{recursive:true,force:true});}
});
