import {test} from 'node:test';
import assert from 'node:assert/strict';
import {applyFollowup,parseFollowupWrite,projectFollowup} from '../src/protocol/business-followup-policy.js';
import {obstacleLabels,type FollowupAction,type FollowupChange,type FollowupPlan,type FollowupRecord,type WorkSignal} from '../src/protocol/business-followup.js';

const day=Date.parse('2026-12-10T00:00:00+08:00'),minute=60000;
const start=day+11*60*minute,decision=start+15*minute,windowAt=start+60*minute,dueAt=day+41*60*minute;
const plan:FollowupPlan={title:'本期报表由客户财务确认合格',obstacle:'permission',owner:'经办人',dueAt,leadMinutes:45,windowAt,
 alternative:'请主管预留试跑时间',cost:'等待会挤压复核时间'};
const other:FollowupPlan={title:'经办人独立完成并通过复核',obstacle:'manual',dueAt,leadMinutes:180};
const key={roomId:'r',messageId:'m'};
function history(...plans:FollowupPlan[]){
 let record:FollowupRecord|undefined;
 function write(action:FollowupAction,now=start,signal:WorkSignal='none'){
  const expectedRevision=record?.revision??0;
  const events=applyFollowup(record,parseFollowupWrite({...key,expectedRevision,action}),signal,now);
  record={id:'f',...key,events,revision:expectedRevision+1};
 }
 write({kind:'create',plans});
 return {write,change:(change:FollowupChange,now=start,index=0,signal:WorkSignal='none')=>write({kind:'update',index,change},now,signal),
  view:(now=start,signal:WorkSignal='none')=>projectFollowup(record!,signal,now)};
}
const take={kind:'take',person:'主管',text:'仅接手本期试跑，午前反馈'} as const;
const report={kind:'report',text:'线下自报已提交'} as const;
const accept={kind:'accept',by:'客户财务',text:'已核对本期二版合格',occurredAt:dueAt} as const;

test('decision by 11:15 protects the noon option, independent Friday deadlines remain intact',()=>{
 const h=history(plan,other);
 assert.equal(h.view().outcomes[0]!.decideAt,decision);
 assert.equal(h.view(decision-1).outcomes[0]!.due,false);
 assert.equal(h.view(decision).outcomes[0]!.due,true);
 assert.equal(h.view(decision).outcomes[0]!.alternative,plan.alternative);
 const late=h.view(decision+minute).outcomes;
 assert.equal(late[0]!.alternative,'');
 assert.match(late[0]!.recommendation,/预留时间已不足/);
 assert.equal(late[1]!.decideAt,dueAt-180*minute);
 assert.equal(late[1]!.due,false);
 assert.match(h.view(windowAt).outcomes[0]!.consequence,/窗口已过/);
 h.change({kind:'decide',choice:'change',text:'主管代交，待确认'});
 assert.match(h.view().outcomes[0]!.status,/待确认/);
 assert.throws(()=>h.change({kind:'plan',plan:{...plan,title:'只要试跑'}}),/original_locked/);
 h.change({kind:'plan',plan:{...plan,dueAt:dueAt+24*60*minute}});
 h.change(report,dueAt);
 h.change({...accept,occurredAt:dueAt+minute},dueAt+minute);
 assert.match(h.view(dueAt+minute).outcomes[0]!.status,/迟达/);
 assert.equal(h.view(dueAt+minute).outcomes[0]!.original.dueAt,dueAt);
 assert.equal(h.view(dueAt+minute).outcomes[1]!.accepted,undefined);
});

test('notes, decisions, mention, delivery, silence and assignment do not verify a result',()=>{
 const h=history(plan,other);
 h.change({kind:'note',text:'会上提到经办人。客户说可以试试'});
 h.change({kind:'decide',choice:'prepare'});
 assert.equal(h.view().outcomes[0]!.owner,undefined);
 for(const signal of ['none','delivered','review','blocked'] as const){
  assert.throws(()=>h.change(accept,dueAt,0,signal),/evidence_required/);
 }
 h.change(take);
 assert.throws(()=>h.change(take,dueAt+minute),/already_taken/);
 assert.throws(()=>h.change(report,dueAt,0,'active'),/reconcile_required/);
 h.change({kind:'reconcile',result:'not_done',text:'主管已停止且无在途提交'});
 h.change({...take,person:'替补'});
 h.change(report,dueAt);
 assert.equal(h.view(dueAt).outcomes[0]!.accepted,undefined);
 assert.throws(()=>h.change({...accept,occurredAt:dueAt+1},dueAt),/invalid/);
 h.change(accept,dueAt+minute);
 assert.match(h.view().outcomes[0]!.status,/按期达成/);
 assert.throws(()=>h.change(accept,dueAt+minute),/already_accepted/);
 h.change({kind:'correct',obstacle:'returned',text:'核实后发现期间错误'},dueAt+minute);
 const corrected=h.view(dueAt+minute);
 assert.equal(corrected.outcomes[0]!.accepted,undefined);
 assert.equal(corrected.outcomes[0]!.due,true);
 assert.match(corrected.outcomes[0]!.status,/退回/);
 assert.ok(JSON.stringify(corrected.events).includes(accept.text));
 assert.equal(corrected.outcomes[1]!.owner,undefined);
});

