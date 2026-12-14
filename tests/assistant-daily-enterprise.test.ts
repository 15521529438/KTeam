import assert from 'node:assert/strict';
import {test} from 'node:test';
import {AssistantDailyEnterprise} from '../src/service/assistant-daily-enterprise.js';
import {dailySource} from '../src/protocol/assistant-daily.js';
import {recentDirectChatsId} from '../src/protocol/assistant-daily-types.js';
import {dailyBriefMessage,dailyMessageNotice} from '../src/service/assistant-daily-delivery.js';
import type {DailyEnterpriseProvider} from '../src/protocol/assistant-daily-types.js';

const now=Date.parse('2026-11-23T01:00:00Z');
const signal=new AbortController().signal;
const status=(provider:DailyEnterpriseProvider)=>({
 openId:'fixture-'+provider,orgId:'fixture-org',identityType:'user' as const,connectedAt:new Date(now).toISOString(),checkedAt:new Date(now).toISOString(),
});

test('enterprise brief connectors keep account scope, bound recent groups and skip revoked sources',async()=>{
 const readers:Array<{provider:DailyEnterpriseProvider;args:readonly string[]}>=[];
 let connected=true;
 const enterprise=new AssistantDailyEnterprise({
  dailyEnterpriseIdentity:async provider=>connected?status(provider):undefined,
  dailyEnterpriseRead:async(provider,args)=>{
   readers.push({provider,args});
   if(args[1]==='+chat-list')return {ok:true,data:{chats:[
    {chat_id:'oc_private',chat_mode:'p2p'},
    {chat_id:'--unsafe'},
    ...Array.from({length:34},(_,index)=>({chat_id:'oc_'+index,chat_mode:'group'})),
   ]}};
   assert.equal(args[1],'+chat-messages-list');
   return {ok:true,data:{messages:[
    {message_id:'message-'+readers.length,create_time:String(now-30000),sender:{id:'other-user'},body:{content:'API key must not be published'},mentions:[{id:{open_id:status(provider).openId}}]},
    {message_id:'own',create_time:String(now-10000),sender:{id:status(provider).openId}},
   ]}};
  },
 });
 const catalog=await enterprise.catalog();
 assert.equal(catalog.length,7);
 const source=catalog.find(entry=>entry.provider==='feishu'&&entry.kind==='enterprise-message')!;
 assert.equal(dailySource.safeParse({...source,provider:undefined}).success,false);
 const scan=await enterprise.scan(source,now-3600000,now,'Asia/Shanghai',signal);
 assert.equal(scan.partial,true);
 assert.equal(scan.items.length,30);
 assert.equal(readers.length,31);
 assert.equal(readers[0]?.args.includes('active_time'),true);
 assert.ok(!readers.some(read=>read.args.includes('oc_private')||read.args.includes('--unsafe')||read.args.includes('oc_30')));
 assert.ok(scan.items.every(item=>item.urgent&&item.observedAt===now-30000));
 assert.ok(!JSON.stringify(scan).includes('must not be published'));
 connected=false;
 assert.equal(await enterprise.current(source,signal),false);
 await assert.rejects(enterprise.scan(source,now-3600000,now,'Asia/Shanghai',signal),/daily_source_changed/);
 assert.equal(readers.length,31);
});

test('enterprise calendars normalize provider dates, flag partial coverage and show concrete times in the private brief',async()=>{
 const called:string[]=[];
 const enterprise=new AssistantDailyEnterprise({
  dailyEnterpriseIdentity:async provider=>status(provider),
  dailyEnterpriseRead:async(provider,args)=>{
   called.push(provider+':'+args.slice(0,3).join(' '));
   if(provider==='feishu')return {ok:true,data:[{event_id:'calendar-a',summary:'飞书用例',
    start_time:{datetime:'2026-11-23T10:00:00+08:00'},end_time:{datetime:'2026-11-23T11:00:00+08:00'}}]};
   if(provider==='dingtalk')return {success:true,result:{events:[{id:'calendar-b',summary:'钉钉用例',
    start:{dateTime:'2026-11-23T09:30:00+08:00'},end:{dateTime:'2026-11-23T10:30:00+08:00'}}],nextCursor:'2'}};
   if(args[0]==='calendar')return {errcode:0,schedule_list:[{schedule_id:'calendar-c',subject:'企微用例',
    begin_time:'2026-11-23 10:00:00',end_time:'2026-11-23 11:00:00',timezone:{timezone_offset:28800}}]};
   return {errcode:853006};
  },
 });
 const calendar=(await enterprise.catalog()).filter(source=>source.kind==='enterprise-calendar');
 const scans=await Promise.all(calendar.map(source=>enterprise.scan(source,now-3600000,now,'Asia/Shanghai',signal)));
 assert.deepEqual(scans.map(result=>result.partial),[true,false,true]);
 assert.ok(called.some(call=>call.startsWith('wecom:meeting list')));
 const message=dailyBriefMessage('2026-11-23','morning',scans.flatMap(scan=>scan.items),'Asia/Shanghai',text=>text)!;
 assert.match(message,/09:30 · 钉钉用例/);
 assert.match(message,/10:00 · 飞书用例/);
});

