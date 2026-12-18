import {useEffect,useRef,useState} from 'react';
import {api,explain} from './api';

type Report={lines:number;conflicts:number[];whitespace:number[];controls:number[];placeholders:number[]};
type Publication={name:string;roomId:string;toolCallId:string};
type Transfer={output?:string;candidateDigest?:string;publication?:Publication;projectId?:string;projectSubmitted?:boolean;projectConfirmed?:boolean;resultDigest?:string;attempt:string;revision:number;deviceId:string;inputDigest:string;active:boolean;storedAt?:number;claimedAt?:number;verifiedAt?:number;
 cleanupPending:boolean;cleanedAt?:number;retired?:string;expiresAt:number;report?:Report};
type Route={deviceId:string;authority:string;reason:string|null};
type Project={projectId:string;taskId:string;runId:string;endpointId:string};
type Options={scope:string;routes:Route[];transfers:Transfer[]};
const reasons:Record<string,string>={
 shared_artifact_no_changes:'这份文本没有行尾空白，无需修订。',shared_artifact_revision_conflict:'已有待确认或已接收的修订稿。请刷新查看。',
 shared_artifact_candidate_changed:'修订稿未通过逐块核对，已停止接收。',shared_artifact_publication_unknown:'写入结果待核对，未再次写入。',
 tool_file_changed:'目标目录或文件已变化，请核对工作空间。',space_unavailable:'工作空间不可用。',
 busy:'设备忙',unregistered:'待对方登记',probe_required:'待对方重新探测',cleanup_pending:'待清理确认',
 revoked:'设备已撤销',project_endpoint:'项目指定其他设备',expired:'资格已到期',cancelled:'已撤销',restarted:'执行端已重启',discarded:'已丢弃',
 shared_artifact_project_changed:'关联项目的目标、状态或资格已变化，不能继续该检查。',
 shared_artifact_registration_unknown:'登记结果未确认，已停止重复添加。请先在协调端核对。',
 shared_artifact_source_changed:'原交付物或成员授权已变化。',shared_artifact_stale:'资格或回执已变，请刷新核对。',
 shared_artifact_route_changed:'设备状态已变化，请重新选择。',shared_artifact_already_assigned:'这份产物已有检查在进行，请先刷新。',
 shared_artifact_project_lease_invalid:'没有匹配的项目领取资格。',shared_artifact_incompatible:'两端版本不兼容，请升级后重试。',
 shared_artifact_workspace_changed:'接收副本校验失败，无法继续。',shared_listener_unavailable:'请先在「跨机器共享群」启用协调端监听。',
 shared_coordinator_unreachable:'协调端暂不可达。重连后先核对资格和回执。',shared_device_unauthorized:'本机配对已失效，请重新配对。',
};
const reason=(code:string)=>reasons[code]??code;
const problem=(error:unknown)=>reason(error instanceof Error?error.message:explain(error));
const admin=(action:string,value:Record<string,unknown>={})=>api.changeSharedGroupSettings({action,...value});
const summary=(row:Transfer)=>row.retired?reason(row.retired):row.verifiedAt?'结果已复核':row.storedAt?'副本已核验，等待结果':row.claimedAt?'传输中':'待领取';
function TransferRow({row,reload}:{row:Transfer;reload:()=>void}){
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);
 const revoke=async()=>{
  setBusy(true);setError('');
  try{await admin('artifact-revoke',{attempt:row.attempt,expectedRevision:row.revision});reload();}
  catch(e){setError(problem(e));}finally{setBusy(false);}
 };
 const confirm=async()=>{
  if(!window.confirm('只确认此检查报告与产物对应，不代替原项目验收。继续？'))return;
  setBusy(true);setError('');
  try{await admin('artifact-confirm',{attempt:row.attempt,expectedRevision:row.revision,expectedResult:row.resultDigest});reload();}
  catch(e){setError(problem(e));}finally{setBusy(false);}
 };
 const publish=async()=>{
  if(!window.confirm('只移除行尾空格和制表符。Markdown 换行和部分表格内容可能受影响。将核对后的修订稿另存为工作空间 Revisions 中的新文本产物？原件保持不变。'))return;
  setBusy(true);setError('');
  try{await admin('artifact-publish',{attempt:row.attempt,expectedRevision:row.revision,
   expectedResult:row.resultDigest,expectedCandidate:row.candidateDigest});reload();}
  catch(e){setError(problem(e));}finally{setBusy(false);}
 };
 const open=(file:Publication)=>api.openGeneratedFile({roomId:file.roomId,toolCallId:file.toolCallId,target:'system'}).catch(e=>setError(problem(e)));
 const pending=!!row.candidateDigest&&!row.retired&&!row.publication;
 const r=row.report;
 const display=(items:number[])=>items.length?'第 '+items.slice(0,8).join('、')+' 行'+(items.length>8?'等 '+items.length+' 处':''):'无';
 return <div className="shared-device">
  <span><code title={row.deviceId}>{row.deviceId.slice(0,8)}</code> · {summary(row)}{row.cleanupPending?' · 清理待确认':row.cleanedAt?' · 已清理':''}</span>
  <small>产物 {row.inputDigest.slice(0,12)}{row.active||pending?' · 有效至 '+new Date(row.expiresAt).toLocaleTimeString():''}</small>
  {r&&<p>共 {r.lines} 行，合并冲突标记 {display(r.conflicts)}，方向控制符 {display(r.controls)}，占位符 {display(r.placeholders)}，行尾空白 {display(r.whitespace)}。</p>}
  {row.output&&<small>移除行尾空白{row.candidateDigest?' · 修订稿 '+row.candidateDigest.slice(0,12):''}</small>}
  {row.publication&&<button type="button" className="text-button" onClick={()=>void open(row.publication!)}>打开新产物 {row.publication.name}</button>}
  {pending&&r&&<details><summary>查看修订范围</summary><p>以下各行将移除末尾空格和制表符，换行符保持不变。行号为 {r.whitespace.join('、')}。</p>
   <button type="button" className="secondary" disabled={busy||row.cleanupPending} onClick={()=>void publish()}>接收为新产物</button></details>}
  {row.projectId&&<small>关联检查 · {row.projectConfirmed?'已确认报告':row.projectSubmitted?'已提交，待人工核对':row.verifiedAt?'提交待核对':'检查任务已登记'}</small>}
  {r&&row.projectId&&!row.projectConfirmed&&<button type="button" className="secondary" disabled={busy} onClick={()=>void confirm()}>确认检查报告</button>}
  {(row.active||pending)&&<button type="button" className="text-button" disabled={busy} onClick={()=>void revoke()}>撤销这次检查</button>}
  {error&&<span role="alert">{error}</span>}
 </div>;
}

