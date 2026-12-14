import {identityFor} from './assistant-daily-review.js';
import {reminderKey} from './assistant-reminder-policy.js';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {AssistantDailyCard,DailyAttentionState,DailyReplyAction,DailyQuickReply} from '../protocol/assistant-daily-card.js';
import {attentionMessageExcerpt,isDailyReplyHint,needsDailyReplyTarget} from '../protocol/assistant-daily-card.js';
import type {DailyItem} from '../protocol/assistant-daily-types.js';
import {dailySourceKey} from '../protocol/assistant-daily.js';
import {KTeamError} from '../errors.js';
import type {TeamStore} from './team-store.js';
import {changeContactAddress,openingContactAddress,personalizedReply} from './assistant-contact-address.js';
import {dailyReplyKey,dailyReplyReceipt,type PublishedDailyReply} from './assistant-daily-replies.js';
import {upgradeInvitationCard} from './assistant-invitation-card.js';

const key=(messageId:string)=>'assistant-daily-card:'+messageId;
const bodyHash=(body:string)=>createHash('sha256').update(body).digest('hex');
const reviewKey=(id:string)=>'assistant-daily-review:'+id;
const action=z.object({
 messageId:z.string().min(1).max(128),
 itemId:z.string().regex(/^[a-f0-9]{64}$/),
 handled:z.boolean(),
 expectedRevision:z.number().int().nonnegative(),
}).strict();

export function dailyAttentionId(item:DailyItem,roomId?:string){
 if(roomId)return reminderKey(identityFor(roomId,item));
 // Cards already in history use a content fingerprint and retain their original CAS key.
 return bodyHash(JSON.stringify([dailySourceKey(item.source),item.source.revision,item.id,item.messageAttention?.at??item.observedAt,item.messageAttention?.kind,item.messageAttention?.text,item.deadline??null]));
}

export function attentionState(store:TeamStore,id:string):DailyAttentionState{
 return store.state<DailyAttentionState>(reviewKey(id))??{handled:false,revision:0};
}

export function dailyAttentionHandled(store:TeamStore,item:DailyItem,roomId:string|undefined){
 if(!item.messageAttention)return false;
 if(attentionState(store,dailyAttentionId(item,roomId)).handled||attentionState(store,dailyAttentionId(item)).handled)return true;
 // A reply discharges the communication request only. A deferred decision or a deliverable
 // stays visible until it is handled or its own completion condition is met.
 if(!['reply','invitation'].includes(item.messageAttention.kind))return false;
 const key=dailyReplyKey(item);
 return !!roomId&&!!key&&dailyReplyReceipt(store,roomId,{key})?.status==='sent';
}

export function setAssistantDailyAttention(store:TeamStore,identity:{roomId:string;botId:string},raw:unknown){
 const parsed=action.safeParse(raw);
 if(!parsed.success)throw new KTeamError('invalid_input',400);
 const {messageId,itemId,handled,expectedRevision}=parsed.data;
 const receipt=store.state<Receipt>(key(messageId));
 if(!receipt||receipt.roomId!==identity.roomId||receipt.botId!==identity.botId||
  !receipt.card.brief?.attention.some(row=>row.id===itemId))throw new KTeamError('daily_attention_not_found',404);
 const current=attentionState(store,itemId);
 if(current.handled===handled)return {ok:true,state:current};
 if(current.revision!==expectedRevision)return {ok:true,state:current,conflict:true};
 const state={handled,revision:current.revision+1};
 store.setState(reviewKey(itemId),state);
 return {ok:true,state};
}

export type MessageOrigin={sourceKey:string;revision:string;groupId:string;messageId:string;at:number;excerpt:string};
export type PublishedBriefCard=AssistantDailyCard&{originals?:Record<string,MessageOrigin>};
export function messageOrigin(item:DailyItem):MessageOrigin|undefined{
 const attention=item.messageAttention;
 if(item.source.kind!=='yzj-message'||!attention||item.originalMessage?.truncated===false||attention.text.length<180)return;
 const groupId=item.originalMessage?.groupId??item.replyTarget?.id,messageId=item.originalMessage?.messageId??item.originalId;
 if(groupId&&messageId)return {sourceKey:dailySourceKey(item.source),revision:item.source.revision,groupId,messageId,at:attention.at,excerpt:attention.text};
}
function legacyLongMessage(row:NonNullable<AssistantDailyCard['brief']>['attention'][number]){
 // Rendering a legacy excerpt trims a trailing normalized space at the 180-unit boundary.
 const length=row.detail.match(/^云之家(?:单聊|群消息)? · [^·]+ · ([\s\S]+)$/u)?.[1]?.length;
 return length===180||length===179;
}
type Receipt={originals?:Record<string,MessageOrigin>;replyFormat?:1;roomId:string;botId:string;taskRef:string;bodyHash:string;card:AssistantDailyCard};

