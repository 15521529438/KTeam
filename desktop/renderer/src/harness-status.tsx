import {modelToolOutputNotice,unexecutedModelToolOutput} from '../../../src/protocol/model-tool-output';
import {showGeneratedFile} from './artifact-viewer';
import {messageHtmlArtifacts} from '../../../src/protocol/message-html';
import {MessageArtifact} from './message-artifact';
import type {Message} from './api';
import {MailApprovalFront} from './mail-approval-front';
import {approvalChangeText,approvalReceiptSummary,applicationApprovalLabel,fileOperationLabel,mixedInspectionWarning,toolApprovalSummary} from '../../../src/protocol/tool-approval-summary';
import {imessageApprovalFront} from '../../../src/protocol/imessage-approval';
import {A2uiArtifactRenderer} from '../../core-ui/renderer/src/components/a2ui/A2uiArtifactRenderer';
import {Markdown} from './Markdown';
import React,{useRef,useState}from'react';
import{Terminal,Check,ShieldCheck,X,FileText}from'lucide-react';
import{api,explain,type Bot}from'./api';
type ApprovalDecision='allow_once'|'allow_window'|'allow_application'|'allow_file'|'allow_always'|'allow_directory'|'allow_directory_routine'|'deny';
export function ToolApprovalCard({approval,bot,onDecide}:{approval:any;bot?:Bot;onDecide:(decision:ApprovalDecision,applyToGroup?:boolean)=>Promise<void>}){
 const [applyToGroup,setApplyToGroup]=useState(false);
 const [busy,setBusy]=useState<ApprovalDecision>();
 const [settled,setSettled]=useState<ApprovalDecision>();
 const deciding=useRef(false);
 const [error,setError]=useState('');
 const [grants,setGrants]=useState<any[]>();
 const mixedInspection=approval.inspectionRequired===true;
 const windowApproval=approval.canAllowWindow===true;
 const fileApproval=approval.fileMutation;
 const removalCount=Number(approval.removalBatchCount)||0;
 const createFile=approval.change?.kind==='create';
 const singleDecision=mixedInspection||approval.highRisk===true||windowApproval||!!fileApproval;
 const directoryDecision=approval.directoryOperations==='routine'?'allow_directory_routine':'allow_directory';
 const directories:string[]=singleDecision?[]:approval.directories?.length?approval.directories:approval.directory?[approval.directory]:[];
 const primaryDecision=windowApproval?'allow_window':directories.length?directoryDecision:'allow_once';
 const directoryLabel=directories.length>1?'长期允许所列目录':'长期允许此目录';
 const groupScope=directories.length?approval.directoryGroupScope:undefined;
 const description=toolApprovalSummary(approval.toolName,approval.display);
 const imessage=imessageApprovalFront(approval.toolName,approval.display);
 const target=imessage?undefined:fileApproval?.path??(windowApproval?approval.windowAppName:description.target);
 const change=approvalChangeText(approval.change);
 const facts=approval.operationFacts??[];
 const affected=facts.filter((fact:any)=>fact.kind==='delete'||fact.kind==='unknown'||fact.kind==='overwrite');
 const relevant=affected.filter((fact:any,index:number)=>affected.findIndex((other:any)=>other.target===fact.target&&other.kind===fact.kind)===index);

 async function decide(decision:ApprovalDecision){
  if(deciding.current)return;
  deciding.current=true;setBusy(decision);setError('');
  try{await onDecide(decision,groupScope&&decision===directoryDecision?applyToGroup:undefined);setSettled(decision);}
  catch(e){setError(explain(e));}
  finally{deciding.current=false;setBusy(undefined);}
 }
 async function toggleGrants(){
  if(grants){setGrants(undefined);return;}
  setError('');
  try{setGrants((await api.toolPermissions()).permissions.filter((grant:any)=>grant.botId===approval.botId));}
  catch(e){setError(explain(e));}
 }
 async function revokeGrant(id:string){
  try{await api.revokeToolPermission({id});setGrants(current=>current?.filter(grant=>grant.id!==id));}
  catch(e){setError(explain(e));}
 }

 if(settled)return <ApprovalReceiptNotice approval={{...approval,status:settled==='deny'?'denied':'allowed',windowScope:settled==='allow_window',applicationGrant:settled==='allow_application',fileGrant:settled==='allow_file'?fileApproval?.operation:undefined}} bot={bot}/>;
 return <section className="tool-approval approval-card" data-notification-target={approval.id} tabIndex={-1} aria-label="工具调用确认">
  <h3><ShieldCheck size={18}/>{bot?.name.replace(/ · KTeam .+$/,'')??'成员'}请求{removalCount?'批量删除 '+removalCount+' 个目标':fileApproval?fileOperationLabel(fileApproval.operation):createFile?'新建文件':description.summary}</h3>
  {target&&<p><code>{target}</code></p>}
  {!fileApproval&&change&&<p>{change}</p>}
  {!fileApproval&&<MailApprovalFront toolName={String(approval.toolName??'')} display={approval.display}/>}
  {mixedInspection?<p className="approval-warning" role="alert">{mixedInspectionWarning}</p>:
   !fileApproval&&approval.reason&&<p className="approval-reason">{approval.reason}</p>}
  {approval.toolName==='bash'&&approval.terminalTrigger&&<p className="approval-trigger"><span>触发确认的命令段</span><code>{approval.terminalTrigger}</code></p>}
  {!fileApproval&&relevant.length>0&&<ul className="approval-targets" aria-label="修改目标">{relevant.map((fact:any)=><li key={fact.kind+':'+fact.target}><span>{fact.kind==='delete'?'删除或清空':fact.kind==='overwrite'?(createFile?'新建':'写入或覆盖'):'目标待核对'}</span><code>{fact.target}</code></li>)}</ul>}
  {imessage&&<section className="imessage-approval-front" aria-label="iMessage 发送确认">
    <p>收件人</p>
    <pre>{imessage.recipient}</pre>
    <p>完整正文</p>
    <pre>{imessage.text}</pre>
  </section>}
  <details className="operation-details approval-details">
   <summary>技术详情</summary>
   <div className="approval-details-body">
    <pre tabIndex={0} aria-label="完整工具参数">{approval.display}</pre>
    <button type="button" className="text-button" onClick={()=>void navigator.clipboard.writeText(approval.display).catch(e=>setError(explain(e)))}>{approval.toolName==='kteam_computer_use'?'复制操作参数':'复制完整命令'}</button>
    {windowApproval&&<button type="button" className="text-button" disabled={!!busy} onClick={()=>void decide('allow_once')}>仅允许这一步</button>}
    <dl>
     <dt>工具</dt><dd>{approval.toolName}</dd>
     {approval.cwd&&<><dt>工作目录</dt><dd>{approval.cwd}</dd></>}
     {approval.riskTags?.length>0&&<><dt>策略分类</dt><dd>{approval.riskTags.join('、')}</dd></>}
     <dt>来源工作</dt><dd>{approval.jobId}</dd>
     <dt>截止时间</dt><dd>{new Date(approval.expiresAt).toLocaleString('zh-CN')}</dd>
    </dl>
    {facts.length>0&&<ul className="approval-facts" aria-label="实际操作目标">{facts.map((fact:any,index:number)=><li key={index}>{fact.reason} <code>{fact.target}</code></li>)}</ul>}
   </div>
  </details>
  {error&&<p className="flow-error" role="alert">{error}</p>}
  <footer className="approval-footer">
   <div className="approval-actions">
    <button className="secondary" disabled={!!busy} onClick={()=>void decide('deny')}><X size={14}/>{busy==='deny'?'正在拒绝…':'拒绝'}</button>
    {directories.length>0&&<button className="secondary" disabled={!!busy} onClick={()=>void decide('allow_once')}>{busy==='allow_once'?'正在确认…':'仅本次允许'}</button>}
    <button className="primary" disabled={!!busy} onClick={()=>void decide(primaryDecision)}><Check size={14}/>{busy===primaryDecision?'正在确认…':removalCount?'删除全部 '+removalCount+' 项':windowApproval?(approval.windowAppScope?applicationApprovalLabel(approval.windowAppName):'允许本次工作操作此窗口'):directories.length?directoryLabel:'仅本次允许'}</button>
    {approval.canAlwaysApplication===true&&<button className="secondary" disabled={!!busy} onClick={()=>void decide('allow_application')}>{busy==='allow_application'?'正在授权…':'长期允许此应用'}</button>}
    {fileApproval&&<button className="secondary" disabled={!!busy} onClick={()=>void decide('allow_file')}>{busy==='allow_file'?'正在授权…':fileApproval.operation==='delete'?'长期允许删除此文件':'长期允许覆盖此文件'}</button>}
   </div>
   {approval.canAlwaysApplication===true&&<small>长期允许后，此成员在之后的工作中也可操作此应用。可在设置中撤销。</small>}
  </footer>
  {!windowApproval&&!fileApproval&&<details className="operation-details approval-details" open={directories.length>0||undefined}>
   <summary>成员授权</summary>
   <div className="approval-details-body">
  {directories.length>0&&<div className="approval-scope">
   <ul aria-label="授权目录">{directories.map(path=><li key={path}><code>{path}</code></li>)}</ul>
   {groupScope&&<label className="approval-group"><input type="checkbox" checked={applyToGroup} disabled={!!busy} onChange={e=>setApplyToGroup(e.target.checked)}/>给当前群所有 Bot 授权（{groupScope.members.length} 位）</label>}
   <small>{approval.directoryOperations==='routine'?'覆盖所列目录及子目录的常规读写、Git 和本地命令。删除、推送及敏感操作需单独确认。':'长期允许所列目录及子目录的普通文件读写。'}{groupScope&&' 新成员需另行授权。'}</small>
   {approval.pendingOperationCount>1&&<small>还有 {approval.pendingOperationCount-1} 项待处理操作。</small>}
  </div>}
  {!directories.length&&approval.canAlways&&!singleDecision&&<small>{approval.commandScoped?'长期允许此成员在当前目录执行这条完整命令。':approval.toolName==='bash'?'长期允许此成员在该目录下执行常规命令。':'长期允许此成员在该目录下执行同类操作。'}</small>}
   {!singleDecision&&!directories.length&&approval.canAlways&&<div className="approval-actions">
    <button className="secondary" disabled={!!busy} onClick={()=>void decide('allow_always')}>{busy==='allow_always'?'正在授权…':approval.commandScoped?'长期允许此命令':approval.toolName==='bash'?'长期允许此目录常规操作':'长期允许此类操作'}</button>
   </div>}
   <button type="button" className="text-button approval-manage" aria-expanded={!!grants} onClick={()=>void toggleGrants()}>{grants?'收起已保存授权':'查看已保存授权'}</button>
  {grants&&<div className="approval-grants" aria-label="成员授权">
   {!grants.length&&<p>当前没有长期授权</p>}
   {grants.map(grant=><p key={grant.id}><span>{grant.kind==='application'?'电脑操作 · '+(grant.appName??grant.bundleId):`${grant.kind==='command'?'指定完整命令':grant.kind==='directory'?'目录常规操作':'同类工具操作'} · ${grant.directory??grant.cwd}`}</span><button type="button" className="text-button" disabled={!!busy} onClick={()=>void revokeGrant(grant.id)}>撤销</button></p>)}
  </div>}
   </div>
  </details>}
 </section>;
}
export function ApprovalReceiptNotice({approval,bot,onWork}:{approval:any;bot?:Bot;onWork?:()=>void}){
 const description=toolApprovalSummary(approval.toolName,approval.display);
 const {title,detail}=approvalReceiptSummary(approval)??{title:'确认已关闭',detail:approval.reason?explain(approval.reason):'可以从工作记录查看当前状态。'};
 return <section className="tool-approval approval-receipt" data-notification-target={approval.id} tabIndex={-1} aria-label={title}>
  <h3><ShieldCheck size={16}/>{bot?.name.replace(/ · KTeam .+$/,'')??'成员'} · {title}</h3>
  <p>{description.summary}{description.target&&<> · <code>{description.target}</code></>}</p>
  <small role="status">{detail}</small>
  {onWork&&<button type="button" className="text-button" onClick={onWork}>查看工作记录</button>}
 </section>;
}
function GeneratedFileButton({event}:{event:any}){const[error,setError]=useState(''),[busy,setBusy]=useState(false);return <div><button className="secondary" disabled={busy} onClick={()=>{setBusy(true);setError('');void showGeneratedFile({roomId:event.file.roomId,toolCallId:event.id}).catch(e=>setError(explain(e))).finally(()=>setBusy(false));}}><FileText size={16} strokeWidth={1.6} aria-hidden="true"/>打开 {event.file.name}</button>{error&&<p className="flow-error" role="alert">{error}</p>}</div>;}
export function ToolTrace({events}:{events:any[]}){if(!events.length)return null;return <><div className="generated-files">{events.filter(e=>e.state==='completed'&&e.file).map(e=><GeneratedFileButton key={e.id} event={e}/>)}</div><details className="tool-trace"><summary><Terminal size={13}/>工具记录 · {[...new Set(events.map(e=>e.name))].join('、')} · {events.length} 条记录</summary>{events.map(e=><div key={e.id}><strong>{e.name}<small>{e.state==='completed'?'已返回':e.state==='running'?'执行中':'未完成'}</small></strong>{e.input&&<pre>{typeof e.input==='string'?e.input:JSON.stringify(e.input,null,2)}</pre>}{e.result&&<pre>{typeof e.result==='string'?e.result:JSON.stringify(e.result,null,2)}</pre>}{e.code&&<p>{explain(e.code)}</p>}</div>)}</details></>;}

