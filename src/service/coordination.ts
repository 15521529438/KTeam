import {isSessionAgentSource} from '../session-agent-sources.js';
import {createHash,randomUUID} from 'node:crypto';
import {Upstreams} from '../adapters/upstream.js';
import {KTeamError,fields,record,text} from '../errors.js';
import {TeamStore,type Binding} from './team-store.js';
import {modelCatalog,modelIdentity} from '../runtime/native.js';
import {CollaborationService,LOCAL_HUMAN} from './collaboration.js';
import {intentHash} from '../protocol/aimp.js';
import {planReviewPreset,type PlanReviewSetup} from '../protocol/member-presets.js';
import {addGroupTopic,groupTopicRoot,listGroupTopics} from './group-topics.js';

export function normalizeTeamTitle(value:string){return value.trim().replace(/^(?:请)?(?:帮我|给我)?(?:创建|组建|建立|新建)(?:一[个支])?\s*/,'').replace(/(?:的)?(?:创建|组建)$/,'').trim()||value.trim();}
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const initialPresetProfile = {revision:1,participation:'mentions',workspace:'',followup:false} as const;

function parseMemberSetup(value:unknown):PlanReviewSetup|undefined{
 if(value===undefined)return undefined;
 const input=record(value);
 fields(input,['presetId','description','instructions']);
 if(input.presetId!==planReviewPreset.id)throw new KTeamError('member_preset_unknown');
 return {
  presetId:planReviewPreset.id,
  description:text(input.description,'member_preset_description',512).trim(),
  instructions:text(input.instructions,'member_preset_instructions',8192).trim(),
 };
}

