import {TeamWorkspacePanel} from './team-workspace';
import {GroupMemberManager} from './group-members';
import {WorkDraft,SharedHistory} from './work-record-preview';
import {messageDisplayText,attachmentMessageView} from '../../../src/protocol/message-attachments';
import {GeneratedFiles} from './generated-files';
import {RoomRoutines} from './room-routines';
import {UpcomingWork} from './upcoming-work';
import {ConversationActivity} from './conversation-activity';
import {WorkRecoveryNotice} from './work-recovery';
import {WorkInputReceipts} from './work-inputs';
import {TeamRolesPanel} from './team-roles';
import type {WorkAttention} from '../../../src/protocol/conversation-work';
import type {TeamRolesState} from '../../../src/service/team-roles';
import {ExecutionFailureDetails} from './execution-failure';
import {useUserProfile} from './user-profile';
import React,{useEffect,useRef,useState} from 'react';
import {X,Share,Search,Pin,FilePlus,FileText,ExternalLink,Trash2,MessageSquarePlus,Monitor,ArrowRight,RefreshCw,Activity,Radar,Terminal} from 'lucide-react';
import {api,explain,type Bot,type Message,type Room} from './api';
import {ConversationMembers} from './components';
import {Markdown} from './Markdown';
export type WorkspaceTab='details'|'shared'|'library'|'computer'|'search'|'activity'|'inspector'|'routines';
const tabs:[WorkspaceTab,string][]=[['details','详情'],['shared','共享'],['library','资料库'],['computer','电脑']];
type Props={onBusinessFollowups?:()=>void;onOpenGrokBotDraft?:()=>void;codexDispatch?:{disabled:boolean;open:()=>void};fleetPaused?:boolean;workControl?:{paused:boolean;disabled:boolean;toggle:()=>Promise<void>};sourceMessage?:Message;onClearSource?:()=>void;onMembersChanged?:()=>Promise<void>;onCreateMember?:()=>void;onGeneratedWork:(jobId:string)=>void;onRecipe:()=>void;onToday:()=>void;focusJobId?:string;roles?:TeamRolesState|null;attention?:WorkAttention[];recovery?:any;onContinue:()=>void;reconnecting:boolean;room:Room;bots:Bot[];settings:any;jobs:any[];tasks:any[];inputReceipts:any[];data:any;onData:()=>Promise<void>;onClose:()=>void;onBot:(bot:Bot)=>void;onRename:()=>void;onPause:()=>Promise<void>;onReview:(task:any)=>void;onNew:(bot:Bot)=>Promise<void>;onDraft:(text:string)=>void;onReply:(m:Message)=>void;onMessage:(m:Message)=>void;tab:WorkspaceTab;setTab:(tab:WorkspaceTab)=>void};export function ConversationWorkspace(p:Props){
 const user=useUserProfile();
 const [memberAction,setMemberAction]=useState<"add"|Bot>();
 const {room,bots,settings,jobs,tasks,data,tab,setTab,workControl}=p;
 const [error,setError]=useState(''),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[notes,setNotes]=useState(''),[editing,setEditing]=useState(false),[revision,setRevision]=useState(0),[computer,setComputer]=useState<any>(),[usage,setUsage]=useState<any>(),[search,setSearch]=useState(''),[results,setResults]=useState<any>(),[preview,setPreview]=useState<any>(),[pins,setPins]=useState<Message[]>([]);
 const alive=useRef(true),searchGeneration=useRef(0),saveIntent=useRef<{body:string;id:string}|undefined>(undefined);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 useEffect(()=>{
  if(tab!=='computer')return;
  let live=true;
  void api.computer(room.roomId).then(value=>{if(live)setComputer(value);}).catch(error=>{if(live)setError(explain(error));});
  return()=>{live=false;};
 },[room.roomId,tab,jobs[0]?.state]);
 useEffect(()=>{if(!editing){setNotes(data?.shared?.text??'');setRevision(data?.shared?.revision??0);}},[data?.shared?.revision,editing]);
 const pinKey=(data?.messageState??[]).filter((v:any)=>v.pinned).map((v:any)=>v.messageId).sort().join(',');
 useEffect(()=>{let live=true;const ids=[...new Set<string>(pinKey.split(',').filter(Boolean))];void Promise.all(ids.slice(0,50).map(messageId=>api.conversationMessage({roomId:room.roomId,messageId}).then(v=>v.message))).then(v=>{if(live)setPins(v);}).catch(e=>{if(live)setError(explain(e));});return()=>{live=false;};},[room.roomId,pinKey]);
 useEffect(()=>{if(tab!=='search')return;const id=++searchGeneration.current;const timer=setTimeout(()=>{void api.searchConversation({roomId:room.roomId,query:search}).then(v=>{if(alive.current&&searchGeneration.current===id)setResults(v);}).catch(e=>{if(alive.current&&searchGeneration.current===id)setError(explain(e));});},250);return()=>{clearTimeout(timer);searchGeneration.current++;};},[search,tab,room.roomId]);
 const run=async(fn:()=>Promise<void>)=>{setBusy(true);setError('');setNotice('');try{await fn();}catch(e){if(alive.current)setError(explain(e));}finally{if(alive.current)setBusy(false);}};
 useEffect(()=>{if(p.sourceMessage){setNotes(data?.shared?.text??'');setRevision(data?.shared?.revision??0);setEditing(true);}},[p.sourceMessage?.messageId]);
 const save=()=>run(async()=>{const sourceMessageIds=p.sourceMessage?[p.sourceMessage.messageId]:(data?.shared?.sourceMessageIds??[]);const body=JSON.stringify({text:notes,expectedRevision:revision,sourceMessageIds});if(saveIntent.current?.body!==body)saveIntent.current={body,id:crypto.randomUUID()};const result=await api.saveShared({roomId:room.roomId,text:notes,expectedRevision:revision,sourceMessageIds,requestId:saveIntent.current.id});saveIntent.current=undefined;p.onClearSource?.();setEditing(false);await p.onData();setNotice(result.sourceWarnings?.length?'共享纪要已保存；部分来源无法核验，未作为来源记录。':'共享纪要已保存');});
 const importFile=async(file:File)=>{if(file.size>4*1024*1024)throw Error('library_file_too_large');const value=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]??'');reader.onerror=reject;reader.readAsDataURL(file);});await api.importLibrary({roomId:room.roomId,name:file.name,data:value});await p.onData();setNotice('已加入会话资料库');};
 const locate=(messageId:string)=>void run(async()=>{
  const value=await api.conversationMessage({roomId:room.roomId,messageId});
  if(alive.current)p.onMessage(value.message);
 });
 const suggestions=room.kind==='group'?['我们先讨论一下这个团队要解决什么问题','整理一下目前的共识和待确认事项','有哪些资料缺口需要我补充？']:room.kind==='assistant'?['我的团队现在在忙什么？','帮我组一个产品团队','把目前的共识整理到共享纪要']:['你可以帮我做些什么？','根据我们聊的内容，下一步有什么建议？','整理一下当前的共识和待办'];
 return <>{memberAction&&<GroupMemberManager key={room.roomId+':'+(typeof memberAction==='string'?memberAction:memberAction.id)} roomId={room.roomId} remove={typeof memberAction==='string'?undefined:memberAction} onClose={()=>setMemberAction(undefined)} onChanged={p.onMembersChanged??p.onData} onCreate={p.onCreateMember}/>}<aside className="conversation-workspace" aria-label="会话侧栏"><header className="workspace-heading"><h2>{room.title}</h2><button className="icon-button" aria-label="导出会话" title="导出 Markdown" disabled={busy} onClick={()=>void run(async()=>{const v=await api.exportConversation({roomId:room.roomId});if(!v.cancelled)setNotice('会话已导出');})}><Share size={18}/></button><button className="icon-button" aria-label="关闭会话侧栏" onClick={p.onClose}><X size={19}/></button></header>
 <nav className="workspace-tabs" aria-label="会话资料页签">{tabs.map(([key,label])=><button key={key} aria-current={(tab===key||(key==='details'&&(tab==='activity'||tab==='inspector'||tab==='routines')))?'page':undefined} onClick={()=>setTab(key)}>{label}</button>)}</nav>
 <div className="workspace-body">{error&&<p className="flow-error" role="alert">{error}<button className="text-button" onClick={()=>void run(p.onData)}>重新读取</button></p>}{notice&&<p className="workspace-notice" role="status">{notice}</p>}
 {tab==='details'&&<>
  <UpcomingWork room={room} botIds={bots.map(bot=>bot.id)} roomPaused={Boolean(settings?.paused||settings?.quiet||p.fleetPaused)}
   onManage={()=>setTab('routines')} onToday={p.onToday} onLocate={locate}/>
  <WorkInputReceipts receipts={p.inputReceipts} onSource={locate}/>
  <ConversationMembers onAddMember={()=>setMemberAction('add')} onRemoveMember={setMemberAction} room={room} bots={bots} jobs={jobs} coordinatorBotId={p.roles?.coordinatorBotId??undefined} onBot={p.onBot}/>
 {pins.length>0&&<section className="workspace-section"><h3><Pin size={15}/>置顶消息</h3>{pins.map(m=><button className="pin-preview" key={m.messageId} onClick={()=>p.onMessage(m)}>{messageDisplayText(m).slice(0,160)||(attachmentMessageView(m)?'附件消息':'')}</button>)}{pinKey.split(',').length>50&&<p className="muted">显示最近 50 条置顶消息。</p>}</section>}

  <div className="workspace-actions workspace-quick-actions">
   {p.onBusinessFollowups&&settings?.delivery!=='external-agent'&&(room.kind==='group'||room.kind==='direct')&&<button type="button" onClick={p.onBusinessFollowups}><Radar size={17}/>我的跟进<ArrowRight size={15}/></button>}
   <button onClick={()=>setTab('activity')}><Activity size={17}/>活动<ArrowRight size={15}/></button>
   <button onClick={()=>setTab('search')}><Search size={17}/>查找会话消息</button>
   {p.codexDispatch&&<button type="button" disabled={p.codexDispatch.disabled} onClick={p.codexDispatch.open}><Terminal size={17}/>派发 Codex 任务<ArrowRight size={15}/></button>}  </div>
  <details className="workspace-section workspace-more">
   <summary>更多</summary>
   <div className="workspace-actions">
    {room.kind==='group'?<button onClick={p.onRename}>修改群名<ArrowRight size={15}/></button>:bots[0]&&<button disabled={busy} onClick={()=>void run(()=>p.onNew(bots[0]))}><MessageSquarePlus size={17}/>新对话</button>}
    <button disabled={busy} onClick={()=>void run(p.onPause)}>{settings?.paused?'继续回复':'暂停回复'}</button>
    {room.kind==='group'&&<button onClick={p.onRecipe}>导出团队配方</button>}
    {p.onOpenGrokBotDraft&&<button type="button" onClick={p.onOpenGrokBotDraft}><ExternalLink size={17}/>在 Grok Bot 打开草稿</button>}
   </div>
   {room.kind==='group'&&<TeamRolesPanel bots={bots} roles={p.roles}/>}
   <section className="workspace-section"><h3>试着这样问</h3><div className="suggested-prompts">{suggestions.map(text=><button key={text} onClick={()=>p.onDraft(text)}>{text}<ArrowRight size={14}/></button>)}</div></section>
 {workControl&&<section className="workspace-section">
  <h3>本机工作</h3>
  <p className="muted">适用于本机的所有会话。</p>
  <button className="secondary" disabled={busy||workControl.disabled} onClick={()=>void run(workControl.toggle)}>{workControl.paused?'继续全部工作':'暂停全部工作'}</button>
 </section>}
 <details className="workspace-section usage-details" onToggle={event=>{if(event.currentTarget.open&&!usage)void run(async()=>{const value=await api.usage(room.roomId);if(alive.current)setUsage(value);});}}><summary>用量<ArrowRight size={15}/></summary>{usage?<><p className="muted">{usage.scope}</p><dl><dt>模型调用</dt><dd>{usage.calls} 次</dd><dt>已报告输入</dt><dd>{usage.inputTokens.toLocaleString()} tokens</dd><dt>已报告输出</dt><dd>{usage.outputTokens.toLocaleString()} tokens</dd><dt>费用</dt><dd>模型未提供</dd></dl>{usage.latest&&<p className="muted">最近一次：{usage.latest.model}<br/>{usage.latest.contextLimit?`输入 ${usage.latest.inputTokens.toLocaleString()} / 上下文上限 ${usage.latest.contextLimit.toLocaleString()} tokens`:'上下文上限未提供'}<br/>统计不包含原 Agent 未报告的内部调用和缓存明细。</p>}</>:<p className="muted">正在读取实际用量…</p>}</details>
  </details>
 </>}
 {tab==='routines'&&<RoomRoutines allowConversationReview={room.kind==='direct'&&bots.some(bot=>bot.binding?.kind==='xiaok-hosted')} roomId={room.roomId} bots={bots} onToday={room.kind==='assistant'?p.onToday:undefined} onBack={()=>setTab('details')} onLocate={locate}/>}
 {(tab==='activity'||tab==='inspector')&&<>
  {tab==='inspector'&&<><WorkRecoveryNotice recovery={p.recovery} job={jobs[0]} bots={bots} busy={busy} reconnecting={p.reconnecting} onContinue={p.onContinue}/><ExecutionFailureDetails job={jobs[0]} bots={bots}/></>}
  <ConversationActivity attention={p.attention} focusJobId={p.focusJobId} roomId={room.roomId} jobs={jobs} tasks={tasks} bots={bots} mode={tab}
   onBack={()=>setTab('details')} onInspect={()=>setTab('inspector')} onLocate={locate} onReview={p.onReview}/>
  {tab==='inspector'&&jobs.filter(job=>(job.answerDraftAvailable||job.answerDraft||job.partialText)&&['unknown','blocked','stopped'].includes(job.state)).map(job=><WorkDraft key={job.id} roomId={room.roomId} job={job}/>)}
 </>}
 {tab==='shared'&&<><div className="workspace-section"><h3>共享纪要 <small>v{data?.shared?.revision??0}</small></h3><p className="muted">当前方向、共识、待办和未定事项。随讨论更新，成员会在后续交流中读取。</p></div>{!data?<p>正在读取…</p>:editing?<><>{p.sourceMessage&&<p className="muted">来源：{messageDisplayText(p.sourceMessage).slice(0,100)}<button className="text-button" onClick={p.onClearSource}>移除来源</button></p>}</><textarea className="shared-editor" aria-label="共享纪要" rows={15} maxLength={8192} value={notes} onChange={e=>setNotes(e.target.value)}/>{data.shared.revision!==revision&&<p className="flow-error">已有新版本。请先保留草稿并读取最新内容，再合并保存。</p>}<div className="workspace-inline"><button className="secondary" disabled={busy} onClick={()=>{setEditing(false);p.onClearSource?.();}}>取消</button><button className="primary" disabled={busy||data.shared.revision!==revision} onClick={()=>void save()}>保存纪要</button></div></>:<><div className="shared-content">{data.shared.text?<Markdown text={data.shared.text}/>:<p className="muted">还没有共享纪要。直接在群里交流，形成共识后由成员整理，也可以手动补充。</p>}</div><button className="secondary" onClick={()=>{setNotes(data.shared.text);setRevision(data.shared.revision);setEditing(true);}}>编辑纪要</button></>}
 {data?.shared?.sourceKind==='manual'&&<p className="muted">来源：手动编辑</p>}{data?.shared?.sourceRef&&<button className="source-link" onClick={()=>void run(async()=>p.onMessage((await api.conversationMessage(data.shared.sourceRef)).message))}>查看建群方案的来源消息</button>}
 {data?.shared?.updatedAt&&<p className="muted">更新于 {new Date(data.shared.updatedAt).toLocaleString('zh-CN')} · {data.shared.updatedBy?.kind==='agent'?bots.find(b=>b.id===data.shared.updatedBy.logicalAgentId)?.name.replace(/ · KTeam .+$/,'')??'成员':user.displayName}</p>}
 {data?.shared?.sourceMessageIds?.length>0&&<details className="workspace-section"><summary>来源消息</summary>{data.shared.sourceMessageIds.map((id:string)=><button className="source-link" key={id} onClick={()=>void run(async()=>p.onMessage((await api.conversationMessage({roomId:room.roomId,messageId:id})).message))}>{id.slice(0,30)}…</button>)}</details>}
 <SharedHistory roomId={room.roomId} revision={data?.shared?.revision??0}/></>}
 {tab==='library'&&<><GeneratedFiles roomId={room.roomId} bots={bots} changeKey={jobs.map(job=>job.id+':'+job.state+':'+(job.toolTrace?.at(-1)?.id??'')+':'+(job.toolTrace?.at(-1)?.state??'')).join('|')} onWork={p.onGeneratedWork} onMessage={id=>void run(async()=>p.onMessage((await api.conversationMessage({roomId:room.roomId,messageId:id})).message))}/><div className="workspace-section"><h3>会话资料库</h3><p className="muted">导入文件副本供本会话成员参考，每份最多 4 MB。原文件保持原位。PDF 可打开查看；需要精确引用时建议同时提供文本。</p><label className="secondary library-upload"><FilePlus size={16}/>添加资料<input type="file" aria-label="添加资料" accept=".md,.txt,.csv,.json,.log,.pdf,.docx,.pptx,.xlsx,.png,.jpg,.jpeg,.gif,.webp" disabled={busy} onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void run(()=>importFile(file));}}/></label></div>
 {!data?.library?.length&&<p className="muted">还没有导入资料。也可以在 Bot 的电脑设置中指定本机目录。</p>}{data?.library?.map((f:any)=><section className="library-entry" key={f.fileId}><FileText size={18}/><div><strong>{f.name}</strong><small>{(f.bytes/1024).toFixed(1)} KB · {f.hostId}</small><div className="workspace-inline"><button disabled={busy} onClick={()=>void run(async()=>setPreview(await api.previewLibrary({roomId:room.roomId,fileId:f.fileId})))}>预览</button><button disabled={busy} onClick={()=>void run(async()=>{await api.openLibrary({roomId:room.roomId,fileId:f.fileId});})}><ExternalLink size={12}/>打开</button><button disabled={busy} onClick={()=>void run(async()=>{await api.removeLibrary({roomId:room.roomId,fileId:f.fileId,requestId:crypto.randomUUID()});setPreview(undefined);await p.onData();})}><Trash2 size={12}/>移除</button></div></div></section>)}
 {preview&&<section className="library-preview"><header><strong>{preview.file.name}</strong><button className="icon-button" aria-label="关闭预览" onClick={()=>setPreview(undefined)}><X size={16}/></button></header>{preview.preview!==null?<pre>{preview.preview}{preview.truncated?'\n（只显示前 256 KB）':''}</pre>:<p className="muted">此格式请用电脑上的应用打开查看。</p>}</section>}</>}
 {tab==='computer'&&<>{settings?.kind==='group'&&<TeamWorkspacePanel key={room.roomId} roomId={room.roomId} onSaved={()=>{void api.computer(room.roomId).then(setComputer).catch(e=>setError(explain(e)));}}/>}<div className="computer-identity"><Monitor size={30}/><h3>{computer?.host??'正在读取…'}</h3><p className="muted">{computer?.platform} · {computer?.architecture}</p></div>{computer?.bots?.map((b:any)=><section className="workspace-section" key={b.id}><h3>{b.name?.replace(/ · KTeam .+$/,'')}</h3><dl><dt>Agent</dt><dd>{b.agent}</dd><dt>模型</dt><dd>{b.model??'由原 Agent 管理'}</dd><dt>图片输入</dt><dd>{b.imageInput==='supported'?'支持图片':b.imageInput==='unavailable'?'当前模型未声明支持图片，可切换模型或先提取文字':'能力尚未核实'}</dd><dt>工作目录</dt><dd>{b.workspace||(b.native?'独立会话目录':'KTeam Space 默认工作目录')}</dd></dl><button className="secondary" onClick={()=>{const bot=bots.find(bot=>bot.id===b.id);if(bot)p.onBot(bot);}}>设置 Agent 与目录</button></section>)}<p className="muted">KTeam 内置 Agent 可用文件、终端（含 SSH）、网络和已有 Skill；需要批准的操作在会话里确认。本机 Agent 沿用自身工具与批准策略。</p></>}
 {tab==='search'&&<><label className="workspace-search"><Search size={17}/><input autoFocus aria-label="查找会话消息" placeholder="搜索这段对话的消息" maxLength={256} value={search} onChange={e=>setSearch(e.target.value)}/></label><p className="muted">{search?`${results?.messages?.length??0} 条结果`:'输入关键词查找历史消息'}</p>{results?.messages?.map((m:Message)=><section className="search-hit" key={m.messageId}><button className="search-preview" onClick={()=>p.onMessage(m)}><strong>{m.sender.kind==='user'?user.displayName:bots.find(b=>b.id===m.sender.logicalAgentId)?.name.replace(/ · KTeam .+$/,'')??'成员'}</strong><p>{messageDisplayText(m).slice(0,500)||(attachmentMessageView(m)?'附件消息':'')}</p><small>{m.createdAt?new Date(m.createdAt).toLocaleString('zh-CN'):''}</small></button><button className="secondary" onClick={()=>p.onReply(m)}>回复这条</button></section>)}{results?.hasMore&&<button className="secondary" disabled={busy} onClick={()=>void run(async()=>{const generation=searchGeneration.current,v=await api.searchConversation({roomId:room.roomId,query:search,before:results.messages.at(-1).roomSequence});if(generation===searchGeneration.current)setResults({...v,messages:[...results.messages,...v.messages]});})}>查看更多结果</button>}</>}
 </div></aside></>;
}
