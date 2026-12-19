import type {Upstreams} from '../adapters/upstream.js';
import {KTeamError} from '../errors.js';
import type {TeamStore} from './team-store.js';
import {sha256,stamp} from './shared-artifact-contract.js';

interface Request{
 roomId:string;toolCallId:string;expectedSha256:string;
}
interface Probe{
 endpointId:string;agentId:string;bindingVersion:number;observedAt:number;digest:string;
}
export type InspectionRef={projectId:string;taskId:string;runId:string};
interface Attachment{
 parent:string;parentStamp:string;attempt:string;sourceScope:string;projectId:string;
}
function checked(value:unknown,code='shared_artifact_project_changed'):asserts value{
 if(!value)throw new KTeamError(code,409);
}
const linkKey=(roomId:string)=>'collaboration-link:'+roomId;
const childKey=(id:string)=>'artifact-inspection-link:'+id;
const requestKey=(id:string)=>'artifact-inspection-request:'+id;
const taskKey=(id:string)=>'artifact-inspection-created:'+id;
const ref=(claim:any)=>({taskId:claim.taskId,runId:claim.runId,endpointId:claim.endpointId,
 bindingVersion:claim.bindingVersion,epoch:claim.epoch});

/**
 * A separately requested read-only inspection must not add required work to a frozen review.
 * Only KSwarm allocates the project, task, reservation, claim and submission. Here we keep
 * the request fingerprint and its association to the current room's frozen review.
 */