test('unresolved side effects lock the affected action, not independent manual observations',()=>{
 const h=history({...plan,obstacle:'unknown'},other);
 for(const signal of ['unknown','unavailable','active'] as const){
  assert.deepEqual(h.view(start,signal).outcomes[0]!.allowed,['note']);
  assert.throws(()=>h.change({kind:'reconcile',result:'not_done',text:'自行声称未执行'},start,0,signal),/reconcile_required/);
 }
 for(const c of [report,take,{kind:'correct',text:'从头再来',obstacle:'clear'} as const]){
  assert.throws(()=>h.change(c),/reconcile_required/);
 }
 h.change(take,start,1);
 h.change({kind:'reconcile',result:'done',text:'查到先前回执'});
 assert.equal(h.view().outcomes[0]!.report,'查到先前回执');
 h.change(accept,dueAt);
 assert.deepEqual(h.view(dueAt,'unknown').outcomes[0]!.allowed,['note']);
 assert.equal(h.view(dueAt).outcomes[1]!.owner,take.person);
});

test('unverified and missed are separate outcomes, only actual confirmation can supersede either',()=>{
 for(const result of ['unverified','missed'] as const){
  const h=history(plan);
  const close={kind:'close',result,text:'已到期限，记录当时所见'} as const;
  assert.throws(()=>h.change(close),/evidence_required/);
  h.change(close,dueAt);
  const closed=h.view(dueAt).outcomes[0]!;
  assert.equal(closed.closed?.result,result);
  assert.equal(closed.due,false);
  assert.equal(closed.accepted,undefined);
  assert.throws(()=>h.change(take,dueAt),/evidence_required/);
  h.change({kind:'correct',text:'补到签收凭据',obstacle:'clear'},dueAt+minute);
  h.change(report,dueAt+minute);
  h.change(accept,dueAt+minute);
  assert.match(h.view().outcomes[0]!.status,/按期达成/);
 }
});

test('pause is private and invalid writes cannot extend authority or erase an earlier goal',()=>{
 const h=history(plan);
 h.write({kind:'stop'});
 assert.equal(h.view(dueAt).outcomes[0]!.due,false);
 assert.throws(()=>h.change(take),/stopped/);
 h.write({kind:'resume'},dueAt);
 assert.equal(h.view(dueAt).outcomes[0]!.due,true);
 assert.throws(()=>h.write({kind:'add',plan}),/invalid/);
 assert.throws(()=>history(plan,plan),/invalid/);
 assert.throws(()=>history({...plan,windowAt:dueAt+1}),/invalid/);
 assert.throws(()=>history({...plan,leadMinutes:-1}),/invalid/);
 assert.throws(()=>h.change({...accept,by:' '},dueAt),/invalid/);
 assert.throws(()=>h.change({...take,text:''}),/invalid/);
 assert.throws(()=>parseFollowupWrite({...key,expectedRevision:0,action:{kind:'create',plans:[{...plan,approved:true}]}}),/invalid/);
 assert.throws(()=>applyFollowup(h.view(),{...key,expectedRevision:1,action:{kind:'stop'}},'none',dueAt),/conflict/);
 for(const obstacle of Object.keys(obstacleLabels) as FollowupPlan['obstacle'][]){
  const row=history({...plan,obstacle}).view().outcomes[0]!;
  for(const detail of [row.preparation,row.question,row.resumeWhen,row.recommendation,row.consequence])assert.ok(detail);
 }
});
test('reopening after a rejection invalidates obsolete receipts and cannot silently reassign pending work',()=>{
 for(const returned of [false,true]){
  const h=history(plan);
  h.change(take);
  if(returned)h.change(report,dueAt);
  h.change({kind:'close',result:'unverified',text:'未获财务反馈'},dueAt);
  h.change({kind:'correct',obstacle:'returned',text:'旧版已退回'},dueAt+minute);
  const row=h.view(dueAt+minute).outcomes[0]!;
  assert.equal(row.report,undefined);
  assert.equal(row.owner,returned?undefined:take.person);
  assert.equal(row.allowed.includes('accept'),false);
  assert.equal(row.allowed.includes('take'),returned);
  assert.throws(()=>h.change(accept,dueAt+minute));
 }
});
