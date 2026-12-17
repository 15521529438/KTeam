import assert from 'node:assert/strict';
import {existsSync,linkSync,mkdirSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {createHarness} from '../src/runtime/harness.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {TeamStore} from '../src/service/team-store.js';
import {ToolPermissions} from '../src/service/tool-permissions.js';
import {privateTempDir} from './helpers/private-temp.js';

const unpack=[
 "python3 - <<'EOF'",
 'import email,re,html',
 'from email import policy',
 "msg=email.message_from_binary_file(open('page.mhtml','rb'), policy=policy.default)",
 'for p in msg.walk():',
 "    if p.get_content_type() == 'text/html':",
 "        doc=p.get_payload(decode=True).decode('utf-8','replace')",
 "        open('page.html','w').write(doc)",
 "        open('page.txt','w').write(html.unescape(re.sub(r'<[^>]+>', '', doc)))",
 '        break',
 'EOF',
 "wc -l page.txt; sed -n '1,140p' page.txt",
].join('\n');

const copyText=[
 "python3 - <<'EOF'",
 "data=open('input.txt','r').read()",
 "open('fresh.txt','w').write(data)",
 'EOF',
].join('\n');

const mac={skip:process.platform!=='darwin'||!existsSync('/usr/bin/sandbox-exec')||
 !['/Library/Developer/CommandLineTools','/Applications/Xcode.app/Contents/Developer'].some(base=>
  existsSync(join(base,'Library/Frameworks/Python3.framework/Versions/Current/Resources/Python.app/Contents/MacOS/Python')))};

async function fixture(t:TestContext){
 const root=privateTempDir(join(tmpdir(),'kteam-space-python-')),space=join(root,'space'),workspace=join(space,'member');
 const config=join(root,'config'),prior=process.env.KTEAM_MODEL_CONFIG_DIR;
 mkdirSync(workspace,{recursive:true});mkdirSync(config);
 process.env.KTEAM_MODEL_CONFIG_DIR=config;
 const store=new TeamStore(root);
 t.after(()=>{
  store.close();
  if(prior===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=prior;
  rmSync(root,{recursive:true,force:true});
 });
 const core=await sharedRuntime(),prompts:string[]=[];
 const context={workspace,defaultWorkspaceRoot:space,signal:AbortSignal.timeout(30000),assertCurrent:async()=>{},
  permissions:{botId:'member',bindingRevision:1,store:new ToolPermissions(store)},
  onPrompt:async(name:string)=>{prompts.push(name);return false;}};
 const harness=await createHarness(context),registry=new core.ToolRegistry(harness.registryOptions,harness.tools);
 t.after(()=>registry.dispose());
 const file=(name:string)=>join(workspace,name);
 const request=(command:string)=>({command,workdir:workspace});
 writeFileSync(file('input.txt'),'ordinary text\n');
 return {root,config,file,request,context,registry,pm:harness.registryOptions.permissionManager,prompts};
}

test('Space extracts a local MIME page and previews the real outputs without prompting or importing a workspace module',mac,async t=>{
 const {file,request,pm,registry,prompts,context}=await fixture(t);
 const doc='<h1>练习 &amp; 示例</h1>\n<p>第二行</p>\n',plain='练习 & 示例\n第二行\n';
 const page=[
  'MIME-Version: 1.0','Content-Type: multipart/related; boundary="fixture"','',
  '--fixture','Content-Type: text/html; charset=utf-8','Content-Transfer-Encoding: base64','',
  Buffer.from(doc).toString('base64'),'--fixture--','',
 ].join('\r\n');
 writeFileSync(file('page.mhtml'),page);
 writeFileSync(file('email.py'),'raise Exception("shadowed email")');
 writeFileSync(file('page.html'),'old html');
 writeFileSync(file('page.txt'),'old text');
 for(let i=0;i<2;i++){
  assert.equal(await pm.check('bash',request(unpack)),'allow');
  const output=await registry.executeTool('bash',request(unpack));
  assert.match(output,/\b2\s+page\.txt/);
  assert.ok(output.includes(plain.trim()),output);
  assert.equal(readFileSync(file('page.html'),'utf8'),doc);
  assert.equal(readFileSync(file('page.txt'),'utf8'),plain);
  assert.equal(readFileSync(file('page.mhtml'),'utf8'),page);
 }
 assert.equal(await pm.check('bash',request(copyText)),'allow');
 await registry.executeTool('bash',request(copyText));
 assert.equal(readFileSync(file('fresh.txt'),'utf8'),'ordinary text\n');
 assert.match(await registry.executeTool('read',{file_path:file('fresh.txt')}),/ordinary text/);
 await registry.executeTool('write',{file_path:file('fresh.txt'),content:'ordinary overwrite'});
 assert.equal(readFileSync(file('fresh.txt'),'utf8'),'ordinary overwrite');
 assert.deepEqual(prompts,[]);
 assert.deepEqual(context.permissions.store.list(),[]);
});

test('Space file scripts cannot inherit access to unrelated, sensitive or linked files or bypass deny rules',mac,async t=>{
 const {root,config,file,request,context,pm}=await fixture(t);
 const outside=join(root,'outside.txt');
 writeFileSync(outside,'protected');
 writeFileSync(file('.env'),'fixture');
 writeFileSync(file('Secrets.json'),'fixture');
 symlinkSync(outside,file('alias.txt'));
 linkSync(outside,file('hard.txt'));
 for(const path of [outside,'../../outside.txt','.env','Secrets.json','alias.txt','hard.txt']){
  for(const operand of ['input.txt','fresh.txt']){
   const command=copyText.replace(operand,path);
   assert.notEqual(await pm.check('bash',request(command)),'allow',command);
  }
 }
 for(const command of [
  copyText.replace('data=',"import socket\nsocket.create_connection(('127.0.0.1',1))\ndata="),
  copyText.replace('data=',"import os\nos.remove('input.txt')\ndata="),
  copyText.replace("open('fresh.txt'",'open(data'),
  copyText+'\nrm -f input.txt',
  copyText+'\ncat "'+outside+'"',
  copyText+"\nsed -n '1,140p' "+outside,
  copyText+'\nwc -l fresh.txt > ../escape.txt',
 ]){
  assert.notEqual(await pm.check('bash',request(command)),'allow',command);
 }
 assert.notEqual(await pm.check('bash',{command:copyText,workdir:root}),'allow');
 const detached=await createHarness({...context,defaultWorkspaceRoot:undefined});
 assert.notEqual(await detached.registryOptions.permissionManager.check('bash',request(copyText)),'allow');
 writeFileSync(join(config,'settings.json'),JSON.stringify({permissions:{deny:['bash:python3 *']}}));
 const denied=await createHarness(context);
 assert.equal(await denied.registryOptions.permissionManager.check('bash',request(copyText)),'deny');
 assert.equal(readFileSync(outside,'utf8'),'protected');
 assert.equal(existsSync(file('fresh.txt')),false);
});

const tableQuery=[
 "python3 - <<'PY'",
 'import re,html',
 "doc=open('table.html',encoding='utf-8').read()",
 "for row in re.findall(r'<tr[^>]*>(.*?)</tr>',doc,re.S|re.I):",
 "    cells=re.findall(r'<td[^>]*>(.*?)</td>',row,re.S|re.I)",
 "    print(' | '.join(html.unescape(re.sub(r'<[^>]+>', '', cell)).strip() for cell in cells))",
 'PY',
].join('\n');

test('Space reads HTML table cells and prints decoded text without requiring write access',mac,async t=>{
 const {file,request,context,prompts,pm,registry,config}=await fixture(t);
 const source='<table><tr><td><b>样例</b></td><td>A &amp; B</td></tr>\n<TR><TD>次行</TD><TD>2</TD></TR></table>';
 writeFileSync(file('table.html'),source);
 assert.equal(await pm.check('bash',request(tableQuery)),'allow');
 const output=await registry.executeTool('bash',request(tableQuery));
 assert.equal(output.trim(),'样例 | A & B\n次行 | 2');
 assert.equal(readFileSync(file('table.html'),'utf8'),source);
 assert.deepEqual(prompts,[]);
 for(const disabled of ['read','write']){
  writeFileSync(join(config,'integrations.json'),JSON.stringify({tools:{disabled:[disabled],descriptions:{}}}));
  const policy=(await createHarness(context)).registryOptions.permissionManager;
  assert.equal(await policy.check('bash',request(copyText)),'deny',disabled);
  assert.equal(await policy.check('bash',request(tableQuery)),disabled==='read'?'deny':'allow',disabled);
 }
 assert.equal(existsSync(file('fresh.txt')),false);
});

test('Space file scripts respect explicit questions about inputs, output paths and preview commands',mac,async t=>{
 const {file,request,context,config}=await fixture(t);
 const core=await sharedRuntime();
 for(const [action,target,command] of [
  ['tool','read',copyText],
  ['file',file('fresh.txt'),copyText],
  ['terminal','wc -l fresh.txt',copyText+'\nwc -l fresh.txt'],
 ] as const){
  writeFileSync(join(config,'integrations.json'),JSON.stringify({approval:{mode:'auto-review',rules:[
   {id:'confirm',action,target,decision:'ask'},
  ]}}));
  const asked:boolean[]=[];
  const harness=await createHarness({...context,onPrompt:async(_name,_input,meta)=>{asked.push(meta.customAsk);return false;}});
  const registry=new core.ToolRegistry(harness.registryOptions,harness.tools);
  try{
   assert.equal(await harness.registryOptions.permissionManager.check('bash',request(command)),'prompt',action);
   assert.match(await registry.executeTool('bash',request(command)),/已取消: bash/);
   assert.deepEqual(asked,[true]);
   assert.equal(existsSync(file('fresh.txt')),false);
  }finally{registry.dispose();}
 }
});

test('a failed Space script cannot publish a partial file or overwrite an earlier result',mac,async t=>{
 const {file,request,pm,registry,prompts}=await fixture(t);
 const command=copyText.replace('\nEOF',"\nopen('existing.txt','w').write(data)\nint('invalid')\nEOF");
 writeFileSync(file('existing.txt'),'keep');
 assert.equal(await pm.check('bash',request(command)),'allow');
 const failure=await registry.executeTool('bash',request(command));
 assert.match(failure,/Error:|ValueError|失败/);
 assert.equal(existsSync(file('fresh.txt')),false);
 assert.equal(readFileSync(file('existing.txt'),'utf8'),'keep');
 assert.deepEqual(prompts,[]);
});

test('a literal directory change stays in the current Space and isolated helpers can only read admitted files',mac,async t=>{
 const {file,request,pm,registry,prompts,root}=await fixture(t);
 const shared=join(root,'space','another member');
 mkdirSync(shared);
 writeFileSync(join(shared,'source.html'),'<td>Sample &amp; test</td>');
 const query=[
  'cd "'+shared+'" && python3 - <<\'EOF\'',
  'import re,html',
  "s=open('source.html',encoding='utf-8',errors='ignore').read()",
  'def text(x):',
  "    return html.unescape(re.sub(r'<[^>]+>','',x))",
  "print(text(s))",
  'EOF',
 ].join('\n');
 assert.equal(await pm.check('bash',request(query)),'allow');
 assert.equal((await registry.executeTool('bash',request(query))).trim(),'Sample & test');
 symlinkSync(shared,file('link'));
 for(const change of [root,file('link'),'$(pwd)','../another member']){
  assert.notEqual(await pm.check('bash',request(query.replace(shared,change))),'allow');
 }
 assert.notEqual(await pm.check('bash',request(query.replace(' && ','; touch x; '))),'allow');
 assert.deepEqual(prompts,[]);
});
