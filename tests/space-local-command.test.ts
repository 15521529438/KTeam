import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,linkSync,mkdirSync,readFileSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {spaceLocalCommand} from '../src/service/space-local-command.js';
import {fixtureLink} from './helpers/fixture-link.js';
import {privateTempDir} from './helpers/private-temp.js';
import {removeTempRoot,tmpRoot} from './helpers/tmp-root.js';

const posix={skip:!['darwin','linux'].includes(process.platform)};
const temporary=()=>privateTempDir(join(tmpRoot,'kteam-space-command-'));
const execute=(command:string,cwd:string)=>execFileSync('/bin/sh',['-c',command],{
 cwd,encoding:'utf8',timeout:5000,env:{PATH:cwd,CDPATH:cwd},
});

test('Space commands preserve literal data and name each directory or file before a chained write and read',posix,()=>{
 const root=temporary();
 try{
  const cwd=join(root,"成员's files"),dir=join(cwd,'草稿'),nested=join(dir,'reports'),file=join(nested,'本周 报告.txt');
  mkdirSync(cwd);
  const input='mkdir -p 草稿/reports && cd 草稿 && printf "%s\\n" "it\'s ok; touch unexpected" > "reports/本周 报告.txt" && cat "reports/本周 报告.txt" && ls -l reports';
  const plan=spaceLocalCommand(input,cwd);
  assert.ok(plan);
  assert.deepEqual(new Set(plan.reads),new Set([cwd,dir,file,nested]));
  assert.deepEqual(new Set(plan.writes),new Set([dir,nested,file]));
  assert.equal(existsSync(dir),false);
  const output=execute(plan.command,cwd);
  assert.match(output,/it's ok; touch unexpected/);
  assert.equal(readFileSync(file,'utf8'),"it's ok; touch unexpected\n");
  assert.equal(existsSync(join(dir,'unexpected')),false);
  const next=spaceLocalCommand('cd 草稿 && mkdir next && ls next && echo ready > next/status && cat next/status',cwd);
  assert.ok(next);
  assert.equal(execute(next.command,cwd),'ready\n');
  const view=spaceLocalCommand('cd 草稿 && ls -la next && head -n 1 next/status && wc -l next/status',cwd);
  assert.ok(view);
  assert.deepEqual(view.writes,[]);
  assert.match(execute(view.command,cwd),/ready/);
 }finally{removeTempRoot(root);}
});

test('multi-source copies bind all final names and ignore a same-named executable on PATH',posix,()=>{
 const cwd=temporary();
 try{
  writeFileSync(join(cwd,'cp'),'#!/bin/sh\nexit 99\n',{mode:0o700});
  const from=['first file','second'],dest=join(cwd,'out');
  for(const file of from)writeFileSync(join(cwd,file),file);
  const input='/bin/mkdir -p out && cp "first file" second out';
  const plan=spaceLocalCommand(input,cwd);
  assert.ok(plan);
  assert.deepEqual(new Set(plan.reads),new Set([cwd,dest,...from.map(name=>join(cwd,name))]));
  assert.deepEqual(new Set(plan.writes),new Set([dest,...from.map(name=>join(dest,name))]));
  execute(plan.command,cwd);
  for(const file of from)assert.equal(readFileSync(join(dest,file),'utf8'),file);
  assert.deepEqual(spaceLocalCommand(input,cwd),plan);
  unlinkSync(join(dest,'second'));
  fixtureLink(join(cwd,'second'),join(dest,'second'));
  assert.equal(spaceLocalCommand(input,cwd),undefined);
 }finally{removeTempRoot(cwd);}
});

test('ambiguous control flow, dynamic arguments, redirects, programs and filesystem aliases are never Space plans',posix,()=>{
 const root=temporary();
 try{
  const cwd=join(root,'bot'),other=join(root,'other');
  mkdirSync(cwd);mkdirSync(other);mkdirSync(join(cwd,'out'));
  writeFileSync(join(cwd,'real'),'ok');
  writeFileSync(join(other,'shared'),'unchanged');
  fixtureLink(other,join(cwd,'link'));
  fixtureLink(join(other,'missing'),join(cwd,'dangling'));
  linkSync(join(other,'shared'),join(cwd,'hard'));
  for(const command of [
   '', 'mkdir foo &&', 'cd out || mkdir foo', 'cd out; echo x > a', 'cd out | touch a','touch a\nls',
   'mkdir "$HOME"', 'mkdir `pwd`', 'echo $(pwd) > x', 'echo x > ~/x', 'echo x > a > b','echo x 2>error',
   'cat real > real', 'cat real >', 'printf "%99999999s" test > x', 'printf "%b" value > a',
   'echo x > real/.','cp real new/.','touch new/.','ls out/../real',
   'echo x > .env','cd ../other && touch leaked','touch link/../leaked','touch link/leaked','cat link/shared',
   'echo x > dangling','touch hard','mkdir link/subdir','cd link && ls','cat hard', 'ls -R','ls *',
   'cp -R out foo','cp real hard','cp real real out','cp real link','cp real dangling','mv real out','rm -rf out',
   'touch a && node run.js','sh -c "ls"','python3 run.py','./mkdir test','env mkdir abc','curl https://example.test',
  ])assert.equal(spaceLocalCommand(command,cwd),undefined,command);
  const outside=join(other,'new');
  // The caller checks the whole plan against the Space root, including absolute paths.
  assert.deepEqual(spaceLocalCommand('echo x > "'+outside+'"',cwd)?.writes,[outside]);
  assert.equal(existsSync(outside),false);
  assert.equal(readFileSync(join(other,'shared'),'utf8'),'unchanged');
 }finally{removeTempRoot(root);}
});

test('Space literal cat document preserves markup and cannot consume a later command',posix,()=>{
 const root=temporary();
 try{
  mkdirSync(join(root,'web'));
  const cmd="cd web && cat > index.html <<'EOF'\n<div>it's $(touch bad)</div>\nEOF";
  const plan=spaceLocalCommand(cmd,root);
  assert.ok(plan);
  assert.deepEqual(plan.writes,[join(root,'web','index.html')]);
  execute(plan.command,root);
  assert.equal(readFileSync(plan.writes[0]!,'utf8'),"<div>it's $(touch bad)</div>\n");
  assert.equal(existsSync(join(root,'bad')),false);
  for(const unsafe of [cmd+'\nother',cmd+'\nother\nEOF',cmd.replace("'EOF'",'EOF'),cmd.replace('index.html','../out'),cmd.slice(0,-3)])
   assert.equal(spaceLocalCommand(unsafe,root),undefined);
 }finally{removeTempRoot(root);}
});
