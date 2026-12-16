import {createHash} from 'node:crypto';
import type {Upstreams} from '../adapters/upstream.js';
import {KTeamError,fields,record} from '../errors.js';

interface Draft {text:string;expectedRevision:number}
interface Turn {
 upstream:Upstreams;
 jobId:string;
 admission:{logicalAgentId:string;roomId:string;taskRef:string};
 // Scheduled runs have no source message until their reply is published.
 originMessageId?:string;
 assertCurrent:()=>Promise<void>;
}

export function sharedContextTool({upstream,jobId,admission,originMessageId,assertCurrent}:Turn){
 const {roomId,logicalAgentId}=admission;
 let pending:Draft|undefined;
 async function replace(draft:Draft,messageId:string){
  const requestId='shared-'+createHash('sha256').update(JSON.stringify([jobId,logicalAgentId,draft])).digest('hex').slice(0,48);
  const value=await upstream.updateConversation(roomId,{
   operation:'shared.replace',requestId,...draft,sourceMessageIds:[messageId],logicalAgentId,admission,
  },true);
  const shared=record((await upstream.conversationData(roomId)).shared);
  if(shared.revision!==record(value.shared).revision||shared.text!==draft.text||
     !Array.isArray(shared.sourceMessageIds)||!shared.sourceMessageIds.includes(messageId))
   throw new KTeamError('shared_context_verification_failed',409);
  await assertCurrent();
  return {...value,verified:true,shared};
 }
 const tool={
  permission:'safe',
  definition:{
   name:'update_shared_context',
   description:'整体替换共享纪要，合并原文并保留有效事实与待核实项。只记录有消息支持的事实，不把建议写成承诺或授权。'+
    (originMessageId?'':'本轮仅暂存最后一稿，回帖发布后以回帖为来源按原版本写入。回复中不要宣称已更新。'),
   inputSchema:{type:'object',additionalProperties:false,required:['text','expectedRevision'],properties:{text:{type:'string',maxLength:8192},expectedRevision:{type:'integer',minimum:0}}},
  },
  async execute(input:Record<string,unknown>){
   await assertCurrent();
   fields(input,['text','expectedRevision']);
   if(typeof input.text!=='string'||input.text.length>8192||input.text.includes('\0')||
      typeof input.expectedRevision!=='number'||!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0)
    throw new KTeamError('invalid_input');
   const draft={text:input.text,expectedRevision:input.expectedRevision};
   if(!originMessageId){
    const shared=record((await upstream.conversationData(roomId)).shared);
    if(shared.revision!==draft.expectedRevision)return JSON.stringify({ok:false,code:'conversation_revision_conflict',shared});
    await assertCurrent();
    pending=draft;
    return JSON.stringify({ok:true,status:'pending_reply',verified:false});
   }
   try{return JSON.stringify(await replace(draft,originMessageId));}
   catch(error){
    if(error instanceof KTeamError&&error.code==='conversation_revision_conflict')
     return JSON.stringify({ok:false,code:error.code,shared:(await upstream.conversationData(roomId)).shared});
    throw error;
   }
  },
 };
 return {tool,async publish(message:any){
  if(!pending)return;
  const draft=pending;
  pending=undefined;
  await assertCurrent();
  if(!message?.messageId||message.roomId!==roomId||message.sender?.logicalAgentId!==logicalAgentId||
     message.sourceRef?.kind!=='aimp_reply'||message.sourceRef.taskRef!==admission.taskRef)
   throw new KTeamError('shared_context_source_mismatch',409);
  return replace(draft,message.messageId);
 }};
}
