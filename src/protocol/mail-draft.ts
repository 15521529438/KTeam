import addressParser from 'nodemailer/lib/addressparser';
import {z} from 'zod';
import {KTeamError} from '../errors.js';

const recipient=z.string().email().max(254);
function firstReplyAddress(value:unknown){
 if(typeof value!=='string'||!value.trim()||/[\r\n\u0000]/.test(value))return;
 return addressParser(value,{flatten:true}).find(entry=>recipient.safeParse(entry.address).success)?.address;
}

/** A selected message anchors its thread. The result is a local draft and is never a send. */
export function mailReplyDraft(message:{id?:unknown;threadId?:unknown;from?:unknown;replyTo?:unknown;subject?:unknown},body:unknown){
 if(typeof message.id!=='string'||!message.id||message.id.length>1024)throw new KTeamError('mail_invalid_input');
 if(typeof body!=='string'||!body.trim()||body.length>30000||body.includes('\u0000'))throw new KTeamError('mail_invalid_input');
 const from=typeof message.from==='string'?message.from:'';
 const angled=from.match(/<([^<>\s]+@[^<>\s]+)>/);
 const address=firstReplyAddress(message.replyTo)??(angled?.[1]??from.match(/[^\s<>]+@[^\s<>]+/)?.[0]??'').trim();
 if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)||address.length>254||/[\r\n]/.test(address))throw new KTeamError('mail_invalid_input');
 let subject=(typeof message.subject==='string'?message.subject:'（无主题）').replace(/[\r\n\u0000]/g,' ').trim();
 if(!subject)subject='（无主题）';
 if(!/^re:/i.test(subject))subject=`Re: ${subject}`;
 subject=subject.slice(0,200);
 const threadId=typeof message.threadId==='string'&&message.threadId&&message.threadId.length<=1024?message.threadId:message.id;
 return {threadId,messageId:message.id,to:[address],subject,text:body,sent:false as const,outbound:'approval_required' as const};
}
