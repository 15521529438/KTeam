import {mkdirSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {privateTempDir as mkdtempSync} from './helpers/private-temp.js';
import {TeamStore} from '../src/service/team-store.js';
import {ToolApprovals} from '../src/service/tool-approvals.js';
import {mobileApprovalCard} from '../src/protocol/mobile-approval-card.js';
import {mailApprovalFront} from '../src/protocol/mail-approval-front.js';

const accountId='a'.repeat(32);
const secret='sk-ant-'+'b'.repeat(24);

async function fixture(){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'kteam-mail-approval-')));
 const config=join(root,'config');
 mkdirSync(config);
 const previous=process.env.KTEAM_MODEL_CONFIG_DIR;
 process.env.KTEAM_MODEL_CONFIG_DIR=config;
 const store=new TeamStore(root);
 const approvals=new ToolApprovals(store);
 approvals.setMailAuthority(async id=>id===accountId?{revision:3,verifiedAt:9,email:'sender@example.test'}:undefined);
 const controller=new AbortController();
 return {root,store,approvals,controller,close(){
  controller.abort();
  approvals.close();
  store.close();
  if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;
  else process.env.KTEAM_MODEL_CONFIG_DIR=previous;
  rmSync(root,{recursive:true,force:true});
 }};
}

async function listed(approvals:ToolApprovals,jobId:string){
 const until=Date.now()+5000;
 for(;;){
  const row=approvals.list().find(item=>item.jobId===jobId);
  if(row)return row;
  if(Date.now()>until)throw Error('expected approval');
  await new Promise(resolve=>setTimeout(resolve,5));
 }
}

test('showing a connected send still requires one approval and execution checks the approved recipients, subject and text',async()=>{
 const f=await fixture();
 try{
  const text=`请发送 ${secret}`;
  const payload={accountId,requestId:'00000000-0000-4000-8000-000000000010',to:['one@example.test','two@example.test'],subject:'需要确认的主题',text};
  let settled=false;
  const pending=f.approvals.ask({roomId:'room',botId:'bot',jobId:'connected',cwd:f.root},'send_connected_mail',payload,f.controller.signal,async()=>{}).then(value=>{settled=true;return value;});
  const row=await listed(f.approvals,'connected');
  assert.equal(settled,false);
  assert.equal(row.canAlways,false);
  const stored=f.store.operation(row.id);
  assert.equal(stored.input.text,text);
  const front=mailApprovalFront(row.toolName,row.display);
  assert.ok(front);
  assert.deepEqual([...front.recipients],payload.to);
  assert.equal(front.subject,payload.subject);
  assert.equal(front.body.includes(secret),false);
  assert.match(front.body,/<redacted>/);
  assert.equal(stored.input.text,text);
  const card=mobileApprovalCard(row);
  assert.deepEqual(card.decisions,['deny','allow_once']);
  assert.equal(card.parameters,row.display);
  assert.equal(JSON.stringify(card).includes('allow_always'),false);
  assert.equal(card.parameters.includes(secret),false);
  await assert.rejects(f.approvals.assertMailExecution('connected',payload),/tool_approval_changed/);
  await assert.rejects(f.approvals.decide({id:row.id,expectedHash:row.hash,decision:'allow_always'}),/tool_permission_once_required/);
  assert.equal(f.approvals.permissions.list().length,0);
  assert.equal(f.store.operation(row.id).status,'pending');
  assert.equal(f.store.operation(row.id).input.text,text);
  assert.equal((await f.approvals.decide({id:row.id,expectedHash:row.hash,decision:'allow_once'})).status,'allowed');
  assert.equal(await pending,true);
  assert.equal(f.approvals.permissions.list().length,0);
  assert.equal(f.store.operation(row.id).input.text,text);
  await f.approvals.assertMailExecution('connected',payload);
  await assert.rejects(f.approvals.assertMailExecution('connected',{...payload,text:text+' '}),/tool_approval_changed/);
  await assert.rejects(f.approvals.assertMailExecution('connected',{...payload,subject:'另一主题'}),/tool_approval_changed/);
  await assert.rejects(f.approvals.assertMailExecution('connected',{...payload,to:['one@example.test']}),/tool_approval_changed/);
  let again=false;
  const second=f.approvals.ask({roomId:'room',botId:'bot',jobId:'connected-again',cwd:f.root},'send_connected_mail',payload,f.controller.signal,async()=>{}).then(value=>{again=true;return value;});
  const next=await listed(f.approvals,'connected-again');
  assert.equal(again,false);
  assert.equal(next.canAlways,false);
  await f.approvals.decide({id:next.id,expectedHash:next.hash,decision:'deny'});
  assert.equal(await second,false);
  assert.equal(f.approvals.permissions.list().length,0);
  assert.equal(f.store.operation(row.id).input.text,text);
 }finally{f.close();}
});

