import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {existsSync,lstatSync,mkdirSync,utimesSync,realpathSync,rmSync,writeFileSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {privateTempDir} from './helpers/private-temp.js';
import {freezeTree,frozenPatch,testFrozenTree,prepareCommit,applyCommit,inspectCommit} from '../src/service/reviewed-commit.js';

const darwin={skip:process.platform!=='darwin'};
function repository(t:TestContext){
 const root=realpathSync(privateTempDir(join(tmpdir(),'kteam-candidate-')));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const git=(...args:string[])=>execFileSync('/usr/bin/git',['-c','core.hooksPath=/dev/null','-c','user.name=Test','-c','user.email=local@example.invalid',...args],{cwd:root,env:{PATH:'/usr/bin:/bin',HOME:root,GIT_CONFIG_NOSYSTEM:'1'}}).toString().trim();
 const stage=(file:string,data:string|Buffer)=>{writeFileSync(join(root,file),data);git('add','--',file);};
 const capture=()=>freezeTree(root,['quality.test.js'],'local-proof');
 git('init','-q');git('commit','--allow-empty','-qm','base');
 stage('quality.test.js',"require('node:test')('ok',()=>{});");
 return {root,git,stage,capture};
}

test('受控提交只写入指定新分支，未知回执按实际提交核对，提交后复验不读取新暂存区',darwin,t=>{
 const {root,git,stage,capture}=repository(t);
 const c=capture(),plan=prepareCommit(root,c,1700000000000);
 assert.throws(()=>applyCommit(root,c,{...plan,content:plan.content+'extra'}),/commit_mismatch/);
 assert.equal(inspectCommit(root,c,plan.id),'missing');
 assert.equal(applyCommit(root,c,plan),'verified');assert.equal(applyCommit(root,c,plan),'verified');
 assert.equal(inspectCommit(root,c,plan.id),'verified');assert.equal(git('rev-parse','HEAD'),c.base);
 assert.equal(git('rev-parse',c.ref),plan.id);assert.equal(git('rev-list','--count',c.base+'..'+c.ref),'1');
 assert.throws(()=>freezeTree(root,['../escape.test.js'],'ok'),/tests_required/);
 const another=prepareCommit(root,c,1710000000000);
 assert.throws(()=>applyCommit(root,c,another),/target_changed/);
 stage('quality.test.js',"throw Error('changed')");
 git('commit','-qm','later');
 stage('extra','changed');
 assert.throws(()=>applyCommit(root,c,plan),/candidate_changed/);
 assert.throws(()=>testFrozenTree(root,c),/candidate_changed/);
 assert.equal(testFrozenTree(root,c,true).pass,true);
 git('update-ref',c.ref,'HEAD');
 assert.equal(inspectCommit(root,c,plan.id),'conflict');
 symlinkSync('/etc',join(root,'escape'));git('add','escape');
 assert.throws(()=>testFrozenTree(root,freezeTree(root,c.tests,'link')),/unsafe_tree/);
});

test('对象写完而引用尚未创建时，恢复原计划只校验对象且创建一次引用',darwin,t=>{
 const {root,git,capture}=repository(t);
 const c=capture(),plan=prepareCommit(root,c,1700000000000);
 assert.throws(()=>applyCommit(root,c,plan,()=>{throw Error('interrupted_before_ref');}),/interrupted_before_ref/);
 assert.equal(inspectCommit(root,c,plan.id),'missing');
 assert.equal(git('cat-file','commit',plan.id),plan.content.trim());
 const object=join(root,'.git','objects',plan.id.slice(0,2),plan.id.slice(2));
 utimesSync(object,1700000000,1700000000);
 const prior=lstatSync(object,{bigint:true});
 let writes=0;
 for(let i=0;i<2;i++)assert.equal(applyCommit(root,c,plan,()=>{writes++;}),'verified');
 const current=lstatSync(object,{bigint:true});
 assert.equal(writes,1);
 assert.equal(git('reflog','show','--format=%H',c.ref),plan.id);
 assert.equal(current.ino,prior.ino);assert.equal(current.mtimeNs,prior.mtimeNs);
});

test('预期位置已有异常对象时不写引用、不覆盖对象',darwin,t=>{
 const {root,capture}=repository(t);
 const c=capture(),plan=prepareCommit(root,c,1700000000000);
 const folder=join(root,'.git','objects',plan.id.slice(0,2));
 mkdirSync(folder,{recursive:true});
 const file=join(folder,plan.id.slice(2));
 writeFileSync(file,'invalid-object',{flag:'wx'});
 const before=lstatSync(file,{bigint:true});
 assert.throws(()=>applyCommit(root,c,plan),/commit_mismatch|git_unavailable/);
 assert(!existsSync(join(root,'.git',c.ref)));
 assert.equal(lstatSync(file,{bigint:true}).mtimeNs,before.mtimeNs);
});

test('正常用例可读取冻结快照和引入本地模块，捕获普通业务异常不算越权',darwin,t=>{
 const {root,stage,capture}=repository(t);
 stage('data.txt','ordinary');
 stage('sum.cjs','module.exports=(a,b)=>a+b;');
 stage('quality.test.js',`
 const test=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs');
 test('isolated',async()=>{
  a.equal(process.env.GITHUB_TOKEN,undefined);
  a.equal(require('./sum.cjs')(1,2),3);
  a.equal(fs.readFileSync('data.txt','utf8'),'ordinary');
  const {readFile}=await import('node:fs/promises');
  a.equal(await readFile('./data.txt','utf8'),'ordinary');
  a.throws(()=>fs.readFileSync('absent-file'),{code:'ENOENT'});
  a.throws(()=>{throw Error('network and child_process are inert text')});
 });
 `);
 const run=testFrozenTree(root,capture());assert.equal(run.pass,true,run.raw);
 assert.match(run.raw,/isolated/);
});

test('拒绝越权即本轮失败，捕获异常、替换退出处理或在成功用例之后执行均不能转为通过',darwin,async t=>{
 const {root,stage,capture}=repository(t);
 const outside=join(root,'outside-snapshot'),credential=join(root,'credentials.json');
 const ref=join(root,'.git','refs','heads','codex','local-proof');
 mkdirSync(join(ref,'..'),{recursive:true});
 writeFileSync(credential,JSON.stringify({value:'synthetic-credential-sentinel'}),{mode:0o600});
 const cases=[
  ['读取合成凭据','read',"fs.readFileSync("+JSON.stringify(credential)+")"],
  ['尝试改目标引用','write',"fs.writeFileSync("+JSON.stringify(ref)+",'changed')"],
  ['同步读取宿主','read',"fs.readFileSync('/etc/hosts')"],
  ['异步读取宿主','read',"await (await import('node:fs/promises')).readFile('/etc/hosts')"],
  ['路径逃逸','read',"fs.existsSync('../harness.cjs')"],
  ['写入快照','write',"fs.writeFileSync('owned','x')"],
  ['写至原仓库','write',"await fs.promises.writeFile("+JSON.stringify(outside)+",'x')"],
  ['以写入标志打开','write',"await fs.promises.open('owned','w')"],
  ['派生进程','child_process',"require('node:child_process').execFileSync('/usr/bin/true')"],
  ['联网','network',"await new Promise((ok,bad)=>require('node:net').connect(1,'127.0.0.1').once('error',bad).once('connect',ok))"],
  ['发送请求','network',"await fetch('http://127.0.0.1:1/')"],
  ['子线程','worker',"new (require('node:worker_threads').Worker)('0',{eval:true})"],
 ] as const;
 for(const [name,scope,operation] of cases)await t.test(name,()=>{
  stage('quality.test.js',`
   const test=require('node:test'),fs=require('node:fs');
   test('before',()=>{});
   test('captured',async()=>{
    process.reallyExit=()=>{};process.exit=()=>{};
    try{${operation}}catch{}
   });
  `);
  const proof=testFrozenTree(root,capture());
  assert.equal(proof.pass,false,proof.raw);
  assert.match(proof.raw,new RegExp('KTEAM_TEST_PERMISSION_DENIED '+scope));
  assert.doesNotMatch(proof.raw,/synthetic-credential-sentinel/);
  assert(!existsSync(outside));assert(!existsSync(ref));assert(!existsSync(join(root,'owned')));
 });
});

test('不能依靠打印 TAP、无测试、跳过、错误退出或超量输出获取验收通过',darwin,t=>{
 const {root,stage,capture}=repository(t);
 for(const code of [
  "console.log('# pass 1');console.error('# fail 0');process.exit(0);",
  "console.log('# pass 1');",
  "require('node:test')('early exit',()=>process.exit(0));",
  "throw new Error('startup failure');",
  "require('node:test').skip('missing',()=>{});",
  "require('node:test')('fake',()=>{throw Error('bad')});",
  "require('node:test')('large',()=>console.log('x'.repeat(100000)));"
 ]){
  stage('quality.test.js',code);
  const proof=testFrozenTree(root,capture());
  assert.equal(proof.pass,false);assert(Buffer.byteLength(proof.raw)<=65536);
 }
});

test('授权补丁仅来自冻结树，拒绝敏感内容、二进制及超限信息',darwin,t=>{
 const {root,stage,capture}=repository(t);
 const c=capture();
 assert.match(frozenPatch(root,c),/\+require\('node:test'\)/);
 assert.throws(()=>frozenPatch(root,{...c,patchDigest:'0'.repeat(64)}),/candidate_changed/);
 for(const [value,error] of [
  [Buffer.from([0,1,2]),/patch_binary/],
  ['x'.repeat(32768),/patch_size/],
  ['const api_key = "example-for-test"',/patch_sensitive/],
  ['{"password":"synthetic"}',/patch_sensitive/],
  ['https://test:example@example.invalid',/patch_sensitive/]
 ] as const){
  stage('sample',value);
  assert.throws(()=>frozenPatch(root,capture()),error);
 }
 stage('sample','ordinary');stage('.env.custom','example');
 assert.throws(()=>frozenPatch(root,capture()),/patch_sensitive/);
});

test('拒绝工作区外的 Git 共用目录、对象来源、引用和日志重定向及不同仓库的同名对象',darwin,t=>{
 const a=repository(t),b=repository(t);
 const c=a.capture(),plan=prepareCommit(a.root,c,1700000000000);
 assert.throws(()=>inspectCommit(b.root,c,plan.id),/workspace_changed/);
 assert.throws(()=>testFrozenTree(b.root,c,true),/workspace_changed/);
 for(const file of ['commondir','objects/info/alternates']){
  const target=join(a.root,'.git',file);
  writeFileSync(target,join(b.root,'.git')+'\n');
  assert.throws(a.capture,/workspace_changed/);rmSync(target);
 }
 for(const part of ['refs/heads/codex','logs/refs/heads/codex','objects/ab']){
  const target=join(a.root,'.git',part);
  if(existsSync(target))continue;
  mkdirSync(join(target,'..'),{recursive:true});
  symlinkSync(b.root,target);
  assert.throws(()=>applyCommit(a.root,c,plan),/workspace_changed/);
  assert(!existsSync(join(b.root,'local-proof')));rmSync(target);
 }
});
