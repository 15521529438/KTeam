import addressParser from 'nodemailer/lib/addressparser';
import {z} from 'zod';
import {KTeamError} from '../errors.js';
import {mailReplySourceHint} from './mail-approval-front.js';

const recipient=z.string().email().max(254);
function firstReplyAddress(value:unknown){
 if(typeof value!=='string'||!value.trim()||/[\r\n\u0000]/.test(value))return;
 return addressParser(value,{flatten:true}).find(entry=>recipient.safeParse(entry.address).success)?.address;
}

/** A selected message anchors its thread. The result is a local draft and is never a send. */
export function mailReplyDraft(message:{id?:unknown;threadId?:unknown;from?:unknown;replyTo?:unknown;subject?:unknown},body:unknown):{threadId:string;messageId:string;to:string[];subject:string;text:string;sent:false;outbound:'approval_required';recipientSource?:'reply-to';originalFrom?:string;summary?:string}{
 if(typeof message.id!=='string'||!message.id||message.id.length>1024)throw new KTeamError('mail_invalid_input');
 if(typeof body!=='string'||!body.trim()||body.length>30000||body.includes('\u0000'))throw new KTeamError('mail_invalid_input');
 const from=typeof message.from==='string'?message.from:'';
 const angled=from.match(/<([^<>\s]+@[^<>\s]+)>/);
 const fromAddress=(angled?.[1]??from.match(/[^\s<>]+@[^\s<>]+/)?.[0]??'').trim();
 const reply=firstReplyAddress(message.replyTo);
 const address=reply??fromAddress;
 if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)||address.length>254||/[\r\n]/.test(address))throw new KTeamError('mail_invalid_input');
 let subject=(typeof message.subject==='string'?message.subject:'（无主题）').replace(/[\r\n\u0000]/g,' ').trim();
 if(!subject)subject='（无主题）';
 if(!/^re:/i.test(subject))subject=`Re: ${subject}`;
 subject=subject.slice(0,200);
 const threadId=typeof message.threadId==='string'&&message.threadId&&message.threadId.length<=1024?message.threadId:message.id;
 const note=reply&&fromAddress&&reply.toLowerCase()!==fromAddress.toLowerCase()&&recipient.safeParse(fromAddress).success?{recipientSource:'reply-to' as const,originalFrom:fromAddress}:{};
 const draft={threadId,messageId:message.id,to:[address],subject,text:body,sent:false as const,outbound:'approval_required' as const,...note};
 const summary=mailReplySourceHint(draft);
 return summary?{...draft,summary}:draft;
}