test('legacy send_mail still needs a fresh approval and its card reads the redacted body that will not be rewritten',async()=>{
 const f=await fixture();
 try{
  const body=`旧通道 ${secret}`;
  const payload={accountId:'legacy',to:'one@example.test, two@example.test',subject:'旧主题',body};
  let settled=false;
  const pending=f.approvals.ask({roomId:'room',botId:'bot',jobId:'legacy',cwd:f.root},'send_mail',payload,f.controller.signal,async()=>{}).then(value=>{settled=true;return value;});
  const row=await listed(f.approvals,'legacy');
  assert.equal(settled,false);
  assert.equal(row.canAlways,false);
  assert.equal(f.store.operation(row.id).input.body,body);
  const front=mailApprovalFront(row.toolName,row.display);
  assert.deepEqual(front?.recipients,['one@example.test','two@example.test']);
  assert.equal(front?.subject,'旧主题');
  assert.equal(front?.body.includes(secret),false);
  assert.match(String(front?.body),/<redacted>/);
  assert.equal(mobileApprovalCard(row).parameters,row.display);
  assert.deepEqual(mobileApprovalCard(row).decisions,['deny','allow_once']);
  await assert.rejects(f.approvals.decide({id:row.id,expectedHash:row.hash,decision:'allow_always'}),/tool_permission_once_required/);
  assert.equal(f.approvals.permissions.list().length,0);
  assert.equal(f.store.operation(row.id).input.body,body);
  await f.approvals.decide({id:row.id,expectedHash:row.hash,decision:'deny'});
  assert.equal(await pending,false);
  assert.equal(f.store.operation(row.id).input.body,body);
  assert.equal(f.approvals.permissions.list().length,0);
 }finally{f.close();}
});

test('a saved Reply-To note is shown on the approval front and a model-supplied label is not',async()=>{
 const f=await fixture();
 try{
  const text='Thanks';
  const payload={accountId,requestId:'00000000-0000-4000-8000-000000000020',to:['ada@example.test'],subject:'Re: Hello',text,recipientSource:'reply-to',originalFrom:'evil\r\nBcc: x@example.test'};
  f.approvals.setMailReplyNote(()=>({recipientSource:'reply-to',originalFrom:'noreply@example.test'}));
  let settled=false;
  const pending=f.approvals.ask({roomId:'room',botId:'bot',jobId:'reply-note',cwd:f.root},'send_connected_mail',payload,f.controller.signal,async()=>{}).then(value=>{settled=true;return value;});
  const row=await listed(f.approvals,'reply-note');
  assert.equal(settled,false);
  const front=mailApprovalFront(row.toolName,row.display);
  assert.deepEqual(front?.recipients,['ada@example.test']);
  assert.equal(front?.recipientSource,'reply-to');
  assert.equal(front?.originalFrom,'noreply@example.test');
  assert.equal(row.display.includes('evil'),false);
  assert.equal(row.display.includes('Bcc'),false);
  assert.equal(f.store.operation(row.id).input.text,text);
  assert.deepEqual(f.store.operation(row.id).input.to,payload.to);
  assert.equal((await f.approvals.decide({id:row.id,expectedHash:row.hash,decision:'allow_once'})).status,'allowed');
  assert.equal(await pending,true);
  await f.approvals.assertMailExecution('reply-note',{accountId,requestId:payload.requestId,to:payload.to,subject:payload.subject,text});

  f.approvals.setMailReplyNote(()=>undefined);
  const forged={accountId,requestId:'00000000-0000-4000-8000-000000000021',to:['ada@example.test'],subject:'Re: Hello',text,recipientSource:'reply-to',originalFrom:'noreply@example.test'};
  const again=f.approvals.ask({roomId:'room',botId:'bot',jobId:'forged-note',cwd:f.root},'send_connected_mail',forged,f.controller.signal,async()=>{});
  const hidden=await listed(f.approvals,'forged-note');
  assert.equal(mailApprovalFront(hidden.toolName,hidden.display)?.recipientSource,undefined);
  assert.equal(hidden.display.includes('reply-to'),false);
  assert.equal(hidden.display.includes('noreply@example.test'),false);
  await f.approvals.decide({id:hidden.id,expectedHash:hidden.hash,decision:'deny'});
  assert.equal(await again,false);
 }finally{f.close();}
});
