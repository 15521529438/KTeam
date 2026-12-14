import {strict as assert} from 'node:assert';
import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import type {DailyCoverage,DailySource} from '../src/protocol/assistant-daily-types.js';
import {AssistantDaily} from '../src/service/assistant-daily.js';
import {dailyBriefMessage} from '../src/service/assistant-daily-delivery.js';
import {identityFor,reviewDaily,type EvidenceScan,type FactMapping,type MappedItem} from '../src/service/assistant-daily-review.js';
import {linkEvidence} from '../src/service/assistant-evidence-links.js';
import {currentFact,decideReminder,reminderKey,type ReminderEvidence} from '../src/service/assistant-reminder-policy.js';
import {TeamStore} from '../src/service/team-store.js';
import {privateTempDir} from './helpers/private-temp.js';

const now=Date.parse('2026-12-14T11:00:00Z'),minute=60000,timeZone='Asia/Shanghai',roomId='private-room';
const group:DailySource={kind:'yzj-message',account:'demo-account',id:'recent-groups-30',revision:'1',label:'群聊'};
const direct:DailySource={...group,id:'recent-direct-chats-30',label:'单聊'};
const feed:DailySource={...group,id:'business-feed',label:'业务通知'};
const key=(item:MappedItem)=>reminderKey(identityFor(roomId,item));

// Trusted fixture adapters supply the structured fact independently of the displayed wording.
function sample(id:string,text:string,instance:string,action:string,fact:Partial<FactMapping>={},source=group):MappedItem{
 return {id,title:text,detail:text,observedAt:now-minute,urgent:true,source,deadline:now+60*minute,
  messageAttention:{kind:'deadline',text,group:source.label,at:now-minute},
  reminderFact:{instance,action,round:'1',fact:'active',version:1,validUntil:now+5*minute,...fact}};
}
function scan(source:DailySource,items:MappedItem[],state:DailyCoverage['state']='ok'):EvidenceScan{
 return {at:now,items,coverage:{source,from:now-60*minute,checkedAt:now,state}};
}
type Audit={mode:string;reason:string;action:string;key:string;evidence:{ref:string;revision:string;coverage:string}[]};
type Mode='legacy'|'shadow'|'enabled';
type Options={mode?:Mode;revoked?:Set<string>;clock?:()=>number};

async function replay(targets:MappedItem[],scans:EvidenceScan[],{mode='enabled',revoked=new Set<string>(),clock=()=>now}:Options={}){
 const home=privateTempDir(join(tmpdir(),'kteam-policy-')),store=new TeamStore(home);
 const previous=process.env.KTEAM_REMINDER_MODE;
 try{
  process.env.KTEAM_REMINDER_MODE=mode;
  const allowed=async(source:DailySource)=>!revoked.has(source.id);
  const result=await reviewDaily(targets,{store,roomId,timeZone,now,clock,scans,allowed,linker:linkEvidence,
   signal:AbortSignal.timeout(5000),snoozed:()=>false,handled:()=>false,
   assertCurrent:async sources=>{for(const source of sources)if(!await allowed(source))throw Error('revoked');},
  });
  await result.verify();
  const rows=store.state<Audit[]>('assistant-reminder-decisions')??[];
  const body=dailyBriefMessage('2026-12-14','evening',result.items,timeZone,text=>text)??'';
  assert.equal(rows.every(row=>row.mode===mode),true);
  assert.doesNotMatch(JSON.stringify(rows),/demo-account|private-room|青禾项目|北辰机房/);
  return {...result,body,rows,decision:(item:MappedItem)=>rows.find(row=>row.key===key(item))};
 }finally{
  if(previous===undefined)delete process.env.KTEAM_REMINDER_MODE;else process.env.KTEAM_REMINDER_MODE=previous;
  store.close();rmSync(home,{recursive:true,force:true});
 }
}

