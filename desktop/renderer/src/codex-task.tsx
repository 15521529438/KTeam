import {useEffect, useRef, useState} from 'react';
import {api, explain, isCodexMember, type Bot, type CodexGrantView} from './api';
import {Modal} from './components';

const label = (bot: Bot) => bot.name.replace(/ · KTeam .+$/, '');

export function CodexWriteSettings({botId}:{botId:string}) {
 const [view,setView]=useState<CodexGrantView>(),[path,setPath]=useState<string>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{let mounted=true;void api.codexWriteGrant(botId).then(value=>{if(mounted)setView(value);}).catch(error=>{if(mounted)setError(explain(error));});return()=>{mounted=false;};},[botId]);
 const run=async(action:()=>Promise<void>)=>{setBusy(true);setError('');try{await action();}catch(error){setError(explain(error));}finally{setBusy(false);}};
 const save=(next:string|null)=>void run(async()=>{if(!view)return;setView(await api.saveCodexWriteGrant({botId,path:next,expectedRevision:view.grant.revision}));setPath(undefined);});
 return <section className="bot-capability-panel" aria-label="Codex 目录写入授权">
  <h3>Codex 目录写入授权</h3>
  <p className="form-note">授权覆盖所选目录及当前和以后新建的子目录。群内派工还须单独允许本任务修改文件。</p>
  {error&&<p className="flow-error" role="alert">{error}<button type="button" className="text-button" disabled={busy} onClick={()=>void run(async()=>{setView(await api.codexWriteGrant(botId));})}>重新读取</button></p>}
  {view&&<><p className="form-note">{view.grant.path??'尚未授权目录'}</p>
  {path&&<p className="form-note">待保存目录 {path}</p>}
  {view.supported?<div className="workspace-inline">
   <button type="button" className="secondary" disabled={busy} onClick={()=>void run(async()=>{const selected=await api.chooseWorkspace();if(!selected.cancelled)setPath(selected.path);})}>{view.grant.path?'更改目录':'选择目录'}</button>
   {path&&<button type="button" className="primary" disabled={busy} onClick={()=>save(path)}>授权写入</button>}
   {view.grant.path&&<button type="button" className="secondary" disabled={busy} onClick={()=>save(null)}>撤销授权</button>}
  </div>:<p className="form-note">此平台暂不支持受限的 Codex 写入任务。</p>}</>}
 </section>;
}

export interface CodexContinuation {jobId:string;messageId:string}

export function CodexWorkspaceApproval({job,approved,onApproved,onSettings}:{job:any;approved:boolean;onApproved:()=>Promise<void>;onSettings:()=>void}) {
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const id=useRef('msg_'+crypto.randomUUID().replaceAll('-',''));
 const proposal=job.codexWorkspaceRequest;
 if(approved)return null;
 const approve=async()=>{
  setBusy(true);setError('');
  try{await api.approveCodexWorkspace({roomId:job.roomId,jobId:job.id,id:id.current});await onApproved();}
  catch(error){setError(explain(error));}finally{setBusy(false);}
 };
 return <section className="conversation-note" aria-label="独立 Git 工作区授权">
  <p><strong>这项任务需要修改文件</strong></p>
  {proposal.source&&<p className="form-note">{proposal.source}</p>}
  {proposal.grantPath&&<p className="form-note">在本机独立 Git 工作区修改文件，完成后记录本地提交。</p>}
  {error&&<p className="flow-error" role="alert">{error}</p>}
  {proposal.grantPath
   ?<button type="button" disabled={busy} onClick={()=>void approve()}>允许在独立工作区执行</button>
   :<button type="button" onClick={onSettings}>设置成员写入目录</button>}
 </section>;
}

