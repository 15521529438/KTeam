import {useEffect,useId,useRef,useState} from 'react';
import {ArrowRight,Plus,RefreshCw} from 'lucide-react';
import {approvalActions,type ApprovalRule,type ApprovalSettings,type ApprovalMode} from '../../../src/protocol/approval-settings';
import {fileOperationLabel} from '../../../src/protocol/tool-approval-summary';
import {api,explain,type Bot} from './api';
import {SettingField,SettingsFeedback,SettingsLoading,SettingsSection,SettingsTabs,useIntegrationSettings} from './settings-shared';

type AuthorizationTab='policy'|'details';
const tabs:{id:AuthorizationTab;label:string}[]=[
 {id:'policy',label:'审批设置'},
 {id:'details',label:'授权明细'},
];

export function AuthorizationSettings({bots,onComputerSettings}:{bots:Bot[];onComputerSettings:()=>void}){
 const [tab,setTab]=useState<AuthorizationTab>('policy');
 const group=useId();
 return <>
  <section className="settings-block settings-tabs-heading">
   <h2>授权管理</h2>
   <SettingsTabs label="授权分类" value={tab} onChange={setTab} tabs={tabs} panelGroup={group}/>
  </section>
  <div key={tab} role="tabpanel" id={group+'-panel'} aria-labelledby={group+'-tab-'+tab} tabIndex={0}>
   {tab==='policy'?<ApprovalPolicy onComputerSettings={onComputerSettings}/>:<PermissionDetails bots={bots}/>}
  </div>
 </>;
}

const targetFields={
 terminal:{label:'完整命令',placeholder:'例如 git status'},
 file:{label:'文件或目录路径',placeholder:'填写完整路径'},
 computer:{label:'应用名称或标识',placeholder:'例如 Google Chrome'},
 message:{label:'收件人',placeholder:'例如 name@example.com'},
 tool:{label:'工具名称',placeholder:'填写工具在工具管理中显示的名称'},
} as const;
const ruleGroups=[{decision:'ask',title:'始终询问',description:'匹配的操作会在会话中等待你的确认。'},
 {decision:'allow',title:'自动允许',description:'符合条件且通过内置安全检查的操作会自动继续。'}] as const;

function ApprovalPolicy({onComputerSettings}:{onComputerSettings:()=>void}){
 const state=useIntegrationSettings();
 const settings:ApprovalSettings|undefined=state.data?.settings.approval;
 const [draft,setDraft]=useState<ApprovalRule>();
 const [editing,setEditing]=useState(false);
 const group=useId();

 async function save(rules:ApprovalRule[]){
  if(!settings)return;
  const result=await state.save('approval',{...settings,rules});
  if(result)setDraft(undefined);
 }

 function begin(decision:ApprovalRule['decision'],rule?:ApprovalRule){
  setEditing(!!rule);
  setDraft(rule??{id:crypto.randomUUID(),decision,action:'terminal',target:''});
 }

 return <section className="settings-block approval-policy" aria-label="审批规则">
  <SettingsFeedback state={state}/>
  {!settings&&!state.error&&<SettingsLoading/>}
  {settings&&<>
   <div className="approval-policy-card">
    <div><h3>审批方式</h3><p id={group+'-description'}>{settings.mode==='auto-review'
     ?'内置 Agent 执行前检查操作，多数操作直接通过。需要确认时会在会话里询问。'
     :'跳过常规审批，自定义规则暂停使用。系统和连接的强制安全检查仍然适用。'}</p></div>
    <select aria-label="审批方式" aria-describedby={group+'-description'} value={settings.mode} disabled={state.busy}
     onChange={event=>{setDraft(undefined);void state.save('approval',{...settings,mode:event.target.value as ApprovalMode});}}>
     <option value="auto-review">自动审核</option><option value="run-all">全部运行</option>
    </select>
   </div>
   {settings.mode==='auto-review'&&ruleGroups.map(({decision,title,description})=>{
    const rules=settings.rules.filter(rule=>rule.decision===decision);
    const current=draft?.decision===decision?draft:undefined;
    const target=current&&targetFields[current.action];
    const required=current?.action==='tool'||decision==='allow';
    return <section key={decision} className="approval-policy-rule" aria-labelledby={group+'-'+decision}>
     <header className="approval-rule-heading">
      <div><h3 id={group+'-'+decision}>{title}</h3><p>{description}</p></div>
      <button type="button" className="secondary" disabled={state.busy||rules.length>=20} onClick={()=>begin(decision)}><Plus size={15}/>添加规则</button>
     </header>
     {!!rules.length&&<div className="settings-list">{rules.map(rule=><div className="settings-row" key={rule.id}>
      <div><strong>{approvalActions[rule.action]}</strong>{rule.target&&<p>{rule.target}</p>}</div>
      <div className="approval-rule-buttons">
       <button type="button" className="secondary" disabled={state.busy} onClick={()=>begin(decision,rule)}>编辑</button>
       <button type="button" className="secondary" disabled={state.busy} onClick={()=>void save(settings.rules.filter(row=>row.id!==rule.id))}>删除</button>
      </div>
     </div>)}</div>}
     {current&&target&&<form aria-label={editing?'编辑规则':'添加规则'} className="approval-rule-form" onSubmit={event=>{
      event.preventDefault();
      const next={...current,target:current.target.trim()};
      void save(editing?settings.rules.map(rule=>rule.id===next.id?next:rule):[...settings.rules,next]);
     }}>
      <SettingField label="操作类型"><select value={current.action} onChange={event=>setDraft({...current,action:event.target.value as ApprovalRule['action'],target:''})}>
       {Object.entries(approvalActions).map(([action,label])=><option key={action} value={action}>{label}</option>)}
      </select></SettingField>
      <SettingField label={target.label} hint={required?undefined:'留空会匹配此类操作。'}>
       <input value={current.target} onChange={event=>setDraft({...current,target:event.target.value})} required={required} maxLength={1000} placeholder={target.placeholder}/>
      </SettingField>
      <div className="approval-rule-buttons">
       <button type="submit" className="secondary" disabled={state.busy||required&&!current.target.trim()}>保存规则</button>
       <button type="button" className="secondary" disabled={state.busy} onClick={()=>setDraft(undefined)}>取消</button>
      </div>
     </form>}
    </section>;
   })}
  </>}
  <div className="approval-policy-card">
   <div><h3>应用权限</h3><p>管理电脑操作权限与驱动状态。已批准的应用可在授权明细中撤销。</p></div>
   <button type="button" className="secondary" onClick={onComputerSettings}>打开电脑操作<ArrowRight size={15}/></button>
  </div>
 </section>;
}