export function ArtifactDispatch({roomId,toolCallId,expectedSha256}:{roomId:string;toolCallId:string;expectedSha256:string}){
 const [options,setOptions]=useState<Options>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [open,setOpen]=useState(false);
 const pending=useRef(new Map<string,string>());
 const [claims,setClaims]=useState<Project[]>([]),[project,setProject]=useState<Project>();
 const [parent,setParent]=useState<string>(),[attach,setAttach]=useState(false);
 const [revision,setRevision]=useState(false);
 const origin={roomId,toolCallId,expectedSha256};
 const source=project?{...origin,project:{projectId:project.projectId,taskId:project.taskId,runId:project.runId}}:origin;
 const read=async()=>{
  try{setOptions(await admin('artifact-routes',source));setError('');}
  catch(e){setError(problem(e));setOptions(undefined);}
 };
 useEffect(()=>{
  if(!open)return;
  let live=true;
  void admin('artifact-projects',origin).then(value=>{
   if(live){setClaims(value.claims);setParent(value.parent);}
  }).catch(()=>{if(live){setClaims([]);setParent(undefined);}});
  void read();
  return()=>{live=false;};
 },[open,roomId,toolCallId,expectedSha256,project]);
 const assign=async(route:Route)=>{
  if(!options||attach&&!parent)return;
  const purpose=revision?'并在隔离区生成去除行尾空白的修订稿，回传后由你确认':attach?'并创建关联项目的独立只读检查任务':'仅用于一次离线检查';
  if(!window.confirm('将当前版本的完整文本发送给设备 '+route.deviceId+'，'+purpose+'？'))return;
  const key=route.authority+options.scope+(attach?parent:'')+(revision?'revise':'');
  const requestId=pending.current.get(key)??crypto.randomUUID();
  pending.current.set(key,requestId);
  setBusy(true);
  try{
   await admin(attach?'artifact-claim':'artifact-assign',{...source,deviceId:route.deviceId,requestId,
    ...(revision?{output:'trim-trailing-whitespace-v1'}:{}),...(attach?{expectedParent:parent}:{}),expectedAuthority:route.authority,expectedScope:options.scope});
   pending.current.delete(key);
   await read();
  }catch(e){setError(problem(e));}
  finally{setBusy(false);}
 };
 return <details onToggle={e=>setOpen(e.currentTarget.open)}>
  <summary>跨设备检查</summary>
  <p>仅发送当前文本副本，在指定电脑检查冲突标记、占位符和格式。不会修改原文件或代替人工验收。</p>
  {!project&&!attach&&<label><input type="checkbox" checked={revision} disabled={busy} onChange={e=>setRevision(e.target.checked)}/>在隔离区生成去除行尾空白的修订稿，回传后由我确认</label>}
  {parent&&!project&&!revision&&<label><input type="checkbox" checked={attach} disabled={busy} onChange={e=>setAttach(e.target.checked)}/>关联当前项目，创建独立的只读检查任务</label>}
  {attach&&!parent&&<p role="alert">关联项目状态已变化，请重新打开产物审阅。</p>}
  {(claims.length>0||project)&&<label>关联执行资格
   <select disabled={busy} value={project?.runId??''} onChange={e=>{
    setOptions(undefined);setAttach(false);setRevision(false);setProject(claims.find(c=>c.runId===e.target.value));
   }}>
    <option value="">仅检查副本，不关联项目</option>
    {claims.map(c=><option value={c.runId} key={c.runId}>{c.taskId} · {c.endpointId.slice(0,8)}</option>)}
   </select>
  </label>}
  <button type="button" disabled={busy} className="text-button" onClick={()=>void read()}>刷新设备与回执</button>
  {options&&!options.routes.length&&<p>请先在「设置 → 跨机器共享群」配对电脑，再由对方登记检查能力。</p>}
  {options?.routes.map(route=><div className="shared-device" key={route.deviceId}>
   <code title={route.deviceId}>{route.deviceId.slice(0,8)}</code>
   {route.reason?<span>{reason(route.reason)}</span>:<button type="button" className="secondary"
    disabled={busy||attach&&!parent||options.transfers.some(r=>r.active)} onClick={()=>void assign(route)}>交给此设备</button>}
  </div>)}
  {options?.transfers.map(row=><TransferRow row={row} key={row.attempt} reload={read}/>)}
  {error&&<p role="alert">{error}</p>}
 </details>;
}