export function legacyReplyCard(store:TeamStore,identity:{roomId:string;botId:string},messageId:string){
 const receipt=store.state<Receipt>(key(messageId));
 if(!receipt||receipt.roomId!==identity.roomId||receipt.botId!==identity.botId||receipt.replyFormat)
  throw new KTeamError('daily_reply_changed',409);
 return receipt;
}

function visibleReply(store:TeamStore,roomId:string,base:DailyQuickReply){
 let reply=personalizedReply(store,roomId,base);
 const state=dailyReplyReceipt(store,roomId,reply);
 // Recover a previously missed salutation from the owner's confirmed edit, preserving later changes and forgets.
 if(state?.status==='sent'&&reply.address?.revision===0&&!base.choices.includes(state.text)){
  const nickname=openingContactAddress(state.text,reply.address.name);
  if(nickname&&nickname!==reply.address.name)reply=changeContactAddress(store,roomId,base,nickname,0).reply;
 }
 return state?{...reply,receipt:state}:reply;
}

export function restoreLegacyDailyReplies(store:TeamStore,identity:{roomId:string;botId:string},messageId:string,offers:Map<string,DailyQuickReply>){
 return store.transaction(()=>{
  const receipt=legacyReplyCard(store,identity,messageId);
  const brief=receipt.card.brief;
  if(!brief)return {replies:{}};
  let changed=false;
  const replies:Record<string,DailyQuickReply>={};
  const attention=brief.attention.map(row=>{
   const added=needsDailyReplyTarget(row)?offers.get(row.id):undefined;
   const reply=row.reply??added;
   if(!reply)return row;
   replies[row.id]=visibleReply(store,identity.roomId,reply);
   if(!added)return row;
   changed=true;
   return {...row,reply:added,next:row.next.filter(value=>!isDailyReplyHint(value))};
  });
  if(changed)store.setState(key(messageId),{...receipt,card:{...receipt.card,brief:{...brief,attention}}});
  return {replies};
 });
}

/** Cached messages keep their original sequence when local reply state changes. */
export function cachedDailyCardUpdates(store:TeamStore,roomId:string,messageIds:Iterable<string>){
 const replyReceipts:Record<string,NonNullable<DailyQuickReply['receipt']>>={};
 const attentionStates:Record<string,DailyAttentionState>={};
 for(const messageId of messageIds){
  const stored=store.state<Receipt>(key(messageId));
  if(stored?.roomId!==roomId||!stored.card.brief)continue;
  for(const row of stored.card.brief.attention){
   const state=attentionState(store,row.id);
   if(state.revision>0)attentionStates[row.id]=state;
  }
  for(const {reply} of [...stored.card.brief.attention,...stored.card.brief.agenda]){
   if(!reply||replyReceipts[reply.key])continue;
   const receipt=dailyReplyReceipt(store,roomId,reply);
   if(receipt)replyReceipts[reply.key]=receipt;
  }
 }
 return {...(Object.keys(replyReceipts).length?{replyReceipts}:{}),...(Object.keys(attentionStates).length?{attentionStates}:{})};
}

export function publishedDailyReply(store:TeamStore,identity:{roomId:string;botId:string},input:Pick<DailyReplyAction,'itemId'|'messageId'>){
 const receipt=store.state<Receipt>(key(input.messageId));
 if(receipt?.roomId!==identity.roomId||receipt.botId!==identity.botId)throw new KTeamError('daily_reply_changed',409);
 const brief=receipt.card.brief;
 const attention=brief?.attention.find(row=>row.reply?.itemId===input.itemId);
 const reply:PublishedDailyReply|undefined=attention?.reply??brief?.agenda.find(row=>row.reply?.itemId===input.itemId)?.reply;
 if(!reply)throw new KTeamError('daily_reply_changed',409);
 return {reply,attentionId:attention?.id};
}

