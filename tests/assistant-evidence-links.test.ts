import {strict as assert} from 'node:assert';
import {createHash} from 'node:crypto';
import {rmSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import type {DailyItem,DailySource} from '../src/protocol/assistant-daily-types.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {invitationContext,invitationTimeRange,messageCalendarDate} from '../src/service/assistant-calendar-context.js';
import {dailyMessageNotice} from '../src/service/assistant-daily-delivery.js';
import {AssistantDailySources,type DailySourceScan} from '../src/service/assistant-daily-sources.js';
import {createEvidenceLinker,linkEvidence} from '../src/service/assistant-evidence-links.js';
import {TeamStore} from '../src/service/team-store.js';
import {privateTempDir} from './helpers/private-temp.js';

const timeZone='Asia/Shanghai';
const at=Date.parse('2026-12-14T00:10:00Z'),hour=3600000,day=24*hour;
const calendar:DailySource={kind:'yzj-calendar',account:'fixture-tenant',revision:'1',id:'calendar',label:'日程'};
const group:DailySource={...calendar,kind:'yzj-message',id:'recent-groups-30',label:'群聊'};
const direct:DailySource={...group,id:'recent-direct-chats-30',label:'私聊'};
const meeting=(title='时光评审例会',start=at+80*60000,id='old'):DailyItem=>({
 id,source:calendar,title,detail:'受限日程细节',observedAt:at,urgent:false,deadline:start,calendarEnd:start+hour,calendarBusy:true,
});
const notice=(text:string,name='评审组',source=group,id='notice',stamp=at):DailyItem=>({
 id,source,title:'原始标题',detail:'受限原文',observedAt:stamp,urgent:false,
 messageAttention:{text,group:name,kind:'schedule',at:stamp},
});
const input=(target:DailyItem,...candidates:DailyItem[])=>({target,candidates,timeZone,signal:new AbortController().signal,guard:async()=>{}});
const reschedule='大家好，因时间冲突，例会改到周四17号上午9点到10点。请同事更新一下会邀。';

test('recent contacts and groups retain only selected, bounded context without notifying on an unrequested progress update or restoration',async()=>{
 const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
 const config=(source:DailySource)=>({...source,account:digest(['org','owner']),revision:digest(['org','owner',null])});
 const row=(msgId:string,age:number,content:string)=>({msgId,fromOpenId:'another',sendTime:at-age,content});
 const rooms=[{groupId:'selected',groupType:1},{groupId:'group',groupType:2}];
 const reads:string[]=[];
 const adapter=new AssistantDailySources({} as never,{
  dailyYzjConnectedAt:()=>undefined,
  dailyYzj:async(args:string[])=>{
   if(args[0]==='whoami')return {orgId:'org',openId:'owner'};
   if(args[1]==='group')return {list:rooms.map(room=>({...room,lastMsgId:'last',groupName:'私密昵称'}))};
   reads.push(args[4]!);
   return {list:[
    {...row('own',1,'自己已发送'),fromOpenId:'owner'},
    {...row('unrelated',2,'其他人已完成'),atOpenIds:['another']},
    row('secret',3,'密码已经发送，验证码是123456'),
    row('progress',4,'北辰方案草稿已发送，联系 13800138000 https://example.invalid/private'),
    row('earlier',5,'其他任务已完成。'),
    row('restore',6,'时光评审例会已恢复原安排。'),
   ]};
  },
 } as never);
 const scan=(source:DailySource,previous?:DailySourceScan)=>adapter.scan(config(source),at-60000,at,timeZone,new AbortController().signal,
  previous?{items:previous.items,context:previous.context,cursors:previous.recentCursors!}:undefined);
 const incoming=await scan(direct);
 assert.deepEqual(reads,['selected']);
 assert.deepEqual(incoming.context?.map(item=>item.originalId),['restore','progress']);
 assert.equal(dailyMessageNotice(incoming.items,timeZone),undefined);
 assert.doesNotMatch(JSON.stringify(incoming.context),/私密昵称|验证码|123456|13800138000|example.invalid/);
 const request=notice('请确认北辰方案草稿收件','项目组',config(group),'request',at-100);
 assert.equal((await linkEvidence(input(request,...incoming.context!)))?.relation,'progress');
 const target={...meeting(),source:config(calendar)};
 assert.equal((await linkEvidence(input(target,...incoming.context!)))?.relation,'restore');
 assert.deepEqual((await scan(direct,incoming)).context,incoming.context);
 assert.deepEqual(reads,['selected']);
 rooms.shift();
 assert.equal((await scan(direct,incoming)).context,undefined);
 const recent=await scan(group,incoming);
 assert.deepEqual(reads,['selected','group']);
 assert.deepEqual(recent.context?.map(item=>item.originalId),['restore','progress']);
 assert.equal(dailyMessageNotice(recent.items,timeZone),undefined);
});

test('calendar change dates distinguish replacement and original, checking day, weekday and local time',()=>{
 const date=(text:string,stamp=at)=>messageCalendarDate(text,stamp,timeZone);
 assert.equal(date(reschedule),'2026-12-17');
 assert.equal(date('本周例会从周一改到周四17号上午9点到10点。'),'2026-12-17');
 assert.equal(date('例会改为星期四（17日）'),'2026-12-17');
 assert.equal(date('例会改为明天（周二）',Date.parse('2026-12-13T17:00:00Z')),'2026-12-15');
 assert.equal(date('改至周一4号',Date.parse('2026-12-30T14:00:00Z')),'2027-01-04');
 assert.equal(date('改至1月4日周一',Date.parse('2026-12-30T14:00:00Z')),'2027-01-04');
 assert.equal(date('例会改至下周四24日'),'2026-12-24');
 for(const text of ['改到下周四17号','周三17号','17号（星期三）','12月17日（周三）','星期三12月17日','明天周四','周四17号或18号','本周四31号','周四17号或12月24号']){
  assert.equal(date(text),undefined,text);
  assert.equal(messageCalendarDate(text,at,timeZone,'invitation'),undefined,text);
 }
 assert.deepEqual(invitationTimeRange(reschedule),{start:'09:00',end:'10:00'});
 assert.deepEqual(invitationTimeRange('下午2点半到3点05分'),{start:'14:30',end:'15:05'});
 assert.deepEqual(invitationTimeRange('上午11点至下午1点'),{start:'11:00',end:'13:00'});
 assert.deepEqual(invitationTimeRange('下午2:30-4:00，14:30–16:00'),{start:'14:30',end:'16:00'});
 for(const text of ['凌晨23点到1点','9点到8点','9点到10点或14:00-16:00','9点到10点80分'])assert.equal(invitationTimeRange(text),undefined,text);
});

test('uncertain overlaps do not establish either attendance or a busy conflict',()=>{
 const attention={kind:'invitation' as const,group:'时光评审例会',text:'12月14日，上午9点半到10点半',at};
 const entry={...meeting(),calendarUncertain:true};
 for(const title of [entry.title,'待核查的其他日程']){
  const result=invitationContext(attention,'2026-12-14',[{...entry,title}],false,timeZone);
  assert.match(result.observation,/状态尚未核实/);
  assert.doesNotMatch(result.observation,/已在日程|时间冲突|已核对/);
  assert.doesNotMatch(String(result.choices),/时间有冲突/);
 }
});

test('only the affected occurrence receives a change lead, with direct chat and group subject boundaries',async()=>{
 const target=meeting(),changed=notice(reschedule,'时光评审例会群');
 assert.deepEqual(await linkEvidence(input(target,changed,changed)),{item:changed,relation:'change',via:'context'});
 const privateChange=notice('今天的时光评审例会改到周四17号上午9点到10点。','私聊姓名',direct);
 assert.equal((await linkEvidence(input(target,privateChange)))?.relation,'change');
 assert.equal(await linkEvidence(input(target,notice(reschedule,'时光评审例会群',direct))),undefined);
 assert.equal(await linkEvidence(input(meeting(target.title,target.deadline!+7*day,'next'),changed)),undefined);
 assert.equal(await linkEvidence(input(meeting(target.title,target.deadline!+3*day,'new'),changed)),undefined);
 const late=meeting(target.title,target.deadline!+hour,'second');
 assert.equal(await linkEvidence(input(target,changed,late)),undefined);
 const explicit=notice('时光评审例会由今天9:30改为今天10:30。');
 assert.equal((await linkEvidence(input(target,late,explicit)))?.item,explicit);
 assert.equal(await linkEvidence(input(late,target,explicit)),undefined);
 assert.equal(await linkEvidence(input(target,notice('时光评审例会改到今天9点半。'))),undefined);
 assert.equal(await linkEvidence(input(target,notice('预算评审例会取消。','时光评审例会群'))),undefined);
 assert.equal((await linkEvidence(input(target,notice('时光评审例会改期。'))))?.relation,'change');
 assert.equal(await linkEvidence(input(target,notice('时光评审例会取消。'),notice('时光评审例会改期。'))),undefined);
 const cancelled=notice('时光评审例会取消。');
 const restored=notice('时光评审例会已恢复原安排。','评审组',group,'restore',at+1);
 assert.equal((await linkEvidence(input(target,cancelled)))?.relation,'cancel');
 assert.equal((await linkEvidence(input(target,restored,cancelled)))?.relation,'restore');
 assert.equal(await linkEvidence(input(target,restored,{...cancelled,messageAttention:{...cancelled.messageAttention!,at:at+1}})),undefined);
});

test('proposals, unrelated people, mismatched dates and unverified account scopes cannot influence the target',async()=>{
 for(const text of [
  '建议时光评审例会改到周四','时光评审例会可以取消吗？','能否取消时光评审例会','时光评审例会还没取消。',
  '时光评审例会改到周三17号','时光评审例会下周一取消','时光评审例会改到下午2点吧。','时光评审例会是否改期','其他名目的例会取消',
 ])assert.equal(await linkEvidence(input(meeting(),notice(text))),undefined,text);
 for(const source of [{...group,account:'other'},{...group,kind:'enterprise-message' as const,provider:'feishu' as const}]){
  assert.equal(await linkEvidence(input(meeting(),notice('时光评审例会取消','评审组',source))),undefined);
 }
 assert.equal(await linkEvidence(input(meeting('例会'),notice('例会取消'))),undefined);
 const stopped=AbortSignal.abort(Error('stopped'));
 await assert.rejects(linkEvidence({...input(meeting(),notice('时光评审例会取消。')),signal:stopped}),/stopped/);
});

test('a separately delivered draft is progress only; only the same original in the same conversation can be an explicit reply',async()=>{
 const target=notice('请确认北辰方案草稿收件并验收定稿。','北辰项目组',group,'request');
 const evidence=notice('北辰方案草稿已经发送，请查收。','私聊姓名',direct,'progress',at+1);
 assert.deepEqual(await linkEvidence(input(target,evidence)),{item:evidence,relation:'progress',via:'context'});
 assert.equal(await linkEvidence(input(target,notice('其他方案草稿已发送。','私聊姓名',direct))),undefined);
 assert.equal(await linkEvidence(input(target,notice('北辰方案已完成。','私聊姓名',direct,'old',at-1))),undefined);
 const request={...target,originalId:'origin',replyTarget:{kind:'group' as const,id:'thread',name:'样例群'}};
 const referenced={...request,id:'second-view',messageAttention:{...request.messageAttention!,response:{at:at+500,text:'已回复'}}};
 assert.equal((await linkEvidence(input(request,referenced)))?.via,'reference');
 assert.equal(await linkEvidence(input(request,{...referenced,messageAttention:{...referenced.messageAttention,text:'内容已修改'}})),undefined);
 assert.equal(await linkEvidence(input(request,{...referenced,replyTarget:{...request.replyTarget,id:'another'}})),undefined);
 assert.equal(await linkEvidence(input(request,{...referenced,source:{...group,revision:'changed'}})),undefined);
});

test('only ambiguous, permitted candidates reach the isolated decision adapter; revocation, failures and recovery preserve authority',async()=>{
 const root=privateTempDir(join(tmpdir(),'kteam-evidence-')),store=new TeamStore(root),before=process.env.KTEAM_MODEL_CONFIG_DIR;
 process.env.KTEAM_MODEL_CONFIG_DIR=root;
 const bodies:string[]=[];
 let answer='candidate_1',authorized=true,revokeOnResponse=false;
 const server=createServer(async(req,res)=>{
  let body='';for await(const chunk of req)body+=chunk;
  bodies.push(body);
  if(revokeOnResponse)authorized=false;
  res.writeHead(200,{'content-type':'application/json'});
  res.end(JSON.stringify({model:'fixture-decision',answers:{next:{type:'choice',choice:answer}},usage:{input_tokens:4,output_tokens:1}}));
 });
 try{
  await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
  const {port}=server.address() as {port:number};
  const core=await sharedRuntime(),config=await core.loadConfig();
  const owner={botId:'fixture-bot',roomId:'assistant-room'};
  store.configure({roomId:owner.roomId,kind:'assistant',goal:'',mode:'auto',paused:false,quiet:false,maxRuns:5,dailyCalls:5,revision:0},0);
  store.bind({botId:owner.botId,kind:'local-native',model:'fixture',modelId:'local',fingerprint:'fixture',revision:1});
  const link=createEvidenceLinker(store,()=>owner);
  const target=meeting('青禾示范中心一组运营协调例会【09：30-10：30】');
  const alias=notice(reschedule+' 联系 agent@example.invalid，13800138000，https://example.invalid/secret','2026青禾中心A例会群');
  const guard=async()=>{if(!authorized)throw Error('source_revoked');};
  const ask=()=>link({...input(target,alias),guard});
  const write=()=>writeFileSync(join(root,'config.json'),JSON.stringify(config));
  config.systemOne={enabled:false};write();
  assert.equal(await ask(),undefined);
  config.systemOne={model:'fixture-decision',apiKey:'fixture-key',baseUrl:'http://127.0.0.1:'+port};write();
  const exact=notice('青禾示范中心一组运营协调例会取消','评审组',group,'exact');
  assert.equal((await link(input(target,exact,alias)))?.via,'context');
  assert.equal(await link(input(target,notice('建议'+reschedule,'青禾中心A例会群'))),undefined);
  assert.equal(await link(input(target,notice(reschedule+' 验证码1234','青禾中心A例会群'))),undefined);
  assert.equal(await link(input(target,...[1,2,3,4].map(id=>({...alias,id:String(id)})))),undefined);
  assert.equal(await link(input(target,{...alias,source:{...group,account:'other'}})),undefined);
  assert.equal(await link(input(target,alias,meeting(target.title,target.deadline!+hour,'other'))),undefined);
  store.setState('assistant-proactivity',{enabled:false});assert.equal(await ask(),undefined);
  store.setState('assistant-proactivity',{enabled:true});
  authorized=false;await assert.rejects(ask(),/source_revoked/);authorized=true;
  assert.equal(bodies.length,0);
  assert.deepEqual(await ask(),{item:alias,relation:'change',via:'model'});
  assert.equal(bodies.length,1);
  assert.match(bodies[0]!,/青禾中心/);
  assert.doesNotMatch(bodies[0]!,/fixture-tenant|受限|13800138000|example\.invalid|fixture-bot|assistant-room|fixture-key|原始标题/);
  answer='suppress';assert.equal(await ask(),undefined);
  answer='none';assert.equal(await ask(),undefined);
  answer='candidate_1';revokeOnResponse=true;await assert.rejects(ask(),/source_revoked/);
  authorized=true;revokeOnResponse=false;
  assert.equal((await ask())?.via,'model');
  assert.equal(await ask(),undefined,'a request beyond the assistant daily budget cannot reach the provider');
  assert.equal(bodies.length,5);
 }finally{
  server.closeAllConnections();
  await new Promise<void>(done=>server.close(()=>done()));
  store.close();
  if(before===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=before;
  rmSync(root,{recursive:true,force:true});
 }
});
