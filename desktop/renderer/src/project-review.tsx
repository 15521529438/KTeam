import {useEffect,useRef,useState} from 'react';
import {api,explain} from './api';

const modes=[['division','分工复验'],['independent','独立思考'],['adversarial','对抗评审'],['competition','方案择优']] as const;
const errors:Record<string,string>={
 project_review_independence:'评审来源相同或无法核实。请选择不同服务端和模型家族的成员。',
 project_review_members:'请分开选择负责人和评审成员。独立、对抗或择优模式至少选两位评审。',
 project_review_evidence_scope:'业务记录与候选标识或指定验收人不一致。请逐项核对原目标、交付记录和签收依据。',
 project_review_evidence_missing:'部分业务记录未验收、已撤回或无法核对。',
 project_review_scope_changed:'成员、目录或候选发生变化，请刷新后重新确认。',
 project_review_stale:'其他操作已改变本轮，已重新读取。',
 project_review_tests_failed:'隔离测试未通过，请核对测试及运行环境。',
 review_candidate_changed:'当前暂存内容或基线发生变化。请重新冻结并复验。',
 review_git_unavailable:'无法核实本机仓库或目标引用，未确认提交。请先核对仓库。',
 collaboration_issue_pending:'关键反例尚未解决，不能通过验收。',
 collaboration_budget_insufficient:'项目可用额度不足。终审额度单独保留。',
 collaboration_challenge_required:'仍需完成交叉质疑。请继续评审。',
 project_review_commit_unconfirmed:'没有核实预期提交，请先检查本地引用。此操作不会重做提交。',
};
const describe=(e:any)=>Object.entries(errors).find(([k])=>String(e?.message??e).includes(k))?.[1]??explain(e);
export function ProjectReviewPanel({roomId}:{roomId:string}){
 const [view,setView]=useState<any>(),[open,setOpen]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState('');
 const [outcomeId,setOutcomeId]=useState(''),[signers,setSigners]=useState<string[]>([]);
 const [goal,setGoal]=useState(''),[candidate,setCandidate]=useState(''),[producerId,setProducer]=useState(''),[members,setMembers]=useState<string[]>([]);
 const [mode,setMode]=useState('division'),[jobId,setJob]=useState(''),[target,setTarget]=useState(''),[tests,setTests]=useState(''),[limit,setLimit]=useState(20);
 const [share,setShare]=useState(false);
 const [evidence,setEvidence]=useState(''),[confirm,setConfirm]=useState(false),rev=useRef(0);
 const load=async()=>{
  setShare(false);setConfirm(false);
  const seq=++rev.current;
  try{const data=await api.projectReview(roomId);if(seq===rev.current)setView(data);}
  catch(e){if(seq===rev.current){setView(undefined);setError(describe(e));}}
 };
 useEffect(()=>{if(open)void load();return()=>{rev.current++;};},[roomId,open]);
 const change=async(action:string,extra:Record<string,unknown>={})=>{
  setError('');setBusy(action);setConfirm(false);const seq=++rev.current;
  try{
   const result=await api.changeProjectReview({roomId,requestId:crypto.randomUUID(),...(view.tree&&['review','resolve'].includes(action)?{sharePatch:share}:{}),expectedRevision:view.revision,
    linkRevision:view.linkRevision,roomRevision:view.roomRevision,workspaceRevision:view.workspaceRevision,action,...extra});
   if(seq===rev.current){setView(result);setEvidence('');if(action==='configure'||view.inputDigest!==result.inputDigest)setShare(false);}
  }catch(e){if(seq===rev.current){setError(describe(e));await load();}}
  finally{setBusy('');}
 };
 const name=(id:string)=>view?.members?.find((m:any)=>m.id===id)?.name??'已移除成员';
 const button=(label:string,action:string,disabled=false)=><button type="button" className="secondary" disabled={!!busy||disabled} onClick={()=>void change(action)}>{label}</button>;
 return <details className="workspace-section team-workspace" onToggle={e=>setOpen(e.currentTarget.open)}>
  <summary>项目协作与验收</summary>
  <p className="muted">仅群主可操作。所选成员会收到冻结的题面与候选，不提供群历史、工具、私有记忆或其他首轮答卷。</p>
  {error&&<p role="alert">{error}</p>}
  <div className="workspace-inline"><button className="text-button" disabled={!!busy} onClick={()=>{setError('');void load();}}>刷新项目</button>
  {busy&&<span role="status">{busy==='review'?'正在逐位封存答卷和核对分歧…':'正在核对…'}</span>}</div>
  {view?.projectId&&<>
   <h4>{modes.find(([m])=>m===view.mode)?.[1]} · {view.stopped?'已停止':view.stale?'需重新核对':view.accepted?(view.businessCount?'人工验收记录已复核':'已验收'):view.revealed?'已揭示':'待复验'}</h4>
   <p>{view.goal}</p>{view.businessCount>0&&<p>已绑定 {view.businessCount} 项人工验收记录。实际送达、收款和独立操作仍需向指定人员核实。记录变化后须复验。</p>}<small>负责人 {name(view.producerId)} · 已交 {view.submitted}/{view.required} {view.revealed?'· 独立来源 '+view.independentCount:''}</small>
   <p className="muted">剩余普通请求 {view.budget.available.calls} · 终审保留 {view.budget.held.calls} · 在途 {view.budget.pending.calls} · 冻结 {view.budget.frozen.calls}</p>
   {view.budget.overrun&&<p className="flow-error" role="alert">实际用量超过预留额度，已暂停新的请求。请核对超额记录。
    {Object.entries(view.budget.excess??{}).filter(([,n])=>Number(n)>0).map(([key,n])=><span key={key}> {{calls:'请求次数',inputTokens:'输入 token',outputTokens:'输出 token',tools:'工具次数',costMicros:'费用（百万分之一计价单位）',recoveries:'恢复次数'}[key]??key} +{String(n)}</span>)}</p>}
   {view.mode==='competition'&&<small>按同一目标复核文字方案。费用未知时不参与排序，等分时优先选择耗时较短的方案。</small>}
   {!view.accepted&&!view.stopped&&!view.budget.overrun&&<details><summary>增加本轮请求上限</summary>
   <label>新上限（最多 256 次）<input type="number" value={limit} onChange={e=>setLimit(Number(e.target.value))}/></label>
   <button type="button" disabled={!!busy||limit<=view.budget.limits.calls||limit>256} onClick={()=>void change('expand',{limit})}>确认增加至 {limit} 次</button></details>}
   {view.tree&&<details><summary>暂存候选 · {view.tree.paths.length} 项改动</summary><p>基线 {view.tree.base} · 候选树 {view.tree.tree}</p><p>{view.tree.paths.join('、')}</p>
   <p>仅在本地创建 {view.tree.ref}，不移动当前分支。</p>{view.tests.map((t:any)=><details key={t.kind}><summary>{t.kind==='self'?'自测':'独立复验'} · {t.digest.slice(0,12)}</summary><pre>{t.output}</pre></details>)}</details>}
   {view.failedTest&&<details><summary>最近一次测试未通过</summary><pre>{view.failedTest}</pre></details>}
   {view.tree&&!view.accepted&&<label><input type="checkbox" checked={share} onChange={e=>setShare(e.target.checked)}/>允许本轮选定的评审模型读取冻结的文本差异和测试摘要</label>}
   {view.opinions?.map((o:any)=><details key={o.agentId}><summary>{name(o.agentId)} · {o.verdict==='pass'?'支持':'反对'}{!o.eligible?' · 同源或资格不足':''}{o.agentId===view.winner?' · 入选':''}</summary><p>{o.candidate}</p><p>{o.reason}</p></details>)}
   {view.challenges?.map((c:any)=><p key={c.target}>对 {name(c.target)} 的质疑 · {c.reason}</p>)}
   {view.issues?.some((i:any)=>!i.resolved)&&<label>修正或反证的可核对依据<textarea value={evidence} onChange={e=>setEvidence(e.target.value)}/></label>}
   {view.issues?.filter((i:any)=>!i.resolved).map((i:any)=><div key={i.id}><p>{i.reason}</p><button className="secondary" disabled={!!busy||!evidence.trim()||!!view.tree&&!share} onClick={()=>void change('resolve',{issueId:i.id,evidence})}>交独立成员复核</button></div>)}
   {!view.stopped&&!view.stale&&!view.budget.overrun&&<div className="workspace-inline">
    {!view.accepted&&view.tree&&view.tests.length<2&&button('隔离自测与复验','test')}
    {!view.accepted&&(!view.revealed||view.mode==='adversarial'&&view.challenges.length<view.required)&&button('开始或继续评审','review',!!view.tree&&(!share||view.tests.length<2))}
    {view.revealed&&!view.accepted&&button('按当前版本验收','accept')}
    {(!view.accepted||busy==='review')&&<button type="button" className="text-button" onClick={()=>void change('stop')}>停止评审</button>}
   </div>}
   {view.accepted&&!view.budget.overrun&&view.tree&&(!view.commit||view.commit.notRegistered)&&<div>
    <label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/>仅允许提交已验树到本地 {view.tree.ref}</label>
    {button('提交已验候选','commit',!confirm)}</div>}
   {view.commit&&!view.commit.notRegistered&&<p>预期提交 {view.commit.id} · {view.commit.absent?'已核实未写入分支，需新建项目重新验收后提交':view.commit.verified?'本地提交已复核':button('核对提交并复测','verify')}</p>}
  </>}
  {view&&<details open={!view.projectId}><summary>{view.projectId&&!view.stopped&&!view.accepted?'修订本轮候选':'新建协作项目'}</summary>
   <label>协作方式<select value={mode} onChange={e=>setMode(e.target.value)}>{modes.map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
   <label>目标与验收条件<textarea value={goal} maxLength={4000} onChange={e=>setGoal(e.target.value)}/></label>
   <label>候选来源<select value={jobId} onChange={e=>{setJob(e.target.value);setMembers([]);setProducer(view.jobs.find((j:any)=>j.id===e.target.value)?.producerId??'');}}>
    <option value="">手动提供</option>{view.jobs.map((j:any)=><option key={j.id} value={j.id}>{name(j.producerId)} · {new Date(j.at).toLocaleString()}</option>)}</select></label>
   {!jobId&&<><label>负责人<select value={producerId} onChange={e=>{setProducer(e.target.value);setMembers([]);}}><option value="">选择成员</option>{view.members.map((m:any)=><option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
    <label>候选内容<textarea value={candidate} maxLength={24000} onChange={e=>setCandidate(e.target.value)}/></label></>}
   <fieldset><legend>独立评审成员</legend>{view.members.filter((m:any)=>m.id!==producerId).map((m:any)=><label key={m.id}>
    <input type="checkbox" disabled={!m.canReview} checked={members.includes(m.id)} onChange={e=>setMembers(e.target.checked?[...members,m.id]:members.filter(id=>id!==m.id))}/>{m.name}{!m.canReview?' · 无隔离能力':''}</label>)}</fieldset>
   {(!view.projectId||view.stopped||view.accepted)&&<label>项目请求上限<input type="number" min={4} max={256} value={limit} onChange={e=>setLimit(Number(e.target.value))}/></label>}
   {!!view.business?.length&&!target&&mode!=='competition'&&<label>绑定同群业务验收记录<select value={outcomeId} onChange={e=>{setOutcomeId(e.target.value);setSigners([]);}}><option value="">不关联</option>{view.business.map((v:any)=><option key={v.messageId} value={v.messageId}>{v.name} · {v.count} 项结果</option>)}</select></label>}
   {outcomeId&&mode!=='competition'&&<fieldset><legend>核对每项原目标和指定验收人</legend>
    <p>候选首行填写完整业务标识，例如“客户甲 9 月报 v3”。原目标、交付记录和验收凭据中须包含同一标识，单独一行或用“｜”分隔。</p>
    {view.business.find((b:any)=>b.messageId===outcomeId)?.criteria.map((title:string,i:number)=><label key={i}>{title}
     <input value={signers[i]??''} placeholder="指定验收人" onChange={e=>{const copy=[...signers];copy[i]=e.target.value;setSigners(copy);}}/></label>)}
   </fieldset>}
   {view.workspace&&!outcomeId&&mode!=='competition'&&<details><summary>可选 · 冻结团队仓库已暂存的改动</summary>
    <p>仅支持普通文件和独立 Node 测试。发送文本差异需要授权，运行测试与提交需另行确认。</p>
    <label>新本地分支 codex/<input value={target} onChange={e=>setTarget(e.target.value)}/></label>
    <label>测试文件相对路径，每行一个<textarea value={tests} placeholder="tests/example.test.js" onChange={e=>setTests(e.target.value)}/></label>
   </details>}
   <button type="button" className="primary" disabled={!!busy||!goal.trim()||!producerId||(!jobId&&!candidate.trim())||!members.length} onClick={()=>void change('configure',{goal,candidate,producerId,jobId,mode,reviewerIds:members,limit,...(outcomeId&&mode!=='competition'?{outcomeId,signers:signers.map(s=>s.trim()),outcomeRevision:view.business.find((b:any)=>b.messageId===outcomeId)?.revision}:{}),...(target&&mode!=='competition'?{target,tests:tests.trim().split(/\n+/)}:{})})}>冻结材料与评审范围</button>
  </details>}
 </details>;
}
