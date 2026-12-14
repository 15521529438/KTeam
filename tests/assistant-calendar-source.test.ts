import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {yzjRecentGroupsId,type DailyItem,type DailySource} from '../src/protocol/assistant-daily-types.js';
import {AssistantDailySources,type DailySourceScan} from '../src/service/assistant-daily-sources.js';
import {assessWatchCalendar} from '../src/service/assistant-watch-calendar.js';
import {EnterpriseConnectors} from '../src/service/enterprise-connectors.js';

const source:DailySource={kind:'yzj-calendar',id:'calendar',label:'演示日历',account:'fixture',revision:'1'};
const day='2026-12-07',start=Date.parse(day+'T09:30:00Z'),hour=3600000,now=start-15*60000;
const event={id:'series',title:'演示周会',startDate:start,endDate:start+hour,meetingStatus:0,cancelDate:null,cancelReason:null};
const suspect={...event,meetingStatus:1,cancelReason:'取消本期'};
const cancelled={id:event.id,status:1,cancelTime:now-hour,startDate:start,endDate:start+hour};

function fixture(entries:unknown[],get:(id:string)=>unknown){
 const calls:string[][]=[];
 const service=new AssistantDailySources({} as never,{dailyYzj:async(args:string[])=>{
  if(args[2]==='list')return {list:entries};
  calls.push(args);
  return get(args[4]!);
 }} as never);
 return {calls,scan:(signal=new AbortController().signal,prior?:DailyItem[],withdrawn?:DailySourceScan['cancelled'])=>
  service.scan(source,now,now,'UTC',signal,undefined,undefined,prior,withdrawn)};
}

test('a cancelled occurrence is excluded before conflict detection and cannot hide another occurrence or a replacement',async()=>{
 const later={...event,startDate:start+3*hour,endDate:start+4*hour};
 const replacement={...event,id:'replacement'};
 const {scan,calls}=fixture([suspect,suspect,replacement,later],()=>cancelled);
 const result=await scan();
 assert.deepEqual(calls,[['calendar','event','get','--id','series']]);
 assert.deepEqual(result.cancelled,[{id:'series',start}]);
 assert.deepEqual(result.items.map(v=>[v.originalId,v.deadline]),[['replacement',start],['series',later.startDate]]);
 for(const item of result.items){
  assert.equal(item.calendarUncertain,undefined);
  assert.equal(item.calendarBusy,true);
  assert.equal(item.replyTarget,undefined);
  assert.doesNotMatch(item.detail,/冲突/);
 }
});

test('a failed, conflicting, or unbound detail cannot confirm a meeting, a conflict or a watch decision',async()=>{
 for(const get of [
  ()=>{throw Error('unavailable');},
  ()=>({...cancelled,id:'another'}),
  ()=>({...cancelled,startDate:start-hour}),
  ()=>({...cancelled,endDate:start+2*hour}),
  ()=>({id:'series',status:1,cancelTime:now-hour}),
  ()=>({...cancelled,status:0,cancelTime:0}),
  ()=>({...cancelled,cancelTime:null}),
 ]){
  const other={...event,id:'active',title:'另一次评审'};
  const result=await fixture([suspect,other],get).scan();
  assert.equal(result.cancelled,undefined);
  assert.equal(result.items[0]?.calendarUncertain,true);
  assert.equal(result.items[1]?.calendarUncertain,undefined);
  assert.ok(result.items.every(item=>!item.urgent&&!item.replyTarget&&!item.detail.includes('冲突')));
  const review=assessWatchCalendar({day,titles:[event.title,other.title]},result.items,[],true,'UTC');
  assert.deepEqual(review.verifiedTitles,[other.title]);
  assert.match(review.lines.join('\n'),/演示周会.*待核实/);
 }
});

test('each scan rechecks ambiguous list evidence and recovers without carrying a cancellation across instances',async()=>{
 const oldReason={...suspect,meetingStatus:null};
 const later={...event,startDate:start+3*hour,endDate:start+4*hour};
 let current=cancelled;
 const {scan,calls}=fixture([oldReason,later],()=>current);
 assert.deepEqual((await scan()).cancelled,[{id:'series',start}]);
 current={...current,status:0,cancelTime:0};
 const result=await scan();
 assert.equal(calls.length,2);
 assert.equal(result.cancelled,undefined);
 assert.deepEqual(result.items.map(item=>item.deadline),[start,later.startDate]);
 assert.equal(new Set(result.items.map(item=>item.id)).size,2);
 assert.ok(result.items.every(item=>!item.calendarUncertain));
});

