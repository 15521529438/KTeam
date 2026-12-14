import {fields,KTeamError,record,text} from '../errors.js';
import {maxMessageHtmlArtifacts} from './message-html.js';

export const artifactDownloadRoute='/v1/artifacts/download';
export const artifactLocationRoute='/v1/artifacts/location';
export const maxArtifactDownloadBytes=64*1024*1024;

export type ArtifactDownloadIdentity=
 | {roomId:string;toolCallId:string}
 | {roomId:string;messageId:string;htmlIndex:number}
 | {roomId:string;messageId:string;fileId:string};

export function artifactDownloadIdentity(value:unknown):ArtifactDownloadIdentity{
 const input=record(value);
 const roomId=text(input.roomId,'room_id',256);
 if(Object.hasOwn(input,'toolCallId')){
  fields(input,['roomId','toolCallId']);
  return {roomId,toolCallId:text(input.toolCallId,'tool_call_id',256)};
 }
 if(Object.hasOwn(input,'htmlIndex')){
  fields(input,['roomId','messageId','htmlIndex']);
  const {htmlIndex}=input;
  if(typeof htmlIndex!=='number'||!Number.isSafeInteger(htmlIndex)||htmlIndex<0||htmlIndex>=maxMessageHtmlArtifacts)throw new KTeamError('invalid_html_index');
  return {roomId,messageId:text(input.messageId,'message_id',256),htmlIndex};
 }
 fields(input,['roomId','messageId','fileId']);
 return {roomId,messageId:text(input.messageId,'message_id',256),fileId:text(input.fileId,'file_id',64)};
}
