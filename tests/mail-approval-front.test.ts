import {test} from 'node:test';
import assert from 'node:assert/strict';
import {redactSecrets} from '../runtime-core/src/shared/stream-safety/redact.js';
import {MAIL_BODY_PREVIEW_CHARS,MAIL_BODY_PREVIEW_LINES,mailApprovalDisplayInput,mailApprovalFront,mailApprovalVisibleBody,mailReplySourceHint} from '../src/protocol/mail-approval-front.js';

const accountId='a'.repeat(32);
const requestId='00000000-0000-4000-8000-000000000001';

test('both send approvals list recipients, subject and body from the redacted display only',()=>{
 const secret='sk-ant-'+'a'.repeat(20);
 const raw={accountId,requestId,to:['one@example.test','two@example.test'],subject:'周报',text:`请查收 ${secret}`,password:'s3cret-value',note:'HIDDEN_NOTE'};
 const display=redactSecrets(JSON.stringify(raw,null,2)).text;
 assert.equal(display.includes(secret),false);
 assert.equal(display.includes('s3cret-value'),false);
 const front=mailApprovalFront('send_connected_mail',display);
 assert.ok(front);
 assert.deepEqual(front.recipients,['one@example.test','two@example.test']);
 assert.equal(front.subject,'周报');
 assert.match(front.body,/请查收/);
 assert.match(front.body,/<redacted>/);
 assert.equal(front.body.includes(secret),false);
 assert.equal(JSON.stringify(front).includes('s3cret-value'),false);
 assert.equal(JSON.stringify(front).includes('HIDDEN_NOTE'),false);
 assert.equal(JSON.stringify(front).includes(requestId),false);
 assert.equal(JSON.stringify(front).includes(accountId),false);
 assert.equal(raw.text.includes(secret),true);

 const legacy=mailApprovalFront('send_mail',JSON.stringify({
  accountId:'legacy-account',to:'"Li, Wei" <wei@example.test>; other@example.test',subject:'旧通道',body:'可见正文',text:'HIDDEN_TEXT',password:'SECRET_PASSWORD',
 }));
 assert.ok(legacy);
 assert.deepEqual(legacy.recipients,['"Li, Wei" <wei@example.test>','other@example.test']);
 assert.equal(legacy.subject,'旧通道');
 assert.equal(legacy.body,'可见正文');
 assert.equal(JSON.stringify(legacy).includes('HIDDEN_TEXT'),false);
 assert.equal(JSON.stringify(legacy).includes('SECRET_PASSWORD'),false);
 assert.equal(JSON.stringify(legacy).includes('legacy-account'),false);

 const swapped=mailApprovalFront('send_connected_mail',JSON.stringify({to:['a@example.test'],subject:'S',text:'VISIBLE',body:'HIDDEN_BODY'}));
 assert.equal(swapped?.body,'VISIBLE');
 assert.equal(JSON.stringify(swapped).includes('HIDDEN_BODY'),false);
});

test('a long mail body stays collapsed until it is expanded, and a short body is already complete',()=>{
 const start='BODY_START';
 const end='BODY_END';
 const text=start+'文'.repeat(30000-start.length-end.length)+end;
 assert.equal(text.length,30000);
 const connected=mailApprovalFront('send_connected_mail',JSON.stringify({to:['a@example.test'],subject:'长信',text}));
 assert.ok(connected);
 assert.equal(connected.expandable,true);
 assert.equal(connected.body,text);
 assert.equal(connected.preview.startsWith(start),true);
 assert.equal(connected.preview.includes(end),false);
 assert.equal(connected.preview.length<=MAIL_BODY_PREVIEW_CHARS,true);
 assert.equal(mailApprovalVisibleBody(connected,false),connected.preview);
 assert.equal(mailApprovalVisibleBody(connected,true),text);

 const legacyBody='L'.repeat(32000);
 const legacy=mailApprovalFront('send_mail',JSON.stringify({to:'a@example.test',subject:'旧长信',body:legacyBody}));
 assert.equal(legacy?.body,legacyBody);
 assert.equal(legacy?.expandable,true);
 assert.equal(mailApprovalVisibleBody(legacy!,true),legacyBody);

 const exact='e'.repeat(MAIL_BODY_PREVIEW_CHARS);
 assert.equal(mailApprovalFront('send_mail',JSON.stringify({to:'a@example.test',subject:'S',body:exact}))?.expandable,false);
 const longer=exact+'Z';
 const cut=mailApprovalFront('send_mail',JSON.stringify({to:'a@example.test',subject:'S',body:longer}));
 assert.equal(cut?.expandable,true);
 assert.equal(cut?.preview,exact);
 assert.equal(cut?.preview.includes('Z'),false);

 const lines=Array.from({length:MAIL_BODY_PREVIEW_LINES+1},(_,index)=>`line-${index}`);
 const wrapped=mailApprovalFront('send_mail',JSON.stringify({to:'a@example.test',subject:'S',body:lines.join('\n')}));
 assert.equal(wrapped?.expandable,true);
 assert.equal(wrapped?.preview,lines.slice(0,MAIL_BODY_PREVIEW_LINES).join('\n'));
 assert.equal(wrapped?.preview.includes('line-'+MAIL_BODY_PREVIEW_LINES),false);
 const fitted=Array.from({length:MAIL_BODY_PREVIEW_LINES},(_,index)=>`row-${index}`).join('\n');
 assert.equal(mailApprovalFront('send_mail',JSON.stringify({to:'a@example.test',subject:'S',body:fitted}))?.expandable,false);
 assert.equal(mailApprovalFront('send_connected_mail',JSON.stringify({to:['a@example.test'],subject:'',text:''}))?.body,'');
});

