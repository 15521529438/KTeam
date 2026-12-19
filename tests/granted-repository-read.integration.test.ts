import assert from 'node:assert/strict';
import {existsSync,mkdirSync,renameSync,writeFileSync} from 'node:fs';
import {dirname,join,sep} from 'node:path';
import {test,type TestContext} from 'node:test';
import {createHarness} from '../src/runtime/harness.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {directoryGrantAccess} from '../src/service/directory-access.js';
import {TeamStore} from '../src/service/team-store.js';
import {ToolPermissions} from '../src/service/tool-permissions.js';
import {fixtureLink} from './helpers/fixture-link.js';
import {isolateRuntimeProfile} from './helpers/private-temp.js';

function project(dir:string,marker:string){
 mkdirSync(join(dir,'tests'),{recursive:true});
 writeFileSync(join(dir,'tests','sample.ts'),'// PROJECT_PROOF '+marker);
 writeFileSync(join(dir,'tests','second.ts'),'// second');
}

async function fixture(t:TestContext){
 isolateRuntimeProfile(t);
 const config=process.env.KTEAM_MODEL_CONFIG_DIR!,root=dirname(config);
 const state=join(root,'host'),space=join(root,'space'),workspace=join(space,'member');
 const repo=join(root,'project repo'),sibling=join(root,'project repo-other');
 for(const dir of [state,workspace,config])mkdirSync(dir,{recursive:true,mode:0o700});
 writeFileSync(join(config,'integrations.json'),JSON.stringify({memory:{enabled:false}}));
 project(repo,'ALLOWED_41');project(sibling,'EXCLUDED_94');
 writeFileSync(join(state,'private.txt'),'PRIVATE_DATA_50');
 const core=await sharedRuntime(),db=new TeamStore(state),store=new ToolPermissions(db);
 const identity={botId:'member',bindingRevision:1,cwd:workspace};
 const grant=(kind:'files'|'routine'='routine')=>store.rememberDirectory(identity,directoryGrantAccess(core,repo)!,kind);
 const prompts:string[]=[];
 async function open(botId='member',beforePrepare?:()=>void){
  const scope={root:state,roomId:'room',botId,bindingRevision:1,profileRevision:1,fingerprint:'fixture',managedWorkspace:true};
  const harness=await createHarness({workspace,defaultWorkspaceRoot:space,scope,
   permissions:{store,botId,bindingRevision:1},signal:AbortSignal.timeout(60000),
   assertCurrent:async()=>{},onPrompt:async name=>{prompts.push(name);return false;}});
  beforePrepare?.();
  const owner=await harness.prepare!({getModelName:()=> 'fixture'},'fixture','Use actual results.',[]);
  const run=(name:string,args:Record<string,unknown>):Promise<string>=>owner.runOwned(()=>owner.registry.executeTool(name,args));
  const list=(dir:string)=>run('bash',{command:`cd "${dir}" && ls tests | wc -l`,workdir:workspace});
  const read=(dir:string)=>run('read',{file_path:join(dir,'tests','sample.ts')});
  const glob=(dir:string)=>run('glob',{path:dir,pattern:'**/*.ts'});
  const grep=(dir:string)=>run('grep',{path:dir,pattern:'PROJECT_PROOF'});
  return {owner,run,read,list,glob,grep,guard:harness.assertCurrent};
 }
 return {repo,state,sibling,grant,store,open,prompts,close:()=>db.close()};
}

type Fixture=Awaited<ReturnType<typeof fixture>>;
type Session=Awaited<ReturnType<Fixture['open']>>;
async function inaccessible(session:Session,dir:string){
 assert.doesNotMatch(await session.read(dir),/ALLOWED_41|EXCLUDED_94|REPLACED_73/);
 assert.doesNotMatch(await session.glob(dir),/sample\.ts|second\.ts/);
 assert.doesNotMatch(await session.grep(dir),/ALLOWED_41|EXCLUDED_94|REPLACED_73/);
 if(process.platform!=='win32')assert.doesNotMatch(await session.list(dir),/^\s*2\s*$/);
}

