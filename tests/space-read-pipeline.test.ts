import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,linkSync,mkdirSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {spaceReadPipeline} from '../src/service/space-read-pipeline.js';
import {fixtureLink} from './helpers/fixture-link.js';
import {privateTempDir} from './helpers/private-temp.js';
import {removeTempRoot,tmpRoot} from './helpers/tmp-root.js';

const posix={skip:!['darwin','linux'].includes(process.platform)};

test('a line projection cannot read another input, run code or redirect its output',posix,()=>{
 const cwd=privateTempDir(join(tmpRoot,'space-lines-'));
 try{
  const file=join(cwd,'rows');
  writeFileSync(file,'hit value\n');
  writeFileSync(join(cwd,'awk'),'#!/bin/sh\nexit 99\n',{mode:0o700});
  const single="awk '/hit/ {print FNR, $2}' rows";
  const plan=spaceReadPipeline(single,cwd);
  assert.ok(plan);
  assert.deepEqual(plan.reads,[cwd,file]);assert.deepEqual(plan.writes,[]);
  assert.equal(execFileSync('/bin/sh',['-c',plan.command],{cwd,env:{PATH:cwd},encoding:'utf8'}).trim(),'1 value');
  for(const command of [
   single+' rows',single+' > result',single+' | head -2 rows',single+'; touch result',
   single.replace('rows','-f'),single.replace('rows','name=rows'),single.replace('rows','"$(echo rows)"'),
   single.replace('FNR','ENVIRON'),single.replace('FNR','ARGV'),single.replace('FNR','system("id")'),
   single.replace('FNR','getline'),single.replace('FNR','FNR > "result"'),single.replace('FNR','FNR | "id"'),
   single.replace('/hit/','BEGIN'),single.replace('/hit/','/hit/{system("id")} /x/'),
   single.replace("'/hit/",String.raw`'/hit\//`),single.replace('awk ','awk -v file=rows '),
  ])assert.equal(spaceReadPipeline(command,cwd),undefined,command);
  linkSync(file,join(cwd,'alias'));
  assert.equal(spaceReadPipeline(single,cwd),undefined);
  unlinkSync(file);fixtureLink(join(cwd,'alias'),file);
  assert.equal(spaceReadPipeline(single,cwd),undefined);
  assert.equal(existsSync(join(cwd,'result')),false);
 }finally{removeTempRoot(cwd);}
});

test('Space log summaries bind the source and use only system filters, including repeated and empty counts',posix,()=>{
 const cwd=privateTempDir(join(tmpRoot,'space-summary-'));
 try{
  const dir=join(cwd,"member's log"),file=join(dir,'rows.log');
  mkdirSync(dir);
  writeFileSync(file,'ok a\nok a\nskip\nok b\n');
  for(const name of ['grep','tr','sed','sort','cut','wc'])writeFileSync(join(cwd,name),'#!/bin/sh\nexit 99\n',{mode:0o700});
  const command='cd "'+dir+'" && echo "pass=$(grep -c \'^ok\' rows.log) bad=$(grep -c \'^bad\' rows.log)"; '+
   'echo "summary: $(grep -E \'^ok\' rows.log | sort -u | tr \'\\n\' \' \')"; grep -vn \'^ok\' rows.log | cut -c1-3; '+
   'grep -oE \'^ok .\' rows.log | sed \'s/ok /entry /; s/a/A/\' | sort -u | wc -l';
  const plan=spaceReadPipeline(command,cwd);
  assert.ok(plan);
  assert.deepEqual(plan.reads,[cwd,dir,file]);assert.deepEqual(plan.writes,[]);
  const run=()=>execFileSync('/bin/sh',['-c',plan.command],{cwd,encoding:'utf8',timeout:5000,env:{PATH:cwd}}).trim();
  for(let i=0;i<2;i++)assert.match(run(),/^pass=3 bad=0\nsummary: ok a ok b \n3:s\n *2$/);
  assert.deepEqual(spaceReadPipeline(command,cwd),plan);
  const escaped=spaceReadPipeline("cd \""+dir+"\" && grep ok rows.log | sed 's/name\\\\\": /field /; s/abc//g' | sort",cwd);
  assert.ok(escaped);
  assert.match(escaped.command,/\/usr\/bin\/sed/);
  unlinkSync(file);fixtureLink(join(cwd,'grep'),file);
  assert.equal(spaceReadPipeline(command,cwd),undefined);
 }finally{removeTempRoot(cwd);}
});

test('Space statistics reject second inputs, executable filters, indirect paths and command substitution in file arguments',posix,()=>{
 const cwd=privateTempDir(join(tmpRoot,'space-reject-'));
 try{
  const file=join(cwd,'rows');
  writeFileSync(file,'ok');linkSync(file,join(cwd,'hard'));
  assert.equal(spaceReadPipeline('grep ok rows | wc -l',cwd),undefined);
  unlinkSync(join(cwd,'hard'));
  for(const input of [
   'grep ok rows | sort -o result','grep -f rows rows | wc -l','grep -r ok rows | wc -l','grep ok rows rows | sort',
   'grep ok rows | cut -c1-4 rows','grep ok rows | head -n 1 rows','grep ok rows | sed "s/o/k/w result"',
   'grep ok rows | sed "s/o/k/e"','grep ok rows | sed "s/o/k/;w result"','grep ok rows | tr x y > result',
   'grep ok rows | /tmp/sort','grep ok rows | sh','echo "$(touch result)"; grep ok rows','cd .. && grep ok rows | wc -l',
   'grep ok "$(echo rows)" | sort','grep ok rows | wc -l; touch result','echo "$(grep ok rows; touch result)"; grep ok rows',
   'grep ok rows | tr x "$HOME"','grep ok rows | sort || true','grep ok rows | wc -l 2>&1','grep ok rows | sort &',
   'echo "x@sub$(grep ok rows)"; grep ok rows','grep ok .env | sort','grep ok ../rows | sort','grep ok rows | wc -l\n',
  ])assert.equal(spaceReadPipeline(input,cwd),undefined,input);
  assert.equal(existsSync(join(cwd,'result')),false);
 }finally{removeTempRoot(cwd);}
});
