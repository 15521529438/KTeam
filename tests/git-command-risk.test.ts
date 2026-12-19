import {test} from 'node:test';import assert from 'node:assert/strict';
import {gitCommandRisk} from '../src/service/git-command-risk.js';
import {rawTerminalRequiresConfirmation} from '../src/service/terminal-permissions.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {analystQuery} from './helpers/analyst-query.js';
import {readOnlyShell,routineShell} from '../src/service/read-only-shell.js';

test('Git queries inspect the subcommand and display options independently of local write grants',async()=>{
 const core=await sharedRuntime();
 const refs="git for-each-ref --format='%(refname:short) %(objectname:short) %(subject)' refs/heads";
 assert.equal(readOnlyShell(refs+' | head -20 | cut -c1-140'),true);
 for(const command of [refs.replace('subject','signature'),refs.replace('subject','subject:unknown'),
  refs+' --shell',refs+' > other',refs+' | sh',refs+'; git branch -D old']){
  assert.equal(readOnlyShell(command),false,command);
 }
 for(const suffix of ['stash list','stash list -n 2 --date=iso --format="%gd %h %s"','stash list --oneline -3',
  'worktree list --porcelain -z','worktree list -v','branch -vv']){
  const command='git --no-pager -C /repo '+suffix;
  assert.equal(readOnlyShell(command),true,command);
  assert.equal(rawTerminalRequiresConfirmation(core,command),false,command);
 }
 for(const suffix of ['stash push -u -m "working state"','switch feature/example']){
  assert.equal(readOnlyShell('git '+suffix),false,suffix);
  assert.equal(routineShell('git '+suffix),true,suffix);
 }
 for(const suffix of ['stash','stash clear','stash drop','stash list --output=file','stash list --ext-diff','stash list --format=%G?',
  'stash list --pretty=custom','worktree list --output=file','worktree remove other','branch -D other','branch -f other HEAD',
  'show --show-signature','log --out=destination','diff --output destination','log --textconv']){
  const command='git -C /repo '+suffix;
  assert.equal(readOnlyShell(command),false,command);
  assert.equal(rawTerminalRequiresConfirmation(core,command),true,command);
 }
});
test('Git option scope distinguishes grep counts and switch creation from global configuration',async()=>{
 const core=await sharedRuntime();
 for(const command of ["git grep -c 'sourceMessageIds:\\[\\]' origin/main -- src/","git grep -o 'cost:null' HEAD -- src/",'git switch -c local origin/main','git fetch origin','git -C /work/repo grep -c config HEAD','git commit -m "config remote gc"']){assert.equal(gitCommandRisk(command),false,command);assert.equal(rawTerminalRequiresConfirmation(core,command),false,command);}
 assert.equal(rawTerminalRequiresConfirmation(core,analystQuery),false);
 assert.equal(rawTerminalRequiresConfirmation(core,'git config --get-all remote.origin.fetch'),false);
 for(const command of ['git config remote.origin.fetch replacement','git remote set-url origin new-url','GIT_CONFIG=/outside/config git config --get-all remote.origin.fetch','git --git-dir=/outside config --get-all remote.origin.fetch'])assert.equal(rawTerminalRequiresConfirmation(core,command),true,command);
 assert.equal(gitCommandRisk('GIT_TERMINAL_PROMPT=0 timeout 25 git ls-remote --heads origin 2>&1'),false);
 for(const command of [
  'timeout 25 git remote set-url origin https://example.invalid/repo',
  'timeout 25 git push origin main',
  'GIT_SSH_COMMAND=unexpected timeout 25 git ls-remote origin HEAD',
  'timeout 25 git ls-remote --upload-pack=unexpected origin HEAD',
  'timeout 25 git ls-remote --u=unexpected origin HEAD',
  'timeout 25 git ls-remote ext::unexpected HEAD',
  'timeout --unknown 25 git ls-remote origin HEAD'
 ])assert.equal(rawTerminalRequiresConfirmation(core,command),true,command);
 for(const command of ['git -c core.sshCommand=unexpected fetch origin','git -C /work/repo --config-env=core.sshCommand=COMMAND fetch origin','git --exec-path=/outside grep text','git push origin main','git reset --hard','git checkout -f main','git switch -C local','git merge -s custom origin/main','git branch -D local','git tag --delete tag','git worktree remove child','git commit --amend','git grep -Ounexpected text'])assert.equal(rawTerminalRequiresConfirmation(core,command),true,command);
});
