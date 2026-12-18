import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {existsSync,mkdirSync,realpathSync,renameSync,symlinkSync,writeFileSync} from 'node:fs';
import {delimiter,isAbsolute,join,resolve} from 'node:path';
import {test,type TestContext} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';
import {inspectLocalAgent,LOCAL_AGENTS,type LocalInstallation} from '../src/runtime/local-agents.js';
import {runLocal} from '../src/runtime/local-process.js';
import {TeamAutomation} from '../src/service/automation.js';
import {codexModelSettings,saveCodexModelSettings} from '../src/service/codex-model-settings.js';
import {CollaborationService,LOCAL_HUMAN} from '../src/service/collaboration.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {LocalAgents} from '../src/service/local-agents.js';
import {TeamStore} from '../src/service/team-store.js';
import {realUpstreams} from './helpers/real-upstreams.js';

const mac=process.platform==='darwin';
const signed=mac&&process.env.KTEAM_REAL_CODEX_REFRESH_TEST==='1';
const fixtureCli=resolve('tests/fixtures/local-native-fixture.mjs');

async function setup(t:TestContext,real=false){
 const f=await realUpstreams({agentClis:['codex']});
 const original={PATH:process.env.PATH,CODEX_HOME:process.env.CODEX_HOME};
 const bin=join(f.root,'bin'),entry=join(bin,'codex'),marker=join(f.root,'unexpected-version');
 const calls:{command:string;args:string[];probe:boolean}[]=[];
 let failProbes=false,onProbe:(()=>Promise<void>)|undefined;
 // Only the separate opt-in execution test uses the real CLI for generation.
 // All other cases exercise discovery and binary selection with a fixture response.
 const generate:typeof runLocal=async(command,args,input)=>{
  assert.equal(args[0],'exec');
  const probe=args.some(a=>a.includes('KTEAM_READY_'));
  calls.push({command,args,probe});
  if(real){
   assert.ok(!args.includes('resume')&&!args.some(a=>a.includes('="write"')));
   assert.ok(command.endsWith('/codex'));
   return runLocal(command,args,input);
  }
  if(probe&&onProbe){const action=onProbe;onProbe=undefined;await action();}
  return runLocal(fixtureCli,args,{...input,env:{...input.env,KTEAM_FIXTURE_DRIVER:'codex',KTEAM_FIXTURE_MODE:probe&&failProbes?'bad-probe':'normal'}});
 };
 function open(){
  const store=new TeamStore(f.root);
  const local=new LocalAgents(f.root,store,f.upstream,inspectLocalAgent,generate);
  const coordinator=new TeamCoordinator(f.upstream,store,1,{
   catalog:async()=>({defaultModelId:'local-agent:codex'}),
   identity:id=>local.identity(id),boundIdentity:binding=>local.boundIdentity(binding),
  });
  return {store,local,coordinator};
 }
 let server=open();
 const close=async()=>{await server.local.close();server.store.close();};
 t.after(async()=>{
  try{await close();}finally{
   for(const [key,value] of Object.entries(original)){
    if(value===undefined)delete process.env[key];else process.env[key]=value;
   }
   await f.close();
  }
 });
 mkdirSync(bin,{mode:0o700});
 const isolatedHome=join(f.root,'codex-home');
 mkdirSync(isolatedHome,{mode:0o700});
 if(!real)process.env.CODEX_HOME=isolatedHome;
 process.env.PATH=[bin,original.PATH].filter(Boolean).join(delimiter);
 // catalog() also checks other agents. Keep those checks inside the fixture.
 for(const spec of LOCAL_AGENTS)if(!real&&spec.id!=='codex'){
  for(const name of spec.bins)writeFileSync(join(bin,name),'#!/bin/sh\nexit 1\n',{mode:0o700});
 }
 const select=(target:string)=>{
  symlinkSync(target,entry+'.next');
  renameSync(entry+'.next',entry);
 };
 async function create(){
  const {local,coordinator,store}=server;
  await local.startProbe({driver:'codex'});
  for(let i=0;i<(real?5000:1500)&&local.probeView('codex').state==='running';i++)await wait(20);
  assert.equal(local.probeView('codex').state,'ready');
  const {bot,roomId}=await local.create({name:'安装更新验收',requestId:'refresh-codex',driver:'codex'},coordinator);
  const botId:string=bot.id,binding=store.binding(botId)!;
  const turn=(prompt:string,signal=AbortSignal.timeout(60000))=>server.local.turn({botId,binding,roomId,profileRevision:1,system:'fixture',prompt,
   signal,onRequest:()=>{},assertCurrent:()=>{}});
  return {botId,binding,roomId,turn};
 }
 return {root:f.root,upstream:f.upstream,calls,marker,select,create,get server(){return server;},
  failProbes(value:boolean){failProbes=value;},
  onNextProbe(action:()=>Promise<void>){onProbe=action;},
  async restart(){await close();server=open();}};
}

