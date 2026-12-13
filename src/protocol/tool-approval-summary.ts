import {imessageApprovalFront, imessageSendTool} from './imessage-approval.js';
/** Presentation only. Never used to grant permission or classify a command as safe. */
export interface ApprovalSummary {summary:string;target?:string}
export const mixedInspectionWarning = '这条命令包含检查和删除。允许本次将执行完整命令，请先核对命令及删除目标。';
export function applicationApprovalLabel(appName:unknown){
 return '允许本次工作操作'+(typeof appName==='string'&&appName.trim()?' '+appName:'此应用');
}
export function fileOperationLabel(operation:unknown){
 return operation==='delete'?'删除文件':'覆盖文件';
}
export function approvalReceiptSummary(approval:{status?:string;execution?:string;cancelledBeforeExecution?:boolean;policyAllowed?:boolean;policyDeferred?:boolean;windowScope?:boolean;windowAppScope?:boolean;windowAppName?:unknown;applicationGrant?:boolean;fileGrant?:unknown}){
 if(approval.policyDeferred)return {title:'原步骤未执行',detail:'影响无法核对，任务可以换用可验证的方式继续。'};
 if(approval.status==='denied')return {title:'已拒绝',detail:'已拒绝这项操作。'};
 if(approval.status==='expired')return {title:'确认已过期',detail:'可以从工作记录查看当前状态。'};
 if(approval.cancelledBeforeExecution||approval.status==='cancelled')return {title:'操作已取消',detail:'原请求已关闭。'};
 if(approval.status!=='allowed')return;
 const savedApplication='已保存应用的长期授权。可在设置中撤销。';
 if(approval.applicationGrant){
  if(approval.execution==='failed')return {title:'执行失败',detail:savedApplication};
  if(approval.execution==='completed')return {title:'已完成',detail:savedApplication};
  if(!approval.execution||approval.execution==='allowed')return {title:'已长期允许此应用',detail:'此成员在之后的工作中也可以操作此应用。'};
 }
 if(approval.fileGrant&&(approval.fileGrant==='overwrite'||approval.fileGrant==='delete')){
  const detail='已保存此文件的'+(approval.fileGrant==='delete'?'删除':'覆盖')+'授权。可在设置中撤销。';
  if(approval.execution==='failed')return {title:'执行失败',detail};
  if(approval.execution==='completed')return {title:'已完成',detail};
  if(!approval.execution||approval.execution==='allowed')return {title:'已长期允许'+fileOperationLabel(approval.fileGrant),detail};
 }
 if(approval.execution==='completed')return {title:'已完成',detail:approval.windowAppScope?'已'+applicationApprovalLabel(approval.windowAppName)+'。':approval.windowScope?'已授权本次工作查看、点击和滚动此窗口。':'执行结果已记录。'};
 if(approval.execution==='failed')return {title:'执行失败',detail:'请在工作记录查看结果。'};
 if(approval.execution==='unknown')return {title:'正在核对结果',detail:'先核对原操作的结果，再决定如何继续。'};
 if(approval.execution==='executing')return {title:'执行中',detail:'已认领这项操作。'};
 if(approval.execution==='recorded')return {title:'执行已结束',detail:'请在工作记录查看结果。'};
 if(approval.windowScope)return {title:approval.windowAppScope?'已'+applicationApprovalLabel(approval.windowAppName):'已允许本次工作操作此窗口',detail:'正在等待第一步执行。'};
 return {title:approval.policyAllowed?'已自动核对，等待执行':'已允许，等待执行',detail:'结果会更新在原操作记录。'};
}
export function approvalChangeText(value:unknown):string|undefined {
 if(!value||typeof value!=='object')return;
 const {kind,beforeBytes,afterBytes}=value as Record<string,unknown>;
 if(kind==='mail'){
  const {account,recipients}=value as Record<string,unknown>;
  if(typeof account==='string'&&account.length<=254&&Number.isInteger(recipients)&&Number(recipients)>0&&Number(recipients)<=20)
   return '从 '+account+' 向 '+recipients+' 位收件人发送新邮件';
  return;
 }
 const bytes=(amount:unknown)=>typeof amount==='string'&&/^\d{1,20}$/.test(amount)?amount+' 字节':undefined;
 const before=bytes(beforeBytes),after=bytes(afterBytes);
 if(!after)return;
 if(kind==='create')return '新建文件，写入 '+after;
 if(kind==='replace'&&before)return '替换现有文件，'+before+' → '+after;
 if(kind==='edit'&&before)return '替换文件中的一处内容，'+before+' → '+after;
}
const short=(value:string)=>value.length>100?value.slice(0,97)+'…':value;
const name=(value:unknown)=>typeof value==='string'?short(value.replace(/[\\/]+$/,'').split(/[\\/]/).pop()||value):undefined;
function words(value:string):string[]|undefined {
 if(/[\n\r`$;|<>\\]/.test(value))return;
 const tokens:string[]=[];let rest=value.trim();
 while(rest){
  const match=/^(?:"[^"\n]*"|'[^'\n]*'|[^\s"']+)(?=\s|$)/.exec(rest);if(!match)return;
  const token=match[0];tokens.push(/^['"]/.test(token)?token.slice(1,-1):token);rest=rest.slice(token.length).trimStart();
 }
 return tokens;
}
function gitAction(command:string){
 const tokens=words(command.trim());if(!tokens||tokens.shift()!=='git')return;
 let target:string|undefined;if(tokens[0]==='-C'){tokens.shift();target=name(tokens.shift());if(!target)return;}
 const action=tokens.shift(),flags=tokens;
 const knownFlags=flags.every(flag=>/^(?:-\d+|-n\d*|\d+|--oneline|--short|--stat|--name-only|--name-status|--branch|--porcelain(?:=v[12])?|--max-count=\d+|-s|-sb|-b)$/.test(flag));
 if(action==='log'&&knownFlags)return {label:'最近的提交记录',target};
 if(action==='status'&&knownFlags)return {label:'项目当前的修改情况',target};
 if(action==='diff'&&knownFlags)return {label:'项目文件的改动',target};
 if(action==='branch'&&flags.length===1&&flags[0]==='--show-current')return {label:'当前分支',target};
 const labels:Record<string,string>={commit:'创建 Git 提交',push:'向远程仓库推送内容',pull:'拉取并合并远程仓库的更新',fetch:'获取远程仓库的更新',checkout:'切换或恢复项目文件',switch:'切换项目分支',reset:'重置项目的 Git 状态',clean:'清理未跟踪的项目文件',merge:'合并项目分支',rebase:'调整项目提交历史',add:'将项目修改加入暂存区'};
 // Unrecognised options and shell syntax stay generic; never label them as a read.
 return {label:action&&Object.hasOwn(labels,action)?labels[action]!:'执行 Git 操作',target,operation:true};
}

const terminalReadLabels:Record<string,string>={ls:'查看目录内容',cat:'读取文件',head:'读取文件开头',tail:'读取文件末尾',stat:'查看文件属性',file:'检查文件类型',shasum:'核对文件校验值',pwd:'查看当前目录',date:'查看系统时间'};
function terminalReadSummary(command:string):string|undefined{
 // Describe only recognised literal commands. Complex shell goes to the original approval card.
 if(/[()#&\u0000-\u001f]/.test(command))return;
 const tokens=words(command);
 if(!tokens?.length)return;
 const verb=tokens[0]!;
 if(verb==='date'&&tokens.length!==1)return;
 if(verb==='file'&&tokens.slice(1).some(token=>token.startsWith('-')&&!/^-(?:[bhiL]+|-mime(?:-type|-encoding)?)$/.test(token)))return;
 if(verb==='find'&&tokens.slice(1).every(token=>!token.startsWith('-')||
  /^-(?:name|iname|path|ipath|type|maxdepth|mindepth|mtime|mmin|size|newer|newermt|not|print|print0)$/.test(token)))return '查找文件';
 return Object.hasOwn(terminalReadLabels,verb)?terminalReadLabels[verb]:undefined;
}
export function toolApprovalSummary(toolName:string,display:string):ApprovalSummary {
 if(toolName==='send_mail'||toolName==='send_connected_mail')return {summary:'发送邮件'};
 let input:Record<string,unknown>;try{input=JSON.parse(display);if(!input||Array.isArray(input)||typeof input!=='object')throw Error();}catch{return {summary:'执行一项需要你确认的操作'};}
 if(toolName==='bash'){
  if(typeof input.command==='string'&&input.command.length<=2048){
   const parts=input.command.split('&&').map(gitAction);
   if(parts.length&&parts.length<=4&&parts.every(Boolean)){
    const actions=parts as NonNullable<ReturnType<typeof gitAction>>[];
    const targets=[...new Set(actions.map(action=>action.target).filter(Boolean))];
    const labels=[...new Set(actions.map(action=>action.label))];
    return {summary:actions.every(action=>!action.operation)?'查看'+labels.join('和'):actions.map(action=>action.operation?action.label:'查看'+action.label).join('，然后'),...(targets.length===1?{target:targets[0]}:{})};
   }
   const read=terminalReadSummary(input.command);
   if(read)return {summary:read};
  }
  return {summary:'在电脑上运行终端命令'};
 }
 if(toolName==='kteam_computer_use'){
  const labels:Record<string,string>={list_apps:'列出应用',list_windows:'列出窗口',capture:'查看窗口内容',screenshot:'截取窗口画面',open_url:'打开网页',click:'点击界面',double_click:'双击界面',right_click:'右键点击界面',middle_click:'中键点击界面',drag:'拖动界面元素',scroll:'滚动窗口',type:'在窗口输入文字',key:'向窗口发送按键',set_value:'修改窗口字段'};
  if((input.action==='capture'||input.action==='screenshot')&&typeof input.screenshot_out_file==='string'&&input.screenshot_out_file.trim())
   return {summary:'截取窗口并保存图片',target:name(input.app)};
  const action=typeof input.action==='string'&&Object.hasOwn(labels,input.action)?labels[input.action]:undefined;
  if(action)return {summary:action,target:name(input.app)};
 }
 const files:Record<string,string>={read:'读取文件',write:'保存文件（可能覆盖已有内容）',edit:'修改文件',glob:'查找文件',grep:'搜索文件内容'};
 if(Object.hasOwn(files,toolName))return {summary:files[toolName]!,target:name(input.file_path??input.path)};
 if(toolName==='web_fetch'){let target:string|undefined;try{const url=new URL(String(input.url));target=url.hostname;}catch{}return {summary:'读取网页内容',target};}
 if(toolName==='web_search')return {summary:'搜索网络资料'};
 if(toolName===imessageSendTool){
  const front=imessageApprovalFront(toolName, display);
  return {summary:'发送 iMessage', ...(front?{target:front.recipient}:{})};
 }
 return {summary:'执行一项需要你确认的操作'};
}

export interface ApprovalPreview {
 toolName:string;
 display:string;
 reason?:string;
 riskTags?:readonly string[];
 operationFacts?:readonly {kind:string}[];
 change?:{kind:string};
 fileMutation?:{operation:string};
 windowAppName?:string;
}
function terminalApprovalPreview(approval:ApprovalPreview,summary:string):string{
 const facts=approval.operationFacts??[];
 if(approval.riskTags?.includes('enterprise-approval'))
  return facts.length?'推进 '+facts.length+' 条云之家审批':'推进云之家审批';
 if(facts.some(fact=>fact.kind==='delete'))return '通过终端删除或清空文件';
 const writesFile=facts.some(fact=>fact.kind==='overwrite');
 if(approval.reason?.startsWith('网络请求携带写入方法或上传内容'))return '通过终端发送网络请求（可能写入或上传）';
 if(approval.reason?.startsWith('终端网络请求的目标或方法需要核对')||approval.riskTags?.includes('network-target'))
  return writesFile?'通过终端访问网络并写入文件':'通过终端访问网络';
 if(writesFile)return '通过终端写入或修改文件';
 if(facts.some(fact=>fact.kind==='process'))return '通过终端启动或停止进程';
 return summary;
}

/** System notification preview. Summarizes the approval's public projection. */
export function approvalNotificationPreview(approval:ApprovalPreview):string{
 if(approval.riskTags?.includes('sensitive-access'))return '请求访问敏感信息，待你批准';
 const action=toolApprovalSummary(approval.toolName,approval.display);
 let summary=action.summary;
 if(approval.fileMutation?.operation==='delete'||approval.fileMutation?.operation==='overwrite')
  summary=fileOperationLabel(approval.fileMutation.operation);
 else if(approval.change?.kind==='create')summary='新建文件';
 else if(approval.change?.kind==='mail'||approval.toolName==='send_connected_mail'||approval.toolName==='send_mail')summary='发送邮件';
 else if(approval.toolName==='bash')summary=terminalApprovalPreview(approval,summary);
 if(summary==='执行一项需要你确认的操作')return '有一项工具操作需要你批准';
 const mail=approval.toolName==='send_mail'||approval.toolName==='send_connected_mail'||approval.change?.kind==='mail';
 const target=(approval.toolName==='bash'||mail?undefined:approval.windowAppName??action.target)
  ?.replace(/[\p{Cc}\p{Cf}]/gu,' ').replace(/\s+/gu,' ').trim().slice(0,60);
 return '请求'+summary+(target?'（'+target+'）':'')+'，待你批准';
}