test('an explicit cancellation, a decline and a record absent from a partial list are different evidence',async()=>{
 const {calls,scan}=fixture([
  {...event,id:'mine',responseStatus:'declined'},
  {id:'cancelled',title:'例会',startDate:start,endDate:start+hour,cancelled:true},
  {id:'withdrawn',title:'评审',startDate:start,endDate:start+hour,cancelDate:now-hour},
  {id:'past',title:'已结束',startDate:now-hour,endDate:now-1,meetingStatus:1},
 ],()=>undefined);
 const result=await scan();
 assert.deepEqual(result.cancelled,[{id:'cancelled',start},{id:'withdrawn',start}]);
 assert.deepEqual(result.items,[]);
 assert.deepEqual(calls,[]);
 assert.deepEqual(await fixture([],()=>undefined).scan(),{items:[],partial:true});
});

test('calendar detail lookups validate IDs, bound the scan and propagate cancellation',async()=>{
 const list=Array.from({length:12},(_,i)=>({...suspect,id:'review-'+i}));
 const {scan,calls}=fixture([{...suspect,id:'--other-account'},...list],()=>undefined);
 const result=await scan();
 assert.equal(calls.length,8);
 assert.ok(calls.every(args=>args.length===5&&args[4]?.startsWith('review-')));
 assert.equal(result.items.length,13);
 assert.ok(result.items.every(item=>item.calendarUncertain));
 const controller=new AbortController();
 const aborted=fixture(list,()=>{controller.abort(new Error('revoked'));throw Error('cancelled');});
 await assert.rejects(aborted.scan(controller.signal),/revoked/);
 assert.equal(aborted.calls.length,1);
});

test('isolated connector reads the list then checks only the suspect occurrence by ID',{skip:process.platform==='win32'},async()=>{
 const root=mkdtempSync(join(tmpdir(),'kteam-calendar-status-')),path=process.env.PATH;
 const dir=join(root,'tools','yzj-cli',process.platform+'-'+process.arch),log=join(root,'calls.jsonl');
 const enterprise=new EnterpriseConnectors({configRoot:root});
 try{
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,'yzj-cli'),`#!/usr/bin/env node
const args=process.argv.slice(2);
require('node:fs').appendFileSync(${JSON.stringify(log)},JSON.stringify(args)+'\\n');
const data=args[2]==='list'?${JSON.stringify({list:[suspect,{...event,id:'current'}]})}:${JSON.stringify(cancelled)};
console.log(JSON.stringify({success:true,data}));
`,{mode:0o700});
  const service=new AssistantDailySources({} as never,enterprise);
  const result=await service.scan(source,now,now,'UTC',AbortSignal.timeout(10000));
  assert.deepEqual(result.cancelled,[{id:'series',start}]);
  assert.deepEqual(result.items.map(item=>item.originalId),['current']);
  assert.deepEqual(readFileSync(log,'utf8').trim().split('\n').map(line=>JSON.parse(line)),[
   ['calendar','event','list','--start',day,'--end',day],
   ['calendar','event','get','--id','series'],
  ]);
 }finally{
  await enterprise.close();
  if(path===undefined)delete process.env.PATH;else process.env.PATH=path;
  rmSync(root,{recursive:true,force:true});
 }
});

test('a list omission near the deadline prompts a scoped detail read without copying prior private content',async()=>{
 const prior:DailyItem={source,id:'old',originalId:event.id,title:'私有标题',detail:'私有详情',observedAt:now-1000,urgent:true,
  url:'https://example.test/private',replyTarget:{kind:'organizer',id:'host',name:'私有主持人'},calendarBusy:true,deadline:start,calendarEnd:start+hour};
 const previous=[prior,{...prior,source:{...source,account:'other'},originalId:'other'},
  {...prior,source:{...source,revision:'revoked'},originalId:'revoked'},
  {...prior,originalId:'later',deadline:start+1},{...prior,originalId:'free',calendarBusy:false}];
 const missing=fixture([],()=>{throw Error('detail unavailable');});
 const result=await missing.scan(undefined,previous);
 assert.deepEqual(missing.calls,[['calendar','event','get','--id','series']]);
 assert.equal(result.cancelled,undefined);
 assert.equal(result.items.length,1);
 assert.equal(result.items[0]!.calendarUncertain,true);
 assert.doesNotMatch(JSON.stringify(result),/私有|private|host/);
 const withdrawn=await fixture([],()=>cancelled).scan(undefined,previous);
 assert.deepEqual(withdrawn.cancelled,[{id:event.id,start}]);
 assert.deepEqual(withdrawn.items,[]);
 const current={...event,title:'复核后的名称',status:0,cancelTime:0};
 for(const snapshot of [previous,undefined]){
  const recovered=await fixture([],()=>current).scan(undefined,snapshot,withdrawn.cancelled);
  assert.equal(recovered.items.length,1);
  assert.equal(recovered.items[0]?.calendarUncertain,undefined);
  assert.equal(recovered.items[0]?.title,current.title);
 }
 const stale=await fixture([],()=>({...current,startDate:start-hour})).scan(undefined,undefined,withdrawn.cancelled);
 assert.deepEqual(stale,{items:[],partial:true});
});

