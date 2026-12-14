import {CodexModelSettings} from './codex-model-settings';
import {CodexWriteSettings,isCodexMember} from './codex-task';
import {BotMemory} from './bot-memory';
import {BotToolScopes} from './bot-tool-scopes';
import {SkillLearning} from './skill-learning';
import {BotSkills,BotFollowups} from './bot-capabilities';
import {ModelSettingsPanel} from './model-settings';
import {SettingsTabs} from './settings-shared';
import React,{useEffect,useRef,useState} from 'react';
import {ArrowRight,Check,Copy,Link,MessageCircle,ChevronDown,LoaderCircle} from 'lucide-react';
import {api,explain,type Bot,type Room} from './api';
import {Modal,Avatar} from './components';
import{LocalAgentSelect,BUILTIN,localDriver,ensureLocalAgent,ensureBuiltinAgent}from'./local-agents';
import type {LocalDiscoveryCatalog} from '../../../src/service/local-discovery.js';
import {LINGEE_SESSION_AGENT,SESSION_AGENT_SOURCES,isSessionAgentSource,sessionAgentLabel} from '../../../src/session-agent-sources';

export function AgentConnect({initial,initialName='',bot,fixedDriver,onClose,onDone,onSave}:{initial?:string;initialName?:string;bot?:Bot;fixedDriver?:typeof LINGEE_SESSION_AGENT;onClose:()=>void;onDone:(roomId:string)=>Promise<void>;onSave?:(id:string)=>Promise<void>}){
 const [name,setName]=useState(bot?.name.replace(/ · KTeam .+$/,'')??initialName),[invite,setInvite]=useState<any>(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[copied,setCopied]=useState(false);
 const [driver,setDriver]=useState(fixedDriver??(bot?.connection?.driver&&isSessionAgentSource(bot.connection.driver)?bot.connection.driver:'workbuddy'));
 const [loadingInitial,setLoadingInitial]=useState(!!initial);
 const request=useRef(crypto.randomUUID());
 useEffect(()=>{
  if(!initial)return;
  let live=true;
  void api.agentInvitation(initial).then(v=>{
   if(!live)return;
   if(!isSessionAgentSource(v.connection?.driver)||fixedDriver&&v.connection.driver!==fixedDriver)throw Error('native_known_requires_direct');
   setDriver(v.connection.driver);setName(v.connection.name);setInvite(v);
  }).catch(e=>{if(live)setError(explain(e));}).finally(()=>{if(live)setLoadingInitial(false);});
  return()=>{live=false;};
 },[fixedDriver,initial]);
 useEffect(()=>{const id=invite?.connection?.id;if(!id)return;let live=true;const poll=()=>{if(document.visibilityState==='visible')void api.agentInvitation(id).then(v=>{if(live)setInvite((current:any)=>current?.connection?.id===v.connection.id&&current.connection.revision<=v.connection.revision?v:current);}).catch(e=>{if(live)setError(explain(e));});};const timer=setInterval(poll,1500);return()=>{live=false;clearInterval(timer);};},[invite?.connection?.id]);
 const run=async(fn:()=>Promise<void>)=>{setBusy(true);setError('');try{await fn();}catch(e){setError(explain(e));}finally{setBusy(false);}};
 const connection=invite?.connection;
 const lingee=connection?.driver===LINGEE_SESSION_AGENT;
 const command=(label:string)=><>
  <textarea aria-label={label} readOnly value={invite.instruction} rows={6}/>
  <button className="secondary" onClick={()=>void run(async()=>{
   await navigator.clipboard.writeText(invite.instruction);setCopied(true);
  })}>{copied?<Check size={16}/>:<Copy size={16}/>} {copied?'已复制':label}</button>
 </>;
 const lingeeTitle=connection?.status==='connected'?'Lingee CLI 接收方式':'连接 Lingee CLI';
 return <Modal title={fixedDriver?lingeeTitle:initial?'外部 Agent 连接':bot?'更换外部 Agent 会话':'接入外部 Agent'} onClose={onClose}>
  {error&&<p className="flow-error" role="alert">{error}</p>}
  {!invite?(loadingInitial?<p role="status">正在读取连接…</p>:fixedDriver&&initial&&error?<button className="secondary" onClick={onClose}>返回连接器</button>:<form onSubmit={e=>{
   e.preventDefault();void run(async()=>{
    const result=await api.inviteAgent({name,driver,requestId:request.current,...(bot?{botId:bot.id}:{})});
    setInvite(result);await onSave?.(result.connection.id);
   });
  }}>
   <label>Bot 名字<input autoFocus value={name} disabled={!!bot} maxLength={60} placeholder="例如 产品经理" onChange={e=>setName(e.target.value)}/></label>
   {!fixedDriver&&<label>使用哪个 Agent<select value={driver} disabled={busy} onChange={e=>setDriver(e.target.value)}>
    {SESSION_AGENT_SOURCES.map(({id,label})=><option key={id} value={id}>{label}</option>)}
   </select></label>}
   <p className="form-note">{driver===LINGEE_SESSION_AGENT
    ?'安装灵基 CLI 后运行 lingee-cli login，再在要使用的本机工作目录运行接入命令。'
    :'请把接入指令发送到能在本机执行命令的 Agent 会话。接入后，原会话运行时可收发消息。'}</p>
   <button className="primary full" disabled={busy||!name.trim()}>生成接入指令<ArrowRight size={16}/></button>
  </form>):connection.status==='connected'?<div className="connection-ready">
   <h3>{connection.name} · {connection.receiving?'近期有收件请求':'等待原会话接收'}</h3>
   <p>{connection.receiving?'接入端近期查询过收件箱。退出后，请在原对话中恢复接收。':lingee?'请在原工作目录运行下方命令。要沿用已有的灵基 CLI 会话，在 run 后加入 --session 和会话编号。':'接入已确认。把继续接收指令发回原会话，待回复的消息会保留在 KTeam。'}</p>
   {command('复制继续接收指令')}
   <button className="primary full" disabled={busy} onClick={()=>void run(()=>onDone(connection.roomId))}>进入对话<ArrowRight size={16}/></button>
  </div>:['expired','revoked'].includes(connection.status)?<>
   <p className="form-note">{connection.status==='expired'?'邀请已过期，请重新生成接入指令。':'邀请已撤销，请重新生成接入指令。'}</p>
   <button className="secondary" onClick={()=>{setInvite(undefined);setCopied(false);request.current=crypto.randomUUID();}}>重新生成</button>
  </>:<>
   <ol className="connect-steps">
    <li><strong>{lingee?'在终端运行接入命令':`把这段话发给 ${sessionAgentLabel(connection.driver)}`}</strong>{command('复制接入指令')}</li>
    <li><strong>核对后允许接入</strong>{connection.candidate?<div className="connection-candidate">
     <span>确认码 <b>{connection.candidate.confirmationCode}</b></span>
     <p className="form-note">工作目录：{connection.candidate.workspace}</p>
     <small>{lingee?'请与灵基 CLI 返回的确认码核对。':'请与原 Agent 返回的确认码核对。'}</small>
     {['candidate','confirming'].includes(connection.status)&&<button className="primary full" disabled={busy} onClick={()=>void run(async()=>{
      await api.approveAgent({id:connection.id,expectedHash:connection.approvalHash});
      setInvite(await api.agentInvitation(connection.id));setCopied(false);
     })}>允许这个会话接入<Check size={16}/></button>}
    </div>:<p className="connection-wait"><LoaderCircle size={15} className="spinner"/>等待 Agent 执行指令…</p>}</li>
   </ol>
   <button className="text-button" disabled={busy} onClick={()=>void run(async()=>{
    await api.revokeAgent(connection.id);setInvite(undefined);request.current=crypto.randomUUID();if(initial)onClose();
   })}>取消这份邀请</button>
  </>}
 </Modal>;
}

export function WelcomeFlow({state,onClose,onDone,onConnect,onPrepared}:{onPrepared?:(roomId:string)=>Promise<void>;state:any;onClose:()=>void;onDone:(roomId:string)=>Promise<void>;onConnect:(id?:string)=>void}){
 const alive=useRef(new AbortController());useEffect(()=>()=>alive.current.abort(),[]);
 const [catalog,setCatalog]=useState<any>(),[discovery,setDiscovery]=useState<LocalDiscoveryCatalog|null>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [scanAttempt,setScanAttempt]=useState(0),[setupPath,setSetupPath]=useState<'agent'|'model'>();
 const path=setupPath??(discovery&&!discovery.agents.length?'model':'agent');
 const pending=useRef(false);
 const start=async(driver:string)=>{
  if(pending.current)return;pending.current=true;setBusy(true);setError('');
  try{const proof=await ensureLocalAgent(driver,alive.current.signal);alive.current.signal.throwIfAborted();
   const result=await api.createFirstBot({modelId:'local-agent:'+driver,expectedFingerprint:proof.fingerprint});await onDone(result.roomId);
  }catch(e){if(!alive.current.signal.aborted)setError(explain(e));}finally{pending.current=false;setBusy(false);}
 };
 useEffect(()=>{let live=true;void api.models().then(async value=>{if(!live)return;setCatalog(value);const selected=state.status==='creating'?state.modelId:value.defaultModelId;if(selected){const ready=await api.ensureAssistant();if(live&&ready.state==='ready')await onDone(ready.roomId);}}).catch(e=>{if(live)setError(explain(e));});return()=>{live=false;};},[]);
 useEffect(()=>{
  let live=true;
  void api.localDiscovery().then(result=>{if(live)setDiscovery(result);}).catch(()=>{if(live)setDiscovery(null);});
  return ()=>{live=false;};
 },[scanAttempt]);
 return <Modal title="欢迎来到 KTeam" onClose={onClose}>
  <div className="onboarding-hero"><img src="./icon.svg" alt=""/><h1>{catalog?.models.length?'选择要使用的模型':'选择如何开始'}</h1><p>使用这台电脑上的 Agent，或接入一个模型，让小K助理开始工作。</p></div>
  {error&&<p className="flow-error" role="alert">{error}</p>}
  {busy?<p className="settings-loading" role="status"><LoaderCircle size={18} className="spinner"/>正在连接模型，准备小K助理…</p>:<>
   <SettingsTabs label="接入方式" panelGroup="welcome" value={path} onChange={setSetupPath} tabs={[{id:'agent',label:'使用本机 Agent'},{id:'model',label:'接入 API 模型'}]}/>
   <div role="tabpanel" id="welcome-panel" aria-labelledby={'welcome-tab-'+path}>
    <div hidden={path!=='agent'}>
     {discovery===undefined&&<p className="settings-loading" role="status">正在查找本机 Agent…</p>}
     {discovery!==undefined&&!discovery?.agents.length&&<p className="form-note">未找到可直接使用的本机 Agent。</p>}
     {discovery===null&&<button type="button" className="secondary" onClick={()=>{setDiscovery(undefined);setScanAttempt(attempt=>attempt+1);}}>重新扫描本机 Agent</button>}
     {!!discovery?.agents.length&&<div className="onboarding-actions onboarding-discovery-agents">
      {discovery.agents.map(agent=><div className="settings-row onboarding-discovery-row" key={agent.id}>
       <div><strong>{agent.label}</strong>{agent.models.length>0&&<details className="model-discovery-details"><summary>可用模型</summary><p className="form-note">{agent.models.join('、')}</p></details>}</div>
       <button type="button" className="secondary" aria-label={`使用 ${agent.label} 开始`} onClick={()=>void start(agent.id)}>使用</button>
      </div>)}
     </div>}
     <details className="advanced"><summary>其他 Agent<ChevronDown size={14}/></summary><button className="secondary full" onClick={()=>{void api.saveOnboarding({step:'connect'}).then(()=>onConnect(state.inviteId)).catch(e=>setError(explain(e)));}}><Link size={18}/>接入外部 Agent 会话</button></details>
    </div>
    <div hidden={path!=='model'}>
     <ModelSettingsPanel onboarding discoveredModelSources={discovery?.modelSources} onSaved={async saved=>{
      const value=await api.models();setCatalog(value);const ready=await api.onboarding();if(saved?.assistantSetup?.state==='needs_attention')return;
      if(ready.onboarding.assistantConfigured){if(alive.current.signal.aborted)await onPrepared?.(ready.onboarding.roomId);else await onDone(ready.onboarding.roomId);}
     }} onFinished={onDone}/>
    </div>
   </div>
   <button className="text-button" onClick={()=>{void api.finishOnboarding({skipped:true}).then(onClose).catch(e=>setError(explain(e)));}}>稍后设置</button>
  </>}
 </Modal>;
}

export function BotEditor({bot,onClose,onSaved,onConnect,onOpenRoom,onMailSettings,roomId,initialTab='profile'}:{initialTab?:'profile'|'agent'|'memory'|'skills'|'tools'|'learning'|'followups';roomId?:string;bot:Bot;onClose:()=>void;onSaved:()=>Promise<void>;onConnect:()=>void;onOpenRoom?:(roomId:string)=>void;onMailSettings?:()=>void}){
 const alive=useRef(new AbortController());useEffect(()=>()=>alive.current.abort(),[]);const[agent,setAgent]=useState(localDriver(bot.binding?.modelId??'')?bot.binding!.modelId:BUILTIN);
 const [tab,setTab]=useState<'profile'|'agent'|'skills'|'learning'|'tools'|'followups'|'memory'>(initialTab),[profileRevision,setProfileRevision]=useState(bot.profile?.revision??0);
 const [description,setDescription]=useState(bot.description??''),[instructions,setInstructions]=useState(bot.instructions??''),[participation,setParticipation]=useState(bot.profile?.participation??'auto'),[workspace,setWorkspace]=useState(bot.profile?.workspace??''),[followup,setFollowup]=useState(bot.profile?.followup===true),[model,setModel]=useState(bot.binding?.kind==='local-native'?'':bot.binding?.modelId??''),[models,setModels]=useState<any[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{void api.models().then(v=>{setModels(v.models);setModel(m=>m||v.defaultModelId);}).catch(e=>setError(explain(e)));},[]);
 const run=async(fn:()=>Promise<void>)=>{setBusy(true);setError('');try{await fn();}catch(e){setError(explain(e));}finally{setBusy(false);}};
 return <Modal title="Bot 设置" onClose={onClose}><div className="bot-identity"><Avatar {...bot}/><h2>{bot.name.replace(/ · KTeam .+$/,'')}</h2></div><div className="bot-tabs" role="tablist" aria-label="Bot 设置页签"><button role="tab" aria-selected={tab==='profile'} onClick={()=>setTab('profile')}>属性与主动性</button><button role="tab" aria-selected={tab==='agent'} onClick={()=>setTab('agent')}>Agent</button><button role="tab" aria-selected={tab==='memory'} onClick={()=>setTab('memory')}>记忆</button><button role="tab" aria-selected={tab==='skills'} onClick={()=>setTab('skills')}>技能</button><button role="tab" aria-selected={tab==='tools'} onClick={()=>setTab('tools')}>工具范围</button><button role="tab" aria-selected={tab==='learning'} onClick={()=>setTab('learning')}>学习候选</button><button role="tab" aria-selected={tab==='followups'} onClick={()=>setTab('followups')}>跟进</button></div>{error&&<p className="flow-error" role="alert">{error}</p>}{isCodexMember(bot)&&(tab==='profile'||tab==='agent'&&agent===bot.binding?.modelId)&&<CodexModelSettings key={bot.id} botId={bot.id}/>}{tab==='memory'&&<BotMemory key={bot.id} botId={bot.id} roomId={roomId}/>}{tab==='skills'&&<BotSkills key={bot.id} botId={bot.id} roomId={roomId} onMailSettings={onMailSettings} onSaved={async revision=>{setProfileRevision(revision);await onSaved();}}/>} {tab==='tools'&&<BotToolScopes key={bot.id} botId={bot.id} roomId={roomId} onSaved={async revision=>{setProfileRevision(revision);await onSaved();}}/>} {tab==='learning'&&<SkillLearning key={bot.id} botId={bot.id} roomId={roomId} onChanged={onSaved}/>} {tab==='followups'&&<BotFollowups key={bot.id} botId={bot.id} onOpenRoom={onOpenRoom}/>} {tab==='profile'&&<form onSubmit={e=>{e.preventDefault();void run(async()=>{await api.saveBot({botId:bot.id,expectedRevision:profileRevision,description,instructions,participation,workspace,followup:bot.binding?.modelId==='local-agent:kimi'?false:followup});await onSaved();onClose();});}}><label>职责<input maxLength={512} value={description} placeholder="可以只取名字，也可以补一句职责" onChange={e=>setDescription(e.target.value)}/></label><details className="advanced"><summary>工作习惯与背景<ChevronDown size={14}/></summary><textarea aria-label="工作习惯与背景" rows={4} maxLength={8192} value={instructions} onChange={e=>setInstructions(e.target.value)}/></details><label>参与交流<select value={participation} onChange={e=>setParticipation(e.target.value)}><option value="auto">与职责相关时主动参与</option><option value="mentions">只在 @我 时参与</option></select></label><label className="check-label"><input type="checkbox" checked={bot.binding?.modelId!=='local-agent:kimi'&&followup} disabled={bot.binding?.modelId==='local-agent:kimi'} onChange={e=>setFollowup(e.target.checked)}/>允许对未完成事项安排一次主动跟进</label><p className="form-note">{bot.binding?.modelId==='local-agent:kimi'?'当前 Kimi 版本尚未验证主动跟进所需的只读模式，暂不可用。':'有明确目标后才跟进；没有新发现就保持安静。暂停会话会停止跟进。'}</p><details className="advanced"><summary>本机资料目录<ChevronDown size={14}/></summary><button type="button" className="secondary" onClick={()=>void run(async()=>{const selected=await api.chooseWorkspace();if(!selected.cancelled)setWorkspace(selected.path);})}>选择目录</button><label>目录<input placeholder="选择当前项目目录" value={workspace} onChange={e=>setWorkspace(e.target.value)}/></label><p className="form-note">内置 Agent 在此目录使用文件、终端、网络和已有 Skill，沿用内置权限规则。留空使用KTeam Space 默认工作目录。本机 Agent 使用自己的工具与独立会话目录。</p></details><button className="primary full" disabled={busy}>保存属性<Check size={16}/></button></form>}{tab==='agent'&&<section className="agent-source">{isCodexMember(bot)&&<CodexWriteSettings key={bot.id} botId={bot.id}/>}<h3>由谁处理消息</h3><p>{bot.connection?.status==='connected'?`${bot.connection.driver} · 旧连接`:(bot.binding?.model??'尚未绑定')}</p><LocalAgentSelect value={agent} onChange={setAgent} disabled={busy} modelId={model}/>{agent===BUILTIN&&<label>模型<select value={model} onChange={e=>setModel(e.target.value)}>{models.map(m=><option key={m.id} value={m.id}>{m.label}</option>)}</select></label>}<button className="primary full" disabled={busy||(agent===BUILTIN&&!model)} onClick={()=>void run(async()=>{const driver=localDriver(agent);if(driver){const probe=await ensureLocalAgent(driver,alive.current.signal);alive.current.signal.throwIfAborted();await api.bindLocalAgent({botId:bot.id,driver,expectedFingerprint:probe.fingerprint});}else {const proof=await ensureBuiltinAgent(model,alive.current.signal);alive.current.signal.throwIfAborted();await api.useSystemAgent({botId:bot.id,modelId:model,expectedFingerprint:proof.fingerprint});}await onSaved();onClose();})}>{busy?'正在检测并绑定…':'使用这个 Agent'}<Check size={16}/></button><p className="form-note">直接由 KTeam 启动，独立管理这个 Bot 的会话。检测失败会显示原因，不会换成另一个 Agent。</p><details className="advanced"><summary>其他 Agent<ChevronDown size={14}/></summary><p className="form-note">外部 Agent 在原会话内接收并回复 KTeam 消息。</p><button className="secondary full" disabled={busy} onClick={onConnect}>接入外部 Agent 会话<ArrowRight size={16}/></button></details></section>}</Modal>;
}

export function GroupEditor({room,onClose,onDone}:{room:Room;settings:any;onClose:()=>void;onDone:()=>Promise<void>}){
 const [title,setTitle]=useState(room.title),[busy,setBusy]=useState(false),[error,setError]=useState('');const operation=useRef<{title:string;id:string}|undefined>(undefined);
 const save=async()=>{if(operation.current?.title!==title)operation.current={title,id:crypto.randomUUID()};setBusy(true);setError('');try{await api.editGroup({roomId:room.roomId,title,requestId:operation.current.id});await onDone();onClose();}catch(e){setError(explain(e));}finally{setBusy(false);}};
 return <Modal title="群名称" onClose={onClose}>{error&&<p className="flow-error" role="alert">{error}</p>}<label>群名称<input autoFocus value={title} maxLength={80} onChange={e=>setTitle(e.target.value)}/></label><p className="form-note">方向在群里讨论，讨论形成的共识和待办可以随时更新到共享纪要。</p><button className="primary full" disabled={busy||!title.trim()} onClick={()=>void save()}>保存群名<Check size={16}/></button></Modal>;
}