test('03 – receipt evidence removes just that action; shadow records the proposed change while preserving both old reminders',async()=>{
 const receipt=sample('request-receipt','请确认青禾项目草稿收件','document','receive');
 const final=sample('request-accept','请验收青禾项目定稿','document','accept');
 const proof=sample('received','青禾项目草稿已收到','document','receive',{fact:'fulfilled',version:2},direct);
 const counts:number[]=[];
 for(const mode of ['legacy','shadow','enabled'] as const){
  const result=await replay([receipt,final],[scan(direct,[proof])],{mode});
  counts.push(result.items.length);
  assert.match(result.body,/请验收青禾项目定稿/);
  assert.equal(result.decision(final)?.reason,'outstanding');
  if(mode!=='legacy')assert.equal(result.decision(receipt)?.reason,'fulfilled');
  if(mode==='enabled'){
   assert.doesNotMatch(result.body,/请确认青禾项目草稿收件/);
   assert.equal(result.decision(receipt)?.action,'skip');
   assert.ok(result.decision(receipt)?.evidence.some(row=>row.coverage==='ok'&&row.revision.length===64));
  }else assert.match(result.body,/请确认青禾项目草稿收件/);
 }
 assert.deepEqual(counts,[2,2,1]);
 const textOnly={...proof,reminderFact:undefined};
 const asserted=await replay([receipt,final],[scan(direct,[textOnly])]);
 assert.equal(asserted.items.length,2);
 assert.equal(asserted.decision(receipt)?.reason,'outstanding');
 const unstructured=[receipt,final].map(item=>({...item,reminderFact:undefined}));
 const unchanged=await replay(unstructured,[scan(direct,[textOnly])]);
 assert.equal(unchanged.items.length,2);
 assert.match(unchanged.body,/发现相关进展，请核实剩余要求/);
 assert.equal(unchanged.decision(unstructured[0]!)?.action,'send');
 const revoked=new Set<string>();
 const preview=await replay([receipt,final],[scan(direct,[proof])],{revoked,mode:'shadow'});
 const live=await replay([receipt,final],[scan(direct,[proof])],{revoked});
 revoked.add(direct.id);
 await preview.verify();
 await assert.rejects(live.verify(),/revoked/);
});

test('04 – a payment notice does not establish arrival; requested checks still report once and a manual check never reads a connector',async()=>{
 const deposit=sample('arrival','请核实青禾项目款项到账','refund','deposit');
 const payment=sample('paid','青禾项目财务已付款','refund','payment',{fact:'fulfilled',version:2},direct);
 const result=await replay([deposit],[scan(direct,[payment])]);
 assert.equal(result.items.length,1);
 assert.match(result.body,/核实青禾项目款项到账/);
 assert.doesNotMatch(result.body,/已到账|已入账/);
 for(const fact of ['fulfilled','uncertain','withdrawn'] as const){
  const requested={origin:'requested' as const,allowed:true,due:true,fact};
  assert.deepEqual(decideReminder(requested),{action:'send',reason:'requested_check'});
  assert.equal(decideReminder({...requested,handled:true}).reason,'handled');
  assert.equal(decideReminder({...requested,allowed:false}).reason,'no_access');
  assert.equal(decideReminder({...requested,snoozed:true}).reason,'snoozed');
  assert.equal(decideReminder({...requested,due:false}).reason,'outside_window');
  assert.equal(decideReminder({...requested,delivery:'unconfirmed'}).action,'reconcile');
  assert.equal(decideReminder({...requested,delivery:'sent'}).reason,'delivered');
 }
 const home=privateTempDir(join(tmpdir(),'kteam-payment-watch-')),store=new TeamStore(home);
 let clock=now-minute,reads=0;
 const bodies:string[]=[];
 const unavailable=async()=>{reads++;throw Error('manual watch must not read connectors');};
 store.configure({roomId,kind:'assistant',goal:'',mode:'auto',paused:false,quiet:false,maxRuns:5,dailyCalls:5,revision:0},0);
 const daily=new AssistantDaily(store,{catalog:unavailable,current:unavailable,newsSource:unavailable,original:unavailable,scan:unavailable},
  ()=>roomId,()=>clock,async()=>{},async delivery=>{await delivery.guard();bodies.push(delivery.body);return 'receipt';});
 try{
  await daily.watches.change({action:'create',id:'8cc76029-dedf-4a18-a70e-dddf5de77208',draft:{
   title:'核对退款',condition:'财务称已付款，请核实到账情况。',kind:'waiting',checkAt:now,stopAt:now+minute,
  }});
  await daily.refresh();
  assert.equal(bodies.length,0);
  clock=now;
  await daily.refresh();await daily.refresh();
  assert.equal(reads,0);
  assert.equal(bodies.length,1);
  assert.match(bodies[0]!,/约好的检查时间到了.*请核实到账情况/s);
  assert.doesNotMatch(bodies[0]!,/已到账|已入账/);
 }finally{await daily.close();store.close();rmSync(home,{recursive:true,force:true});}
});