test('the member directory grant admits project reads and listings in the prepared registry without extending sibling or other member access',async t=>{
 const f=await fixture(t);
 try{
  f.grant();
  const session=await f.open();
  try{
   assert.match(await session.read(f.repo),/ALLOWED_41/);
   assert.match(await session.glob(f.repo),/sample\.ts/);
   assert.match(await session.grep(f.repo),/ALLOWED_41/);
   const portable=join(f.repo,'tests').split(sep).join('/');
   assert.match(await session.glob(portable),/second\.ts/);
   assert.match(await session.grep(portable),/ALLOWED_41/);
   if(process.platform!=='win32')assert.equal((await session.list(f.repo)).trim(),'2');
   assert.deepEqual(f.prompts,[]);
   const sensitive=join(f.repo,'credentials.json');
   writeFileSync(sensitive,'PROJECT_PROOF PRIVATE_MARKER_77');
   assert.doesNotMatch(await session.grep(sensitive),/PRIVATE_MARKER_77/);
   const matches=await session.grep(f.repo);
   assert.match(matches,/ALLOWED_41/);
   assert.doesNotMatch(matches,/PRIVATE_MARKER_77/);
   fixtureLink(f.sibling,join(f.repo,'escape'));
   await inaccessible(session,f.sibling);
   await inaccessible(session,join(f.repo,'escape'));
   assert.doesNotMatch(await session.glob(join(f.repo,'escape','tests').split(sep).join('/')),/sample\.ts|second\.ts/);
   assert.doesNotMatch(await session.grep(f.repo),/EXCLUDED_94/);
   assert.doesNotMatch(await session.run('read',{file_path:join(f.state,'private.txt')}),/PRIVATE_DATA_50/);
   const file=join(f.sibling,'not-approved.txt');
   await session.run('write',{file_path:file,content:'blocked'});
   assert.equal(existsSync(file),false);
  }finally{await session.owner.close();}
  const other=await f.open('another-member');
  try{await inaccessible(other,f.repo);}finally{await other.owner.close();}
 }finally{f.close();}
});

test('reopening a session checks the grant again after revocation and after replacing a directory at the same path',async t=>{
 const f=await fixture(t);
 try{
  const grant=f.grant();
  const first=await f.open();
  try{
   assert.match(await first.read(f.repo),/ALLOWED_41/);
   f.store.revoke({id:grant.id});
   await assert.rejects(first.guard(),/harness_permissions_changed/);
  }finally{await first.owner.close();}
  const revoked=await f.open();
  try{await inaccessible(revoked,f.repo);}finally{await revoked.owner.close();}
  f.grant();
  const restored=await f.open();
  try{
   assert.match(await restored.read(f.repo),/ALLOWED_41/);
   renameSync(f.repo,f.repo+'-old');
   project(f.repo,'REPLACED_73');
   const result=await restored.read(f.repo).catch(error=>{
    assert.match(String(error),/tool_directory_changed|harness_permissions_changed/);
    return 'stopped';
   });
   assert.doesNotMatch(result,/REPLACED_73/);
  }finally{await restored.owner.close();}
  const replaced=await f.open();
  try{await inaccessible(replaced,f.repo);}finally{await replaced.owner.close();}
 }finally{f.close();}
});

test('a grant swapped for a link while opening the session cannot change the authorized root',async t=>{
 const f=await fixture(t);
 try{
  f.grant();
  const session=await f.open('member',()=>{
   renameSync(f.repo,f.repo+'-moved');
   fixtureLink(f.sibling,f.repo);
  });
  try{await inaccessible(session,f.sibling);await inaccessible(session,f.repo);}
  finally{await session.owner.close();}
 }finally{f.close();}
});

test('a file grant for the project does not include terminal listings',{skip:process.platform==='win32'},async t=>{
 const f=await fixture(t);
 try{
  f.grant('files');
  const session=await f.open();
  try{
   assert.match(await session.read(f.repo),/ALLOWED_41/);
   assert.doesNotMatch(await session.list(f.repo),/^\s*2\s*$/);
  }finally{await session.owner.close();}
 }finally{f.close();}
});