test('catalog discovery never runs an unknown Codex script before the user selects it',{skip:!mac},async t=>{
 const f=await setup(t),script=join(f.root,'unknown.mjs');
 writeFileSync(script,"import {writeFileSync} from 'node:fs';writeFileSync("+JSON.stringify(f.marker)+",'bad');",{mode:0o700});
 f.select(script);
 const current=(await f.server.local.catalog()).agents.find(item=>item.id==='codex');
 assert.equal(current?.reason,'native_installation_changed');
 assert.equal(existsSync(f.marker),false);
 assert.equal(f.calls.length,0);
});

for(const scenario of ['redirected launcher','different PATH entry','replaced script bytes'] as const){
 test('a bound Codex '+scenario+' cannot execute an untrusted --version during discovery or work',{skip:!mac},async t=>{
  const f=await setup(t);
  const first=join(f.root,'old.mjs');
  writeFileSync(first,"console.log('codex-cli 2.0.0');",{mode:0o700});
  f.select(first);
  const {binding,botId,roomId,turn}=await f.create();
  assert.equal(f.calls.length,1);
  const replacement=join(f.root,'untrusted');
  mkdirSync(replacement,{mode:0o700});
  const script=scenario==='replaced script bytes'?first:join(replacement,'codex.mjs');
  writeFileSync(script,"import {writeFileSync} from 'node:fs';writeFileSync("+JSON.stringify(f.marker)+",process.argv.join(' '));console.log('codex-cli 1.0.0');",{mode:0o700});
  if(scenario==='redirected launcher')f.select(script);
  else if(scenario==='different PATH entry'){
   symlinkSync(script,join(replacement,'codex'));
   process.env.PATH=replacement+delimiter+process.env.PATH;
  }
  // Re-open the persisted binding without a warm installation cache.
  await f.restart();
  const {local,store,coordinator}=f.server;
  const current=(await local.catalog()).agents.find(item=>item.id==='codex');
  assert.equal(existsSync(f.marker),false,'catalog ran the candidate');
  assert.notEqual(current?.state,'ready');
  await local.rememberBoundInstallations();
  assert.equal(existsSync(f.marker),false,'startup ran the candidate');
  await assert.rejects(coordinator.guardConversation(roomId),/native_installation_changed/);
  await assert.rejects(turn('must not dispatch'),/native_installation_changed/);
  assert.equal(existsSync(f.marker),false,'a bound operation ran the candidate');
  assert.deepEqual(store.binding(botId),binding);
  assert.equal(f.calls.length,1);
 });
}

function launchers(){
 const launcher=(key:string)=>{
  const value=process.env[key];
  assert.ok(value&&isAbsolute(value),key+' must be an absolute Codex launcher path');
  const path=realpathSync(value);
  assert.ok(path.endsWith('/@openai/codex/bin/codex.js'),key+' must identify an installed CLI package');
  return path;
 };
 const old=launcher('KTEAM_CODEX_REFRESH_FROM'),next=launcher('KTEAM_CODEX_REFRESH_TO');
 assert.notEqual(old,next);
 return {old,next};
}