test('05 – same business number after resubmission is a new round; three channels share one action, not an earlier receipt',async()=>{
 const old=sample('returned','退回旧申请','approval','review',{fact:'withdrawn',round:'old',version:8});
 const pending=sample('resubmission','请审核新一轮申请','approval','review',{round:'resubmitted'});
 const copies=[pending,{...pending,id:'private',source:direct},{...pending,id:'feed',source:feed}];
 const result=await replay([old,...copies],[scan(group,[old,pending]),scan(direct,[copies[1]!]),scan(feed,[copies[2]!])]);
 assert.equal(result.items.length,1);
 assert.equal(result.body.match(/请审核新一轮申请/g)?.length,1);
 assert.doesNotMatch(result.body,/退回旧申请/);
 assert.equal(result.decision(old)?.reason,'withdrawn');
 assert.equal(result.decision(pending)?.reason,'outstanding');
 assert.equal(new Set(copies.map(key)).size,1);
 assert.notEqual(key(old),key(pending));
 assert.notEqual(key(pending),key({...pending,deadline:pending.deadline!+minute}));
 assert.notEqual(key(pending),key({...pending,source:{...group,account:'another'}}));
 assert.notEqual(key(pending),reminderKey(identityFor('another-recipient',pending)));
});

test('06 – missing page, stale revision, unavailable source and revoked access are distinct from a verified withdrawal',async()=>{
 const ticket=sample('ticket','请处理工单','ticket','process');
 const withdrawn=sample('withdrawal','工单已撤销','ticket','process',{fact:'withdrawn',version:2},feed);
 const identity=identityFor(roomId,ticket);
 const evidence:ReminderEvidence={for:identity,revision:feed.revision,checkedAt:now,validUntil:now+minute,scope:'instance',fact:'withdrawn'};
 for(const difference of [{scope:'partial'},{scope:'missing'},{checkedAt:now+1},{validUntil:now},{revision:'old'},
  {for:{...identity,action:'another'}}] as const){
  assert.equal(currentFact(identity,{...evidence,...difference},feed.revision,now),'uncertain');
 }
 assert.equal(currentFact(identity,undefined,feed.revision,now),'uncertain');
 assert.equal(currentFact(identity,evidence,feed.revision,now),'withdrawn');
 for(const gap of [scan(feed,[],'partial'),scan(feed,[withdrawn],'unavailable'),scan(feed,[{...withdrawn,source:{...feed,revision:'old'}}])]){
  const result=await replay([ticket],[gap]);
  assert.match(result.body,/请处理工单/);
  assert.equal(result.decision(ticket)?.reason,'outstanding');
 }
 const proof=[scan(feed,[withdrawn])];
 const revoked=new Set([feed.id]);
 const noEvidence=await replay([ticket],proof,{revoked});
 assert.equal(noEvidence.body,(await replay([ticket],[])).body);
 assert.equal((await replay([ticket],proof,{revoked:new Set([group.id])})).items.length,0);
 let clock=now;
 const verified=await replay([ticket],proof,{clock:()=>clock});
 assert.equal(verified.items.length,0);
 assert.equal(verified.decision(ticket)?.reason,'withdrawn');
 clock+=5*minute;
 await assert.rejects(verified.verify(),/daily_source_changed/);
 const stale={...withdrawn,reminderFact:{...withdrawn.reminderFact!,validUntil:now}};
 const unknown=await replay([ticket],[scan(feed,[stale])]);
 assert.equal(unknown.decision(ticket)?.action,'verify');
 assert.match(unknown.body,/仍需核实/);
});

test('11 – a shift swap uses only fact mapping; a later revision restores this shift and earlier updates cannot override it',async()=>{
 const shift=sample('on-duty','20:00 到北辰机房值班','shift','attend');
 const offer={...sample('offer','北辰机房我可以代班','shift','attend',{},direct),reminderFact:undefined};
 const swapped=sample('transfer','本班交由其他人','shift','attend',{fact:'replaced',version:2},feed);
 const restored={...swapped,id:'restored',observedAt:now-2*minute,reminderFact:{...swapped.reminderFact!,version:3,fact:'active' as const}};
 assert.equal((await replay([shift],[scan(direct,[offer])])).items.length,1);
 const result=await replay([shift],[scan(feed,[swapped])]);
 assert.equal(result.items.length,0);
 assert.equal(result.decision(shift)?.reason,'replaced');
 assert.equal(decideReminder({origin:'requested',allowed:true,due:true,fact:'replaced'}).reason,'requested_check');
 const active=await replay([shift],[scan(feed,[swapped,restored])]);
 assert.match(active.body,/20:00 到北辰机房值班/);
 assert.equal(active.decision(shift)?.reason,'outstanding');
 const conflict=await replay([shift],[scan(feed,[swapped,{...restored,reminderFact:{...restored.reminderFact,version:2}}])]);
 assert.equal(conflict.decision(shift)?.action,'verify');
 assert.match(conflict.body,/仍需核实/);
});
