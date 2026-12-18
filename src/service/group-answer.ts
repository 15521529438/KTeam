import {createHash} from 'node:crypto';
import {KTeamError} from '../errors.js';
import {blockReason} from '../protocol/block-codes.js';
import type {TeamStore} from './team-store.js';
import type {readRecoveryContext} from './work-recovery.js';

const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const normalize=(value:string)=>value.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\p{Cf}\s]/gu,'');
const answerKey=(roomId:string,originId:string)=>'group-answer:'+hash(JSON.stringify([roomId,originId]));
// References need a concrete target. A version, score or standalone number is not a source.
// Bound the path components and start only at a segment boundary, even for adversarial long lines.
const source=/https?:\/\/[^\s<>"',;，。；、！？）)\]]{1,2048}(?![^\s<>"',;，。；、！？）)\]])|(?<![\w./-])\/?(?:[\w.-]{1,128}\/){0,24}[\w.-]{1,128}\.[a-z][a-z\d]{0,11}(?::\d{1,9}(?:-\d{1,9})?|#L\d{1,9}(?:-L?\d{1,9})?)\b|(?:PR|issue|工单|任务)\s*#\s*\d{1,12}\b|\b(?=[\da-f]{7,40}\b)(?=[\da-f]*[a-f])(?=[\da-f]*\d)[\da-f]+\b/gi;
const acknowledgement=/^(?:是的|好的?|收到|明白了?|谢谢(?:大家|你)?|多谢|确认|同意|赞同|没问题|辛苦了|了解|ok(?:ay)?|thanks?|agreed|noted)+$/i;

// Compare references and explicit findings, not role labels or arbitrary changes to prose.
// Store only bounded fingerprints. The room transcript remains with the message owner.
function fingerprints(text:string){
 const evidence=new Set<string>(),findings=new Set<string>();
 const prose=text.normalize('NFKC').slice(0,64000).replace(source,raw=>{
  const ref=raw.replace(/[.,;!]+$/,'');
  if(evidence.size>=64)return ' ';
  if(/^https?:/i.test(ref)){
   // URL canonicalizes the scheme, hostname and default port, preserving path and query case.
   try{
    const url=new URL(ref);
    if(/^https?:\/\/[^/\\]/i.test(ref)&&!url.username&&!url.password&&url.hostname&&
       !url.hostname.startsWith('.')&&!url.hostname.includes('..'))evidence.add(hash(url.href));
   }catch{/* Invalid links do not count as citations. */}
  }else evidence.add(hash(ref.replace(/#L(\d+)(?:-L?(\d+))?$/i,(_,first,last)=>':'+first+(last?'-'+last:'')).replace(/\s/g,'').toLowerCase()));
  return ' ';
 });
 for(const part of prose.split(/[\n。！？!?;；,，]/)){
  if(findings.size>=32)break;
  const sentence=normalize(part).replace(/(?:谢谢(?:大家)?|多谢|辛苦了|thanks?)$/,'');
  const line=sentence.replace(/^(?:差异补充|我的|我|个人|补充|最终|本次|结论是?|判断是?|认为|确认)+/,'');
  if(!/[a-z\p{Script=Han}]/u.test(line)||acknowledgement.test(line)||
     /^(?:无异议|没意见|同上|无补充|没有补充|与(?:主答|上面|前述)(?:相同|一致)|(?:完全)?(?:同意|赞同|认同))/.test(line))continue;
  const verdict=/(?:未通过|不通过|失败|(?:不可|不能|不宜|暂不|暂缓|禁止|不建议)(?:上线|发布|合并)|驳回|rejected|failed|blocked)/.test(line)?'negative':
   /(?:通过|成功|可以发布|可发布|可以上线|建议上线|建议发布|passed|approved)/.test(line)?'positive':undefined;
  if(verdict)findings.add(hash(verdict));
  else {
   const decision=line.replace(/^(?:建议|应该|应当|需要|必须|推荐|应先|recommend|should|must)/,'');
   if(decision.length>1&&(decision!==line||/^(?:我的|最终|本次|我)?(?:结论|判断|认为|主张|观点|conclusion)/.test(sentence)||
      /^(?:不应|不建议|采用|选择|风险是|原因是|根因是)/.test(line)))findings.add(hash(decision));
  }
 }
 const body=normalize(prose).replace(/^(?:差异补充|补充说明|主答)+/,'');
 const refs=[...evidence].sort();
 return {body:hash(JSON.stringify([body,refs])),evidence:refs,findings:[...findings],empty:!refs.length&&(!body||acknowledgement.test(body))};
}

type Fingerprints=ReturnType<typeof fingerprints>;
type Claim={jobId:string;botId:string;taskRef:string;content:Fingerprints;messageId?:string;correctedMessageId?:string};
type ClaimRecord={id:string;revision:number;primary?:Claim;supplement?:Claim};
type Answer={role:'primary'|'supplement';primaryBotId:string;basis?:'evidence'|'conclusion'};
type Denial='not_primary_answer'|'duplicate_answer';
type Recovery=Awaited<ReturnType<typeof readRecoveryContext>>;

function reserve(store:TeamStore,id:string,job:any,botId:string,text:string,closure:boolean,recovery?:Recovery){
 const content=fingerprints(text);
 return store.transaction(():{denied:Denial}|{answer:Answer;record:ClaimRecord;previous?:Claim}=>{
  const current=store.job(job.id),reply=current?.groupResponse;
  const parent=reply?store.job(reply.sourceJobId):current;
  if(!parent||parent.roomId!==job.roomId||parent.originId!==job.originId||
     current.roomId!==job.roomId||current.originId!==job.originId||current.state!=='running'||
     current.activeBotId!==botId||current.task?.taskRef!==job.task?.taskRef||!current.task?.taskRef||
     (reply&&(reply.botId!==botId||(!closure&&!parent.groupPlan?.members?.includes(botId))||
      ['blocked','unknown','stopped','stopping','cancelled'].includes(parent.state))))
   throw new KTeamError('group_response_scope_changed',409);
  const record:ClaimRecord=store.operation(id)??{id,revision:0};
  // Only the verified artifact from an explicitly requested repair can be superseded.
  // Matching text or a model's own assertion does not grant a new publication.
  const marker=recovery?.unexecutedReply;
  const repair=marker&&!recovery?.limited&&recovery?.completedReplies?.length===0&&
   parent.trigger==='recovery'&&parent.recoveryOf===recovery.sourceJobId&&marker.botId===botId&&
   !record.supplement&&(!record.primary||(record.primary.messageId===marker.messageId&&
    record.primary.botId===botId&&record.primary.taskRef===marker.taskRef&&record.primary.jobId===parent.recoveryOf));
  const primary=repair?undefined:record.primary;
  let answer:Answer={role:'primary',primaryBotId:botId};
  if(!primary){
   // The actual work owner must close the turn with the execution receipts.
   if(parent.groupPlan?.mode==='work'&&(reply||parent.groupPlan.ownerId!==botId))return {denied:'not_primary_answer'};
   if(store.groupAnswerAlreadySent(job.roomId,job.originId,repair?parent.recoveryOf:undefined))return {denied:'duplicate_answer'};
   if(reply&&content.empty)return {denied:'not_primary_answer'};
  }else{
   if(!primary.messageId||primary.botId===botId||record.supplement||content.body===primary.content.body)
    return {denied:'duplicate_answer'};
   const evidence=content.evidence.some(ref=>!primary.content.evidence.includes(ref));
   // Coordinator closure still needs a new citation or a different finding.
   const conclusion=content.findings.some(finding=>!primary.content.findings.includes(finding));
   if(content.empty||(!evidence&&!conclusion))return {denied:'not_primary_answer'};
   answer={role:'supplement',primaryBotId:primary.botId,basis:evidence?'evidence':'conclusion'};
  }
  const claim:Claim={jobId:job.id,botId,taskRef:job.task.taskRef,content,...(repair?{correctedMessageId:marker.messageId}:{})};
  return {answer,previous:record[answer.role],record:store.saveOperation({...record,[answer.role]:claim},record.revision)};
 });
}

// Serialize publication only. Peers still plan, read and prepare independent responses in parallel.
// The durable claim precedes chat. An unknown result cannot automatically become a second send.
const pending=new WeakMap<TeamStore,Map<string,Promise<void>>>();
export async function publishGroupAnswer<T extends Record<string,unknown>>(
 store:TeamStore,job:any,botId:string,text:string,closure:boolean,
 recheck:()=>Promise<void>,publish:(body:string)=>Promise<T>,recovery?:Recovery,
):Promise<{denied:Denial}|{sent:T;answer:Answer}>{
 const id=answerKey(job.roomId,job.originId);
 const queue=pending.get(store)??new Map<string,Promise<void>>();pending.set(store,queue);
 const prior=queue.get(id);
 let done!:()=>void;
 const turn=new Promise<void>(resolve=>{done=resolve;});queue.set(id,turn);
 try{
  if(prior){await prior;await recheck();}
  const claim=reserve(store,id,job,botId,text,closure,recovery);
  if('denied' in claim)return {denied:blockReason(claim.denied).code};
  const {answer,record}=claim;
  let sent:T;
  try{sent=await publish(answer.role==='supplement'?'【差异补充】'+text:text);}
  catch(error){
   if(error instanceof KTeamError&&error.status>=400&&error.status<500&&error.code!=='upstream_operation_unknown')
    store.saveOperation({...record,[answer.role]:claim.previous},record.revision);
   throw error;
  }
  const message=sent.message as any;
  if(!message?.messageId||message.roomId!==job.roomId||message.sender?.logicalAgentId!==botId||
     message.sourceRef?.kind!=='aimp_reply'||message.sourceRef.taskRef!==job.task.taskRef)
   throw new KTeamError('upstream_operation_unknown',502);
  store.saveOperation({...record,[answer.role]:{...record[answer.role],messageId:message.messageId}},record.revision);
  return {sent,answer};
 }finally{done();if(queue.get(id)===turn)queue.delete(id);}
}
