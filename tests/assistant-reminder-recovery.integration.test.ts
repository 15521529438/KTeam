import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {realUpstreams} from './helpers/real-upstreams.js';
import {KTeamError} from '../src/errors.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {AssistantDaily} from '../src/service/assistant-daily.js';
import {dailyBriefPublisher} from '../src/service/assistant-daily-delivery.js';
import {defaultDaily,type DailySource} from '../src/protocol/assistant-daily.js';

const models={catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture-model',fingerprint:'frozen'})};

for(const invalidate of ['authorization','calendar'] as const)test('08/09 – '+invalidate+' changes during admission are unsent, a lost receipt reconciles after restart without another POST',async()=>{
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 const f=await realUpstreams();
 let store=new TeamStore(f.root),daily:AssistantDaily|undefined;
 try{
  const owner=await new TeamCoordinator(f.upstream,store,1,models).bootstrap({requestSource:'user'});
  const source:DailySource={kind:'yzj-calendar',id:'calendar',account:'fixture',revision:'1',label:'合成日历'};
  const now=Date.now(),start=now+10*60000;
  const meeting={source,id:'calendar-entry',title:'联合验收周会',detail:'私人笔记',observedAt:now,urgent:false,deadline:start,calendarEnd:start+1800000,calendarBusy:true};
  store.setState('assistant-daily-plan',{revision:1,changedAt:now,skips:[],config:{...defaultDaily('Asia/Shanghai'),sources:[source]}});
  let valid=true,removed=false,block=true,offline=false,attempts=0;
  const aimp=f.upstream.aimp.bind(f.upstream),messages=f.upstream.messages.bind(f.upstream);
  f.upstream.aimp=async(room:string,command:string,input:unknown)=>{
   const result=await aimp(room,command,input);
   if(command==='begin-execution'&&block){
    if(invalidate==='authorization')valid=false;
    else removed=true;
   }
   if(command==='chat'){
    attempts++;
    offline=true;
    throw new KTeamError('upstream_operation_unknown',503);
   }
   return result;
  };
  f.upstream.messages=async(...args:unknown[])=>{
   if(offline)throw new KTeamError('upstream_unavailable',503);
   return messages(...args);
  };
  const service=()=>new AssistantDaily(store,{
   catalog:async()=>({sources:[source],yzjAvailable:true}),current:async()=>valid,scan:async()=>removed?{items:[],partial:true,cancelled:[{id:'event',start}]}:{items:[meeting],partial:true},
   original:async()=>({url:undefined}),newsSource:async()=>assert.fail('unexpected source'),
  },()=>owner.roomId,()=>now,async()=>{},dailyBriefPublisher(f.upstream,store,new TeamCoordinator(f.upstream,store,1,models),()=>owner,1));
  daily=service();
  const outcome=()=>store.state<any[]>('assistant-reminder-results')?.[0].status;
  const receipt=()=>Object.values(store.state<Record<string,{status:string;messageId?:string}>>('assistant-daily-meeting-reminders')??{})[0];
  await daily.refresh();
  assert.equal(attempts,0);
  assert.equal(outcome(),'unsent');
  assert.equal(receipt(),undefined);
  valid=true;removed=false;block=false;
  await daily.refresh();
  assert.equal(attempts,1);
  assert.equal(outcome(),'unconfirmed');
  assert.equal(receipt()?.status,'unconfirmed');
  assert.equal(store.state<any[]>('assistant-reminder-pending')?.length,1);
  assert.doesNotMatch(JSON.stringify(store.state('assistant-reminder-pending')),/联合验收周会|私人笔记/);
  await daily.close();store.close();
  offline=false;
  store=new TeamStore(f.root);
  daily=service();
  await daily.refresh();
  await daily.refresh();
  const accepted=(await messages(owner.roomId,0,100)).messages as any[];
  const reminders=accepted.filter(m=>m.text.includes('联合验收周会'));
  assert.equal(reminders.length,1);
  assert.equal(attempts,1);
  assert.equal(outcome(),'sent');
  assert.equal(receipt()?.status,'sent');
  assert.equal(receipt()?.messageId,reminders[0].messageId);
  assert.deepEqual(store.state('assistant-reminder-pending'),[]);
 }finally{await daily?.close();store.close();await f.close();}
});