export function publishedMessageOrigin(store:TeamStore,identity:{roomId:string;botId:string},messageId:string,rowId:string){
 const receipt=store.state<Receipt>(key(messageId));
 const row=receipt?.card.brief?.attention.find(entry=>entry.id===rowId);
 if(receipt?.roomId!==identity.roomId||receipt.botId!==identity.botId||!row||!(row.expandable??legacyLongMessage(row)))throw new KTeamError('daily_original_unavailable',404);
 return receipt.originals?.[rowId];
}

// Once an older card has been verified, retain its locator beyond the rolling source scan.
export function rememberMessageOrigin(store:TeamStore,messageId:string,rowId:string,origin:MessageOrigin){
 store.transaction(()=>{
  const receipt=store.state<Receipt>(key(messageId));
  if(receipt&&!receipt.originals?.[rowId])store.setState(key(messageId),{...receipt,originals:{...receipt.originals,[rowId]:origin}});
 });
}

export function rememberAssistantDailyCard(store:TeamStore,messageId:string,roomId:string,botId:string,taskRef:string,body:string,{originals,...card}:PublishedBriefCard){
 const receipt:Receipt={originals,replyFormat:1,roomId,botId,taskRef,bodyHash:bodyHash(body),card};
 store.stateOnce(key(messageId),receipt);
}

function verifiedCardReceipt(store:TeamStore,message:any){
 if(message.sender?.kind!=='agent'||message.sourceRef?.kind!=='aimp_reply'||typeof message.text!=='string'||typeof message.messageId!=='string')return;
 const receipt=store.state<Receipt>(key(message.messageId));
 if(receipt&&receipt.roomId===message.roomId&&receipt.botId===message.sender.logicalAgentId
  &&receipt.taskRef===message.sourceRef.taskRef&&receipt.bodyHash===bodyHash(message.text))return receipt;
}

export function dailySidebarPreview(store:TeamStore,message:Record<string,unknown>){
 const brief=verifiedCardReceipt(store,message)?.card.brief;
 const attention=brief?.attention[0];
 if(attention)return [attention.title,attentionMessageExcerpt(attention)].filter(Boolean).join('：');
 const agenda=brief?.agenda[0];
 if(agenda)return [agenda.start,agenda.title].filter(Boolean).join(' ');
 if(brief?.notes[0])return brief.notes[0].title;
 // Older notices can contain only the published Markdown body.
 if(typeof message.threadId!=='string'||!/^assistant-daily-[a-f0-9]{24}$/u.test(message.threadId)||
    (message.sender as any)?.kind!=='agent'||(message.sourceRef as any)?.kind!=='aimp_reply'||typeof message.text!=='string')return;
 const entry=/^\*\*消息里需要关注的事项\*\*\n+\*\*(?:对方找我 · |我催办 · )?[^·\n]+ · (.+?)\*\*\n+[^\n]+\n+消息要点「([^\n]*)」(?:\n|$)/u.exec(message.text);
 if(entry)return (entry[1]+'：'+entry[2]).replace(/\\([\\\x60*_{}\[\]()#!|~])/gu,'$1');
}

export function assistantDailyCardForMessage(store:TeamStore,message:any):AssistantDailyCard|undefined{
 const receipt=verifiedCardReceipt(store,message);
 if(receipt){
  const card=upgradeInvitationCard(receipt.card,Date.parse(message.createdAt))??receipt.card;
  const withReply=<T extends {reply?:DailyQuickReply}>(item:T):T=>{
   if(!item.reply)return item;
   return {...item,reply:visibleReply(store,receipt.roomId,item.reply)};
  };
  const recent=Date.parse(message.createdAt)>=Date.now()-86400000;
  const restoreReplies=!receipt.replyFormat&&recent&&card.brief?.attention.some(needsDailyReplyTarget);
  return card.brief?{...card,...(restoreReplies?{restoreReplies:true}:{}),brief:{...card.brief,
   agenda:card.brief.agenda.map(withReply),
   attention:card.brief.attention.map(item=>({...withReply(item),expandable:item.expandable??legacyLongMessage(item),state:attentionState(store,item.id)})),
  }}:card;
 }
}
