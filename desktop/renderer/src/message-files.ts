import {attachmentMessageView} from '../../../src/protocol/message-attachments';
import {continuedReply,fileLinkTargets,repeatedFileLink} from '../../../src/protocol/artifact-continuation';
import type {Message} from './api';
import type {MessageFile} from './Markdown';

export function messageFilesByReply(messages:Message[],jobs:any[],inputs:any[]){
  const byReply=new Map<string,MessageFile[]>();
  for(const message of messages){
   const source=message.artifactReplyMessageId??(message.sender.kind==='user'?message.replyToMessageId:undefined);
   if(!source||!message.roomId)continue;
   const roomId=message.roomId;
   const files=byReply.get(source)??[];
   for(const file of attachmentMessageView(message)?.attachments??[]){
    if(files.some(entry=>entry.id===file.fileId))continue;
    files.push({id:file.fileId,file:{name:file.name,roomId},
     attachment:{roomId,messageId:message.messageId,fileId:file.fileId,name:file.name,extension:file.extension}});
   }
   if(files.length)byReply.set(source,files);
  }
  // Older final replies may refer to the attachment on the preceding work.
  const rows=new Map(messages.map(m=>[m.messageId,m]));
  const work=new Map(jobs.map(j=>[j.id,j]));
  for(const input of inputs){
   const job=work.get(input.queuedJobId);
   if(job?.state!=='delivered')continue;
   for(const result of job.results??[]){
    const reply=rows.get(result.messageId);
    if(!reply?.roomId||reply.sender.kind!=='agent'||reply.sender.logicalAgentId!==result.botId||byReply.has(reply.messageId))continue;
    const parent=continuedReply(reply.roomId,result.botId,job,work.get(input.jobId),input);
    const original=rows.get(parent?.messageId);
    if(!original||original.roomId!==reply.roomId||original.sender.kind!=='agent'||original.sender.logicalAgentId!==result.botId)continue;
    const linked=byReply.get(original.messageId)?.filter(file=>{
     const posted=rows.get(file.attachment?.messageId??'');
     return posted&&posted.roomId===reply.roomId&&posted.sender.kind==='agent'&&posted.sender.logicalAgentId===result.botId&&
      posted.artifactReplyMessageId===original.messageId&&posted.roomSequence<reply.roomSequence&&
      repeatedFileLink(original.text??'',reply.text??'',file.file.name);
    });
    if(linked?.length)byReply.set(reply.messageId,linked);
   }
  }
  return byReply;
}

// A filename-only link immediately followed by its own verified file card
// represents one delivery. Keep the reply for work history and the card for actions.
export function artifactRows(messages:Message[]){
 const rows:{message:Message;workMessage:Message}[]=[];
 for(const message of messages){
  const previous=rows.at(-1);
  const reply=previous?.message;
  if(previous&&reply&&message.artifactReplyMessageId===reply.messageId&&
     message.roomId&&message.roomId===reply.roomId&&message.roomSequence===reply.roomSequence+1&&
     reply.sender.kind==='agent'&&message.sender.kind==='agent'&&reply.sender.logicalAgentId&&
     reply.sender.logicalAgentId===message.sender.logicalAgentId&&!reply.inlineCard&&!reply.assistantDailyCard){
   const view=attachmentMessageView(message);
   const name=view?.attachments.length===1&&!view.text.trim()?view.attachments[0]?.name:undefined;
   const text=reply.text?.trim()??'';
   if(name&&text.startsWith('['+name+'](')&&/^\[[^\]\r\n]+\]\((?:<[^<>\r\n]+>|[^()\s]+)\)$/u.test(text)&&
      fileLinkTargets(text,name).size===1){
    previous.message=message;
    continue;
   }
  }
  rows.push({message,workMessage:message});
 }
 return rows;
}