export function RuntimeMessageContent({message,text,cards=[],files=[]}:{message?:Message;text:string;cards?:any[];files?:any[]}){
 const pages=React.useMemo(()=>message&&message.text===text?messageHtmlArtifacts(message):[],[message,text]);
 if(unexecutedModelToolOutput(text))return <p role="alert">{modelToolOutputNotice}请在工作记录中核对并恢复。</p>;
 const parts:React.ReactNode[]=[];
 let start=0,nextPage=0;
 const appendText=(end:number)=>{
  if(end<=start)return;
  parts.push(<Markdown key={'text-'+start} text={text.slice(start,end)} files={files}/>);
  start=end;
 };
 // Offsets for both kinds of artifacts refer to the original message. Never split a page
 // if a runtime card happens to fall inside the replaced source range.
 const appendUntil=(offset:number)=>{
  while(message?.roomId&&nextPage<pages.length&&pages[nextPage].start<offset){
   const page=pages[nextPage++];
   appendText(page.start);
   const hasFile=files.some(entry=>entry.file?.roomId===message.roomId&&entry.file.name===page.name&&
    (entry.state==='completed'&&entry.id||entry.attachment?.roomId===message.roomId&&entry.attachment.fileId));
   parts.push(<MessageArtifact key={JSON.stringify([message.roomId,message.messageId,page.index])}
    roomId={message.roomId} messageId={message.messageId} page={page} hasFile={hasFile}/>);
   start=page.end;
  }
  appendText(offset);
 };
 for(const [index,card]of cards.entries()){
  appendUntil(Math.min(text.length,Number.isSafeInteger(card.offset)?card.offset:text.length));
  parts.push(<div className="runtime-card" key={card.artifactId??index}><A2uiArtifactRenderer artifactContent={card.content} artifactRef={{key:card.artifactId,artifactId:card.artifactId}}/></div>);
 }
 appendUntil(text.length);
 return <>{parts}</>;
}

