import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {test} from 'node:test';
import {dailySourceKey,defaultDaily,type DailySource} from '../src/protocol/assistant-daily.js';
import {recentDirectChatsId} from '../src/protocol/assistant-daily-types.js';
import {AssistantDaily} from '../src/service/assistant-daily.js';
import {dailyBriefPublisher,type BriefDelivery} from '../src/service/assistant-daily-delivery.js';
import {AssistantDailySources} from '../src/service/assistant-daily-sources.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {TeamStore} from '../src/service/team-store.js';
import {realUpstreams} from './helpers/real-upstreams.js';

const digest=(text:string)=>createHash('sha256').update(text).digest('hex');
const models={catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture-model',fingerprint:'frozen'})};
const noon=Date.parse('2026-12-14T12:00:00+08:00'),minute=60000;
const source:DailySource={kind:'yzj-message',id:recentDirectChatsId,label:'单聊',
 account:digest(JSON.stringify(['org','owner'])),revision:digest(JSON.stringify(['org','owner',null]))};
const scanKey='assistant-daily-source:'+digest(dailySourceKey(source));
const briefId='assistant-daily-brief:2026-12-14:midday';

for(const phase of ['upgrade','admission'] as const)test('an acknowledged direct answer blocks a stale noon delivery during '+phase+' and after restart',async()=>{
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 const fixture=await realUpstreams();
 let store=new TeamStore(fixture.root),daily:AssistantDaily|undefined;
 try{
  const owner=await new TeamCoordinator(fixture.upstream,store,1,models).bootstrap({requestSource:'user'});
  const request={fromOpenId:'peer',msgId:'question',sendTime:noon-(phase==='upgrade'?120:5)*minute,content:'明天上午有空吗？想请你一起接待来访同事。'};
  const answer={fromOpenId:'owner',msgId:'answer',sendTime:phase==='upgrade'?noon-114*minute:noon+1000,content:'一早去外地出差'};
  const ack={fromOpenId:'peer',msgId:'ack',sendTime:phase==='upgrade'?noon-59*minute:noon+2000,content:'好的'};
  let now=noon,answered=false,admissions=0,posts=0;
  const reads:string[]=[];
  const adapter=new AssistantDailySources({} as never,{
   dailyYzjConnectedAt:()=>undefined,
   dailyYzj:async(args:string[])=>{
    if(args[0]==='whoami')return {orgId:'org',openId:'owner'};
    // On upgrade even the old cursor points at the acknowledgement. During admission the directory lags the chat.
    if(args[1]==='group')return {list:[
     {groupId:'owner-peer',groupName:'同事',groupType:1,lastMsgId:phase==='upgrade'?ack.msgId:request.msgId},
     {groupId:'owner-other',groupName:'另一个会话',groupType:1,lastMsgId:'other'},
    ]};
    assert.deepEqual(args.slice(0,4),['im','message','list','--group-id']);
    reads.push(args[4]!);
    if(args[4]==='owner-other')return {list:[{fromOpenId:'other',msgId:'other',sendTime:noon-20*minute,content:'早上好'}]};
    return {list:answered?[ack,answer,request]:[request]};
   },
  } as never);
  store.setState('assistant-daily-plan',{revision:1,changedAt:noon-180*minute,skips:[],config:{
   ...defaultDaily('Asia/Shanghai'),schedule:{morning:null,midday:'12:00',evening:null},sources:[source],
  }});
  if(phase==='upgrade'){
   const at=noon-9*minute,from=noon-180*minute;
   const stale=await adapter.scan(source,from,at,'Asia/Shanghai',new AbortController().signal);
   assert.equal(stale.items[0]?.originalId,request.msgId);
   for(const cursor of Object.values(stale.recentCursors!))cursor.triageVersion=11;
   store.setState(scanKey,{...stale,replyFormat:1,at,coverage:{source,state:'partial',checkedAt:at,from}});
   reads.length=0;
   answered=true;
  }
  const aimp=fixture.upstream.aimp.bind(fixture.upstream);
  fixture.upstream.aimp=async(room:string,command:string,input:unknown)=>{
   if(command==='chat')posts++;
   const result=await aimp(room,command,input);
   if(command==='begin-execution'){
    admissions++;
    answered=true;
    now=noon+3000;
   }
   return result;
  };
  const create=()=>{
   const publish=dailyBriefPublisher(fixture.upstream,store,new TeamCoordinator(fixture.upstream,store,1,models),()=>owner,1);
   // Keep the simulated noon clock separate from the real service lease.
   const transport=Object.assign((input:BriefDelivery)=>publish({...input,deadline:Date.now()+60000}),{reconcile:publish.reconcile});
   return new AssistantDaily(store,adapter,()=>owner.roomId,()=>now,async()=>{},transport);
  };
  daily=create();
  if(phase==='upgrade')assert.deepEqual((await daily.view()).items,[]);
  await daily['run'](false);
  assert.equal(admissions,phase==='upgrade'?0:1);
  assert.equal(posts,0);
  assert.equal(reads.filter(id=>id==='owner-peer').length,phase==='upgrade'?1:2);
  assert.equal(reads.filter(id=>id==='owner-other').length,1);
  assert.ok(store.operation(briefId));
  if(phase==='admission')assert.equal(store.state<{status:string}[]>('assistant-reminder-results')?.[0]?.status,'unsent');
  await daily.close();
  store.close();
  store=new TeamStore(fixture.root);
  daily=create();
  now+=minute;
  await daily['run'](false);
  const view=await daily.view();
  assert.equal(view.coverage[0]?.state,'partial');
  assert.deepEqual(view.items,[]);
  assert.equal(posts,0);
  assert.equal(reads.filter(id=>id==='owner-other').length,1);
  assert.equal(store.state<unknown[]>('assistant-reminder-pending')?.length??0,0);
  const history=await fixture.upstream.messages(owner.roomId,0,100);
  assert.ok(!history.messages.some((m:{text:string})=>m.text.includes('接待来访同事')));
 }finally{await daily?.close();store.close();await fixture.close();}
});
