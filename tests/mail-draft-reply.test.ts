import assert from 'node:assert/strict';
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {MailConnectorService} from '../src/service/mail/mail-connector-service.js';
import {MailAccountStore,type MailAccountRecord} from '../src/service/mail/mail-account-store.js';
import {ImapMailReader} from '../src/service/mail/mail-imap-reader.js';
import {OAuthMailReader} from '../src/service/mail/mail-oauth-reader.js';
import {MAIL_MESSAGE_SCHEMA,MAIL_READ_RESULT_SCHEMA} from '../src/service/shared/mail-connectors-ipc-contract.js';
import type {ImapFlow} from 'imapflow';
import {mailReplyDraft} from '../src/protocol/mail-draft.js';
import {privateTempDir} from './helpers/private-temp.js';

test('a selected mail thread saves a draft reply and never sends it',async()=>{
 const root=privateTempDir(join(tmpdir(),'kteam-mail-draft-'));
 const key=randomBytes(32),crypto={isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=>'test',encryptString:(text:string)=>{const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv),bytes=Buffer.concat([cipher.update(text,'utf8'),cipher.final()]);return Buffer.concat([Buffer.from('KTM1'),iv,cipher.getAuthTag(),bytes]);},decryptString:(bytes:Buffer)=>{const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(4,16));decipher.setAuthTag(bytes.subarray(16,32));return Buffer.concat([decipher.update(bytes.subarray(32)),decipher.final()]).toString('utf8');}};
 const store=new MailAccountStore(root,crypto);
 let sends=0,reads=0;
 try{
  const id='a'.repeat(32);
  store.put({id,provider:'imap',email:'fixture@example.invalid',host:'imap.example.invalid',port:993,allowSend:true,smtpHost:'smtp.example.invalid',smtpPort:465,revision:1,auth:{kind:'password',password:'FIXTURE_SECRET'}},0,'user');
  const service=new MailConnectorService({
   store,
   openExternal:async()=>{throw Error('must not open a browser');},
   reader:{
    test:async()=>({ok:true}),
    search:async()=>({messages:[],hasMore:false,coverage:'complete' as const}),
    read:async()=>{reads++;return {id:'msg-1',threadId:'thread-7',subject:'Hello',from:'noreply@example.invalid',replyTo:'Ada <ada@example.invalid>',receivedAt:'2026-12-10T00:00:00.000Z',unread:true,body:'Please reply',truncated:false};},
    close(){},
   },
   sender:{send:async()=>{sends++;throw Error('must not send');},close(){}},
  });
  const draft=await service.draftReply({accountId:id,messageId:'msg-1',text:'Thanks, this stays a draft.'},'agent');
  assert.equal(draft.sent,false);
  assert.equal(draft.outbound,'approval_required');
  assert.equal(draft.threadId,'thread-7');
  assert.deepEqual(draft.to,['ada@example.invalid']);
  assert.equal(draft.subject,'Re: Hello');
  assert.equal(sends,0);
  assert.equal(reads,1);
  await assert.rejects(service.draftReply({accountId:id,messageId:'msg-1',text:'Again',send:true},'agent'),/mail_invalid_input/);
  await assert.rejects(service.send({accountId:id,requestId:'00000000-0000-4000-8000-000000000010',to:draft.to,subject:draft.subject,text:draft.text},'agent'),/mail_send_denied/);
  assert.equal(sends,0);
  assert.equal(mailReplyDraft({id:'msg-1',subject:'Re: Hello',from:'ada@example.invalid'},'Still a draft.').subject,'Re: Hello');
  await assert.rejects(service.draftReply({accountId:id,messageId:'msg-1',text:'   '},'user'),/mail_invalid_input/);
 }finally{rmSync(root,{recursive:true,force:true});}
});

const message={id:'msg-1',from:'Sender <sender@example.invalid>',subject:'Hello',receivedAt:'',unread:false};

test('Reply-To selects only the first valid mailbox and keeps outbound approval',()=>{
 for(const replyTo of ['Team <team@example.invalid>','team@example.invalid, Other <other@example.invalid>',
  'bad, invalid@localhost, "Support, Team" <team@example.invalid>, other@example.invalid']){
  const draft=mailReplyDraft({...message,replyTo},'Thanks');
  assert.deepEqual(draft.to,['team@example.invalid']);
  assert.equal('cc' in draft||'bcc' in draft,false);
  assert.equal(draft.sent,false);
  assert.equal(draft.outbound,'approval_required');
 }
});

