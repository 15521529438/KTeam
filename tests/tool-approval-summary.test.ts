import {approvalNotificationPreview,approvalReceiptSummary,toolApprovalSummary} from '../src/protocol/tool-approval-summary.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
const bash=(command:string)=>toolApprovalSummary('bash',JSON.stringify({command,timeout_ms:15000,workdir:'/fictional/home'}));
test('approval explains the complete Git read shown to the user without showing command arguments',()=>{
 const result=bash('git -C /fictional/project log -3 --oneline && git -C /fictional/project branch --show-current');
 assert.equal(result.summary,'查看最近的提交记录和当前分支');assert.equal(result.target,'project');
 assert.equal(bash('git status --short').summary,'查看项目当前的修改情况');
 assert.equal(bash('git -C "/fictional/my project" log -3 --oneline').target,'my project');
});
test('mixed, redirected, substituted and unrecognised commands are never described as just reading Git history',()=>{
 for(const command of ['git log -3 && rm -rf fictional','git log --output=fictional','git log | sh','git log; touch fictional','git log $(touch fictional)','git log `touch fictional`','git log > fictional','git log\ntouch fictional'])assert.doesNotMatch(bash(command).summary,/^查看/);
 assert.match(bash('git push origin main').summary,/推送/);assert.match(bash('git reset --hard').summary,/重置/);assert.match(bash('git clean -fd').summary,/清理/);
});
test('file, web and unknown approvals remain understandable and do not expose content or URL credentials',()=>{
 assert.deepEqual(toolApprovalSummary('write',JSON.stringify({file_path:'/fictional/report.md',content:'PRIVATE_BODY'})),{summary:'保存文件（可能覆盖已有内容）',target:'report.md'});
 assert.deepEqual(toolApprovalSummary('web_fetch',JSON.stringify({url:'https://fictional:secret@example.com/private?q=secret'})),{summary:'读取网页内容',target:'example.com'});
 assert.equal(toolApprovalSummary('unknown_tool','{}').summary,'执行一项需要你确认的操作');
 for(const display of ['not json','null','[]'])assert.equal(toolApprovalSummary('bash',display).summary,'执行一项需要你确认的操作');
});

test('shared approval copy distinguishes permission from the execution result',()=>{
 assert.equal(approvalReceiptSummary({status:'allowed'})?.title,'已允许，等待执行');
 assert.equal(approvalReceiptSummary({status:'allowed',execution:'completed'})?.title,'已完成');
 assert.equal(approvalReceiptSummary({status:'allowed',execution:'failed'})?.title,'执行失败');
 assert.equal(approvalReceiptSummary({status:'allowed',execution:'unknown'})?.title,'正在核对结果');
 assert.equal(toolApprovalSummary('kteam_computer_use',JSON.stringify({action:'list_windows'})).summary,'列出窗口');
});

test('notification previews explain the approved operation without exposing shell syntax, paths, or secret fields',()=>{
 const bashPreview=(command:string,context:Partial<Parameters<typeof approvalNotificationPreview>[0]>={})=>
  approvalNotificationPreview({toolName:'bash',display:JSON.stringify({command}),...context});
 const network='终端网络请求的目标或方法需要核对，需要单独确认。';
 assert.equal(bashPreview('for address in addresses; do curl "$address"; done',{reason:network}),'请求通过终端访问网络，待你批准');
 assert.equal(bashPreview('curl https://example.test/private?token=SECRET',{reason:'网络请求携带写入方法或上传内容，需要单独确认。'}),'请求通过终端发送网络请求（可能写入或上传），待你批准');
 assert.equal(bashPreview('ls -l /private/fixture'),'请求查看目录内容，待你批准');
 assert.equal(bashPreview('find . -name "*.md"'),'请求查找文件，待你批准');
 assert.equal(bashPreview('find . -exec rm {} +',{operationFacts:[{kind:'delete'}]}),'请求通过终端删除或清空文件，待你批准');
 for(const command of ['find . -exec rm {} +','find . -fprint output','ls; touch file','ls & touch file','date -s now','file -C -m magic','cat $(touch file)','ls > output'])
  assert.equal(bashPreview(command),'请求在电脑上运行终端命令，待你批准');
 const file={toolName:'write',display:JSON.stringify({file_path:'/private/fixture/report.md',content:'PRIVATE_BODY'})};
 assert.equal(approvalNotificationPreview({...file,change:{kind:'create'}}),'请求新建文件（report.md），待你批准');
 assert.equal(approvalNotificationPreview({...file,fileMutation:{operation:'overwrite'}}),'请求覆盖文件（report.md），待你批准');
 assert.equal(approvalNotificationPreview({...file,riskTags:['sensitive-access']}),'请求访问敏感信息，待你批准');
 assert.equal(approvalNotificationPreview({toolName:'kteam_computer_use',display:JSON.stringify({action:'set_value',app:'Browser',value:'PRIVATE_VALUE'})}),'请求修改窗口字段（Browser），待你批准');
 assert.equal(approvalNotificationPreview({toolName:'toString',display:'{}'}),'有一项工具操作需要你批准');
 assert.equal(approvalNotificationPreview({toolName:'bash',display:'invalid'}),'有一项工具操作需要你批准');
 const mail='机密主题与正文不应出现在通知里';
 assert.equal(toolApprovalSummary('send_connected_mail',JSON.stringify({to:['a@example.test'],subject:mail,text:mail})).summary,'发送邮件');
 assert.equal(toolApprovalSummary('send_mail',JSON.stringify({to:'a@example.test',subject:mail,body:mail})).summary,'发送邮件');
 assert.equal(approvalNotificationPreview({toolName:'send_connected_mail',display:JSON.stringify({to:['a@example.test'],subject:mail,text:mail}),change:{kind:'mail'},windowAppName:mail}),'请求发送邮件，待你批准');
 assert.equal(approvalNotificationPreview({toolName:'send_mail',display:JSON.stringify({to:'a@example.test',subject:mail,body:mail}),windowAppName:mail}),'请求发送邮件，待你批准');
 assert.equal(JSON.stringify(approvalNotificationPreview({toolName:'send_mail',display:JSON.stringify({body:mail})})).includes(mail),false);
});

test('enterprise approval notices describe the business action without showing document identifiers',()=>{
 const approval={toolName:'bash',display:JSON.stringify({command:'yzj-cli approval flow approve --form-inst-id private-record'}),
  riskTags:['enterprise-approval'],operationFacts:[{kind:'unknown'},{kind:'unknown'}]};
 assert.equal(approvalNotificationPreview(approval),'请求推进 2 条云之家审批，待你批准');
 assert.equal(approvalNotificationPreview({...approval,operationFacts:[]}),'请求推进云之家审批，待你批准');
});
