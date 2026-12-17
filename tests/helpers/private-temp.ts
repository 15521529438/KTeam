import assert from 'node:assert/strict';
import {lstatSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import type {TestContext} from 'node:test';
import {assertWindowsPrivate} from '../../src/service/windows-security.js';
import {randomBytes} from 'node:crypto';
import {dirname,basename,join} from 'node:path';
import {realpathSync,existsSync} from 'node:fs';
import {ensurePrivateRoot} from '../../src/service/config.js';
/** Windows mkdtemp inherits the Temp ACL; create the test's private leaf with the production ACL contract. */
export function privateTempDir(prefix:string){const canonical=(path:string)=>process.platform==='win32'?realpathSync.native(path):realpathSync(path);const parent=canonical(dirname(prefix));for(let attempt=0;attempt<100;attempt++){const path=join(parent,basename(prefix)+randomBytes(6).toString('base64url').slice(0,6));if(existsSync(path))continue;ensurePrivateRoot(path);return canonical(path);}throw Error('private_temp_collision');}

/** Assert the same private access contract using the platform permission mechanism. */
export function assertPrivateMode(path:string,mode:0o600|0o700){const stat=lstatSync(path);assert.equal(stat.isSymbolicLink(),false);assert.equal(mode===0o700?stat.isDirectory():stat.isFile(),true);if(process.platform==='win32')assertWindowsPrivate(path,mode===0o700);else assert.equal(stat.mode&0o777,mode);}

// Session writes also lock a registry under the runtime profile, outside the session root.
export function isolateRuntimeProfile(t:TestContext){
 const previous=process.env.KTEAM_MODEL_CONFIG_DIR;
 const home=privateTempDir(join(tmpdir(),'kteam-test-profile-'));
 t.after(()=>{
  if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;
  else process.env.KTEAM_MODEL_CONFIG_DIR=previous;
  rmSync(home,{recursive:true,force:true});
 });
 process.env.KTEAM_MODEL_CONFIG_DIR=join(home,'runtime');
}