test('missing or unusable Reply-To falls back to From and still requires a recipient',()=>{
 assert.deepEqual(mailReplyDraft(message,'Thanks').to,['sender@example.invalid']);
 for(const replyTo of ['', '  ', null, 42, 'invalid, bad@localhost', 'bad\r\nBcc: other@example.invalid']){
  assert.deepEqual(mailReplyDraft({...message,replyTo},'Thanks').to,['sender@example.invalid']);
 }
 assert.throws(()=>mailReplyDraft({...message,from:'bad',replyTo:'bad'},'Thanks'),/mail_invalid_input/);
});

test('mail message schema allows bounded optional Reply-To and rejects unknown fields',()=>{
 assert.deepEqual(MAIL_MESSAGE_SCHEMA.parse(message),message);
 assert.equal(MAIL_MESSAGE_SCHEMA.parse({...message,replyTo:'x'.repeat(1000)}).replyTo?.length,1000);
 assert.equal(MAIL_MESSAGE_SCHEMA.safeParse({...message,replyTo:'x'.repeat(1001)}).success,false);
 assert.equal(MAIL_MESSAGE_SCHEMA.safeParse({...message,replyTo:'a@example.invalid',extra:true}).success,false);
});

const account:MailAccountRecord={id:'b'.repeat(32),provider:'imap',email:'user@example.invalid',host:'imap.example.invalid',port:993,
 allowSend:false,revision:1,auth:{kind:'password',password:'fixture'}};

test('IMAP uses the envelope first and parses the raw Reply-To when absent',async()=>{
 const row={uid:1,internalDate:new Date(),envelope:{replyTo:[{name:'Desk',address:'desk@example.invalid'}]}};
 const reader=new ImapMailReader(()=>({
  on(){},async connect(){},async logout(){},close(){},mailbox:{uidValidity:7,readOnly:true},
  async getMailboxLock(){return {release(){}};},async search(){return [1];},async fetchAll(){return [row];},
  async fetchOne(uid:number){
   const source=Buffer.from((uid===3?'':'Reply-To: raw@example.invalid\r\n')+'\r\nHello');
   return {uid,envelope:uid===1?row.envelope:{},source};
  },
 } as unknown as ImapFlow));
 assert.equal((await reader.search(account,{})).messages[0]?.replyTo,'Desk <desk@example.invalid>');
 assert.equal((await reader.read(account,{messageId:'7:1'})).replyTo,'Desk <desk@example.invalid>');
 assert.equal((await reader.read(account,{messageId:'7:2'})).replyTo,'raw@example.invalid');
 assert.equal('replyTo' in await reader.read(account,{messageId:'7:3'}),false);
});

for(const provider of ['gmail','outlook'] as const){
 test(`${provider} requests and maps Reply-To in search and read`,async()=>{
  const oauth:MailAccountRecord={...account,provider,auth:{kind:'oauth',clientId:'client',refreshToken:'fixture',sendAuthorized:false}};
  const expected='Desk <desk@example.invalid>, second@example.invalid';
  const reader=new OAuthMailReader({fetch:async input=>{
   const url=new URL(String(input)),params=url.searchParams;
   if(url.pathname.endsWith('/token'))return Response.json({access_token:'fixture'});
   const list=url.pathname.endsWith('/messages'),empty=url.pathname.endsWith('/empty');
   if(provider==='gmail'){
    if(list)return Response.json({messages:[{id:'msg-1'}]});
    if(params.get('format')==='metadata')assert.ok(params.getAll('metadataHeaders').includes('Reply-To'));
    else assert.equal(params.get('format'),'full');
    return Response.json({id:'msg-1',payload:{headers:[{name:'rEpLy-To',value:empty?'  ':expected}]}});
   }
   assert.ok(params.get('$select')?.split(',').includes('replyTo'));
   const data={id:'msg-1',replyTo:empty?[]:[{emailAddress:{name:'Desk',address:'desk@example.invalid'}},{emailAddress:{address:'second@example.invalid'}}]};
   return Response.json(list?{value:[data]}:data);
  }});
  const result=await reader.search(oauth,{});
  assert.equal(MAIL_MESSAGE_SCHEMA.parse(result.messages[0]).replyTo,expected);
  const read=await reader.read(oauth,{messageId:'msg-1'});
  assert.equal(MAIL_READ_RESULT_SCHEMA.parse(read).replyTo,expected);
  assert.equal('replyTo' in await reader.read(oauth,{messageId:'empty'}),false);
 });
}