test('mail front refuses the wrong tool, a partial recipient list, and parameters that are not the redacted display',()=>{
 const twenty=Array.from({length:20},(_,index)=>`p${index}@example.test`);
 assert.equal(mailApprovalFront('send_connected_mail',JSON.stringify({to:twenty,subject:'S',text:'正文'}))?.recipients.length,20);
 assert.equal(mailApprovalFront('send_connected_mail',JSON.stringify({to:[...twenty,'extra@example.test'],subject:'S',text:'正文'})),undefined);
 assert.equal(mailApprovalFront('send_mail',JSON.stringify({to:twenty.join(', '),subject:'S',body:'正文'}))?.recipients.length,20);
 assert.equal(mailApprovalFront('send_mail',JSON.stringify({to:[...twenty,'extra@example.test'].join(','),subject:'S',body:'正文'})),undefined);
 assert.equal(mailApprovalFront('send_connected_mail',JSON.stringify({to:['a@example.test'],subject:'S',text:'x'.repeat(30001)})),undefined);
 assert.equal(mailApprovalFront('send_mail',JSON.stringify({to:'a@example.test',subject:'S',body:'x'.repeat(32001)})),undefined);
 assert.equal(mailApprovalFront('send_connected_mail',JSON.stringify({to:['a@example.test'],subject:'有换行\n',text:'正文'})),undefined);
 assert.equal(mailApprovalFront('send_mail',JSON.stringify({to:'a@example.test',subject:'S',body:'含\0空'})),undefined);
 assert.equal(mailApprovalFront('draft_mail_reply',JSON.stringify({to:['a@example.test'],subject:'S',text:'草稿'})),undefined);
 assert.equal(mailApprovalFront('send_connected_mail',JSON.stringify({to:['a@example.test'],subject:'S',body:'只有错误字段'})),undefined);
 assert.equal(mailApprovalFront('send_mail',JSON.stringify({to:'a@example.test',subject:'S',text:'只有错误字段'})),undefined);
 for(const display of ['', 'not json', 'null', '[]', '"正文"'])assert.equal(mailApprovalFront('send_mail',display),undefined);
 assert.equal(mailApprovalFront('bash',JSON.stringify({to:['a@example.test'],subject:'S',text:'正文'})),undefined);
});

test('Reply-To source is shown only when the selected mailbox differs from From',()=>{
 const different=mailApprovalFront('send_connected_mail',JSON.stringify({to:['ada@example.test'],subject:'Re: Hello',text:'Thanks',recipientSource:'reply-to',originalFrom:'noreply@example.test'}));
 assert.deepEqual(different?.recipients,['ada@example.test']);
 assert.equal(different?.recipientSource,'reply-to');
 assert.equal(different?.originalFrom,'noreply@example.test');
 assert.equal(mailReplySourceHint({to:['ada@example.test'],recipientSource:'reply-to',originalFrom:'noreply@example.test'}),'收件人来自 Reply-To，原发件人 From：noreply@example.test');
 for(const originalFrom of ['ada@example.test','ADA@example.test']){
  const same=mailApprovalFront('send_connected_mail',JSON.stringify({to:['"Ada" <Ada@example.test>'],subject:'S',text:'正文',recipientSource:'reply-to',originalFrom}));
  assert.deepEqual(same?.recipients,['"Ada" <Ada@example.test>']);
  assert.equal(same?.recipientSource,undefined);
  assert.equal(JSON.stringify(same).includes('reply-to'),false);
 }
 assert.equal(mailApprovalFront('send_connected_mail',JSON.stringify({to:['ada@example.test'],subject:'S',text:'正文'}))?.recipientSource,undefined);
 assert.equal(mailApprovalFront('send_mail',JSON.stringify({to:'ada@example.test',subject:'S',body:'正文'}))?.recipientSource,undefined);
 for(const originalFrom of ['bad\r\nBcc: x@example.test','x'.repeat(255),'not-an-email']){
  const front=mailApprovalFront('send_connected_mail',JSON.stringify({to:['ada@example.test'],subject:'S',text:'正文',recipientSource:'reply-to',originalFrom}));
  assert.equal(front?.recipients?.[0],'ada@example.test');
  assert.equal(front?.recipientSource,undefined);
  assert.equal(JSON.stringify(front).includes('Bcc'),false);
 }
 const injected=mailApprovalFront('send_connected_mail',JSON.stringify({to:['ada@example.test'],subject:'S',text:'正文',recipientSource:'reply-to\r\nBcc: x@example.test',originalFrom:'noreply@example.test'}));
 assert.equal(injected?.recipientSource,undefined);
 assert.equal(JSON.stringify(injected).includes('Bcc'),false);
 const hostile={to:['ada@example.test'],subject:'S',text:'正文',recipientSource:'reply-to',originalFrom:'bad\r\nBcc: x@example.test'};
 assert.equal('recipientSource' in mailApprovalDisplayInput(hostile,undefined),false);
 assert.equal(JSON.stringify(mailApprovalDisplayInput(hostile,undefined)).includes('Bcc'),false);
 const trusted=mailApprovalDisplayInput(hostile,{recipientSource:'reply-to',originalFrom:'noreply@example.test'});
 assert.equal(trusted.originalFrom,'noreply@example.test');
 assert.equal(JSON.stringify(trusted).includes('Bcc'),false);
 assert.equal(mailApprovalDisplayInput({to:['Ada@example.test']},{recipientSource:'reply-to',originalFrom:'ada@example.test'}).recipientSource,undefined);
 assert.equal(mailApprovalDisplayInput({to:['ada@example.test']},{recipientSource:'reply-to',originalFrom:'bad\r\nBcc: x@example.test'}).recipientSource,undefined);
});
