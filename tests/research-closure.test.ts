import {test} from 'node:test';
import assert from 'node:assert/strict';
import {privateTempDir} from './helpers/private-temp.js';
import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {TeamStore} from '../src/service/team-store.js';
import {researchClosureReplies,researchClosureSource,reviewPartialResearch} from '../src/service/research-summary.js';
import type {Upstreams} from '../src/adapters/upstream.js';
import type {TeamRolesState} from '../src/service/team-roles.js';

function fixture(){
 const directory=privateTempDir(join(tmpdir(),'kteam-research-closure-')),store=new TeamStore(directory),room='research',origin='user-request';
 const roles:TeamRolesState={revision:1,signature:'test',status:'ready',coordinatorBotId:'owner',spokespersonBotId:'owner',
  coordinatorSource:'user',duties:{},reason:'fixture'};
 store.configure({roomId:room,kind:'group',goal:'',mode:'auto',paused:false,quiet:false,revision:0,maxRuns:6,dailyCalls:20},0);
 store.setState('team-role-policy:'+room,roles);
 store.bind({botId:'owner',kind:'xiaok-hosted',revision:1,modelId:'fixture',model:'fixture',fingerprint:'fixture'});
 store.enqueue('root',room,origin);
 const source=store.job('root');
 Object.assign(source,{state:'noop',reason:'group_discussion_dispatched',dispatchEvidence:{reason:'passive'},
  groupPlan:{mode:'research',members:['success','missing']}});
 store.save(source);
 for(const botId of source.groupPlan.members){
  store.enqueueFollowup({id:botId,roomId:room,originId:origin,trigger:'group-response',
   groupResponse:{sourceJobId:source.id,botId,mode:'research'}});
 }
 const success=store.job('success'),missing=store.job('missing');
 Object.assign(success,{state:'delivered',results:[{botId:'success',messageId:'verified-reply',taskRef:'task-ref'}]});
 Object.assign(missing,{state:'blocked',reason:'group_research_evidence_missing',failure:{evidence:'captured'}});
 store.save(success);
 store.save(missing);
 return {store,room,origin,roles,source,missing,
  closure:()=>store.jobs(room).find(job=>job.groupResponse?.researchClosure),
  close:()=>{store.close();rmSync(directory,{recursive:true,force:true});}};
}

test('partial research waits for settled outcomes, preserves source jobs and queues one closure',()=>{
 const f=fixture();
 try{
  f.store.save({...f.missing,state:'running'});
  reviewPartialResearch(f.store);
  assert.equal(f.closure(),undefined);
  f.store.save({...f.missing,stopResultUnknown:true});
  reviewPartialResearch(f.store);
  assert.equal(f.closure(),undefined);
  f.store.save(f.missing);
  reviewPartialResearch(f.store);
  reviewPartialResearch(f.store);
  const closure=f.closure();
  assert.equal(closure?.groupResponse.botId,'owner');
  assert.equal(f.store.jobs(f.room).filter(job=>job.groupResponse?.researchClosure).length,1);
  assert.deepEqual(f.store.job('missing'),f.missing);
  const value=researchClosureSource(f.store,closure,f.roles);
  assert.deepEqual(value.receipts,[{botId:'success',messageId:'verified-reply',taskRef:'task-ref'}]);
  assert.throws(()=>researchClosureSource(f.store,closure,{...f.roles,revision:2}),/group_research_closure_scope_changed/);
  f.store.enqueue('new-request',f.room,'new-origin');
  assert.throws(()=>researchClosureSource(f.store,closure,f.roles),/group_research_closure_scope_changed/);
 }finally{f.close();}
});

test('an explicitly addressed research turn does not add a different speaker',()=>{
 const f=fixture();
 try{
  f.store.save({...f.source,dispatchEvidence:{reason:'mention'}});
  reviewPartialResearch(f.store);
  assert.equal(f.closure(),undefined);
 }finally{f.close();}
});

test('closure checks the room, author and task of every original reply',async()=>{
 const receipts=[{botId:'success',messageId:'verified-reply',taskRef:'task-ref'}];
 const message={roomId:'research',messageId:'verified-reply',sender:{kind:'agent',logicalAgentId:'success'},
  sourceRef:{kind:'aimp_reply',taskRef:'task-ref'},text:'Checked source'};
 const upstream=(reply:unknown)=>({conversationMessage:async()=>({message:reply})}) as unknown as Upstreams;
 assert.equal((await researchClosureReplies(upstream(message),'research',receipts))[0]?.text,'Checked source');
 for(const wrong of [
  {...message,roomId:'other'},
  {...message,sender:{kind:'agent',logicalAgentId:'stranger'}},
  {...message,sourceRef:{kind:'aimp_reply',taskRef:'other-task'}},
 ]){
  await assert.rejects(researchClosureReplies(upstream(wrong),'research',receipts),/group_research_closure_scope_changed/);
 }
});
