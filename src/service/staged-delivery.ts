import {addAbortListener} from 'node:events';
import {KTeamError} from '../errors.js';
import {parseAttachmentMessage} from '../protocol/message-attachments.js';
import {intentHash} from '../protocol/aimp.js';
import {LOCAL_HUMAN} from './collaboration.js';
import type {ConversationService} from './conversation.js';

/** Opt in new user runs per room. Background work and old jobs keep their original contract. */
export function stagedDeliveryEnabled(roomId:string){
 return (process.env.KTEAM_STAGED_DELIVERY_ROOMS??'').split(',').some(value=>value.trim()===roomId);
}

export const routingBudgetMs=8000;

export function routingDeadline(receivedAt:number,signal:AbortSignal){
 const remaining=Math.max(0,Math.min(routingBudgetMs,receivedAt+routingBudgetMs-Date.now()));
 const timeout=remaining===0?AbortSignal.abort(new DOMException('Routing deadline expired','TimeoutError')):AbortSignal.timeout(remaining);
 return AbortSignal.any([signal,timeout]);
}

/** A native adapter may finish after cancellation. Its late value has no path back to the dispatch decision. */
export async function beforeRoutingDeadline<T>(signal:AbortSignal,run:()=>Promise<T>):Promise<T>{
 signal.throwIfAborted();
 let listener:ReturnType<typeof addAbortListener>|undefined;
 try{
  const expired=new Promise<never>((_,reject)=>{listener=addAbortListener(signal,()=>reject(signal.reason));});
  const result=await Promise.race([expired,run()]);
  signal.throwIfAborted();
  return result;
 }finally{listener?.[Symbol.dispose]();}
}

// A comparison of revenue, meaning or tone needs the member's analysis. File identity alone cannot answer it.
export function asksForFileIdentity(text:string,names:string[]){
 const query=names.reduce((value,name)=>value.replaceAll(name,'文件'),text).normalize('NFKC');
 if(/(?:别|不必|不需要|不要|无需|不用|跳过|do not|don't|skip).{0,20}(?:比较|核对|检查|对比|比对|相同|一致|字节|hash|compar|identical)/iu.test(query))return false;
 return /(?:附件|文件|文档|两者|二者|它们|两份材料)\s*(?:的?\s*(?:文件内容|内容|字节|哈希(?:值)?|摘要|校验和|SHA-?256))?\s*(?:是否|是不是|有无|有没[有]?|是)?\s*(?:完全|逐字节)?(?:相同|一致|一样|不同|重复|同一份)/iu.test(query)||
  /(?:附件|文件|文档).{0,18}(?:逐字节|字节级)(?:比较|比对|核对)|(?:逐字节|字节级)(?:比较|比对|核对).{0,18}(?:附件|文件|文档)/u.test(query)||
  /\b(?:files?|attachments?)\s+(?:(?:are|look)\s+)?(?:exactly\s+|byte[- ]for[- ]byte\s+)?(?:the same|identical|duplicates?)\b|\b(?:same|identical) (?:file|bytes|checksum|hash)\b/iu.test(query);
}

/** The comparison uses only the two immutable attachments the user asked about. Never use model text as evidence. */
export async function compareMessageAttachments(origin:any,roomId:string,conversations:ConversationService){
 const envelope=origin?.sourceRef?.envelope;
 if(origin?.roomId!==roomId||origin.sender?.kind!=='user'||origin.sourceRef?.kind!=='aimp_l0'||envelope?.aimp!=='1.0'||
    envelope.from!==LOCAL_HUMAN||envelope.room_id!==roomId||envelope.body!==origin.text||intentHash(envelope)!==origin.sourceRef.intentHash)return;
 const payload=parseAttachmentMessage(envelope.body);
 if(!payload||payload.attachments.length!==2||
    !asksForFileIdentity(payload.text,payload.attachments.map(file=>file.name)))return;
 const files=[];
 try{
  for(const expected of payload.attachments){
   const {file}=await conversations.file(roomId,expected.fileId);
   if(file.fileId!==expected.fileId||file.name!==expected.name||file.sha256!==expected.sha256||file.bytes!==expected.bytes||file.hostId!==expected.hostId)return;
   files.push(file);
  }
 }catch(error){
  if(error instanceof KTeamError||Object.hasOwn(error??{},'code'))return;
  throw error;
 }
 return {kind:'attachment_comparison' as const,sourceId:origin.messageId,sameBytes:files[0].sha256===files[1].sha256,
  fileIds:files.map(file=>file.fileId),verifiedAt:Date.now()};
}

/** Only completed renderer deliverables already available through the room's artifact viewer are eligible. */
export function captureRenderedFinding(store:import('./team-store.js').TeamStore,job:any,event:any,botId:string){
 if(!job.stagedDelivery||job.firstFinding||job.trigger||!stagedDeliveryEnabled(job.roomId)||store.settings(job.roomId)?.quiet||
    !['mcp__report-renderer__render_report','mcp__slide-renderer__render_slide'].includes(event.name)||
    !['completed','committed'].includes(event.state)||!event.file)return;
 const receipts=store.generatedFilesForTool(job.roomId,event.id);
 const receipt=receipts.length===1?receipts[0]:undefined;
 if(receipt?.facts.jobId!==job.id||receipt.facts.toolName!==event.name||receipt.botId!==botId||!job.task?.taskRef||receipt.taskRef!==job.task.taskRef)return;
 job.firstFinding={kind:'rendered_file',sourceId:job.originId,toolCallId:event.id,botId,verifiedAt:Date.now()};
 store.save(job);
}

/** Link only an already verified public result. Private handoffs, unsupported replies and summaries stay in their own views. */
export function rememberResearchFinding(store:import('./team-store.js').TeamStore,job:any,botId:string,messageId:string,taskRef:string){
 const group=job.groupResponse;
 if(group?.mode!=='research'||group.botId!==botId||!stagedDeliveryEnabled(job.roomId)||store.settings(job.roomId)?.quiet)return;
 const parent=store.job(group.sourceJobId);
 if(!parent?.stagedDelivery||parent.firstFinding||parent.roomId!==job.roomId||parent.originId!==job.originId||
    parent.groupPlan?.mode!=='research'||!parent.groupPlan.members.includes(botId)||store.operation('staged-interrupt:'+parent.id))return;
 const key='staged-first-research:'+parent.id;
 if(!store.operation(key))store.saveOperation({id:key,roomId:job.roomId,jobId:parent.id,
  finding:{kind:'public_research',sourceId:job.originId,messageId,botId,taskRef,verifiedAt:Date.now()}},0);
}