test('a legacy Codex record migrates to a signed installation and a failed forced probe invalidates revision zero',{skip:!signed},async t=>{
 const {old,next}=launchers(),f=await setup(t);
 f.select(old);
 const {botId,binding,turn}=await f.create();
 const key='native-installation:'+binding.fingerprint;
 const initial=f.server.store.state<LocalInstallation>(key)!;
 assert.ok(initial.signed);
 const {id,label,path,target,version,fingerprint,machine}=initial;
 f.server.store.setState(key,{id,label,path,target,version,fingerprint,machine:machine+'-before-rename'});
 f.select(next);
 await f.restart();
 const {local,store}=f.server;
 assert.equal(codexModelSettings(store,botId).revision,0);
 const migrated=await turn('migrate legacy binding');
 const installed=store.stateEntries('native-bound-installation:')[0]?.value as LocalInstallation;
 assert.ok(installed?.signed);
 assert.equal(installed.target,next);
 assert.equal(migrated.fingerprint,installed.fingerprint);
 assert.notEqual(migrated.fingerprint,binding.fingerprint);
 assert.deepEqual(f.calls.map(c=>c.probe),[true,true,false]);
 f.failProbes(true);
 await assert.rejects(local.startProbe({driver:'codex',botId,bindingRevision:binding.revision,expectedRevision:0}),/native_probe_response_invalid/);
 await assert.rejects(turn('no work without current proof'),/native_probe_response_invalid/);
 assert.deepEqual(f.calls.slice(3).map(c=>c.probe),[true,true]);
 f.failProbes(false);
 assert.equal((await turn('retry with successful probe')).fingerprint,installed.fingerprint);
 assert.deepEqual(f.calls.slice(5).map(c=>c.probe),[true,false]);
 assert.ok(installed.installationScope);
 store.setState(store.stateEntries('native-bound-installation:')[0]!.key,{...installed,installationScope:'another-installation'});
 await assert.rejects(turn('different installation'),/native_installation_changed/);
 assert.equal(f.calls.length,7);
 assert.deepEqual(store.binding(botId),binding);
});

test('a model change during a signed refresh invalidates the probe before work can start',{skip:!signed},async t=>{
 const {old,next}=launchers(),f=await setup(t);
 f.select(old);
 const {botId,binding,turn}=await f.create();
 const {store}=f.server;
 f.select(next);
 f.onNextProbe(async()=>{
  await saveCodexModelSettings(store,{botId,bindingRevision:binding.revision,expectedRevision:0,model:'fixture-new-model',effort:null});
 });
 await assert.rejects(turn('must not start stale work'),/codex_model_changed/);
 assert.equal(codexModelSettings(store,botId).revision,1);
 assert.deepEqual(f.calls.map(c=>c.probe),[true,true]);
 assert.equal(store.stateEntries('native-bound-installation:').length,0);
 await turn('retry with current settings');
 assert.deepEqual(f.calls.slice(2).map(c=>c.probe),[true,false]);
 for(const call of f.calls.slice(2))assert.ok(call.args.includes('model="fixture-new-model"'));
 assert.deepEqual(store.binding(botId),binding);
});

test('signed macOS Codex upgrades refresh once, deliver queued work once, survive restart and reject rollback',{skip:!signed},async t=>{
 const f=await setup(t);
 const {old,next}=launchers();
 f.select(old);
 const {binding,botId,roomId,turn}=await f.create();
 const {store,local,coordinator}=f.server;
 const initial=store.state<LocalInstallation>('native-installation:'+binding.fingerprint);
 assert.ok(initial?.signed);
 assert.equal(initial.target,old);
 assert.notEqual(initial.signed.binary,old);
 assert.equal(local.probeView('codex').version,initial.version);
 const first=await turn('old-installation');
 assert.equal(first.fingerprint,binding.fingerprint);
 assert.ok(first.sessionId);
 const request='deliver-after-signed-refresh';
 const source=await new CollaborationService(f.upstream).send({
  aimp:'1.0',id:'msg_'+randomBytes(16).toString('hex'),room_id:roomId,thread_id:'thread-'+roomId,
  from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:request,
 });
 const job='queued-codex-refresh';
 store.enqueue(job,roomId,String(source.messageId));
 f.select(next);
 await local.rememberBoundInstallations();
 await coordinator.guardConversation(roomId);
 assert.equal(f.calls.length,2,'validation cannot start generation');
 const automation=new TeamAutomation(f.upstream,store,1,async()=>{throw Error('unexpected SDK fallback');},coordinator,local);
 try{await automation.tick();await automation.tick();}finally{await automation.close();}
 const result=store.job(job);
 assert.equal(result.state,'delivered',JSON.stringify(result.failure));
 assert.equal(result.results.length,1);
 // A member probe authorizes only this binding. It cannot certify the
 // installation for new members or promote the global probe.
 const records=store.stateEntries('native-bound-installation:');
 assert.equal(records.length,1);
 const refreshed=records[0]!.value as LocalInstallation;
 assert.ok(refreshed.signed);
 assert.equal(refreshed.target,next);
 assert.notEqual(refreshed.signed.binary,next);
 assert.notEqual(initial.signed.binary,refreshed.signed.binary);
 t.diagnostic('Signed CLI versions: '+initial.version+' → '+refreshed.version);
 assert.match(initial.version,/^codex-cli \d+\.\d+\.\d+$/);
 assert.match(refreshed.version,/^codex-cli \d+\.\d+\.\d+$/);
 assert.ok(refreshed.version.localeCompare(initial.version,'en',{numeric:true})>0);
 assert.notEqual(refreshed.fingerprint,binding.fingerprint);
 assert.equal(result.results[0].installationFingerprint,refreshed.fingerprint);
 assert.equal(local.probeView('codex').fingerprint,binding.fingerprint);
 assert.deepEqual(store.binding(botId),binding);
 assert.deepEqual(f.calls.map(c=>[c.command,c.probe]),[
  [initial.signed.binary,true],[initial.signed.binary,false],[refreshed.signed.binary,true],[refreshed.signed.binary,false],
 ]);
 assert.ok(f.calls[2]!.args.some(a=>a.startsWith('permissions.kteam-scoped.filesystem=')&&!a.includes('="write"')));
 assert.ok(f.calls[3]!.args.at(-1)?.includes(request));
 assert.ok(!f.calls[3]!.args.includes('resume')&&!f.calls[3]!.args.includes(first.sessionId));
 await f.restart();
 await f.server.local.rememberBoundInstallations();
 await f.server.coordinator.guardConversation(roomId);
 assert.equal(f.calls.length,4);
 assert.equal((await turn('new request after restart')).fingerprint,refreshed.fingerprint);
 assert.equal(f.calls.length,5);
 assert.equal(f.calls[4]!.probe,false);
 assert.equal(f.calls[4]!.command,refreshed.signed.binary);
 assert.equal(f.calls.filter(c=>c.args.at(-1)?.includes(request)).length,1);
 f.select(old);
 await assert.rejects(turn('must refuse downgrade'),/native_installation_changed/);
 assert.equal(f.calls.length,5);
 assert.deepEqual(f.server.store.binding(botId),binding);
});