test('WeCom group reads use its pinned cursor and message contract without requiring provider message IDs',async()=>{
 let page=0;
 const enterprise=new AssistantDailyEnterprise({
  dailyEnterpriseIdentity:async provider=>provider==='wecom'?status(provider):undefined,
  dailyEnterpriseRead:async(_provider,args)=>{
   const input=JSON.parse(args[4]!);
   if(args[1]==='groups'){
    assert.equal(input.cursor,page?'next':undefined);
    return page++?{chats:[{chat_id:'group-b',last_msg_time:'2026-11-23 08:58:00'}],has_more:false}:
     {chats:[{chat_id:'group-a',last_msg_time:'2026-11-23 08:59:00'}],has_more:true,next_cursor:'next'};
   }
   assert.deepEqual(Object.keys(input).sort(),['begin_time','chat_id','end_time']);
   return {messages:[{userid:'other',send_time:'2026-11-23 08:58:00',msg_type:'text',text:{content:'private text'}}]};
  },
 });
 const source=(await enterprise.catalog()).find(entry=>entry.kind==='enterprise-message')!;
 const scan=await enterprise.scan(source,now-3600000,now,'Asia/Shanghai',signal);
 assert.equal(page,2);
 assert.equal(scan.items.length,2);
 assert.equal(new Set(scan.items.map(item=>item.id)).size,2);
 assert.doesNotMatch(JSON.stringify(scan),/private text/);
});

test('Feishu uses a separate user-scoped p2p query and reports outbound follow-ups with their linked replies',async()=>{
 const calls:string[][]=[];
 const enterprise=new AssistantDailyEnterprise({
  dailyEnterpriseIdentity:async provider=>provider==='feishu'?status(provider):undefined,
  dailyEnterpriseRead:async(_provider,args)=>{
   calls.push([...args]);
   if(args[1]==='+chat-list')return {ok:true,data:{chats:[
    {chat_id:'oc_group',chat_mode:'group'},{chat_id:'oc_direct',chat_mode:'p2p',name:'样例联系人'},
   ]}};
   assert.equal(args[args.indexOf('--chat-id')+1],'oc_direct');
   return {ok:true,data:{messages:[
    {message_id:'inbound',create_time:String(now-3000),sender:{id:'other'},body:{content:'请确认交付时间'}},
    {message_id:'outbound',create_time:String(now-2000),sender:{id:'fixture-feishu'},body:{content:'请同步构建进展'}},
    {message_id:'reply',create_time:String(now-1000),sender:{id:'other'},body:{content:'初版已发，仍待联调'},parent_id:'outbound'},
   ]}};
  },
 });
 const source=(await enterprise.catalog()).find(entry=>entry.id===recentDirectChatsId)!;
 const {items}=await enterprise.scan(source,now-60000,now,'Asia/Shanghai',signal);
 assert.deepEqual(calls[0]?.slice(0,8),['im','+chat-list','--as','user','--sort','active_time','--types','p2p']);
 assert.equal(calls.length,2);
 assert.equal(items.length,2);
 assert.equal(items[0]?.urgent,true);
 assert.equal(items[0]?.messageAttention?.kind,'decision');
 const group={...items[0]!,source:{...source,id:'recent-groups-30'},messageAttention:{kind:'schedule' as const,text:'周会改期',group:'验收群',at:now}};
 const notice=dailyMessageNotice([group,...items],'Asia/Shanghai')!;
 assert.ok(notice.indexOf('飞书单聊')<notice.indexOf('验收群'));
 assert.match(notice,/对方找我 · 需要确认 · 样例联系人/);
 assert.match(notice,/我催办 · 对方已回复 · 样例联系人/);
 assert.match(notice,/初版已发，仍待联调/);
 assert.equal(items[1]?.messageAttention?.kind,'follow-up');
 assert.equal(items[1]?.observedAt,now-1000);
});

test('a p2p answer acknowledged by its sender does not make a separate request disappear',async()=>{
 const enterprise=new AssistantDailyEnterprise({
  dailyEnterpriseIdentity:async provider=>provider==='feishu'?status(provider):undefined,
  dailyEnterpriseRead:async(_provider,args)=>args[1]==='+chat-list'
   ?{ok:true,data:{chats:[{chat_id:'oc_direct',chat_mode:'p2p',name:'测试联系人'}]}}
   :{ok:true,data:{messages:[
    {message_id:'previous',create_time:String(now-4000),sender:{id:'peer'},body:{content:'请确认项目排期'}},
    {message_id:'question',create_time:String(now-3000),sender:{id:'peer'},body:{content:'明天上午有空吗？'}},
    {message_id:'answer',create_time:String(now-2000),sender:{id:'fixture-feishu'},body:{content:'不方便'}},
    {message_id:'ack',create_time:String(now-1000),sender:{id:'peer'},body:{content:'知道了'}},
   ]}},
 });
 const source=(await enterprise.catalog()).find(entry=>entry.id===recentDirectChatsId)!;
 const scan=await enterprise.scan(source,now-60000,now,'Asia/Shanghai',signal);
 assert.deepEqual(scan.items.map(row=>row.messageAttention?.text),['请确认项目排期']);
 assert.ok(!JSON.stringify(scan).includes('不方便'));
});