export function BotQuestionCard({question,onAnswer,onSource}:{question:any;onAnswer:(text:string)=>Promise<void>;onSource?:()=>void}){
 const[value,setValue]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const answer=async(text:string)=>{if(!text.trim())return;setBusy(true);try{await onAnswer(text);}catch(e){setError(explain(e));}finally{setBusy(false);}};
 return <section className="tool-approval" data-notification-target={question.id} tabIndex={-1} aria-label="私聊确认"><h3>需要你确认一件事</h3><p>{question.question}</p><small>来源：{question.sourceRoomTitle??'原会话'} · {question.durable?'原工作已保存，回答后接续同一工作':'回答后继续原来的工作'}</small>{onSource&&<button type="button" className="text-button" onClick={onSource}>查看发起工作</button>}{(question.options??[]).length>0&&<div>{question.options.map((label:string)=><button className="secondary" disabled={busy} key={label} onClick={()=>void answer(label)}>{label}</button>)}</div>}<form onSubmit={e=>{e.preventDefault();void answer(value);}}><input aria-label="回答问题" value={value} onChange={e=>setValue(e.target.value)} placeholder="你的回答（请勿填写密码或验证码）"/><button className="primary" disabled={busy||!value.trim()}>发送回答</button></form>{error&&<p role="alert">{error}</p>}</section>;
}