export class SharedInspectionProject{
 constructor(private store:TeamStore,private api:Upstreams){}
 child(id:string){return this.store.state<Attachment>(childKey(id));}
 private async snapshot(id:string){
  const c=(await this.api.projectCollaboration(id)).collaboration as any;
  checked(c?.schemaVersion===1&&Number.isSafeInteger(c.revision)&&!c.stale&&!c.stopped);
  return c;
 }
 async parent(source:Request){
  const link=this.store.state(linkKey(source.roomId));
  if(!link?.projectId||!link.inputDigest)return null;
  const packet=this.store.state('review-material:'+link.projectId+':'+link.inputDigest);
  const receipt=this.store.generatedFilesForTool(source.roomId,source.toolCallId)[0];
  if(!packet||!receipt||packet.roomId!==source.roomId||packet.producerId!==receipt.botId||
     packet.source?.jobId!==receipt.facts.jobId||sha256(JSON.stringify(packet))!==link.inputDigest)return null;
  const [parent,membership,original]=await Promise.all([this.snapshot(link.projectId),this.api.membership(source.roomId),
   this.api.conversationMessage(source.roomId,packet.source.messageId)]);
  const job=this.store.job(packet.source.jobId),message=original.message as any;
  checked(job?.state==='delivered'&&job.roomId===source.roomId&&message?.text===packet.candidate&&
   message?.sender?.logicalAgentId===packet.producerId&&job.results?.some((r:any)=>r.botId===packet.producerId&&
    r.messageId===packet.source.messageId&&(!receipt.taskRef||r.taskRef===receipt.taskRef)));
  for(const seat of packet.seats){
   const binding=this.store.binding(seat.agentId);
   checked(binding&&sha256(JSON.stringify(binding))===seat.bindingDigest);
  }
  const current=this.store.state(linkKey(source.roomId));
  const room=membership.room as any;
  const workspace=this.store.state('team-workspace:'+source.roomId);
  checked(room?.status==='active'&&room.revision===packet.roomRevision&&current?.projectId===link.projectId&&
   current?.revision===link.revision&&current?.inputDigest===link.inputDigest&&parent.inputDigest===link.inputDigest&&
   !parent.accepted&&parent.producerId===packet.producerId&&(workspace?.revision??0)===packet.workspaceRevision&&
   (membership.members as any[]).some(m=>m.status==='active'&&m.role==='owner'&&m.subject?.kind==='user'&&m.subject.userId==='user.local'));
  checked(!parent.effects?.some((e:any)=>['pending','unknown'].includes(e.status)));
  return {projectId:link.projectId,stamp:stamp([link.projectId,link.revision,parent.scopeDigest,parent.inputDigest,
   parent.candidateDigest,receipt.id,source.expectedSha256])};
 }
 async assertParent(source:Request,id:string){
  const child=this.child(id);
  if(!child)return;
  const parent=await this.parent(source);
  checked(parent&&parent.projectId===child.parent&&parent.stamp===child.parentStamp);
 }
 private async change(id:string,state:any,attempt:string,action:string,data:Record<string,unknown>){
  const result=await this.api.changeCollaboration(id,state.revision,stamp([attempt,action]),action,{scopeDigest:state.scopeDigest,...data});
  checked(result.ok);
  return result.collaboration as any;
 }
 async create(source:Request,attempt:string,sourceScope:string,parentStamp:string,probe:Probe,candidateDigest:string):Promise<InspectionRef>{
  const parent=await this.parent(source);
  checked(parent&&parent.stamp===parentStamp);
  const {agentId,endpointId,bindingVersion}=probe;
  const intent=stamp([sourceScope,parentStamp,probe.digest,candidateDigest]);
  const prior=this.store.stateOnce(requestKey(attempt),{intent,at:probe.observedAt});
  checked(prior.intent===intent,'shared_artifact_request_conflict');
  const title='只读文本格式核对 '+source.expectedSha256.slice(0,12);
  const created=await this.api.createCollaboration({requestId:stamp(['inspection',attempt]),poAgent:agentId,members:[],
   name:title,goal:'只读核对合并冲突标记、方向控制符、行尾空格和占位符。关联项目 '+parent.projectId});
  const projectId=(created.project as any).id;
  const association={parent:parent.projectId,parentStamp,projectId,attempt,sourceScope};
  checked(stamp(this.store.stateOnce(childKey(projectId),association))===stamp(association));
  let board=await this.api.inspectionTask(projectId);
  if(!board.tasks.length){
   // tasks/human has no replay contract. If its reply is lost, only inspect the authority.
   checked(!this.store.state(taskKey(projectId)),'shared_artifact_registration_unknown');
   this.store.setState(taskKey(projectId),{attempt});
   await this.api.addInspectionTask(projectId,agentId,title);
   board=await this.api.inspectionTask(projectId);
  }
  const task=board.tasks[0];
  checked(board.tasks.length===1&&task?.title===title&&task.assignedAgent===agentId);
  const inputDigest=source.expectedSha256;
  let state=await this.snapshot(projectId);
  if(!state.mode)state=await this.change(projectId,state,attempt,'configure',{mode:'division',inputDigest,
   candidateDigest,producerId:agentId,budget:{limits:{calls:1,tools:1},final:{calls:1},concurrency:1,deadlineAt:prior.at+3600000}});
  checked(state.inputDigest===inputDigest&&state.candidateDigest===candidateDigest);
  if(board.status==='planning')state=await this.change(projectId,state,attempt,'activate',{});
  await this.assertParent(source,projectId);
  if(!state.claims.length)state=await this.change(projectId,state,attempt,'claim',{agentId,endpointId,bindingVersion,inputDigest,
    taskId:task.id,readOnlyProbe:probe,reservationId:attempt,amount:{tools:1}});
  const claim=state.claims[0];
  checked(claim?.active&&claim.readOnly&&claim.readOnlyProbe?.digest===probe.digest&&claim.endpointId===endpointId&&claim.taskId===task.id);
  return {projectId,taskId:task.id,runId:claim.runId};
 }
 async submit(source:Request,link:InspectionRef,candidateDigest:string,evidenceDigest:string,confirm=false){
  const id=link.projectId,child=this.child(id);
  checked(child);
  await this.assertParent(source,id);
  let state=await this.snapshot(id);
  const claim=state.claims.find((c:any)=>c.taskId===link.taskId&&c.runId===link.runId);
  checked(claim?.readOnly&&claim.reservationId===child.attempt&&state.inputDigest===source.expectedSha256&&state.candidateDigest===candidateDigest);
  const change=async(action:string,data:Record<string,unknown>)=>{
   state=await this.change(id,state,child.attempt,action,data);
  };
  if(claim.active)await change('submit',{...ref(claim),candidateDigest,evidenceDigest});
  checked(state.claims[0]?.candidateDigest===candidateDigest);
  if(state.budget.occupied)await change('settle',{reservationId:child.attempt,status:'spent',actual:{tools:1},evidenceDigest});
  if(!confirm)return;
  // This branch is reachable only through the authenticated desktop's explicit confirmation.
  await this.assertParent(source,id);
  if(state.claims[0].status==='submitted')await change('confirmTask',{...ref(claim),candidateDigest,evidenceDigest,reviewerId:'user.local'});
  if(!state.accepted)await change('accept',{candidateDigest});
  checked(state.accepted);
 }
 async stop(id:string){
  const child=this.child(id);
  if(!child)return;
  const state=(await this.api.projectCollaboration(id)).collaboration as any;
  if(!state.stopped&&!state.accepted)await this.change(id,state,child.attempt,'stop',{});
 }
}
