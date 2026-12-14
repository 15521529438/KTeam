import {groupMentionTargets} from '../protocol/mentions.js';
import {ownerPage} from './room-reads.js';
import type {Upstreams} from '../adapters/upstream.js';
import {KTeamError} from '../errors.js';
import {projectMessage as originalMessage} from './collaboration.js';
import {inlineCardForMessage} from './inline-card-receipts.js';
import {assistantDailyCardForMessage} from './assistant-daily-card-receipts.js';
import type {TeamStore} from './team-store.js';
export const MESSAGE_PAGE_BYTES=384*1024;
const MAX_TAIL_SCAN_PAGES=16;
/** Preserve the original owner IDs/sequence, while duplicate envelope bodies remain on demand. */
export function projectMessage(message:any,store?:TeamStore):any{const {envelope,...result}=originalMessage(message) as any;const assistantDailyCard=store?assistantDailyCardForMessage(store,message):undefined;const inlineCard=store&&!assistantDailyCard?inlineCardForMessage(store,message):undefined;const mentions=groupMentionTargets(message);return {...result,...(mentions.length?{mentions}:{}),...(inlineCard?{inlineCard}:{}),...(assistantDailyCard?{assistantDailyCard}:{})};}
/** Adapt the original bounded read downwards on byte overflow; never retry a mutation. */
export async function conversationPage(upstream:Upstreams,roomId:string,input:{after?:number;before?:number;tail?:boolean;limit?:number}={},store?:TeamStore){
 const selected:any[]=[],limit=Math.max(1,Math.min(100,input.limit??50));
 let before=input.before,fromSequence:number|null=null,toSequence:number|null=null,bytes=0,hasMoreAfter=false;
 // Fill backward pages with chat across a bounded number of owner reads.
 for(let page=1;;page++){
  const source=await ownerPage(upstream,roomId,{...input,before});
  const actual=(source.messages as any[]).sort((a,b)=>a.roomSequence-b.roomSequence);
  const withRecords=store?.messageIdsWithWorkRecords(roomId,
   actual.filter(message=>message.sender?.kind==='agent'&&message.sourceRef?.kind!=='aimp_event').map(message=>message.messageId));
  const scan=input.tail?[...actual].reverse():actual;
  let scanned=0;
  for(const raw of scan){
   if(raw.sourceRef?.kind!=='aimp_event'){
    if(selected.length>=limit)break;
    const message=projectMessage(raw,store);
    if(withRecords?.has(raw.messageId))message.workRecordAvailable=true;
    const count=Buffer.byteLength(JSON.stringify(message));
    if(count>MESSAGE_PAGE_BYTES)throw new KTeamError('conversation_message_too_large',413);
    if(bytes+count>MESSAGE_PAGE_BYTES)break;
    selected.push(message);bytes+=count;
   }
   const sequence=raw.roomSequence;
   fromSequence=fromSequence===null?sequence:Math.min(fromSequence,sequence);
   toSequence=toSequence===null?sequence:Math.max(toSequence,sequence);
   scanned++;
  }
  if(page===1)hasMoreAfter=!!source.hasMoreAfter||!input.tail&&scanned<actual.length;
  const hasMoreBefore=!!source.hasMoreBefore||!!input.tail&&scanned<actual.length;
  if(!input.tail||selected.length>=limit||scanned<actual.length||!hasMoreBefore||page===MAX_TAIL_SCAN_PAGES){
   if(input.tail)selected.reverse();
   return {ok:true,messages:selected,totalMessages:source.totalMessages,fromSequence,toSequence,hasMoreBefore,hasMoreAfter,bytes};
  }
  if(fromSequence===null||before!==undefined&&fromSequence>=before)throw new KTeamError('upstream_response_invalid',502);
  before=fromSequence;
 }
}
