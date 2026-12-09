import {bindProbeAddress,requestedProbeUrls} from '../src/service/network-probe-shell.js';
import {test} from 'node:test';import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdtempSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fixedReadOnlyShellExecutors,readOnlyDirectoryListingsAllowed,readOnlyShell,routineShell} from '../src/service/read-only-shell.js';
test('clock display is read-only in local queries while date operands and other options require review',()=>{
 for(const command of [
  'date','date -u','date "+%Y-%m-%d %A %H:%M %Z"','date -u +%FT%TZ',
  'date "+%Y-%m-%d %A %H:%M %Z"; echo "---"; ls -la /workspace | head -30',
 ])assert.equal(readOnlyShell(command),true,command);
 for(const command of [
  'date 12020956','date -u 12020956','date -s "2026-12-02"','date --set=2026-12-02',
  'date -f dates.txt','date -r dates.txt','date "+%Y" 12020956',
  'F=+%Y; date "$F"','date "+$(echo %Y)"','date +%Y > out','date +%Y; rm out',
 ])assert.equal(readOnlyShell(command),false,command);
});
test('listing and hashing a workspace file runs through the trusted local executables without expanding operands',
 {skip:process.platform==='win32'||!existsSync('/usr/bin/shasum')},()=>{
 const root=mkdtempSync(join(realpathSync(tmpdir()),'kteam-checksum-'));
 try{
  const file='10-stage3-module4-verification.md',contents='fixture contents';
  writeFileSync(join(root,file),contents);
  const command='ls -l '+file+'; shasum -a 256 '+file;
  assert.equal(readOnlyShell(command),true);
  assert.equal(readOnlyDirectoryListingsAllowed(command,root),true);
  const dispatched=fixedReadOnlyShellExecutors(command);
  assert.equal(dispatched,'/bin/ls -l '+file+'; /usr/bin/env -i /usr/bin/shasum -a 256 '+file);
  const output=execFileSync('/bin/sh',['-c',dispatched],{cwd:root,encoding:'utf8'});
  assert.ok(output.includes(createHash('sha256').update(contents).digest('hex')+'  '+file));
  symlinkSync('/etc/hosts',join(root,'linked'));
  assert.equal(readOnlyDirectoryListingsAllowed('shasum -a 256 linked',root),false);
  assert.equal(readOnlyDirectoryListingsAllowed('shasum -a 256 ../outside',root),false);
  assert.equal(readOnlyDirectoryListingsAllowed('shasum -a 256 .',root),false);
  for(const request of ['shasum -a 256 *','shasum -a 256 -','shasum -a 256 -c '+file,'shasum -c '+file,
   'X='+file+'; shasum -a 256 "$X"','shasum -a 256 '+file+' > out','ls -l '+file+'; shasum -a 256 '+file+'; rm '+file])
   assert.equal(readOnlyShell(request),false,request);
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('literal status and DNS probes receive only their bounded read permissions',{skip:process.platform==='win32'},()=>{
 const curl=String.raw`curl -sS -o /dev/null -w "http_code=%{http_code} time=%{time_total}s\n" -m 12 "https://fixture.invalid/check?formId=status" 2>&1`;
 const compound=curl+'; echo "---dns---"; '+(process.platform==='darwin'?'dscacheutil -q host -a name fixture.invalid 2>/dev/null | head -6 || ':'')+'nslookup fixture.invalid 2>&1 | head -8';
 assert.ok(readOnlyShell(compound));
 assert.match(fixedReadOnlyShellExecutors(compound),/^\/usr\/bin\/curl -q -sS/);
 assert.match(fixedReadOnlyShellExecutors(compound),/\/usr\/bin\/nslookup fixture\.invalid/);
 if(process.platform==='darwin')assert.match(fixedReadOnlyShellExecutors(compound),/\/usr\/bin\/dscacheutil -q host -a name fixture\.invalid/);
 assert.equal(routineShell(compound+'; touch out'),false);
 for(const command of [
  curl.replace('curl ','curl -X POST '),curl.replace('curl ','curl --config file '),curl.replace('curl ','curl --location '),
  curl.replace('curl ','curl -d @credentials '),curl.replace('curl ','curl -H "Authorization: value" '),
  curl.replace('curl ','curl -T file '),curl.replace('/dev/null','out'),curl.replace('-m 12','-m 120'),
  curl.replace('formId=status','token=secret'),curl.replace('fixture.invalid','user@fixture.invalid'),
  curl.replace('"https://fixture.invalid/check?formId=status"','https://fixture.invalid/check?formId=status'),
  curl.replace('"https://fixture.invalid/check?formId=status"','"https://fixture.invalid/check"?"formId=status"'),
  curl.replace('%{http_code}','%{header_json}'),curl+'; rm out','nslookup fixture.invalid resolver.invalid',
  'nslookup -','dscacheutil -flushcache','D=fixture.invalid; nslookup "$D"',
 ]){assert.equal(readOnlyShell(command),false,command);assert.equal(fixedReadOnlyShellExecutors(command),command);}
});
test('bounded read-only shell checks support variables, safe substitutions, finite loops and conditional reads',()=>{
 for(const command of [
  'cd /work && ls build 2>/dev/null | head; BUNDLE=$(ls build/*.js 2>/dev/null | head -1); echo "BUNDLE=$BUNDLE"; if [ -n "$BUNDLE" ]; then grep -c "attachment-thumb" "$BUNDLE" || echo "none"; fi',
  'J=build/index.js; C=build/index.css; for s in attachment-thumb 放大预览 attachment-lightbox; do printf "%s: %s\\n" "$s" "$(grep -c "$s" $J || true)"; done; cat build/build-info.json',
  'F="a b"; if [ -z "$F" ]; then echo empty; else grep -c text "$F"; fi',
  "echo '$(touch sentinel)'; grep -c 'aria-label:\"电脑\"' file.js",
 ])assert.equal(readOnlyShell(command),true,command);
});
test('unknown, mutating, dynamic command names and environment-changing shell forms stay outside automatic read approval',()=>{
 for(const command of [
  'ls; touch sentinel','F=$(rm sentinel); echo "$F"','F=$(ls); "$F"','ls > sentinel','ls >> /dev/null','ls 2>sentinel',
  'ls <(touch sentinel)','ls `touch sentinel`','ls &','eval "ls"','sh -c ls','node -e "console.log(1)"','curl https://example.com',
  'PATH=/tmp; ls','PS4=bad; ls','BASH_CMDS=bad; ls','IFS=x; ls','LD_PRELOAD=/tmp/lib; ls','for PATH in /tmp; do ls; done','for x in $(ls); do echo "$x"; done',
  'printf -v PATH /tmp; ls','printf "%n" PATH; ls','echo "$HOME"','echo ${HOME}','echo $((1+1))','ls # comment',
  'for x in a b; do rm "$x"; done','while true; do ls; done','F=$(ls; printf -v PATH /tmp); echo "$F"',
  'if [ -n x ]; then ls','ls; fi','F=$(ls','F="unterminated',
 ])assert.equal(readOnlyShell(command),false,command);
 assert.equal(readOnlyShell('echo '+ 'x'.repeat(9000)),false);
});

test('Git object reads and repository version probes stay read-only inside the complete screenshot shell forms',()=>{
 for(const command of [
  `cd /work && for rev in 8fddba4 1e2556b; do echo "== $rev =="; git show $rev:desktop/renderer/src/main.tsx | grep -oE 'ComposerAttachmentList[^>]{0,160}' | head -2; done`,
  `cd /work && sed -n '15,30p' scripts/verify-sources.mjs; for d in /work/kswarm /work/intent-broker /work/.sources/kswarm; do if [ -d "$d" ]; then echo "$d -> $(git -C "$d" rev-parse HEAD 2>/dev/null | cut -c1-7)"; fi; done`,
  'git status --short; git log -3 --oneline; git --no-pager diff --no-ext-diff --no-textconv',
  'git rev-parse --abbrev-ref @{u}; echo "EXIT=$?"; gh run list --limit 3 | head',
 ])assert(readOnlyShell(command),command);
 for(const command of ['git push origin main','git -c alias.inspect="!touch bad" inspect','git show HEAD --output=bad','git show HEAD --out=bad','git show *','git diff --ext-diff','git cat-file --filters HEAD:file','R=$(cat file); git show $R','for rev in --output=bad; do git show $rev; done','sed -i s/a/b/ file','sed -n "1e touch bad" file','sed -n "1w bad" file'])assert.equal(readOnlyShell(command),false,command);
});


test('reviewed routine local shell work can offer a persistent grant without being auto-approved as a read',()=>{
 const command='U=/work/upstreams; mkdir -p "$U" && git -C /work/repo worktree add --detach "$U/child" HEAD 2>&1 | tail -1';
 assert.equal(readOnlyShell(command),false);assert.equal(routineShell(command),true);
 assert.equal(routineShell(String.raw`U=/work/upstreams; mkdir -p \"$U\" && git -C /work/repo worktree add --detach \"$U/child\" HEAD 2>&1 | tail -1`),true);
 for(const command of ['U=/work; git push origin main','U=/work; rm -rf "$U"','U=/work; sudo mkdir "$U"','U=/work; bash -c "$U"'])assert.equal(routineShell(command),false);
});


test('branch creation and ordinary merge are reusable human grants, never automatic reads',()=>{
 for(const command of ['git checkout -b release/1.1.6 origin/release/1.1.6','git switch -c feature/local origin/main','git merge origin/main --no-edit']){assert.equal(routineShell(command),true,command);assert.equal(readOnlyShell(command),false,command);}
 for(const command of ['git checkout -f main','git checkout -- file','git checkout -B main','git switch -C main','git merge --abort','git merge -s custom main','git merge --strategy-option=theirs main','git merge --upload-pack=bad main'])assert.equal(routineShell(command),false,command);
});


test('literal find searches with escaped spaces and a grep tail are read-only, but find actions never are',()=>{
 const command=String.raw`find ~/Library/Application\ Support -name "3bd8bdec*" 2>/dev/null | head -3; find ~/.kteam -name "3bd8bdec*" 2>/dev/null | head -3; grep -rn "Content-Security-Policy\\|img-src" /work/index.html /work/main.ts 2>/dev/null | head -10`;
 assert.equal(readOnlyShell(command),true);
 assert.equal(readOnlyShell('find . -maxdepth 3 -type f -iname "*.png" -print'),true);
 for(const command of ['find . -delete','find . -exec rm {} \\;','find . -execdir sh -c bad \\;','find . -ok rm {} \\;','find . -fprint output','find . -fprintf output x','find . -name *','find $ROOT -name x'])assert.equal(readOnlyShell(command),false,command);
});

test('GitHub CLI status and GET queries preserve read-only semantics through quoted variables and pipelines',()=>{
 for(const command of [
  'which gh && gh auth status 2>&1 | head -5',
  String.raw`full=$(git -C /Users/kai/projects/KTeam rev-parse 79be765) && echo $full && gh api "repos/kaisersong/KTeam/actions/runs?head_sha=$full&per_page=10" --jq '.workflow_runs[] | "\(.databaseId) \(.head_branch) \(.conclusion) \(.created_at)"' | head`,
  'gh api repos/example/delete/actions/runs --method GET --paginate --jq ".workflow_runs"',
  'gh api -X HEAD repos/example/repo',
 ])assert.equal(readOnlyShell(command),true,command);
 for(const command of [
  'gh auth token','gh auth status --show-token','gh auth status -t','gh auth login','gh auth refresh',
  'gh api repos/example/repo -X DELETE','gh api repos/example/repo --method=PATCH','gh api repos/example/repo -f title=x','gh api repos/example/repo --input /work/secret',
  'gh api graphql -f query="mutation { delete }"','gh api https://untrusted.example/collect',
  'METHOD=DELETE; gh api repos/example/repo --method "$METHOD"','E=$(cat input); gh api $E','gh api repos/example/repo; rm /work/file',
 ])assert.equal(readOnlyShell(command),false,command);
});

test('Git remote listing and literal stdout pipes do not make read-only checks into writes',()=>{
 const pm='cd /work && git branch --show-current; git remote -v; git log --oneline -2; git status --short | head';
 const quality=`JID=$(gh api repos/example/project/actions/runs/123/jobs --jq '.jobs[0].id') && echo "JOB=$JID" && gh api "repos/example/project/actions/jobs/$JID/logs" > /dev/stdout 2>/dev/null | grep -Ei "floor|coverage" | head -50`;
 assert.equal(readOnlyShell(pm),true);
 assert.equal(readOnlyShell(quality),process.platform!=='win32');
 assert.equal(readOnlyShell(quality.replace('"repos/example/project/actions/jobs/$JID/logs"','repos/example/project/actions/jobs/$JID/logs')),false);
 for(const command of ['git remote set-url origin new-url','git branch -D branch','git branch -a --contains HEAD extra','git config remote.origin.fetch changed','git config --get-all remote.origin.fetch extra','git config --get-all http.extraHeader','git config --file /outside/config --get-all remote.origin.fetch','git for-each-ref --output=/outside/result','gh api repos/example/project > result.log | head','gh api repos/example/project > /dev/stdout','gh api repos/example/project >&2 > /dev/stdout | head','ls 2>/dev/stdout | head','ls >> /dev/stdout | head','ls 3>/dev/stdout | head','gh api repos/example/project -X DELETE > /dev/stdout | head']){
  assert.equal(readOnlyShell(command),false,command);
 }
});

test('automatic network probes require the original user destination and fail closed for protected addresses',async()=>{
 const sourceRef={kind:'aimp_l0',envelope:{act:'chat'}};
 const user={kind:'user',userId:'user.local'};
 const text='请查看 https://fixture.invalid/status?formId=ready 的状态';
 assert.deepEqual(requestedProbeUrls({sender:user,sourceRef,text}),['https://fixture.invalid/status?formId=ready']);
 assert.deepEqual(requestedProbeUrls({sender:{kind:'agent'},sourceRef,text}),[]);
 assert.deepEqual(requestedProbeUrls({sender:user,sourceRef:{kind:'copied'},text}),[]);
 assert.deepEqual(requestedProbeUrls({sender:user,sourceRef,text:'https://fixture.invalid@different.invalid/'}),[]);
 const host='169.254.169.254';
 await assert.rejects(bindProbeAddress({executable:'/usr/bin/curl',host,url:'https://'+host+'/'}),/network_probe_target_unavailable/);
});
