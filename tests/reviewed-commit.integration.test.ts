import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {existsSync,mkdirSync,realpathSync,rmSync,writeFileSync,symlinkSync} from 'node:fs';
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

test('候选代码在只读快照运行，不能读取宿主、写文件、派生进程或建立本地网络连接',darwin,t=>{
 const {root,stage,capture}=repository(t);
 stage('quality.test.js',`
 const test=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs');
 test('isolated',async()=>{
  a.throws(()=>fs.readFileSync('/etc/hosts'));
  a.throws(()=>fs.writeFileSync('owned','x'));
  a.throws(()=>require('node:child_process').execFileSync('/usr/bin/true'));
  a.equal(process.env.GITHUB_TOKEN,undefined);
  await a.rejects(new Promise((resolve,reject)=>{
   const client=require('node:net').connect(1,'127.0.0.1');
   client.once('connect',()=>{client.destroy();resolve()}).once('error',reject);
  }),e=>['EPERM','EACCES','ERR_ACCESS_DENIED'].includes(e.code));
 });
 `);
 const run=testFrozenTree(root,capture());assert.equal(run.pass,true,run.raw);
 assert.match(run.raw,/isolated/);assert(!existsSync(join(root,'owned')));
});

test('不能依靠打印 TAP、无测试、跳过、错误退出或超量输出获取验收通过',darwin,t=>{
 const {root,stage,capture}=repository(t);
 for(const code of [
  "console.log('# pass 1');console.error('# fail 0');process.exit(0);",
  "console.log('# pass 1');",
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