test('cancelling a Codex migration leaves the next turn without stale proof',{skip:!signed},async t=>{
 const {old,next}=launchers(),f=await setup(t);
 f.select(old);
 const {turn}=await f.create(),controller=new AbortController();
 f.select(next);
 f.onNextProbe(async()=>controller.abort());
 await assert.rejects(turn('cancel before launch',controller.signal));
 assert.equal(f.server.store.stateEntries('native-bound-installation:').length,0);
 assert.deepEqual(f.calls.map(c=>c.probe),[true,true]);
 await turn('fresh work only');
 assert.deepEqual(f.calls.slice(2).map(c=>c.probe),[true,false]);
});

// Requires two signed installations and an authenticated local CLI. Uses
// only a new private directory with a random challenge for each turn.
test('real Codex executes a fresh read after migration and host restart without a second probe',
 {skip:!signed||process.env.KTEAM_REAL_CODEX_REFRESH_EXEC!=='1',timeout:600000},async t=>{
 const {old,next}=launchers(),f=await setup(t,true);
 f.select(old);
 const {binding,botId,roomId}=await f.create();
 await saveCodexModelSettings(f.server.store,{botId,bindingRevision:binding.revision,expectedRevision:0,model:null,effort:null});
 const settings=codexModelSettings(f.server.store,botId),workspace=join(f.root,'challenge');
 mkdirSync(workspace,{mode:0o700});
 let requests=0;
 const turn=async()=>{
  const value=randomBytes(8).toString('hex');
  writeFileSync(join(workspace,'check.txt'),value+'\n');
  const {local,coordinator,store}=f.server;
  await coordinator.guardConversation(roomId);
  const result=await local.turn({binding,botId,roomId,profileRevision:1,workspace,system:'Independent local read-only test',
   prompt:'Read only ./check.txt with cat. Reply with its contents only, with no markdown.',
   readonly:true,signal:AbortSignal.timeout(180000),assertCurrent:()=>{},onRequest:()=>{requests++;}});
  assert.equal(result.text.trim(),value);
  assert.notEqual(result.fingerprint,binding.fingerprint);
  assert.deepEqual(store.binding(botId),binding);
  assert.deepEqual(codexModelSettings(store,botId),settings);
 };
 f.select(next);
 await turn();
 await f.restart();
 await turn();
 f.select(old);
 await assert.rejects(turn(),/native_installation_changed/);
 assert.equal(requests,2);
 assert.deepEqual(f.calls.map(c=>c.probe),[true,true,false,false]);
});