test('recent group scan keeps at most two sanitized schedule hints out of notifications and expires them on unchanged cursors',async()=>{
 const hash=(input:unknown)=>createHash('sha256').update(JSON.stringify(input)).digest('hex');
 const group:DailySource={kind:'yzj-message',label:'测试群',id:yzjRecentGroupsId,account:hash(['org','me']),revision:hash(['org','me',null])};
 const row=(msgId:string,age:number,content:string)=>({msgId,content,sendTime:now-age,fromOpenId:'peer'});
 const page=[
  row('decision',1,'@all 请确认最新安排。'),
  {...row('ack',2,'收到。'),fromOpenId:'me',replyMsgId:'change'},
  row('secret',3,'会议改期，验证码是123456'),
  row('change',10,'例会改到周四上午九点。'),
  row('earlier',20,'测试会议推迟到明天。'),
  row('too-many',30,'评审会议取消本次安排。'),
 ];
 let reads=0;
 const service=new AssistantDailySources({} as never,{
  dailyYzjConnectedAt:()=>undefined,
  dailyYzj:async(args:string[])=>{
   if(args[0]==='whoami')return {orgId:'org',openId:'me'};
   if(args[1]==='group')return {list:[{groupId:'room',groupName:'日程群',groupType:2,lastMsgId:'decision',lastMsgSendTime:now-1}]};
   reads++;
   return {list:page};
  },
 } as never);
 const scan=(from:number,last?:DailySourceScan)=>service.scan(group,from,now,'UTC',new AbortController().signal,
  last?{items:last.items,context:last.context,cursors:last.recentCursors!}:undefined);
 const first=await scan(now-hour);
 assert.deepEqual(first.items.map(item=>item.originalId),['decision']);
 assert.deepEqual(first.context?.map(item=>item.originalId),['change','earlier']);
 assert.ok(first.context?.every(item=>!item.replyTarget&&!item.urgent&&item.messageAttention?.kind==='schedule'));
 assert.doesNotMatch(JSON.stringify(first),/验证码|123456/);
 const second=await scan(now-15,first);
 assert.deepEqual(second.context?.map(item=>item.originalId),['change']);
 assert.equal((await scan(now-5,second)).context,undefined);
 const wrongScope={...first,context:first.context?.map(item=>({...item,source:{...group,revision:'old'}}))};
 assert.equal((await scan(now-hour,wrongScope)).context,undefined);
 assert.equal(reads,1);
});

test('an existing organizer reply card still requires the exact occurrence, consent and the same conflict',async()=>{
 const hash=(input:unknown)=>createHash('sha256').update(JSON.stringify(input)).digest('hex');
 const scoped={...source,account:hash(['org','me']),revision:hash(['org','me',null])};
 let current:Record<string,unknown>={...event,meetOrganizers:[{openId:'host',name:'演示主持人'}]};
 const other={...event,id:'second',title:'另一会议',meetOrganizers:[]};
 const service=new AssistantDailySources({} as never,{
  dailyYzjConnectedAt:()=>undefined,
  dailyYzj:async(args:string[])=>{
   if(args[0]==='whoami')return {orgId:'org',openId:'me'};
   if(args[2]==='list')return {list:[current,other]};
   throw Error('unexpected detail');
  },
 } as never);
 const signal=AbortSignal.timeout(5000);
 const item=(await service.scan(scoped,now,now,'UTC',signal)).items[0]!;
 const legacy={...item,id:hash([scoped.kind,scoped.account,scoped.id,item.originalId])};
 assert.equal(legacy.replyTarget?.id,'host');
 await service.verifyReply(legacy,now,'UTC',signal);
 await assert.rejects(service.verifyReply({...legacy,id:'forged'},now,'UTC',signal),/daily_reply_changed/);
 await assert.rejects(service.verifyReply({...legacy,source:{...scoped,revision:'old'}},now,'UTC',signal),/daily_reply_changed/);
 current={...current,startDate:start+60000};
 await assert.rejects(service.verifyReply(legacy,now,'UTC',signal),/daily_reply_changed/);
 current={...current,startDate:start,meetingStatus:1};
 await assert.rejects(service.verifyReply(legacy,now,'UTC',signal),/daily_reply_changed/);
});