export function CodexDispatchDialog({roomId,bots,initialText,initialBot,continuation,onClose,onSent}:{roomId:string;bots:Bot[];initialText:string;initialBot?:string;continuation?:CodexContinuation;onClose:()=>void;onSent:()=>void}) {
 const [botId,setBotId]=useState(initialBot??bots[0]?.id??''),[body,setBody]=useState(initialText),[allowWrite,setAllowWrite]=useState(!!continuation),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [isolated,setIsolated]=useState(!!continuation);
 const [grant,setGrant]=useState<CodexGrantView>();
 const intent=useRef<{id:string;key:string}|undefined>(undefined);
 useEffect(()=>{let live=true;setGrant(undefined);if(botId)void api.codexWriteGrant(botId).then(value=>{if(live)setGrant(value);}).catch(error=>{if(live)setError(explain(error));});return()=>{live=false;};},[botId]);
 const canSubmit=!busy&&!!botId&&!!body.trim()&&(!isolated||grant?.supported===true&&!!grant.grant.path);
 const submit=async()=>{
  if(!canSubmit)return;
  const expectedGrantRevision=allowWrite?grant?.grant.revision:undefined;
  const key=JSON.stringify([botId,body,allowWrite,expectedGrantRevision,isolated,continuation]);
  if(intent.current?.key!==key)intent.current={key,id:'msg_'+crypto.randomUUID().replaceAll('-','')};
  setBusy(true);setError('');
  try{
   await api.dispatchCodex({roomId,botId,text:body,id:intent.current.id,allowWrite,expectedGrantRevision,
    isolatedWorkspace:isolated,previousJobId:continuation?.jobId,replyToMessageId:continuation?.messageId});
   onSent();
  }catch(error){setError(explain(error));}finally{setBusy(false);}
 };
 return <Modal title={continuation?'从原工作区继续':'派发 Codex 任务'} onClose={onClose}>
  {error&&<p className="flow-error" role="alert">{error}</p>}
  <label>执行成员<select value={botId} disabled={busy||!!continuation} onChange={event=>{setBotId(event.target.value);setAllowWrite(false);setIsolated(false);setError('');}}>{bots.map(bot=><option key={bot.id} value={bot.id}>{label(bot)}</option>)}</select></label>
  {grant&&<p className="form-note">{grant.grant.path??'该成员尚未获得目录写入授权'}</p>}
  <label>{continuation?'补充指令':'任务要求'}<textarea value={body} disabled={busy} maxLength={32768} onChange={event=>setBody(event.target.value)}/></label>
  {continuation?<p className="form-note">沿用原 Git 工作区和分支，开始一轮新的执行。</p>:<>
   <label className="workspace-inline"><input type="checkbox" checked={allowWrite} disabled={busy||grant?.supported!==true} onChange={event=>{setAllowWrite(event.target.checked);if(!event.target.checked)setIsolated(false);}}/> 允许本任务修改文件</label>
   {allowWrite&&grant?.grant.path&&<label className="workspace-inline"><input type="checkbox" checked={isolated} disabled={busy} onChange={event=>setIsolated(event.target.checked)}/> 在独立 Git 工作区执行</label>}
   {isolated&&<p className="form-note">从当前提交创建本机副本，任务完成后记录本地提交。</p>}
  </>}
  <button type="button" className="primary full" disabled={!canSubmit} onClick={()=>void submit()}>{continuation?'提交指令并继续':'派发任务'}</button>
 </Modal>;
}

export function CodexWorkspaceCard({job,continued,onContinue,onDetails,onStop}:{job:any;continued:boolean;onContinue:(next:CodexContinuation)=>void;onDetails:()=>void;onStop:()=>Promise<void>}) {
 const [error,setError]=useState('');
 const [stopping,setStopping]=useState(false);
 const workspace=job.codexWorkspace;
 const delivered=job.state==='delivered';
 const failure=job.failure?.code??job.reason;
 const result=job.results?.find((item:any)=>item.botId===job.codexDispatch.botId&&typeof item.taskRef==='string');
 const status=delivered?'已交付':job.state==='unknown'||job.stopNotice?.confirmed===false?'待核对':job.state==='stopped'?'已停止':job.state==='stopping'||stopping?'停止中':job.state==='blocked'?'受阻':workspace?'执行中':job.codexDispatch.previousJobId?'补充指令待执行':'等待工作区';
 const open=async()=>{
  setError('');
  try{await api.openCodexWorkspace({roomId:job.roomId,jobId:job.id});}catch(error){setError(explain(error));}
 };
 const stop=async()=>{
  setError('');setStopping(true);
  try{await onStop();}catch(error){setError(explain(error));}finally{setStopping(false);}
 };
 return <section className="conversation-note" aria-label="编码任务工作区">
  <p><strong>{job.codexDispatch.previousJobId?'工作区续作':'独立 Git 工作区'}</strong> · {status}</p>
  {workspace&&<p className="form-note">{workspace.branch} · {workspace.head.slice(0,8)}{workspace.dirty?' · 有未提交修改':''}</p>}
  {failure&&['blocked','unknown'].includes(job.state)&&<p className="form-note">{explain(failure)}</p>}
  {error&&<p className="flow-error" role="alert">{error}</p>}
  <div className="workspace-inline">
   {workspace&&<button type="button" onClick={()=>void open()}>打开工作区</button>}
   <button type="button" onClick={onDetails}>查看执行记录</button>
   {['queued','held','routing','running'].includes(job.state)&&<button type="button" disabled={stopping} onClick={()=>void stop()}>停止任务</button>}
   {delivered&&workspace&&result?.messageId&&!continued&&<button type="button" onClick={()=>onContinue({jobId:job.id,messageId:result.messageId})}>从原工作区继续</button>}
  </div>
 </section>;
}

export function CodexWorkBlocked({job,bots,onSettings,onDispatch}:{job:any;bots:Bot[];onSettings:(bot:Bot)=>void;onDispatch:()=>void}) {
 const reason=job.failure?.code??job.reason;
 if(!['blocked','stopped'].includes(job.state)||!job.codexDispatch||!['codex_write_grant_required','codex_task_write_required','codex_write_grant_changed','codex_write_target_outside','codex_write_directory_invalid','codex_write_sandbox_denied','native_codex_write_sandbox_unavailable'].includes(reason))return null;
 const bot=bots.find(bot=>bot.id===job.codexDispatch.botId);
 return <section className="conversation-note" role="status">
  <p>{bot?label(bot):job.codexDispatch.botId} · {explain(reason)}</p>
  {job.codexDispatch.path&&<p className="form-note">{job.codexDispatch.path}</p>}
  {reason!=='codex_task_write_required'&&bot&&isCodexMember(bot)&&<button type="button" onClick={()=>onSettings(bot)}>查看目录授权</button>}
  {reason!=='codex_write_sandbox_denied'&&bot&&isCodexMember(bot)&&<button type="button" onClick={onDispatch}>重新派工</button>}
 </section>;
}
