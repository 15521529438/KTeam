import type {Message,Room} from './api';
import {messageDisplayText} from '../../../src/protocol/message-attachments';

export const isFollowupSource=(message:Message)=>Boolean(message.roomId&&message.messageId&&!message.assistantDailyCard&&
 !['aimp_event','bot_private_message','bot_question_answer','bot_introduction'].includes(message.sourceRef?.kind)&&
 (message.sender.kind==='user'&&message.sender.userId==='user.local'||message.sender.kind==='agent'&&message.sender.logicalAgentId)&&
 messageDisplayText(message).trim());
const supportsFollowup=(kind:Room['kind'],external:boolean)=>!external&&(kind==='group'||kind==='direct');
export const canFollowMessage=(kind:Room['kind'],message:Message,external=false)=>
 supportsFollowup(kind,external)&&isFollowupSource(message);

// Match a request clause. A discussion of the feature, quoted text or a recipient must stay in chat.
const request=/^(?:请你?|麻烦你?|劳烦你?|我想|我要|希望你|需要你|你)?(?:能不能|能否|可以|能)?(?:帮我(?:们)?|帮忙|替我)?(?:继续|持续|再|主动)?跟进(?:一下|下)?(?:这件事情?|这事)(?:一下|下)?(?:吧|好吗|可以吗|吗|么)?[？?]?$/u;
function isRequest(clause:string){
 const compact=clause.replace(/\s+/gu,'').replace(/^(这件事情?|这事)[,，]?(.*)$/u,'$2$1');
 if(/(?:[吗么][？?]?|[？?])$/u.test(compact)&&!/(?:能否|能不能|可以|能帮|帮我|帮忙|好吗)/u.test(compact))return false;
 return request.test(compact);
}

export function followupRequest(text:string):{goal?:string}|undefined{
 if(!text.includes('跟进'))return;
 const value=text.trim().replace(/[。！!.]+$/u,'');
 if(value.startsWith('/')||/(?:^|[\s,，。！？：:、;；（(「『【\[])[@＠]/u.test(value))return;
 if(isRequest(value))return {};
 // Keep times, amounts and other punctuation in the user's goal intact.
 const matches=[...value.matchAll(/[^，,。；;！!：:\n]+/gu)].filter(match=>isRequest(match[0]));
 if(matches.length!==1)return;
 const clause=matches[0];
 const before=value.slice(0,clause.index).replace(/[，,。；;！!：:\s]+$/u,'');
 const after=value.slice(clause.index+clause[0].length).replace(/^[，,。；;！!：:\s]+/u,'');
 // A restriction on sending is part of the private goal, not a cancellation of follow-up.
 if(/[`“"「>？?]|(?:说|写着|举例|例如|比如|意思是|指令|命令|不要|不用|无需|不必|别)$/u.test(before)||
    /^(?:不要|不用|无需|不必|别|取消|暂停|停止)(?:再?跟进|了|$)|^(?:是什么|什么意思|怎么|为什么|指什么)/u.test(after))return;
 const goal=[before,after].filter(Boolean).join('，');
 return goal?{goal}:{};
}

type Input={text:string;room:Room;messages:Message[];reply?:Message;external?:boolean;hasNewer?:boolean;attachmentCount?:number};
type Command={messageId:string;goal?:string}|{error:string};
export function resolveFollowupCommand({text,room,messages,reply,external=false,hasNewer,attachmentCount}:Input):Command|undefined{
 if(attachmentCount||!supportsFollowup(room.kind,external))return;
 const intent=followupRequest(text);
 if(!intent)return;
 if(intent.goal&&intent.goal.length>240)return {error:'请将跟进目标缩短至 240 字以内，或引用原消息后输入「跟进这件事」。'};
 const eligible=(message:Message)=>message.roomId===room.roomId&&isFollowupSource(message);
 if(reply)return eligible(reply)?{...intent,messageId:reply.messageId}:{error:'这条引用无法跟进，请重新引用本会话的普通消息。'};
 const tail=messages.at(-1);
 if(hasNewer||!tail||tail.roomId!==room.roomId||(room.lastMessage?.roomSequence??0)>tail.roomSequence)
  return {error:'请先引用要跟进的消息，或回到会话底部再试。'};
 for(let i=messages.length-1;i>=0;i--){
  if(eligible(messages[i]))return {...intent,messageId:messages[i].messageId};
 }
 return {error:'请先引用一条可以跟进的普通消息。'};
}
