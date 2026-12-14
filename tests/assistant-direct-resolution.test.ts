import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {recentDirectChatsId,yzjRecentGroupsId} from '../src/protocol/assistant-daily-types.js';
import {AssistantDailySources} from '../src/service/assistant-daily-sources.js';

const at=(time:string)=>Date.parse('2026-12-14T'+time+':00+08:00');
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const request={msgId:'request',fromOpenId:'peer',sendTime:at('10:00'),content:'明天上午有时间吗？想请你帮忙接待一下来访同事。'};
const answer={msgId:'answer',fromOpenId:'me',sendTime:at('10:06'),content:'一早去外地出差'};
const ack={msgId:'ack',fromOpenId:'peer',sendTime:at('11:01'),content:'好的'};
type Message=typeof request & {replyMsgId?:string;atOpenIds?:string[]};

function conversation(direct=true){
 const groupId=direct?'me-peer':'team';
 const source={kind:'yzj-message' as const,id:direct?recentDirectChatsId:yzjRecentGroupsId,
  label:'样例消息',account:hash(['org','me']),revision:hash(['org','me',null])};
 let page:Message[]=[],reads=0;
 const adapter=new AssistantDailySources({} as never,{
  dailyYzjConnectedAt:()=>undefined,
  dailyYzj:async(args:string[])=>{
   if(args[0]==='whoami')return {orgId:'org',openId:'me'};
   if(args[1]==='group')return {list:[{groupId,groupType:direct?1:2,groupName:'样例会话',lastMsgId:page[0]!.msgId}]};
   assert.deepEqual(args.slice(0,5),['im','message','list','--group-id',groupId]);
   reads++;
   return {list:page};
  },
 } as never);
 return {
  reads:()=>reads,
  scan(messages:Message[],previous?:Parameters<AssistantDailySources['scan']>[5]){
   page=[...messages].reverse();
   return adapter.scan(source,at('09:00'),at('11:51'),'Asia/Shanghai',new AbortController().signal,previous);
  },
 };
}

test('a direct answer followed by the sender’s acknowledgement retires the unquoted request',async()=>{
 const chat=conversation();
 const before=await chat.scan([request]);
 assert.equal(before.items[0]?.originalId,request.msgId);
 const after=await chat.scan([request,answer,ack],{items:before.items,cursors:before.recentCursors!});
 assert.equal(after.items.length,0);
});

test('an old direct cursor already pointing at the acknowledgement cannot restore the stale reminder',async()=>{
 const chat=conversation();
 const old=await chat.scan([request]);
 const cursors=old.recentCursors!;
 const cursor=Object.values(cursors)[0]!;
 cursor.lastId=ack.msgId;
 cursor.triageVersion=11;
 const refreshed=await chat.scan([request,answer,ack],{items:old.items,cursors});
 assert.equal(chat.reads(),2);
 assert.equal(refreshed.items.length,0);
 const cached=await chat.scan([request,answer,ack],{items:refreshed.items,cursors:refreshed.recentCursors!});
 assert.equal(cached.items.length,0);
 assert.equal(chat.reads(),2);
});

test('a later request from the same sender remains actionable after an acknowledged answer',async()=>{
 const next={...request,msgId:'next',sendTime:at('11:10'),content:'那周四上午能帮忙接待吗？'};
 const {items}=await conversation().scan([request,answer,ack,next]);
 assert.equal(items[0]?.originalId,next.msgId);
});

test('one exchange cannot retire two distinct incoming requests',async()=>{
 const earlier={...request,msgId:'earlier',sendTime:at('09:55'),content:'请确认交付范围'};
 const {items}=await conversation().scan([earlier,request,answer,ack]);
 assert.ok(items.some(item=>item.originalId===earlier.msgId||item.originalId===request.msgId));
});

test('an acknowledgement on an unrelated topic or without a user answer does not retire a request',async()=>{
 const unrelated={...answer,content:'设备采购清单已经发给财务了'};
 for(const messages of [[request,unrelated,ack],[request,ack],[request,{...answer,fromOpenId:'peer'},ack]]){
  const {items}=await conversation().scan(messages);
  assert.equal(items[0]?.originalId,request.msgId);
 }
});