type Identity={model:string;fingerprint:string;native?:{driver:string;path:string}};
type Models={catalog:()=>Promise<{defaultModelId:string}>;identity:(id:string)=>Promise<Identity>;boundIdentity?:(binding:Pick<Binding,'botId'|'modelId'|'fingerprint'|'revision'>)=>Promise<Identity>};
type Member={botId:string;name:string;modelId:string;model:string;fingerprint:string;existing:boolean;unbound?:boolean;external?:{driver:string};bindingRevision?:number;setup?:PlanReviewSetup};
export type Proposal={kind?:'bot';id:string;hash:string;roomId:string;threadId:string;originId:string;botId:string;runId:string;bindingRevision:number;fingerprint:string;expiresAt:number;title:string;goal:string;members:Member[];firstMessage:string;startDiscussion:boolean};
export type AgentContext={requestSource:'agent';roomId:string;threadId:string;originId:string;botId:string;runId:string;admission:Record<string,unknown>};
/** Coordinates existing owners. Every external mutation has a durable intent and a read-only recovery path. */
export class TeamCoordinator{
 private pending=new Map<string,Promise<any>>();
 constructor(private upstream:Upstreams,private store:TeamStore,private hostFence:number,private models:Models={catalog:modelCatalog,identity:modelIdentity},private now=Date.now){}
 private user(ctx:{requestSource:string}){if(ctx.requestSource!=='user')throw new KTeamError('user_action_required',403);}
 private single<T>(id:string,action:()=>Promise<T>):Promise<T>{const prior=this.pending.get(id);if(prior)return prior;const promise=action().finally(()=>{if(this.pending.get(id)===promise)this.pending.delete(id);});this.pending.set(id,promise);return promise;}
 private claim(id:string,data:unknown){const previous=this.store.operation(id);if(previous?.status==='complete')return previous;if(previous&&previous.ownerFence>this.hostFence)throw new KTeamError('operation_owner_changed',409);return this.store.saveOperation({...previous,id,data:previous?.data??data,ownerFence:this.hostFence,claimId:randomUUID(),stages:previous?.stages??{}},previous?.revision??0);}
 private check(op:any){const current=this.store.operation(op.id);if(current?.revision!==op.revision||current?.claimId!==op.claimId||current?.ownerFence!==this.hostFence)throw new KTeamError('operation_owner_changed',409);}
 private save(op:any){this.check(op);const next=this.store.saveOperation(op,op.revision);Object.assign(op,next);}
 private async stage(op:any,key:string,read:()=>Promise<any|null>,write:()=>Promise<any>,validate:()=>Promise<void>){
  this.check(op);if(op.stages[key]?.state==='done'){await validate();this.check(op);const current=await read();await validate();this.check(op);if(!current)throw new KTeamError('operation_receipt_missing',409,{stage:key});return current;}
  await validate();this.check(op);
  const found=await read();await validate();this.check(op);
  if(found){op.stages[key]={state:'done',receipt:found};this.save(op);return found;}
  if(op.stages[key])throw new KTeamError('operation_result_unknown',409,{stage:key});
  await this.upstream.requireReady();await validate();this.check(op);
  op.stages[key]={state:'intent'};this.save(op);
  let receipt;try{receipt=await write();}catch(error){throw new KTeamError('operation_result_unknown',503,{stage:key,cause:error instanceof KTeamError?error.code:'upstream_unavailable'});}
  this.check(op);op.stages[key]={state:'done',receipt};this.save(op);await validate();return receipt;
 }
 private currentIdentity(member:Member){return member.existing&&member.bindingRevision!==undefined&&this.models.boundIdentity?this.models.boundIdentity({...member,revision:member.bindingRevision}):this.models.identity(member.modelId);}
 private async frozen(member:Member){if(member.unbound){if(this.store.binding(member.botId))throw new KTeamError('model_binding_changed',409);return;}const identity=await this.currentIdentity(member);if(identity.fingerprint!==member.fingerprint||identity.model!==member.model)throw new KTeamError('model_binding_changed',409);if(member.existing){const binding=this.store.binding(member.botId);if(!binding||binding.modelId!==member.modelId||binding.revision!==member.bindingRevision||binding.fingerprint!==member.fingerprint)throw new KTeamError('model_binding_changed',409);}}
 private async ensureMember(op:any,member:Member,index:number,validate:()=>Promise<void>){
  const nativeId=member.modelId.startsWith('local-agent:')?member.modelId.slice('local-agent:'.length):undefined;
  const native=nativeId?(await this.currentIdentity(member)).native:undefined;
  // Original-session providers are recorded on the link. KSwarm keeps the delegated Bot entry.
  const runtimeType=member.external&&!isSessionAgentSource(member.external.driver)?member.external.driver:'xiaok';
  const verify=(agent:any)=>{
   if(!agent||agent.archivedAt||agent.name!==member.name)throw new KTeamError('member_identity_changed',409);
   if(member.existing)return {botId:agent.id};
   const runtimeSource=member.external?'kteam-external-agent':nativeId?'kteam-native-agent':'desktop-agent-runtime';
   if((!member.unbound||member.external)&&(agent.runtimeType!==runtimeType||agent.runtimeSource!==runtimeSource))
    throw new KTeamError('member_identity_changed',409);
   if(agent.provisioning?.operationId!==op.id+':member:'+index)throw new KTeamError('member_identity_changed',409);
   if(member.setup&&(agent.description!==member.setup.description||agent.instructions!==member.setup.instructions||
    Object.entries(initialPresetProfile).some(([key,value])=>agent.kteamProfile?.[key]!==value)))
    throw new KTeamError('member_identity_changed',409);
   return {botId:agent.id};
  };
  await this.stage(op,'member:'+index,async()=>{const agents=(await this.upstream.listBots()).agents as any[];const agent=agents.find(a=>a.id===member.botId);return agent?verify(agent):null;},async()=>{if(member.existing)throw new KTeamError('agent_not_found',404);return verify(record((await this.upstream.createBot({id:member.botId,name:member.name,description:member.setup?.description??'KTeam 团队成员',...(member.setup?{instructions:member.setup.instructions,kteamProfile:initialPresetProfile}:{}),runtimeType,runtimeSource:member.external?'kteam-external-agent':nativeId?'kteam-native-agent':'desktop-agent-runtime',...(nativeId?{kteamNativeDriver:nativeId}:{}),capabilities:[],maxConcurrentTasks:1,provisioning:{operationId:op.id+':member:'+index,roleKey:'kteam-member'}})).agent));},validate);
  await validate();this.check(op);if(!member.existing&&!member.unbound){const prior=this.store.binding(member.botId);if(prior&&(prior.modelId!==member.modelId||prior.fingerprint!==member.fingerprint))throw new KTeamError('model_binding_changed',409);if(!prior)this.store.bind({botId:member.botId,modelId:member.modelId,fingerprint:member.fingerprint,model:member.model,revision:1,kind:member.modelId.startsWith('local-agent:')?'local-native':'xiaok-hosted'});}
 }
 private verifyRoom(result:any,roomId:string,title:string,goal:string,members:Member[]){
  const room=result.room,active=result.members.filter((m:any)=>m.status==='active'),ids=active.filter((m:any)=>m.subject.kind==='agent').map((m:any)=>m.subject.logicalAgentId).sort();
  if(room?.roomId!==roomId||room.status!=='active'||room.title!==title||room.description!==goal||active.length!==members.length+1||JSON.stringify(ids)!==JSON.stringify(members.map(m=>m.botId).sort())||!active.some((m:any)=>m.role==='owner'&&m.subject.kind==='user'&&m.subject.userId==='user.local'))throw new KTeamError('conversation_identity_changed',409);
  return {roomId};
 }
 async guardConversation(roomId:string,snapshot?:any){
  const settings=this.store.settings(roomId);if(!settings||!['assistant','direct','peer'].includes(settings.kind??''))return undefined;
  const frozen=this.store.state<any>('conversation:'+roomId);if(!frozen)throw new KTeamError('conversation_identity_changed',409);
  const actual=snapshot??await this.upstream.membership(roomId);
  this.verifyRoom(actual,roomId,frozen.title,frozen.goal,frozen.members);
  for(const member of frozen.members as Member[]){
   // A direct room created with a new Bot retains the provisioning snapshot.
   // After creation, validate it against the Bot's existing local Agent binding.
   if(member.modelId.startsWith('local-agent:')&&!member.existing&&this.models.boundIdentity){
    const binding=this.store.binding(member.botId);
    if(!binding)throw new KTeamError('model_binding_changed',409);
    await this.frozen({...member,existing:true,bindingRevision:binding.revision});
   }else await this.frozen(member);
  }
  return Number(actual.room.revision);
 }
 /** Restore only a previously receipted, least-privilege discussion contract. Never replay work. */
 async ensureConversationContract(roomId:string){return this.single('restore-contract:'+roomId,async()=>{
  const settings=this.store.settings(roomId);if(!settings)throw new KTeamError('aimp_session_required');
  const validate=async()=>{
   if(this.store.settings(roomId)?.revision!==settings.revision)throw new KTeamError('conversation_contract_changed',409);
   const snapshot=await this.upstream.membership(roomId);
   if((snapshot.room as any)?.status!=='active'||!(snapshot.members as any[]).some(m=>m.status==='active'&&m.role==='owner'&&m.subject?.kind==='user'&&m.subject.userId==='user.local'))throw new KTeamError('conversation_identity_changed',409);
   await this.guardConversation(roomId,snapshot);
   if((snapshot.room as any).description!==settings.goal)throw new KTeamError('conversation_contract_changed',409);
  };
  let session=(await this.upstream.aimp(roomId,'session')).session as any;
  if(session){if(session.goal!==settings.goal)throw new KTeamError('conversation_contract_changed',409);return session;}
  const receipt=this.store.operationsWithPrefix('').find(op=>op.status==='complete'&&op.receipt?.roomId===roomId&&op.stages?.room?.state==='done'&&op.stages?.contract?.state==='done'&&op.stages.contract.receipt?.roomId===roomId);
  if(!receipt)throw new KTeamError('aimp_session_required');
  await this.upstream.requireReady();await validate();
  // Recheck after validation; a competing host may already have restored it.
  session=(await this.upstream.aimp(roomId,'session')).session as any;
  if(!session){
   try{session=(await this.upstream.aimp(roomId,'configure',{goal:settings.goal,expectedRevision:0,allowedActions:['discussion'],maxRuns:6})).session;}
   catch(error){session=(await this.upstream.aimp(roomId,'session')).session;if(!session)throw error;}
  }
  await validate();
  if(!session||session.goal!==settings.goal||session.maxRuns!==6||JSON.stringify(session.allowedActions)!==JSON.stringify(['discussion']))throw new KTeamError('conversation_contract_changed',409);
  return session;
 });}
 private async room(op:any,title:string,goal:string,members:Member[],kind:'assistant'|'direct'|'group'|'peer',validate:()=>Promise<void>){
  const startingNotes=kind==='group'?goal.trim():'';if(kind==='group'){if(!op.conversationVersion){op.conversationVersion=op.stages.room?1:2;this.save(op);}goal=op.conversationVersion===1?(goal.trim()||'尚未设定目标'):'在本群内交流协作；当前方向以群消息和共享纪要为准，只在已有权限内讨论与执行。';}
  const key=kind==='direct'&&!op.id.startsWith('new-chat:')?'kteam:direct:'+members[0]!.botId:'kteam:'+op.id,roomId='room-'+hash(['user','user.local',key]).slice(0,32);
  const verify=(result:any)=>this.verifyRoom(result,roomId,title,goal,members);
  await this.stage(op,'room',async()=>{try{return verify(await this.upstream.membership(roomId));}catch(error){if(error instanceof KTeamError&&error.code==='room_not_found')return null;throw error;}},async()=>verify(await this.upstream.createTeam({title,description:goal,memberAgentIds:members.map(m=>m.botId),clientRequestKey:key})),validate);
  await this.stage(op,'contract',async()=>{const session=(await this.upstream.aimp(roomId,'session')).session as any;if(!session)return null;if(session.goal!==goal||session.maxRuns!==6||JSON.stringify(session.allowedActions)!==JSON.stringify(['discussion']))throw new KTeamError('conversation_contract_changed',409);return {roomId,revision:session.revision};},async()=>{const s=(await this.upstream.aimp(roomId,'configure',{goal,expectedRevision:0,allowedActions:['discussion'],maxRuns:6})).session as any;return {roomId,revision:s.revision};},validate);
  await validate();this.check(op);if(!this.store.settings(roomId))this.store.configure({roomId,goal,kind,...(kind!=='group'&&members.every(m=>m.external)?{delivery:'external-agent' as const}:{}),mode:'auto',paused:false,quiet:false,revision:0,maxRuns:128,dailyCalls:1000},0);
  if(kind==='group'&&startingNotes&&startingNotes!=='尚未设定目标'){await this.stage(op,'shared-start',async()=>{const data=await this.upstream.conversationData(roomId);return (data.shared as any).revision>0?{roomId}:null;},()=>this.upstream.updateConversation(roomId,{operation:'shared.replace',requestId:op.id+':shared',expectedRevision:0,text:'讨论起点（可继续调整）\n'+startingNotes,sourceMessageIds:[]}),validate);}
  if(kind==='group'&&op.stages['shared-start']?.state==='done'){const data=await this.upstream.conversationData(roomId),shared=data.shared as any;if(shared.requestId===op.id+':shared'){const proposal=op.data.proposalId?this.store.proposal(op.data.proposalId) as Proposal:null;this.store.stateOnce('shared-provenance:'+roomId+':'+shared.revision,proposal?{sourceKind:'proposal',sourceRef:{roomId:proposal.roomId,messageId:proposal.originId}}:{sourceKind:'manual'});}}
  if(kind==='assistant'||kind==='direct'||kind==='peer')this.store.stateOnce('conversation:'+roomId,{title,goal,members,kind});
  if(kind==='direct')this.store.stateOnce('direct-room:'+members[0]!.botId,{roomId});
  return roomId;
 }
 async bootstrap(ctx:{requestSource:string},options?:{name:string;modelId?:string;expectedFingerprint?:string}):Promise<{roomId:string;botId:string}>{
  this.user(ctx);const operationId='assistant:'+this.store.installationId();return this.single(operationId,async()=>{
   let op=this.store.operation(operationId);if(options?.expectedFingerprint&&op?.data.member?.fingerprint!==undefined&&op.data.member.fingerprint!==options.expectedFingerprint)throw new KTeamError('model_binding_changed',409);if(op?.status==='complete'){await this.guardConversation(op.receipt.roomId);await this.ensureConversationContract(op.receipt.roomId);return op.receipt;}
   if(!op){const displayName=options?.name?.trim()??'小K助理';if(!displayName||displayName.length>60)throw new KTeamError('invalid_member_name');const modelId=options?.modelId??(await this.models.catalog()).defaultModelId,identity=await this.models.identity(modelId);if(options?.expectedFingerprint&&identity.fingerprint!==options.expectedFingerprint)throw new KTeamError('model_binding_changed',409);op=this.claim(operationId,{member:{botId:'kteam-'+hash(operationId).slice(0,24),name:displayName+' · KTeam '+this.store.installationId().slice(0,6),modelId,model:identity.model,fingerprint:identity.fingerprint,existing:false},title:displayName});}else op=this.claim(operationId,op.data);
   const member:Member=op.data.member,validate=()=>this.frozen(member);await validate();await this.ensureMember(op,member,0,validate);const roomId=await this.room(op,op.data.title??'小K','理解你的目标，组织合适的成员，一起把事情向前推进。',[member],'assistant',validate);op.status='complete';op.receipt={roomId,botId:member.botId};this.save(op);return op.receipt;
  });
 }
 async ensureAssistantConversation(ctx:{requestSource:string}):Promise<{roomId:string;botId:string}>{
  this.user(ctx);const assistantId='assistant:'+this.store.installationId();return this.single('assistant-ready:'+assistantId,async()=>{
   let assistant=this.store.operation(assistantId);if(assistant?.status!=='complete')return this.bootstrap(ctx);
   const receipt=assistant.receipt;try{const snapshot=await this.upstream.membership(receipt.roomId),members=(snapshot.members as any[]).filter(member=>member.status==='active');if((snapshot.room as any)?.status!=='active'||members.length!==2||!members.some(member=>member.role==='owner'&&member.subject?.userId==='user.local')||!members.some(member=>member.subject?.logicalAgentId===receipt.botId))throw new KTeamError('conversation_identity_changed',409);return receipt;}catch(error){if(!(error instanceof KTeamError)||error.code!=='room_not_found')throw error;}
   const proof=this.store.operationsWithPrefix('').some(op=>op.status==='complete'&&op.receipt?.roomId===receipt.roomId&&op.stages?.room?.state==='done'&&op.stages.room.receipt?.roomId===receipt.roomId&&op.stages?.contract?.state==='done'&&op.stages.contract.receipt?.roomId===receipt.roomId);if(!proof)throw new KTeamError('operation_receipt_missing',409);
   const binding=this.store.binding(receipt.botId),bot=((await this.upstream.listBots()).agents as any[]).find(bot=>bot.id===receipt.botId&&!bot.archivedAt);if(!binding||!bot)throw new KTeamError('operation_receipt_missing',409);
   const member:Member={...binding,name:bot.name,bindingRevision:binding.revision,existing:true},operationId='assistant-room-recovery:'+hash([assistantId,receipt.roomId]);
   let op=this.claim(operationId,{oldRoomId:receipt.roomId,member}),validate=async()=>{const current=this.store.operation(assistantId);if(current?.receipt?.botId!==receipt.botId||![receipt.roomId,op.receipt?.roomId].includes(current.receipt.roomId))throw new KTeamError('conversation_identity_changed',409);await this.frozen(op.data.member);};
   if(op.status!=='complete'){const previous=this.store.state<any>('conversation:'+receipt.roomId);const roomId=await this.room(op,previous?.title??'小K助理',previous?.goal??'理解你的目标，组织合适的成员，一起把事情向前推进。',[op.data.member],'assistant',validate);op.status='complete';op.receipt={roomId,botId:receipt.botId};this.save(op);}
   const oldSettings=this.store.settings(receipt.roomId),settings=this.store.settings(op.receipt.roomId);if(oldSettings&&settings&&['paused','quiet','maxRuns','dailyCalls'].some(key=>(oldSettings as any)[key]!==(settings as any)[key]))this.store.configure({...settings,paused:oldSettings.paused,quiet:oldSettings.quiet,maxRuns:oldSettings.maxRuns,dailyCalls:oldSettings.dailyCalls},settings.revision);
   await this.guardConversation(op.receipt.roomId);assistant=this.store.operation(assistantId);if(assistant.receipt.roomId!==op.receipt.roomId)this.store.saveOperation({...assistant,receipt:op.receipt},assistant.revision);return op.receipt;
  });
 }
 private async scope(proposal:Proposal){
  const assistant=this.store.operation('assistant:'+this.store.installationId())?.receipt;
  if(assistant?.botId!==proposal.botId||this.store.settings(proposal.roomId)?.kind!=='assistant')throw new KTeamError('proposal_scope_mismatch',403);
  const binding=this.store.binding(proposal.botId);if(!binding||binding.revision!==proposal.bindingRevision||binding.fingerprint!==proposal.fingerprint)throw new KTeamError('model_binding_changed',409);
  await this.frozen({...binding,name:'',existing:true,bindingRevision:binding.revision});
  const snapshot=await this.upstream.membership(proposal.roomId);await this.guardConversation(proposal.roomId,snapshot);const origin=(await this.upstream.conversationMessage(proposal.roomId,proposal.originId)).message as any;
  if(!origin||origin.sender?.kind!=='user'||origin.threadId!==proposal.threadId)throw new KTeamError('proposal_scope_mismatch',403);
  const member=(snapshot.members as any[]).find(m=>m.status==='active'&&m.subject?.logicalAgentId===proposal.botId);if(!member)throw new KTeamError('proposal_scope_mismatch',403);
 }
 async proposeBot(value:unknown,ctx:AgentContext):Promise<Proposal>{
  const input=record(value);fields(input,['name']);const name=text(input.name,'member_name',60).trim();
  return this.propose({title:name,goal:'',members:[{name}]},ctx,'bot');
 }
 async propose(value:unknown,ctx:AgentContext,kind?:'bot'):Promise<Proposal>{
  if(ctx.requestSource!=='agent')throw new KTeamError('agent_context_required',403);
  const input=record(value);fields(input,['title','goal','members']);const title=kind==='bot'?text(input.title,'title',80).trim():normalizeTeamTitle(text(input.title,'title',80)),goal=typeof input.goal==='string'&&input.goal.length<=8192?input.goal.trim():'';
  if(!Array.isArray(input.members)||input.members.length<1||input.members.length>5)throw new KTeamError('invalid_members');
  const previous=this.store.proposalForRun(ctx.runId);if(previous)return previous;
  const binding=this.store.binding(ctx.botId);if(!binding)throw new KTeamError('proposal_scope_mismatch',403);
  const proposalId='proposal-'+hash([ctx.roomId,ctx.runId]).slice(0,32),operationId='accept:'+proposalId;
  const proposal:Proposal={...(kind?{kind}:{}),id:proposalId,hash:'',roomId:ctx.roomId,threadId:ctx.threadId,originId:ctx.originId,botId:ctx.botId,runId:ctx.runId,bindingRevision:binding.revision,fingerprint:binding.fingerprint,expiresAt:this.now()+30*60*1000,title,goal,members:[],firstMessage:goal,startDiscussion:false};
  await this.scope(proposal);await this.upstream.aimp(ctx.roomId,'execution-check',ctx.admission);
  const agents=(await this.upstream.listBots()).agents as any[];
  for(const [index,item] of input.members.entries()){
   const value=record(item);fields(value,['name','existingBotId']);let name=text(value.name,'member_name',60).trim();const existing=kind==='bot'?undefined:value.existingBotId?agents.find(a=>a.id===value.existingBotId):agents.find(a=>a.name===name&&this.store.binding(a.id));
   if(existing){const b=this.store.binding(existing.id);if(!b||existing.archivedAt||existing.id===ctx.botId)throw new KTeamError('invalid_member');proposal.members.push({botId:existing.id,name:existing.name,modelId:b.modelId,model:b.model,fingerprint:b.fingerprint,bindingRevision:b.revision,existing:true});}
   else{if(value.existingBotId)throw new KTeamError('agent_not_found',404);if(agents.some(a=>a.name===name))name+=' · KTeam '+proposalId.slice(-6);proposal.members.push({botId:'kteam-'+hash(operationId+':member:'+index).slice(0,24),name,modelId:binding.modelId,model:binding.model,fingerprint:binding.fingerprint,existing:false});}
  }
  if(new Set(proposal.members.map(m=>m.name)).size!==proposal.members.length||new Set(proposal.members.map(m=>m.botId)).size!==proposal.members.length)throw new KTeamError('duplicate_member');
  await this.scope(proposal);for(const member of proposal.members)await this.frozen(member);await this.upstream.aimp(ctx.roomId,'execution-check',ctx.admission);proposal.hash=hash({...proposal,hash:undefined});return this.store.saveProposal(proposal);
 }
 async accept(input:{roomId:string;proposalId:string;expectedHash:string},ctx:{requestSource:string}):Promise<{roomId:string}>{
  this.user(ctx);fields(record(input),['roomId','proposalId','expectedHash']);const p=this.store.proposal(input.proposalId) as Proposal|null;if(!p)throw new KTeamError('proposal_not_found',404);if(p.roomId!==input.roomId)throw new KTeamError('proposal_scope_mismatch',403);if(p.hash!==input.expectedHash)throw new KTeamError('proposal_changed',409);
  return this.single('accept:'+p.id,async()=>{let op=this.store.operation('accept:'+p.id);if(op?.status==='complete')return op.receipt;
   const validate=async()=>{if(p.expiresAt<=this.now())throw new KTeamError('proposal_expired',409);await this.scope(p);for(const member of p.members)await this.frozen(member);};await validate();op=this.claim('accept:'+p.id,{proposalId:p.id,hash:p.hash});
   for(const [index,member] of p.members.entries())await this.ensureMember(op,member,index,validate);
   const roomId=await this.room(op,p.title,p.kind==='bot'?'与 '+p.title+' 直接交流。':p.goal,p.members,p.kind==='bot'?'direct':'group',validate);
   if(p.kind!=='bot')for(const member of p.members.filter(member=>!member.existing)){
    await validate();this.check(op);await this.direct(member.botId,ctx);await validate();this.check(op);
   }
   op.status='complete';op.receipt={roomId};this.save(op);return op.receipt;
  });
 }
 async direct(botId:string,ctx:{requestSource:string}){this.user(ctx);return this.single('direct:'+botId,async()=>{const canonical=this.store.state<any>('direct-room:'+botId);if(canonical){if(this.store.state('deleted-conversation:'+canonical.roomId)){const frozen=this.store.state<any>('conversation:'+canonical.roomId),priorMember=frozen?.members?.find((m:Member)=>m.botId===botId),member={...priorMember,existing:true,bindingRevision:priorMember?.bindingRevision??this.store.binding(botId)?.revision};if(!member.botId)throw new KTeamError('conversation_identity_changed');let op=this.claim('new-chat:after-delete:'+canonical.roomId,{botId});if(op.status!=='complete'){const validate=()=>this.frozen(member),roomId=await this.room(op,frozen.title,'与 '+frozen.title+' 的新对话。',[member],'direct',validate);op.status='complete';op.receipt={ok:true,botId,roomId};this.save(op);}this.store.setState('direct-room:'+botId,op.receipt);return op.receipt;}await this.guardConversation(canonical.roomId);return canonical;}const binding=this.store.binding(botId),agent=((await this.upstream.listBots()).agents as any[]).find(a=>a.id===botId);if(!binding||!agent||agent.archivedAt)throw new KTeamError('agent_not_found',404);let op=this.claim('direct:'+botId,{});if(op.status==='complete'){await this.guardConversation(op.receipt.roomId);return op.receipt;}const member:Member={...binding,name:agent.name,bindingRevision:binding.revision,existing:true};const validate=()=>this.frozen(member);const roomId=await this.room(op,agent.name,'与 '+agent.name+' 直接交流。',[member],'direct',validate);op.status='complete';op.receipt={roomId};this.save(op);return op.receipt;});}
 async createMember(value:unknown,ctx:{requestSource:string;assertCurrent?:()=>void}){
  this.user(ctx);
  const input=record(value);
  fields(input,['name','modelId','requestId','expectedFingerprint','setup']);
  const expectedFingerprint=input.expectedFingerprint===undefined?undefined:text(input.expectedFingerprint,'fingerprint',256);
  const name=text(input.name,'member_name',80).trim(),modelId=text(input.modelId,'model_id'),requestId=text(input.requestId,'request_id');
  const setup=parseMemberSetup(input.setup);
  const operationId='manual-member:'+requestId,requestHash=hash({name,modelId,...(setup?{setup}:{})});
  const checkRequest=(op:any)=>{
   if(op&&op.data.requestHash!==requestHash)throw new KTeamError('bot_create_request_conflict',409);
   if(expectedFingerprint&&op?.data.member?.fingerprint!==undefined&&op.data.member.fingerprint!==expectedFingerprint)
    throw new KTeamError('model_binding_changed',409);
  };
  const result=await this.single(operationId,async()=>{
   ctx.assertCurrent?.();
   let op=this.store.operation(operationId);
   checkRequest(op);
   if(op?.status==='complete'){
    await this.guardConversation(op.receipt.roomId);
    return op.receipt;
   }
   if(!op){
    const identity=await this.models.identity(modelId);
    ctx.assertCurrent?.();
    if(expectedFingerprint&&identity.fingerprint!==expectedFingerprint)throw new KTeamError('model_binding_changed',409);
    const member:Member={
     botId:'kteam-'+createHash('sha256').update(requestId).digest('hex').slice(0,24),
     name,modelId,model:identity.model,fingerprint:identity.fingerprint,existing:false,...(setup?{setup}:{}),
    };
    op=this.claim(operationId,{requestHash,member,title:name});
   }else op=this.claim(operationId,op.data);
   const member:Member=op.data.member;
   const validate=async()=>{ctx.assertCurrent?.();await this.frozen(member);ctx.assertCurrent?.();};
   await this.ensureMember(op,member,0,validate);
   const roomId=await this.room(op,member.name,'与 '+member.name+' 直接交流。',[member],'direct',validate);
   ctx.assertCurrent?.();
   op.status='complete';
   op.receipt={ok:true,bot:{id:member.botId,name:member.name,binding:this.store.binding(member.botId)},roomId,
    ...(member.setup?{presetId:member.setup.presetId}:{})};
   this.save(op);
   return op.receipt;
  });
  checkRequest(this.store.operation(operationId));
  return result;
 }
 async createGroup(value:unknown,ctx:{requestSource:string}){
  this.user(ctx);const input=record(value);fields(input,['title','goal','memberAgentIds','requestId']);const title=text(input.title,'title',80).trim(),goal=typeof input.goal==='string'&&input.goal.length<=8192?input.goal.trim():'',requestId=text(input.requestId,'request_id');if(!Array.isArray(input.memberAgentIds)||input.memberAgentIds.length<1||input.memberAgentIds.length>5||input.memberAgentIds.some(id=>typeof id!=='string')||new Set(input.memberAgentIds).size!==input.memberAgentIds.length)throw new KTeamError('invalid_members');
  const memberIds=input.memberAgentIds as string[];
  const operationId='manual-group:'+requestId,requestHash=hash({title,goal,members:[...input.memberAgentIds].sort()});return this.single(operationId,async()=>{let op=this.store.operation(operationId);if(op&&op.data.requestHash!==requestHash)throw new KTeamError('room_create_request_conflict',409);if(op?.status==='complete')return op.receipt;
   if(!op){const bots=(await this.upstream.listBots()).agents as any[],members=memberIds.map(id=>{const b=this.store.binding(id as string),agent=bots.find(a=>a.id===id&&!a.archivedAt);if(!agent)throw new KTeamError('agent_not_found',404);return b?{...b,name:agent.name,existing:true,bindingRevision:b.revision}:{botId:agent.id,name:agent.name,modelId:'',model:'未绑定',fingerprint:'none',existing:true,unbound:true,...(this.store.state<any>('external-bot:'+agent.id)?{external:{driver:this.store.state<any>('external-bot:'+agent.id).driver}}:{})};});op=this.claim(operationId,{requestHash,title,goal,members});}else op=this.claim(operationId,op.data);
   const members:Member[]=op.data.members,validate=async()=>{for(const member of members)await this.frozen(member);};for(const [index,member] of members.entries())await this.ensureMember(op,member,index,validate);const roomId=await this.room(op,title,goal,members,'group',validate);op.status='complete';op.receipt={ok:true,room:{roomId,title,description:goal}};this.save(op);return op.receipt;
  });
 }
 async createGroupTopic(value:unknown,ctx:{requestSource:string}){
  this.user(ctx);const input=record(value);fields(input,['roomId','requestId']);const roomId=text(input.roomId,'room_id'),requestId=text(input.requestId,'request_id');const operationId='group-topic:'+requestId;
  return this.single(operationId,async()=>{
   let op=this.store.operation(operationId);
   if(op){if(op.data.rootId!==groupTopicRoot(this.store,roomId))throw new KTeamError('room_create_request_conflict',409);if(op.status==='complete')return op.receipt;}
   else{
    const rootId=groupTopicRoot(this.store,roomId),rootSettings=this.store.settings(rootId);if(!rootSettings||rootSettings.kind!=='group')throw new KTeamError('group_required');
    const snapshot=await this.upstream.membership(rootId),room=snapshot.room as any,active=(snapshot.members as any[]).filter(member=>member.status==='active');
    if(room?.status!=='active'||!active.some(member=>member.role==='owner'&&member.subject?.kind==='user'&&member.subject.userId==='user.local'))throw new KTeamError('room_actor_forbidden',403);
    const memberIds=[...new Set(active.filter(member=>member.subject?.kind==='agent').map((member:any)=>String(member.subject.logicalAgentId)))].sort();if(!memberIds.length||memberIds.length>5)throw new KTeamError('invalid_members');
    const used=new Set([String(room.title??''),...listGroupTopics(this.store,rootId).map(topic=>topic.title)]);let title='新话题',index=2;while(used.has(title)){title='新话题 '+index;index++;}
    const bots=(await this.upstream.listBots()).agents as any[],members=memberIds.map(id=>{const b=this.store.binding(id),agent=bots.find(candidate=>candidate.id===id&&!candidate.archivedAt);if(!agent)throw new KTeamError('agent_not_found',404);return b?{...b,name:agent.name,existing:true,bindingRevision:b.revision}:{botId:agent.id,name:agent.name,modelId:'',model:'未绑定',fingerprint:'none',existing:true,unbound:true,...(this.store.state<any>('external-bot:'+agent.id)?{external:{driver:this.store.state<any>('external-bot:'+agent.id).driver}}:{})};});
    op=this.claim(operationId,{requestHash:hash({rootId,title,members:memberIds}),rootId,title,goal:rootSettings.goal,members,mode:rootSettings.mode,quiet:rootSettings.quiet,maxRuns:rootSettings.maxRuns,dailyCalls:rootSettings.dailyCalls});
   }
   const {rootId,title,goal,mode,quiet,maxRuns,dailyCalls}=op.data,members:Member[]=op.data.members,validate=async()=>{for(const member of members)await this.frozen(member);};
   for(const [index,member] of members.entries())await this.ensureMember(op,member,index,validate);
   const newRoomId=await this.room(op,title,goal,members,'group',validate),created=this.store.settings(newRoomId);
   if(created)this.store.configure({...created,mode:mode??created.mode,quiet:quiet??created.quiet,maxRuns:maxRuns??created.maxRuns,dailyCalls:dailyCalls??created.dailyCalls},created.revision);
   addGroupTopic(this.store,rootId,{roomId:newRoomId,title,createdAt:new Date().toISOString()});
   op.status='complete';op.receipt={ok:true,rootId,topic:{roomId:newRoomId,title},room:{roomId:newRoomId,title,description:goal}};this.save(op);return op.receipt;
  });
 }
 async createExternalMember(input:{name:string;driver:string;requestId:string;existingBotId?:string},assertCurrent:()=>Promise<void>){
  const operationId='external-member:'+input.requestId;return this.single(operationId,async()=>{
   await assertCurrent();if(input.existingBotId){const prior=this.store.state<any>('external-bot:'+input.existingBotId);if(!prior&&!this.store.binding(input.existingBotId))throw new KTeamError('external_binding_changed',409);const direct=await this.direct(input.existingBotId,{requestSource:'user'});await this.guardConversation(direct.roomId);await assertCurrent();return {botId:input.existingBotId,roomId:direct.roomId};}
   let op=this.store.operation(operationId);if(op?.status==='complete'){await this.guardConversation(op.receipt.roomId);await assertCurrent();return op.receipt;}
   const member:Member={botId:'kteam-'+hash(operationId).slice(0,24),name:input.name,modelId:'',model:'原Agent会话',fingerprint:'none',existing:false,unbound:true,external:{driver:input.driver}};
   op=this.claim(operationId,{member});const validate=async()=>{await assertCurrent();await this.frozen(member);};await this.ensureMember(op,member,0,validate);const roomId=await this.room(op,member.name,'与 '+member.name+' 的原Agent会话协作。',[member],'direct',validate);op.status='complete';op.receipt={botId:member.botId,roomId};this.save(op);return op.receipt;
  });
 }
 async editGroup(value:unknown){
  const input=record(value);fields(input,['roomId','title','requestId']);const roomId=text(input.roomId,'room_id'),title=text(input.title,'title',80).trim(),requestId=text(input.requestId,'request_id');if(this.store.settings(roomId)?.kind!=='group')throw new KTeamError('group_required');const current=await this.upstream.membership(roomId),room=current.room as any;if(!(current.members as any[]).some(m=>m.status==='active'&&m.role==='owner'&&m.subject?.kind==='user'&&m.subject.userId==='user.local'))throw new KTeamError('team_scope_changed',403);const opId='group-rename:'+requestId;return this.single(opId,async()=>{let op=this.store.operation(opId);if(op&&(op.data.title!==title||op.data.roomId!==roomId))throw new KTeamError('group_edit_conflict');if(op?.status==='complete')return op.receipt;op=this.claim(opId,{roomId,title,roomRevision:room.revision,description:room.description??''});const validate=async()=>{const actual=await this.upstream.membership(roomId);if(!(actual.members as any[]).some(m=>m.status==='active'&&m.role==='owner'&&m.subject.userId==='user.local'))throw new KTeamError('team_scope_changed');};await this.stage(op,'rename',async()=>{const actual=(await this.upstream.membership(roomId)).room as any;return actual.title===title?{roomId}:null;},()=>this.upstream.updateTeam(roomId,{title,description:op.data.description,expectedRoomRevision:op.data.roomRevision}),validate);op.status='complete';op.receipt={ok:true,roomId,title};this.save(op);return op.receipt;});
 }
 async privatePair(fromId:string,toId:string,sourceRoomId:string,guard:()=>Promise<void>){
  if(fromId===toId)throw new KTeamError('peer_self_contact_denied');
  const opId='peer:'+hash([sourceRoomId,[fromId,toId].sort()]);
  return this.single(opId,async()=>{await guard();const bots=(await this.upstream.listBots()).agents as any[];
   const members=[fromId,toId].sort().map(botId=>{const binding=this.store.binding(botId),bot=bots.find(b=>b.id===botId&&!b.archivedAt);if(!binding||!bot)throw new KTeamError('peer_agent_not_bound');return {...binding,name:bot.name,bindingRevision:binding.revision,existing:true};});
   let op=this.store.operation(opId);if(!op)op=this.claim(opId,{members,sourceRoomId});else if(op.status==='complete'){await guard();await this.guardConversation(op.receipt.roomId);return op.receipt;}else op=this.claim(opId,op.data);
   const validate=async()=>{await guard();for(const member of members)await this.frozen(member);};
   const title=members.map(m=>m.name.replace(/ · KTeam .+$/,'')).join(' · ');
   const roomId=await this.room(op,title,'成员私聊；原群消息只是来源，私聊不会授予新的工具权限。',members,'peer',validate);
   op.status='complete';op.receipt={roomId};this.save(op);return op.receipt;
  });
 }
 async newConversation(value:unknown,ctx:{requestSource:string}){this.user(ctx);const input=record(value);fields(input,['botId','requestId']);const botId=text(input.botId,'bot_id'),requestId=text(input.requestId,'request_id'),opId='new-chat:'+requestId;return this.single(opId,async()=>{let op=this.store.operation(opId);if(op&&op.data.botId!==botId)throw new KTeamError('operation_conflict');if(op?.status==='complete')return op.receipt;if(!op){const binding=this.store.binding(botId),agent=((await this.upstream.listBots()).agents as any[]).find(b=>b.id===botId&&!b.archivedAt);if(!binding||!agent)throw new KTeamError('agent_not_found');const assistant=this.store.operation('assistant:'+this.store.installationId())?.receipt?.botId===botId;op=this.claim(opId,{botId,title:agent.name.replace(/ · KTeam .+$/,'')+' · '+new Date(this.now()).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}),kind:assistant?'assistant':'direct',member:{...binding,name:agent.name,bindingRevision:binding.revision,existing:true}});}else op=this.claim(opId,op.data);const member=op.data.member,validate=()=>this.frozen(member),roomId=await this.room(op,op.data.title,'与 '+op.data.title+' 的新对话。',[member],op.data.kind,validate);op.status='complete';op.receipt={ok:true,roomId,botId};this.save(op);return op.receipt;});}

 pendingCreations(){return this.store.operations().filter(op=>op.status!=='complete'&&(op.id.startsWith('manual-')||op.id.startsWith('new-chat:'))).map(op=>({id:op.id,title:op.data.title,kind:op.id.startsWith('manual-member:')?'member':'group'}));}
 async resumeCreation(value:unknown,ctx:{requestSource:string}){this.user(ctx);const input=record(value);fields(input,['id']);const op=this.store.operation(text(input.id,'operation_id'));if(!op||!(op.id.startsWith('manual-')||op.id.startsWith('new-chat:')))throw new KTeamError('operation_not_found',404);const requestId=op.id.slice(op.id.indexOf(':')+1);if(op.id.startsWith('new-chat:'))return this.newConversation({botId:op.data.botId,requestId},ctx);if(op.id.startsWith('manual-member:'))return this.createMember({name:op.data.member.name,modelId:op.data.member.modelId,requestId,setup:op.data.member.setup},ctx);return this.createGroup({title:op.data.title,goal:op.data.goal,memberAgentIds:op.data.members.map((m:Member)=>m.botId),requestId},ctx);}
 proposals(roomId?:string){return this.store.proposals(roomId).map(p=>({...p,operation:this.store.operation('accept:'+p.id)?.status==='complete'?this.store.operation('accept:'+p.id).receipt:null,partial:this.store.operation('accept:'+p.id)?.stages??null}));}
}
