import {spacePythonCandidate} from './space-python-files.js';
import {pythonJsonQuery} from '../protocol/python-json-query.js';
import {scanShell} from './shell-words.js';
import {localTerminalObservation} from './local-terminal-observation.js';
import {analyzeTerminalCommand,type TerminalAnalysis,terminalDevicePairing,terminalEnterpriseApproval} from './terminal-diagnostics.js';
export const HARNESS_PERMISSION_POLICY_VERSION='tool-actions-37';
import {readOnlyShell,routineShell} from './read-only-shell.js';
import {readOnlyWindowsShell} from './windows-shell.js';
import {gitCommandRisk} from './git-command-risk.js';
const genericInterpreterWarnings=new Set(['interpreter eval may execute system commands','pipe to interpreter','eval executes dynamically constructed commands','pipe to shell interpreter']);
export function inspectableTerminalRisk(core:any,command:string){
 const risk=core.classifyBashCommand(command);
 return risk.level==='safe'||risk.level==='warn'&&genericInterpreterWarnings.has(risk.reason);
}
/** Conservative command inspection for reusable directory grants, never an execution replay rule. */
export function terminalCommands(core:any,command:string):string[]|undefined{
 if(!command||/[\n\r`$]/.test(command))return;
 const parsed=core.parseCommandSegments(command);if(!parsed.valid||!parsed.segments.length)return;
 return parsed.segments;
}
function probeProgram(segment:string){
 const direct=/^(?:\/(?:usr\/)?s?bin\/)?(sdef|plutil|strings|ps|lsof|pgrep|lsappinfo)(?:\s|$)/.exec(segment.trim());
 if(direct)return direct[1];
 if(!/\b(?:ps|lsof|pgrep|lsappinfo|sdef|plutil|strings)\b/.test(segment.replace(/['"\\]/g,'')))return;
 try{
  const tokens=scanShell(segment);
  for(const token of tokens){
   if(token.kind!=='word')return;
   const word=token.value;
   if(/^[a-zA-Z_]\w*=/.test(word)||['if','then','elif','else','while','until','do','!','time','exec','command','env','/usr/bin/env','--'].includes(word))continue;
   return word.replace(/^\/(?:usr\/)?s?bin\//,'');
  }
 }catch{/* Invalid shell input cannot produce a trusted process query. */}
}
/** A trusted working directory admits commands by risk, never by a command-name allowlist. */
export interface TerminalConfirmation {reason:string;segment?:string}
// Raw shell grants cannot substitute for a scoped executor or for a typed retry.
export function rawTerminalRequiresConfirmation(core:any,command:string,analysis=analyzeTerminalCommand(command)){
 return analysis.kind!=='other'||!!terminalConfirmation(core,command,analysis);
}
export function terminalConfirmation(core:any,command:string,analysis=analyzeTerminalCommand(command)):TerminalConfirmation|undefined{
 if(analysis.kind==='confirm')return {reason:analysis.reason,segment:analysis.segment};
 if(analysis.kind!=='other')return;
 if(spacePythonCandidate(command)&&!pythonJsonQuery(command,'/'))
  return {reason:'无法在已授权空间中验证脚本的全部文件操作',segment:'Python 标准输入脚本'};
 const classification=core.classifyBashCommand(command);
 // Generic interpreter capability warnings are not evidence of a dangerous action.
 // Actual destructive operations below and core hard denies still require confirmation.
 if(!command.trim()||command.length>65536||command.includes('\0'))return {reason:'命令内容无法安全核对'};
 const parsed=core.parseCommandSegments(command),segments:string[]=parsed.segments;
 if(terminalEnterpriseApproval(command)&&!analysis.diagnostic)return {reason:'推进云之家审批流程',segment:parsed.valid?segments.find(value=>/\bapproval\s+flow\s+approve\b/.test(value)):undefined};
 if(terminalDevicePairing(command))return {reason:'更改指定设备的无线配对',segment:parsed.valid?segments.find(value=>/\bwifi\s+(?:on|off)\b/.test(value)):undefined};
 if(classification.level!=='safe'&&!(classification.level==='warn'&&genericInterpreterWarnings.has(classification.reason))){
  const segment=parsed.valid?segments.find(value=>core.classifyBashCommand(value).reason===classification.reason):undefined;
  return {reason:'终端策略要求单独核对这项操作',segment};
 }
 if(readOnlyShell(command,word=>!core.isSensitiveToolInvocation('read',{file_path:word})))return;
 if(process.platform==='win32'&&readOnlyWindowsShell(command,word=>!core.isSensitiveToolInvocation('read',{file_path:word})))return;
 const inspected=segments.filter(segment=>!readOnlyShell(segment,word=>!core.isSensitiveToolInvocation('read',{file_path:word})));
 const git=inspected.map(segment=>({segment,risk:gitCommandRisk(segment)})),restrictedGit=git.find(value=>value.risk===true);
 if(restrictedGit)return {reason:'这段 Git 操作需要单独确认',segment:parsed.valid?restrictedGit.segment:undefined};
 const opaqueGit=git.filter(value=>value.risk===undefined).map(value=>value.segment);
 const checks=[
  {pattern:/(?:^|\s)--no-sandbox(?:\s|$)/,reason:'命令要求关闭进程沙箱，超出普通文件写入范围',source:inspected},
  {pattern:/(?:^|\s)--enable-unsafe-swiftshader(?:\s|$)/,reason:'命令要求启用浏览器的非安全软件渲染模式',source:inspected},
  {pattern:/\biphone-control\s+(?:wifi\s+(?:on|off)|select|setup)(?:\s|$)/,reason:'更改设备配对、连接目标或控制设置',source:inspected},
  {pattern:/(?:^|[\s/;&|=])(?:rm|rmdir|rd|unlink|shred|truncate|del|erase|Remove-Item|sudo|chmod|chown)(?:\s|$)/i,reason:'删除文件、修改权限或请求系统提权',source:inspected},
  {pattern:/\bgit\b[^;|&\n]*\b(?:push|reset|clean|restore|rebase|filter-branch)\b/,reason:'推送或改写 Git 历史',source:opaqueGit},
  {pattern:/\bgit\b[^;|&\n]*\bstash\b/,reason:'无法核对 Git 暂存操作',source:opaqueGit},
  {pattern:/\bgit\b[^;|&\n]*(?:\s(?:-c|--config-env|--exec-path)(?:[=\s]|$)|\b(?:config|remote|gc)\b)/,reason:'修改 Git 配置或维护仓库',source:opaqueGit},
  {pattern:/\bgit\b[^;|&\n]*\b(?:checkout|switch)\b[^;|&\n]*(?:\s(?:-[fBC]|--force|--discard-changes|--force-create)(?:\s|=|$)|\s--\s)/,reason:'强制切换分支或替换工作区文件',source:opaqueGit},
  {pattern:/\bgit\b[^;|&\n]*\bmerge\b[^;|&\n]*(?:--abort|--strategy|\s-s(?:\s|$))/,reason:'更改 Git 合并行为',source:opaqueGit},
  {pattern:/(?:^|[;\s])(?:PATH|ENV|BASH_ENV|LD_PRELOAD|DYLD_INSERT_LIBRARIES)=/,reason:'修改命令执行环境',source:inspected},
  {pattern:/\bgit\b[^;|&\n]*\b(?:branch|tag)\b[^;|&\n]*(?:\s-[dD](?:\s|$)|--delete)/,reason:'删除 Git 分支或标签',source:opaqueGit},
  {pattern:/\bgit\b[^;|&\n]*\bworktree\s+(?:remove|prune|move|repair)\b/,reason:'删除、移动或修复 Git 工作树',source:opaqueGit},
  {pattern:/\bgit\b[^;|&\n]*\bcommit\b[^;|&\n]*--amend/,reason:'修改最近一次提交',source:opaqueGit},
  {pattern:/(?:\.git|\$gitdir|\$GIT_DIR)\/(?:hooks|config)(?:\/|\s|$)/i,reason:'访问 Git 钩子或配置',source:inspected},
  {pattern:/\bgh\b[^;|&\n]*\b(?:create|edit|delete|merge|close|reopen|rerun|cancel|upload|fork|sync|auth|api|secret|variable)\b/,reason:'可能更改 GitHub 状态或访问账户配置',source:inspected},
  {pattern:/\bfind\b[^;|&\n]*(?:-delete|-exec|-ok|-fprint)/,reason:'搜索命令同时执行其他操作或写入结果',source:inspected},
  {pattern:/\b(?:unlinkSync|rmdirSync|rmSync|rmtree|remove|unlink)\s*\(/,reason:'脚本含文件删除操作',source:inspected},
  {pattern:/\b(?:curl|wget)\b[^;|&\n]*(?:--upload-file|--data|-d\s|-X\s+(?:POST|PUT|PATCH|DELETE))/,reason:'网络请求携带写入方法或上传内容',source:inspected},
 ];
 const plain=(value:string)=>value.replace(/["']/g,'');
 for(const {pattern,source,reason} of checks){
  if(pattern.test(plain(source.join(';')))){
   return {reason,segment:parsed.valid?source.find(value=>pattern.test(plain(value))):undefined};
  }
 }
 const network=/(?:^|[\s;&|])(?:\/[^\s]+\/)?(?:curl|wget)(?:\s|$)/;
 const networkSegment=segments.find(value=>network.test(plain(value)));
 if(networkSegment){
  return {reason:'终端网络请求的目标或方法需要核对',segment:parsed.valid?networkSegment:undefined};
 }
 // A working directory cannot authorize access to the machine's process information.
 const processQuery=segments.find(value=>['ps','pgrep','lsof','lsappinfo'].includes(probeProgram(value)??''));
 if(processQuery&&!analysis.diagnostic)return {reason:'查询系统进程、启动参数或打开的连接，超出工作目录的文件权限',segment:processQuery};
 const appProbe=segments.find(value=>value.includes('/Applications/')&&['sdef','strings','plutil'].includes(probeProgram(value)??''));
 if(appProbe)return {reason:'访问系统应用目录中的程序文件，超出工作目录的文件权限',segment:appProbe};
}

export function lowRiskTerminalQuery(core:any,command:string,analysis=analyzeTerminalCommand(command)){
 if(readOnlyTerminalCommands(core,command,analysis))return true;
 if(rawTerminalRequiresConfirmation(core,command,analysis))return false;
 const segments=terminalCommands(core,command);if(!segments)return false;
 return segments.every((raw:string)=>{
  const segment=raw.replace(/(?:^|\s)2>\s*\/dev\/null(?=\s|$)/g,' ').trim();
  if(/[<>]/.test(segment))return false;
  if(/^(?:ls|pwd|echo)(?:\s|$)/.test(segment))return true;
  // Read-only gh forms. Unknown subcommands/options remain covered by the explicit grant path.
  return /^gh\s+(?:run\s+(?:view|list)|pr\s+(?:view|list|checks|status)|issue\s+(?:view|list|status)|release\s+(?:view|list)|repo\s+view)(?:\s|$)/.test(segment);
 });
}

/** Individual read commands also pass through original deny rules, including inside branches. */
export function readOnlyTerminalCommands(core:any,command:string,analysis:TerminalAnalysis=analyzeTerminalCommand(command)):string[]|undefined{
 const safe=core.classifyBashCommand(command).level==='safe';
 if(process.platform==='win32')return safe&&readOnlyWindowsShell(command,word=>!core.isSensitiveToolInvocation('read',{file_path:word}))?[command]:undefined;
 if(!inspectableTerminalRisk(core,command))return;
 if(analysis.kind==='confirm'||analysis.kind==='retry')return;
 const diagnostic=analysis.diagnostic;
 if(diagnostic&&!diagnostic.download&&!diagnostic.modelProbeBase)return core.parseCommandSegments(command).segments;
 const observation=localTerminalObservation(command);
 if(observation&&!rawTerminalRequiresConfirmation(core,command))return observation.segments;
 if(!safe)return;
 const commands:string[]=[];if(!readOnlyShell(command,word=>!core.isSensitiveToolInvocation('read',{file_path:word}),value=>commands.push(value)))return;return commands;
}

/** These commands still require an initial human grant; they are never read-only auto approval. */
export function routineTerminalCommands(core:any,command:string):string[]|undefined{
 const commands:string[]=[];if(process.platform==='win32')return;if(core.classifyBashCommand(command).level!=='safe'||!routineShell(command,word=>!core.isSensitiveToolInvocation('read',{file_path:word}),value=>commands.push(value)))return;return commands;
}