function PermissionDetails({bots}:{bots:Bot[]}){
 const [grants,setGrants]=useState<any[]>();
 const [error,setError]=useState(''),[busy,setBusy]=useState(false),[generation,setGeneration]=useState(0);
 const revoking=useRef(false),mounted=useRef(false);
 useEffect(()=>{
  mounted.current=true;
  return()=>{mounted.current=false;};
 },[]);
 useEffect(()=>{
  let current=true;
  void api.toolPermissions().then(result=>{if(current)setGrants(result.permissions);})
   .catch(error=>{if(current)setError(explain(error));});
  return()=>{current=false;};
 },[generation]);

 function reload(){
  setGrants(undefined);
  setError('');
  setGeneration(value=>value+1);
 }

 async function revoke(id:string){
  if(revoking.current)return;
  revoking.current=true;
  setBusy(true);
  setError('');
  try{
   const result=await api.revokeToolPermission({id});
   if(mounted.current)setGrants(result.permissions);
  }catch(error){if(mounted.current)setError(explain(error));}
  finally{
   revoking.current=false;
   if(mounted.current)setBusy(false);
  }
 }

 return <SettingsSection title="已保存的授权" description="查看和撤销成员的长期授权。">
  {error&&<div className="settings-error" role="alert">
   <p>{error}</p>
   <button type="button" className="secondary" disabled={busy} onClick={reload}><RefreshCw size={14}/>重新读取</button>
  </div>}
  {!grants&&!error&&<SettingsLoading/>}
  {grants?.length===0&&<p className="settings-description">暂无已保存的授权。</p>}
  {!!grants?.length&&<div className="settings-list authorization-grants">{grants.map(grant=>{
   const name=bots.find(bot=>bot.id===grant.botId)?.name??'已移除的成员';
   const label=grant.kind==='directory'?(grant.operations==='routine'?'目录常规操作':'目录读写')
    :grant.kind==='command'?'指定命令'
    :grant.kind==='application'?'电脑操作'
    :grant.kind==='file'?fileOperationLabel(grant.operation):grant.toolName;
   const target=grant.kind==='application'?(grant.appName??grant.bundleId):grant.kind==='file'?grant.path:grant.directory??grant.cwd;
   return <div className="settings-row" key={grant.id}>
    <div><strong>{name} · {label}</strong><p className="settings-description">{target}</p>
     {grant.kind==='command'&&grant.display&&<details><summary>查看命令</summary><pre>{grant.display}</pre></details>}
    </div>
    <button type="button" className="secondary" disabled={busy} onClick={()=>void revoke(grant.id)}>撤销授权</button>
   </div>;
  })}</div>}
 </SettingsSection>;
}
