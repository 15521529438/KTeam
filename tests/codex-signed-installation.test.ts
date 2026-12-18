import assert from 'node:assert/strict';
import {constants,copyFileSync,existsSync,mkdirSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {assertSignedCodexCurrent,signedCodex} from '../src/runtime/codex-signed-installation.js';
import {privateTempDir} from './helpers/private-temp.js';

const mac=process.platform==='darwin';
const inspect=(target:string)=>signedCodex(target,AbortSignal.timeout(10000));
const changed={code:'native_installation_changed',status:409};
function fixture(t:TestContext){
 const root=privateTempDir(join(tmpdir(),'kt-codex-signature-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const modules=join(root,'node_modules'),pkg=join(modules,'@openai/codex');
 const launcher=join(pkg,'bin/codex.js'),marker=join(root,'unexpected-execution');
 mkdirSync(dirname(launcher),{recursive:true});
 writeFileSync(launcher,'#!/usr/bin/env node\nrequire("node:fs").writeFileSync('+JSON.stringify(marker)+',"bad");',{mode:0o700});
 const platform=join('@openai','codex-darwin-'+process.arch);
 const vendor=join('vendor',process.arch==='arm64'?'aarch64-apple-darwin':'x86_64-apple-darwin');
 return {launcher,marker,root,nested:join(pkg,'node_modules',platform,vendor),
  hoisted:join(modules,platform,vendor),bundled:join(pkg,vendor)};
}

test('Codex signature checks reject missing candidates, scripts and an unrelated signed executable without running them',async t=>{
 const {root,launcher,nested,marker}=fixture(t);
 const binary=join(nested,'bin/codex');
 assert.equal(await inspect(launcher),undefined);
 assert.equal(await inspect('codex'),undefined);
 mkdirSync(dirname(binary),{recursive:true});
 writeFileSync(binary,'#!/bin/sh\n/usr/bin/touch "'+marker+'"\n',{mode:0o700});
 assert.equal(await inspect(binary),undefined);
 assert.equal(await inspect(launcher),undefined);
 assert.throws(()=>assertSignedCodexCurrent(launcher,{binary,stamp:'untrusted'}),changed);
 assert.equal(existsSync(marker),false);
 if(!mac)return;
 copyFileSync('/bin/echo',binary);
 assert.equal(await inspect(binary),undefined);
 assert.equal(await inspect(launcher),undefined);
 const alias=join(root,'codex');
 symlinkSync(binary,alias);
 assert.equal(await inspect(alias),undefined);
 assert.equal(existsSync(marker),false);
});

test('Codex inspection propagates cancellation',async()=>{
 const controller=new AbortController(),cancelled=new Error('inspection cancelled');
 controller.abort(cancelled);
 await assert.rejects(signedCodex('/bin/echo',controller.signal),error=>error===cancelled);
});

// Optional, canonical path to a local npm launcher or native signed executable.
// Only codesign is run. All replacements below operate on private copies.
const sample=process.env.KTEAM_CODEX_SIGNED_TARGET;
test('signed Codex resolves native, nested, hoisted and bundled layouts and rejects replacement', {skip:!mac||!sample},async t=>{
 const identity=await inspect(sample!);
 assert.ok(identity);
 assertSignedCodexCurrent(sample!,identity);
 const direct=await inspect(identity.binary);
 assert.equal(direct?.binary,identity.binary);
 const {launcher,marker,nested,hoisted,bundled}=fixture(t);
 const legacy=join(bundled,'codex/codex'),modern=join(hoisted,'bin/codex'),local=join(nested,'bin/codex');
 mkdirSync(dirname(legacy),{recursive:true});
 copyFileSync(identity.binary,legacy,constants.COPYFILE_FICLONE);
 const first=await inspect(launcher);
 assert.ok(first);assert.equal(first.binary,legacy);
 mkdirSync(dirname(modern),{recursive:true});
 copyFileSync(identity.binary,modern,constants.COPYFILE_FICLONE);
 assert.throws(()=>assertSignedCodexCurrent(launcher,first),changed);
 const second=await inspect(launcher);
 assert.ok(second);assert.equal(second.binary,modern);
 mkdirSync(dirname(local),{recursive:true});
 symlinkSync(modern,local);
 assert.equal(await inspect(launcher),undefined);
 assert.throws(()=>assertSignedCodexCurrent(launcher,second),changed);
 rmSync(local);
 copyFileSync(identity.binary,local,constants.COPYFILE_FICLONE);
 const third=await inspect(launcher);
 assert.ok(third);assert.equal(third.binary,local);
 assertSignedCodexCurrent(launcher,third);
 const inFlight=inspect(launcher);
 writeFileSync(launcher,'// changed in place');
 assert.equal(await inFlight,undefined);
 assert.throws(()=>assertSignedCodexCurrent(launcher,third),changed);
 const fresh=await inspect(launcher);
 assert.ok(fresh);assert.equal(fresh.binary,local);
 renameSync(local,local+'.old');
 copyFileSync(identity.binary,local,constants.COPYFILE_FICLONE);
 assert.throws(()=>assertSignedCodexCurrent(launcher,fresh),changed);
 copyFileSync('/bin/echo',local);
 assert.equal(await inspect(launcher),undefined);
 rmSync(dirname(local),{recursive:true});
 symlinkSync(dirname(modern),dirname(local));
 assert.equal(await inspect(launcher),undefined);
 assert.equal(existsSync(marker),false);
});