export function ArtifactTransfers({connected,listening}:{connected:boolean;listening:boolean}){
 const [rows,setRows]=useState<Transfer[]>([]),[status,setStatus]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const [pending,setPending]=useState<string>();
 const read=async()=>{
  try{
   const {recent,transfers}=await admin('artifact-transfers');
   setRows([...transfers,...recent.filter((r:Transfer)=>!transfers.some((t:Transfer)=>t.attempt===r.attempt))]);
   setError('');
  }catch(e){setError(problem(e));}
 };
 useEffect(()=>{void read();},[]);
 const run=async(receive:boolean)=>{
  setBusy(true);setError('');setPending(undefined);setStatus('');
  try{
   const result=await api.sharedGroupClient(receive?{action:'artifact-receive',expectedManifestHash:pending}:{action:'artifact-probe'});
   setStatus(result.confirmed?'检查结果已回传并复核。':!result.available?'此设备暂不可用。':result.pending?
    (result.output?'待检查并生成去除行尾空白的修订稿，将回传文本和检查报告。原件大小 ':'待检查文本副本，大小 ')+result.bytes+' 字节。':'已登记两分钟。协调端可在产物审阅中分配检查，分配后请刷新。');
   setPending(result.pending&&result.available?result.manifestHash:undefined);
   await read();
  }catch(e){setError(problem(e));}finally{setBusy(false);}
 };
 return <section className="settings-block">
  <h2>跨设备产物检查</h2>
  {connected&&<>
   <p className="settings-description">登记后，协调端可分配一份文本副本。接收时将离线检查格式和冲突标记，回传行号及校验结果，然后清理副本。</p>
   <div className="settings-actions">
    <button type="button" className="secondary" disabled={busy} onClick={()=>void run(false)}>登记本机并刷新</button>
    {pending&&<button type="button" className="secondary" disabled={busy} onClick={()=>void run(true)}>接收并检查一次</button>}
   </div>
   {status&&<p role="status">{status}</p>}
  </>}
  {(listening||rows.length>0)&&<>
   <button type="button" className="text-button" onClick={()=>void read()}>刷新协调端回执</button>
   {!rows.length&&<p>尚未分配检查。请在已交付文本的「产物审阅」中选择已登记的设备。</p>}
   {rows.map(row=><TransferRow row={row} key={row.attempt} reload={read}/>)}
  </>}
  {error&&<p role="alert">{error}</p>}
 </section>;
}
