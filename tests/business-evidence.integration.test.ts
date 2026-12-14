import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {createDesktopAPI} from '../desktop/semantic-api.js';
import {hostRequest} from '../src/service/client.js';
import {initConfig} from '../src/service/config.js';
import {startHost} from '../src/service/server.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {CollaborationService,LOCAL_HUMAN} from '../src/service/collaboration.js';
import {realUpstreams} from './helpers/real-upstreams.js';
import type {FollowupChange,Obstacle} from '../src/protocol/business-followup.js';

// These are supplied observations, not claims that the model can infer the hidden answer.
const domains=[
 {title:'客户验收本期试点启动',notes:['电话答应演示，没有正式启动记录','上期同名试点已结束','速记漏掉了不允许中的不','两份纪要引用同一次访谈','私下说暂缓，群里仍写周五','审批人未答复','客户已撤回数据许可','已有演示环境，缺真实数据许可']},
 {title:'采购方确认本批货款到账',notes:['口头说已打款，未见回执','同金额属于另一批','会议否认本批已到账，速记写反','两个截图来自同一个转述','群里称已结清，收款人说只到一半','收款人拒绝查询','银行撤回先前回执','已补签，提交超时，未知是否到账']},
 {title:'培训活动按约定举办',notes:['电话说能来，未见主持人确认','重名培训班，日期不同','速记把备选人记成主讲人','两位联络人都在转述同封邮件','场地私下说已取消，群里仍有排期','主讲人失联，不能推定其已退出','主办方改期，旧邀请仍在','场地已订，线上接入尚缺许可']}
];
type Note=Extract<FollowupChange,{kind:'note'}>;
const variants:[Obstacle,Note['source'],Note['impact'],RegExp][]=[
 ['facts','oral',undefined,/哪一步/],['facts','group','changed',/更改/],
 ['facts','memo','conflict',/决定/],['facts','meeting',undefined,/未确认/],
 ['decision','customer','conflict',/谁确认/],['owner','customer',undefined,/接手/],
 ['permission','customer','changed',/影响/],['permission','meeting',undefined,/许可/]
];
test('24 business cases keep personal facts, claims, conflicts and corrections off shared surfaces',async t=>{
 const f=await realUpstreams(),root=join(f.root,'host');
 let host:Awaited<ReturnType<typeof startHost>>|undefined;
 try{
  initConfig(root,{version:1,brokerUrl:f.upstream.options.brokerUrl,kswarmUrl:f.upstream.options.kswarmUrl});
  const store=new TeamStore(root),user={requestSource:'user'};
  const coordinator=new TeamCoordinator(f.upstream,store,1,{
   catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'})
  });
  const roomId=await (async()=>{
   const member=await coordinator.createMember({name:'协调人',modelId:'fixture',requestId:'case-member'},user);
   const group=await coordinator.createGroup({title:'业务讨论',memberAgentIds:[member.bot.id],requestId:'business-cases'},user);
   return group.room.roomId as string;
  })().finally(()=>store.close());
  const messages:string[]=[];
  for(const {title} of domains)for(let i=0;i<8;i++){
   const result=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_'+String(messages.length+1).padStart(32,'0'),
    room_id:roomId,thread_id:'business-cases',from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),
    act:'chat',source_level:'principal',body:title+'，讨论记录 '+(i+1)});
   messages.push(String(result.messageId));
  }
  host=await startHost({root,upstream:f.upstream.options});
  const api=createDesktopAPI((route,value)=>hostRequest(root,'kteam-main',route,value));
  const shared=async()=>({messages:(await f.upstream.messages(roomId,0,50)).messages,
   members:(await f.upstream.membership(roomId)).members,shared:(await f.upstream.conversationData(roomId)).shared});
  const before=await shared(),deadline=Date.now()+300000;
  let k=0;
  for(const {title,notes} of domains)for(const [i,text] of notes.entries()){
   await t.test(title+' · '+text,async()=>{
    const messageId=messages[k++]!;
    const [obstacle,source,impact,question]=variants[i]!;
    const unknown=i===7&&title.includes('货款');
    const write=(expectedRevision:number,action:unknown)=>api.changeBusinessFollowup({roomId,messageId,expectedRevision,action});
    await write(0,{kind:'create',plans:[{title,obstacle,dueAt:deadline,leadMinutes:0,alternative:'沿用原有安排'}]});
    const note=(expectedRevision:number,change:Note)=>write(expectedRevision,{kind:'update',index:0,change});
    const {item}=await note(1,{kind:'note',source,text,impact:unknown?'unknown':impact});
    const row=item.outcomes[0];
    assert.equal(row.obstacle,unknown?'unknown':impact??obstacle);
    assert.match(row.question,unknown?/已生效/:question);
    assert.ok(row.preparation&&row.resumeWhen);
    assert.equal(row.owner,undefined);
    assert.equal(row.accepted,undefined);
    if(impact||unknown)assert.equal(row.alternative,'');
    if(unknown){
     await assert.rejects(note(2,{kind:'note',impact:'changed',text:'不要核对'}),/reconcile_required/);
     assert.deepEqual(row.allowed,['note','reconcile']);
    }
    const updated=await note(2,{kind:'note',source:'oral',text:'另有口头意见，尚未复核'});
    assert.equal(updated.item.outcomes[0].accepted,undefined);
    assert.deepEqual(await shared(),before);
   });
  }
  const list=await api.businessFollowups({roomId});
  assert.equal(list.items.length,24);
  const due=await api.businessFollowupDue();
  assert.deepEqual(due.items,[]);
  assert.equal(due.nextAt,deadline);
  await assert.rejects(hostRequest(root,'kteam-companion','/v1/business-followups?roomId='+roomId),/user_action_required/);
  assert.deepEqual(await shared(),before);
 }finally{
  await host?.close();
  await f.close();
 }
});
