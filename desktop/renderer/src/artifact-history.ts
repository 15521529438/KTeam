import {attachmentMessageView} from '../../../src/protocol/message-attachments';
import {messageHtmlArtifacts} from '../../../src/protocol/message-html';
import type {Message} from './api';

export type GeneratedIdentity={roomId:string;toolCallId:string;review?:boolean};
export type AttachmentIdentity={roomId:string;messageId:string;fileId:string;name:string;extension:string};
export type MessageHtmlIdentity={roomId:string;messageId:string;htmlIndex:number};
export type Identity=GeneratedIdentity|AttachmentIdentity|MessageHtmlIdentity;
type Receipt={id:string;botId:string;state:string;file:{roomId:string;name:string;htmlSeries?:string;sha256?:string;savedAt?:number}};
export type ArtifactJob={roomId:string;generatedFiles?:Receipt[];results?:{botId:string;messageId?:string}[]};
type Version={identity:Identity;series:string;order:number;copy?:AttachmentIdentity};
export const artifactKey=(id:Identity)=>JSON.stringify([id.roomId,...('toolCallId' in id?['receipt',id.toolCallId]:
 'fileId' in id?['file',id.messageId,id.fileId]:['html',id.messageId,id.htmlIndex])]);

function messageVersions(roomId:string,messages:Message[]){
 const rows:Version[]=[];
 for(const message of messages){
  const {sender,messageId,roomSequence}=message;
  if(message.roomId!==roomId||!messageId||!Number.isSafeInteger(roomSequence)||roomSequence<1)continue;
  const author=sender.kind==='agent'?sender.logicalAgentId:sender.kind==='user'?sender.userId:undefined;
  if(!author?.trim())continue;
  const series=(name:string)=>JSON.stringify([sender.kind,author,name.normalize('NFC')]);
  for(const file of attachmentMessageView(message)?.attachments??[]){
   if(file.extension!=='html')continue;
   rows.push({identity:{roomId,messageId,fileId:file.fileId,name:file.name,extension:file.extension},series:series(file.name),order:roomSequence});
  }
  for(const page of messageHtmlArtifacts(message)){
   // The fallback name is just a position within a single response.
   if(/^KTeam-[1-6]\.html$/.test(page.name))continue;
   rows.push({identity:{roomId,messageId,htmlIndex:page.index},series:series(page.name),order:roomSequence});
  }
 }
 return rows;
}

function receiptVersions(roomId:string,messages:Message[],jobs:ArtifactJob[]){
 const rows:Version[]=[];
 for(const job of jobs){
  if(job.roomId!==roomId)continue;
  for(const {id,botId,state,file} of job.generatedFiles??[]){
   if(!id||!botId||state!=='completed'||file?.roomId!==roomId||!file.htmlSeries||!file.savedAt||!file.sha256)continue;
   const reply=job.results?.find(result=>result.botId===botId)?.messageId;
   let copy:AttachmentIdentity|undefined;
   if(reply)for(const message of messages){
    if(message.roomId!==roomId||message.artifactReplyMessageId!==reply||
     message.sender.kind!=='agent'||message.sender.logicalAgentId!==botId)continue;
    const published=attachmentMessageView(message)?.attachments.find(item=>item.name===file.name&&item.extension==='html'&&item.sha256===file.sha256);
    if(published){copy={roomId,messageId:message.messageId,fileId:published.fileId,name:file.name,extension:'html'};break;}
   }
   rows.push({identity:{roomId,toolCallId:id},order:file.savedAt,series:JSON.stringify([botId,file.htmlSeries]),copy});
  }
 }
 return rows;
}

/** Display only. Both panes still resolve each selected identity through the host. */
export function htmlVersions(initial:Identity,messages:Message[],jobs:ArtifactJob[]){
 if('toolCallId' in initial&&initial.review)return [];
 const rows='toolCallId' in initial?receiptVersions(initial.roomId,messages,jobs):messageVersions(initial.roomId,messages);
 const unique=new Map(rows.map(row=>[artifactKey(row.identity),row]));
 const origin=unique.get(artifactKey(initial));
 if(!origin)return [];
 return [...unique.values()].filter(row=>row.series===origin.series).sort((a,b)=>a.order-b.order);
}
