import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {test} from 'node:test';
import {createHarness} from '../src/runtime/harness.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {directoryGrantAccess} from '../src/service/directory-access.js';
import {readOnlyShell} from '../src/service/read-only-shell.js';
import {TeamStore} from '../src/service/team-store.js';
import {toolDirectoryAccesses} from '../src/service/tool-access.js';
import {ToolPermissions} from '../src/service/tool-permissions.js';
import {isolateRuntimeProfile} from './helpers/private-temp.js';

test('field projections and guarded repository checks require both existing routine grants',{skip:process.platform==='win32'},async t=>{
 isolateRuntimeProfile(t);
 const config=process.env.KTEAM_MODEL_CONFIG_DIR!,root=dirname(config);
 const workspace=join(root,'member'),repo=join(root,'project'),outside=join(root,'outside');
 for(const dir of [config,workspace,repo,outside])mkdirSync(dir);
 execFileSync('git',['init','-q',repo]);
 mkdirSync(join(repo,'src'));
 writeFileSync(join(repo,'src','one.ts'),'reviewFixture');
 const source=join(repo,'cases.txt'),foreign=join(outside,'other.txt'),output=join(outside,'result');
 writeFileSync(source,'| Item 1 | Pass |\n');writeFileSync(foreign,'private');
 const awk=`awk -F'|' '{gsub(/ /,"",$2); gsub(/ /,"",$3); printf "%s:%s ", $2,$3}'`;
 const report=`f=${source}
[ -r "$f" ] && echo READABLE
grep -E 'Item' "$f" | ${awk}; echo
sed -n '1,2p' "$f"
git -C ${repo} status --porcelain -- src/ | head`;
 const header=`cd ${repo} 2>/dev/null || { echo "directory unavailable"; exit 0; }`;
 const code=`${header}
for term in reviewFixture missingFixture; do
 n=$(grep -rIl --include='*.ts' -- "$term" src 2>/dev/null | wc -l | tr -d ' ')
 echo "$term -> files:$n"
done`;
 const core=await sharedRuntime(),store=new TeamStore(root);
 try{
  const permissions=new ToolPermissions(store),scope={botId:'member',bindingRevision:1,cwd:workspace};
  const grant=(dir:string)=>permissions.rememberDirectory(scope,directoryGrantAccess(core,dir)!,'routine');
  const prompts:string[]=[];
  const harness=(botId='member')=>createHarness({workspace,permissions:{store:permissions,botId,bindingRevision:1},
   signal:AbortSignal.timeout(20000),assertCurrent:async()=>{},onPrompt:async name=>{prompts.push(name);return false;}});
  const input=(command:string)=>({command,workdir:workspace});
  for(const command of [report,code]){
   assert.equal(readOnlyShell(command),false);
   assert.deepEqual(toolDirectoryAccesses(core,'bash',input(command),workspace).map(a=>a.directory).sort(),[workspace,repo].sort());
  }
  const projectGrant=grant(repo);
  const missingWorkspace=await harness();
  for(const command of [report,code])assert.notEqual(await missingWorkspace.registryOptions.permissionManager.check('bash',input(command)),'allow');
  grant(workspace);
  const h=await harness(),other=await harness('other'),registry=new core.ToolRegistry(h.registryOptions,h.tools);
  try{
   for(const [command,expected] of [[report,/Item1:Pass/],[code,/reviewFixture -> files:1/]] as const){
    assert.equal(await h.registryOptions.permissionManager.check('bash',input(command)),'allow');
    assert.notEqual(await other.registryOptions.permissionManager.check('bash',input(command)),'allow');
    assert.match(await registry.executeTool('bash',input(command)),expected);
   }
   assert.deepEqual(prompts,[]);
   for(const command of [
    report.replace(source,foreign),`${awk} "${foreign}"`,`${awk} > "${output}"`,
    report.replace('printf','system("touch file"); printf'),report.replace('printf','getline; printf'),
    code.replace(repo,'"$UNKNOWN_REPO"'),code.replace('2>/dev/null','2>'+output),
    `${header}\ncat "${foreign}"`,`${header}\necho test > "${output}"`,
    `${code}\ngit reset --hard`,`${report}\ngit stash clear`
   ])assert.notEqual(await h.registryOptions.permissionManager.check('bash',input(command)),'allow',command);
   assert.equal(existsSync(output),false);
  }finally{registry.dispose();}
  permissions.revoke({id:projectGrant.id});
  const revoked=await harness();
  for(const command of [report,code])assert.notEqual(await revoked.registryOptions.permissionManager.check('bash',input(command)),'allow');
 }finally{store.close();}
});
