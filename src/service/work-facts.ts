import {createHash} from 'node:crypto';
import {latestWorkRoot} from '../protocol/work-recovery-view.js';
import {KTeamError,fields,record,text} from '../errors.js';
import type {TeamStore} from './team-store.js';
import type {Upstreams} from '../adapters/upstream.js';
import {rootBudgetView} from './root-budget.js';
const version=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const labels:Record<string,string>={blocked:'执行受阻',unknown:'结果待核实',waiting:'等待交付',waiting_user:'需要本人确认',routing:'选择成员',queued:'已排队',running:'正在执行',stopping:'正在停止'};
const reasons:Record<string,string>={handoff_wait_expired:'查看已交付的结果，核对缺口后再决定是否继续',
 model_response_protocol_invalid:'请先核对工具回执，模型未能返回有效总结',team_budget_exhausted:'额度不足，请核对已完成的部分',
 handoff_result_unknown:'成员回执待查证，请勿重复派工'};
const changed=()=>new KTeamError('work_fact_changed',409);

export class WorkFacts{
 constructor(private upstream:Upstreams,private store:TeamStore,private currentEvidence?:(roomId:string,link:{projectId:string;inputDigest:string;revision:number})=>Promise<boolean>){}
 private async eligible(roomId:string){
  const snapshot=await this.upstream.membership(roomId),room=snapshot.room as any;
  if(room?.roomId!==roomId||room.status!=='active'||room.sharedWorkspaceId||this.store.settings(roomId)?.kind!=='group'||
   this.store.state('deleted-conversation:'+roomId)||!(snapshot.members as any[]).some(m=>m.status==='active'&&m.role==='owner'&&m.subject?.kind==='user'&&m.subject.userId==='user.local'))
   throw new KTeamError('work_fact_unavailable',403);
  return {title:String(room.title).slice(0,120),scope:room.revision,roomId};
 }
 private async read(roomId:string){
  const scope=await this.eligible(roomId),link=this.store.state('collaboration-link:'+roomId);
  const s=link?(await this.upstream.projectCollaboration(link.projectId)).collaboration as any:undefined;
  if(link&&(!s||s.inputDigest!==link.inputDigest||s.schemaVersion!==1||
   scope.scope!==(await this.eligible(roomId)).scope||link.revision!==this.store.state('collaboration-link:'+roomId)?.revision))throw changed();
  const rows:any[]=[],j=latestWorkRoot(this.store.jobs(roomId)) as any;
  if(j&&labels[j.state]&&!j.stagedDraftPrivate&&!j.peer&&!j.masterRelay){
   const budget=rootBudgetView(this.store,j),check=j.handoffWait?.reconciliation;
   const needs=check?.receipts?.some((r:any)=>['failed','unknown','late'].includes(r.state));
   const next=reasons[j.failure?.code]??(needs?'核对交接凭据':j.state==='unknown'?'请核对实际结果，未确认前不要重试':
    j.state==='waiting_user'?'回到原会话处理审批或补充材料':j.state==='blocked'?'核对原会话中的阻断原因':'无需操作');
   rows.push({...scope,kind:'work',id:j.id,originId:j.originId,owner:j.activeBotId??j.groupPlan?.ownerId,
    status:labels[j.state],next,lastReceipt:j.results?.at(-1)?.messageId,
    confirmed:check?.receipts?.filter((r:any)=>r.state==='verified').length,required:check?.receipts?.length,
    nextCheckAt:check?.nextCheckAt,deadline:check?.contractDeadline??budget?.deadline,
    calls:budget?.calls,limit:budget?.limit,held:budget?.held,unknown:budget?.unknown,tools:budget?.tools,
    inputTokens:budget?.inputTokens,outputTokens:budget?.outputTokens});
  }
  if(s){
   const plan=this.store.state('commit-plan:'+link.projectId+':'+s.candidateDigest);
   const absent=plan&&s.effects.some((e:any)=>e.acceptanceId===plan.acceptanceId&&e.status==='absent');
   const stale=s.stale||scope.scope!==link.roomRevision||!await this.currentEvidence?.(roomId,link);
   const unknown=s.effects.some((e:any)=>['pending','unknown'].includes(e.status))||s.budget?.frozen.calls>0;
   const issues=s.issues?.some((i:any)=>i.critical&&!i.resolution);
   const status=s.budget?.overrun?'已超出预留额度':unknown?'存在待核实操作':s.stopped?'评审已停止':stale?'验收依据已变化':absent?'本轮未写入本地分支':plan?.verified?'本地提交已复核':plan?'需核对本地提交':
    s.accepted?(this.store.state('review-material:'+link.projectId+':'+link.inputDigest)?.outcome?'人工验收记录已复核':'本轮已验收'):issues?'存在关键反例':s.revealed?'待整体验收':'评审进行中';
   const next=s.budget?.overrun?'新的请求已暂停，请核对实际用量和超额记录':unknown?'只核对原操作，禁止重放':stale||absent?'按最新目标重验':issues?'补充反证或修正候选':plan&&!plan.verified?'回到项目核对提交':
    s.revealed&&!s.accepted&&!s.stopped?'查看评审依据后决定是否验收':'无需操作';
   rows.push({...scope,kind:'project',id:link.projectId,status,next,owner:s.producerId,
    confirmed:s.submittedCount,required:s.reviewers?.length,deadline:s.budget?.deadlineAt,
    calls:s.budget?.spent.calls,held:s.budget?.held.calls,limit:s.budget?.limits.calls,unknown:s.budget?.frozen.calls,revision:s.revision});
  }
  return rows.map(row=>({...row,requiresDecision:row.next!=='无需操作',version:version(row)}));
 }
 async list(){
  const ids=new Set<string>(this.store.stateEntries('collaboration-link:').filter(r=>r.value?.projectId).map(r=>r.key.slice('collaboration-link:'.length)));
  for(const j of this.store.jobs())if(labels[j.state]&&this.store.settings(j.roomId)?.kind==='group')ids.add(j.roomId);
  const rooms=[...ids].slice(0,48),items:any[]=[];let incomplete=rooms.length<ids.size;
  for(let i=0;i<rooms.length;i+=4){
   const batch=await Promise.allSettled(rooms.slice(i,i+4).map(id=>this.read(id)));
   for(const r of batch){if(r.status==='fulfilled')items.push(...r.value);else if(!(r.reason instanceof KTeamError&&r.reason.status===403))incomplete=true;}
  }
  return {ok:true,incomplete,items:items.sort((a,b)=>Number(b.requiresDecision)-Number(a.requiresDecision)||(a.deadline??Infinity)-(b.deadline??Infinity))};
 }
 async locate(value:unknown){
  const input=record(value);fields(input,['roomId','id','version']);
  const roomId=text(input.roomId,'room_id'),match=async()=>{
   const row=(await this.read(roomId)).find(item=>item.id===input.id&&item.version===input.version);
   if(!row)throw changed();
   return row;
  };
  const row=await match(),message=row.originId?(await this.upstream.conversationMessage(roomId,row.originId)).message:undefined;
  await match();return {ok:true,roomId,message};
 }
}
