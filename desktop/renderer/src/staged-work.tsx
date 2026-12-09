import {attachmentMessageView} from '../../../src/protocol/message-attachments';
import type {Message} from './api';
import {showGeneratedFile} from './artifact-viewer';

export function StagedWork({jobs,message,library,onReply,onSource}:{jobs:any[];message:Message;library:any[];onReply:()=>void;onSource:(messageId:string)=>void}){
 const job=jobs[0];
 if(!job?.stagedDelivery||job.roomId!==message.roomId||job.originId!==message.messageId||message.sender.kind!=='user')return null;
 const active=['routing','running','waiting','queued'].includes(job.state);
 // Recovery keeps the original message and its verified artifact receipts.
 const source=jobs.find(candidate=>candidate.firstFinding?.sourceId===message.messageId);
 const finding=source?.firstFinding;
 let content;
 if(finding?.sourceId===message.messageId&&finding.kind==='attachment_comparison'){
  const items=attachmentMessageView(message)?.attachments;
  if(items?.length===2&&items.every((f,i)=>f.fileId===finding.fileIds?.[i]&&library.some(item=>item.fileId===f.fileId&&item.sha256===f.sha256))){
   content=<span>已核对「{items[0]!.name}」与「{items[1]!.name}」：两个附件的文件内容{finding.sameBytes?'完全相同':'不同'}。</span>;
  }else if(items?.length===2){
   content=<span>阶段结果所依据的附件当前不可核对。</span>;
  }
 }else if(finding?.sourceId===message.messageId&&finding.kind==='public_research'){
  content=<button className="text-button" onClick={()=>onSource(finding.messageId)}>查看首份已交付的查证结果</button>;
 }else if(finding?.sourceId===message.messageId&&finding.kind==='rendered_file'){
  const artifact=source.generatedFiles?.find((item:any)=>item.id===finding.toolCallId&&item.botId===finding.botId);
  if(artifact)content=<button className="text-button" onClick={()=>void showGeneratedFile({roomId:job.roomId,toolCallId:artifact.id})}>查看阶段产物 · {artifact.file.name}</button>;
 }
 const interrupted=!!job.stagedInterruption;
 const status=interrupted?undefined:job.reason==='staged_routing_not_started'?'分派超时，任务未启动。可以点名负责成员继续。':
  job.state==='queued'?'消息已送达，等待分派':job.state==='routing'?'正在分派成员':undefined;
 if(!content&&!status)return null;
 return <div className="staged-work" role="status">{status&&<span>{status}</span>}{content}
  {content&&active&&!interrupted&&<button className="text-button" onClick={onReply}>纠正这项工作</button>}</div>;
}
