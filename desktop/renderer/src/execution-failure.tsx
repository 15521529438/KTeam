import {useState} from 'react';
import {ChevronDown,CircleAlert,X} from 'lucide-react';
import {currentModelFailure,modelFailureMessage} from '../../../src/protocol/model-failure-notice';
import {isCodexMember} from './codex-task';
import {executionDiagnostic,executionFailure,unsupportedCodexModel} from '../../../src/protocol/execution-failure';
import {explain,type Bot} from './api';
const phases={routing:'选择处理成员',preparing:'准备执行环境',model:'请求模型',tool:'执行工具',delivery:'提交回复与交付',unknown:'未记录'};
export function ExecutionFailureDetails({job,bots}:{job:any;bots:Bot[]}){
 const [copyState,setCopyState]=useState<{payload:string;message:string}>();
 const failure=executionFailure(job);if(!failure)return null;
 const diagnostic=executionDiagnostic(job),payload=JSON.stringify(diagnostic,null,2);
 async function copyDiagnostic(){
  try{await navigator.clipboard.writeText(payload);setCopyState({payload,message:'已复制诊断。'});}
  catch{setCopyState({payload,message:'无法访问剪贴板，请从预览中选择并复制。'});}
 }
 const bot=bots.find(b=>b.id===failure.botId),events=(job.toolTrace??[]).filter((e:any)=>['tool_started','tool_finished','model_request_started','run_aborted','run_failed'].includes(e.type)).slice(-8);
 return <section className="execution-failure" aria-label="执行问题详情"><h3>{explain(failure.code)}</h3><dl><dt>阶段</dt><dd>{phases[failure.phase]??phases.unknown}{failure.toolName?' · '+failure.toolName:''}</dd>{bot&&<><dt>成员</dt><dd>{bot.name}</dd></>}<dt>{failure.model?'模型':'模型（当前绑定）'}</dt><dd>{failure.model??bot?.binding?.model??'旧记录未保存'}</dd>{failure.at&&<><dt>时间</dt><dd>{new Date(failure.at).toLocaleString()}</dd></>}{failure.httpStatus&&<><dt>接口状态</dt><dd>HTTP {failure.httpStatus}</dd></>}</dl>
 {failure.evidence!=='captured'?<p>旧版本没有保存原始异常，无法确定具体中断原因。</p>:failure.code==='execution_admission_unverified'?<p>协作服务连接中断或执行租约未能续期。本轮记录已保留；确认原执行结束、工具结果完整后会自动接续。若仍未恢复，可查看技术信息。</p>:failure.code==='execution_lease_lost'?<p>协作服务已拒绝本轮继续执行，可能是任务、成员绑定或权限范围发生变化。</p>:null}
 {events.length>0&&<details><summary>最近的执行记录</summary><ol>{events.map((e:any)=><li key={e.id}><time>{new Date(e.startedAt).toLocaleTimeString()}</time><span>{e.type==='model_request_started'?'请求模型':e.type==='run_aborted'?'运行中断':e.type==='run_failed'?'运行失败':e.name+' · '+(e.type==='tool_started'?'开始':'返回')}</span></li>)}</ol></details>}
 {(failure.message||failure.causeCode||failure.exception)&&<details><summary>技术信息</summary>{failure.message&&<pre>{failure.message}</pre>}<p>{failure.exception}{failure.causeCode?' · '+failure.causeCode:''}</p></details>}
 {diagnostic&&<details><summary>预览脱敏诊断</summary><p>{diagnostic.next}。</p><pre>{payload}</pre><button type="button" onClick={()=>void copyDiagnostic()}>复制预览内容</button>{copyState?.payload===payload&&<span role="status">{copyState.message}</span>}</details>}
 <p>核对工具记录和未交付草稿后，再决定是否重新发起。</p></section>;
}

type FailureNotice=NonNullable<ReturnType<typeof currentModelFailure>>;
const dismissalKey='kteam.ui.dismissedModelFailures.v1';

function failureNoticeId({job,failure}:FailureNotice){
 return JSON.stringify([job.roomId,job.id,failure.botId,failure.code,failure.at]);
}

function readDismissals():string[]{
 try{
  const saved=JSON.parse(localStorage.getItem(dismissalKey)??'[]');
  return Array.isArray(saved)?saved.filter(id=>typeof id==='string').slice(-100):[];
 }catch{return [];}
}

export function useModelFailureNotice(roomId:string|undefined,jobs:any[]){
 const [dismissed,setDismissed]=useState(readDismissals);
 const notice=currentModelFailure(roomId,jobs);
 if(!notice)return;
 const id=failureNoticeId(notice);
 if(dismissed.includes(id))return;
 function dismiss(){
  const next=[...dismissed,id].slice(-100);
  setDismissed(next);
  try{localStorage.setItem(dismissalKey,JSON.stringify(next));}
  catch{/* Keep the dismissal in memory when storage is unavailable. */}
 }
 return {...notice,id,dismiss};
}

export function ModelFailureNotice({notice,bots,onSettings,onDetails,onDismiss}:{
 notice:FailureNotice;
 bots:Bot[];
 onSettings:(bot?:Bot)=>void;
 onDetails:()=>void;
 onDismiss:()=>void;
}){
 const {failure}=notice;
 const affected=bots.find(bot=>bot.id===failure.botId);
 const codex=unsupportedCodexModel(failure.code,failure.causeCode);
 const member=codex||failure.httpStatus===429||failure.code==='model_tool_approval_unavailable'?affected:undefined;
 const routingProblem=failure.phase==='routing'&&['execution_timeout','model_request_timeout'].includes(failure.code)
  ||['group_plan_invalid','group_dependency_cycle','routing_invalid','iteration_budget_exhausted','group_research_evidence_missing'].includes(failure.code);
 const name=affected?.name.replace(/ · KTeam .+$/,'')??'成员';
 const message=modelFailureMessage(failure.code,failure.phase,failure.causeCode);
 const source=failure.model?name+' · '+failure.model:name;
 return <section className="model-failure-notice" aria-label={message.title}>
  <details>
   <summary>
    <CircleAlert size={15} aria-hidden="true"/>
    <span role="alert">{source} · {message.reason}</span>
    {failure.httpStatus&&<span>HTTP {failure.httpStatus}</span>}
    <ChevronDown size={15} aria-hidden="true"/>
   </summary>
   <div className="model-failure-body">
    <p>{message.guidance}</p>
    <div className="model-failure-actions">
     {!routingProblem&&(!codex||member&&isCodexMember(member))&&<button type="button" onClick={()=>onSettings(member)}>{codex?'调整 Codex 模型':member?'调整成员模型':'打开模型设置'}</button>}
     <button type="button" onClick={onDetails}>查看失败详情</button>
    </div>
   </div>
  </details>
  <button type="button" className="icon-button" aria-label="关闭本次失败提示" title="关闭本次失败提示" onClick={onDismiss}><X size={15}/></button>
 </section>;
}