test('an explicit reply still resolves only its referenced request',async()=>{
 const other={...request,msgId:'other',sendTime:at('10:03'),content:'请确认交付范围'};
 const quoted={...answer,content:'交付范围已确认',replyMsgId:other.msgId};
 const {items}=await conversation().scan([request,other,quoted,ack]);
 assert.equal(items[0]?.originalId,request.msgId);
});

test('a group member answering a request addressed to the user cannot clear the user’s reminder',async()=>{
 const {items}=await conversation(false).scan([
  {...request,atOpenIds:['me']},{...answer,fromOpenId:'someone-else',replyMsgId:request.msgId},ack,
 ]);
 assert.equal(items[0]?.originalId,request.msgId);
 assert.equal(items[0]?.urgent,true);
});

test('reply inference stays within the same pair, excludes ambiguous order, gaps and other threads',async()=>{
 const unrelated={...answer,msgId:'interruption',fromOpenId:'peer',sendTime:at('10:04'),content:'顺便说一下其他事'};
 for(const page of [
  [request,answer],[request,answer,{...ack,fromOpenId:'someone-else'}],
  [request,{...answer,replyMsgId:'different'},ack],[request,answer,{...ack,replyMsgId:'different'}],
  [request,{...answer,sendTime:request.sendTime},ack],[request,answer,{...ack,sendTime:answer.sendTime}],
  [request,{...answer,msgId:request.msgId},ack],[request,unrelated,answer,ack],
  [request,{...unrelated,msgId:''},answer,ack],[request,{...unrelated,fromOpenId:''},answer,ack],
  [request,{...answer,sendTime:at('11:05')},{...ack,sendTime:at('11:06')}],
  [request,answer,{...ack,content:'好的，但还需要答复'}],
 ]){
  const result=await conversation().scan(page);
  assert.equal(result.items[0]?.originalId,request.msgId);
 }
});

test('a placeholder, a question or sensitive content is never inferred to be an answer',async()=>{
 for(const content of ['收到','好的','我再看看','一早去问问','上午有时间吗？','下午去处理别的项目','上午有空的话我回复你','今天上午去外地','我稍后回复','一早去外地，密码在附件里']){
  const result=await conversation().scan([request,{...answer,content},ack]);
  assert.equal(result.items[0]?.originalId,request.msgId,content);
  assert.ok(!JSON.stringify(result).includes("密码"));
 }
});

test('single-turn answers generalize to other questions without retiring decisions or deadlines',async()=>{
 for(const [question,body,remaining] of [
  ['这个版本可以用吗？','可以',0],
  ['演示稿发出了吗？','演示稿已发出了',0],
  ['请确认这版报价是否可以。','可以',1],
  ['报价单最迟明天前提交，可以吗？','可以',1],
  ['是否批准预算变更？','可以',1],
  ['设计文档发出去了吗？','设计文档已收到',1],
  ['演示稿发出了吗？','采购单已经发出',1],
 ] as const){
  const result=await conversation().scan([{...request,content:question},{...answer,content:body},ack]);
  assert.equal(result.items.filter(row=>row.originalId===request.msgId).length,remaining,question);
 }
});

test('a selected direct thread retires only the original, and a mismatched thread is rejected',async()=>{
 const source={kind:'yzj-message' as const,id:'me-peer',label:'会话',account:hash(['org','me']),revision:hash(['org','me',null])};
 let groupId=source.id;
 const adapter=new AssistantDailySources({} as never,{
  dailyYzjConnectedAt:()=>undefined,
  dailyYzj:async(args:string[])=>args[0]==='whoami'?{orgId:'org',openId:'me'}:
   {groupId,groupType:1,list:[ack,answer,request,
    {...answer,msgId:'later',sendTime:at('09:56'),replyMsgId:'other',content:'稍后回复'},
    {...request,msgId:'other',sendTime:at('09:55'),content:'请确认报价'}]},
 } as never);
 const scan=()=>adapter.scan(source,at('09:00'),at('11:51'),'Asia/Shanghai',new AbortController().signal);
 assert.deepEqual((await scan()).items.filter(row=>row.messageAttention).map(row=>row.originalId),['other']);
 groupId='me-other';
 await assert.rejects(scan(),/daily_source_changed/);
});
