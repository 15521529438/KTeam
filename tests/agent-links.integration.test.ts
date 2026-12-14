import{test}from'node:test';import assert from'node:assert/strict';import{randomBytes}from'node:crypto';import{realUpstreams}from'./helpers/real-upstreams.js';import{TeamStore}from'../src/service/team-store.js';import{TeamCoordinator,normalizeTeamTitle}from'../src/service/coordination.js';import{AgentLinks,agentLinkSupported}from'../src/service/agent-links.js';import{OnboardingService}from'../src/service/onboarding.js';import{CollaborationService,LOCAL_HUMAN}from'../src/service/collaboration.js';import{KTeamError}from'../src/errors.js';
const user={requestSource:'user'},identity=async()=>({model:'fixture-model',fingerprint:'fixture'}),models={catalog:async()=>({defaultModelId:'fixture'}),identity};
async function setup(){const f=await realUpstreams({agentClis:['codex']}),store=new TeamStore(f.root),coordinator=new TeamCoordinator(f.upstream,store,1,models),links=new AgentLinks(f.upstream,store,coordinator,Date.now,identity);return{...f,store,coordinator,links,async close(){links.close();store.close();await f.close();}};}
async function candidate(f:Awaited<ReturnType<typeof setup>>,name='原会话',botId?:string){const invitation=await f.links.invite({name,driver:'codex',requestId:randomBytes(16).toString('hex'),...(botId?{botId}:{})}),credential={id:invitation.id,token:randomBytes(32).toString('hex')},claim={clientId:randomBytes(16).toString('hex'),token:credential.token,workspace:f.root};const view=f.links.claim(invitation.id,claim);return{invitation,credential,claim,view};}
async function connected(f:Awaited<ReturnType<typeof setup>>,name='原会话',botId?:string){const c=await candidate(f,name,botId),view=await f.links.approve({id:c.invitation.id,expectedHash:c.view.approvalHash});return{...c,view};}
async function human(f:any,roomId:string,body='请说明你看到的测试材料'){return new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_'+randomBytes(16).toString('hex'),room_id:roomId,thread_id:'thread-'+roomId,from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body});}
test('explicit group mentions between external Bots wake only the addressed member, with bounded reply chains',async()=>{
 const f=await setup();
 try{
  const alpha=await connected(f,'甲成员'),beta=await connected(f,'乙成员'),gamma=await connected(f,'Member C');
  const delta=await connected(f,'丁成员'),outsider=await connected(f,'群外成员');
  const group=await f.coordinator.createGroup({title:'测试群',goal:'',requestId:'peer-mention-group',
   memberAgentIds:[alpha.view.botId,beta.view.botId,gamma.view.botId,delta.view.botId]},user);
  const roomId=group.room.roomId;
  const origin=await human(f,roomId);
  assert.ok(typeof origin.messageId==='string');
  const {messages}=await f.links.listen(alpha.credential,{roomId,after:0,wait:0});
  const after=messages.at(-1)!.roomSequence;
  const send=(agent:typeof alpha,originId:string,text:string)=>f.links.reply(agent.credential,{roomId,originId,text});
  const read=(agent:typeof alpha,cursor=after)=>f.links.listen(agent.credential,{roomId,after:cursor,wait:0});
  const waiting=f.links.listen(beta.credential,{roomId,after,wait:30});
  const first=await send(alpha,origin.messageId,'@乙成员，请核对。@甲成员 @群外成员\n> @丁成员\n`@丁成员` 邮件 a@丁成员.example @丁成员二\n```text\n@丁成员\n```');
  const [request]= (await waiting).requests;
  assert.equal(request!.messageId,first.messageId);
  assert.equal(request!.sender.logicalAgentId,alpha.view.botId);
  assert.deepEqual((await read(delta)).requests,[]);
  assert.deepEqual((await read(alpha)).requests,[]);
  await assert.rejects(read(outsider),/agent_room_forbidden/);
  await assert.rejects(send(delta,first.messageId,'未被点名'),/agent_origin_not_found/);
  const peerBody='@甲成员，已核对。';
  const second=await send(beta,first.messageId,peerBody);
  assert.equal((await send(beta,first.messageId,peerBody)).messageId,second.messageId);
  const [back]=(await read(alpha)).requests;
  assert.equal(back!.messageId,second.messageId);
  assert.equal(back!.sender.logicalAgentId,beta.view.botId);
  const third=await send(alpha,second.messageId,'@Member C 请继续。');
  assert.deepEqual((await read(gamma)).requests,[]);
  await assert.rejects(send(gamma,third.messageId,'点名轮次已用完'),/agent_origin_not_found/);
  const duplicate=await send(gamma,origin.messageId,'@乙成员，另一份点名。');
  const betaPage=await read(beta);
  assert.deepEqual(betaPage.requests.map(r=>[r.messageId,r.answered]),[[first.messageId,true]]);
  await assert.rejects(send(beta,duplicate.messageId,'同一条用户原文只接一次点名'),/agent_reply_conflict/);
  const next=await human(f,roomId);
  assert.ok(typeof next.messageId==='string');
  const newMention=await send(alpha,next.messageId,'(@member c) 请看下一条。');
  assert.equal((await read(gamma)).requests.at(-1)?.messageId,newMention.messageId);
  const recorded=(await f.upstream.messages(roomId,0,100)).messages;
  assert.deepEqual(recorded.filter((m:any)=>[second.messageId,third.messageId].includes(m.messageId))
   .map((m:any)=>m.replyToMessageId),[first.messageId,second.messageId]);
 }finally{await f.close();}
});
test('model selection provisions the default assistant without naming; reopening never creates another Bot',async()=>{const f=await setup();try{const onboarding=new OnboardingService(f.store,f.coordinator,f.upstream);const before=(await f.upstream.listBots()).agents.length;assert.equal(onboarding.snapshot().step,'welcome');assert.equal((await f.upstream.listBots()).agents.length,before);onboarding.update({step:'create',name:'我的搭档'});const results=await Promise.all([onboarding.create({modelId:'fixture'}),onboarding.create({modelId:'fixture'})]);assert.equal(results[0].roomId,results[1].roomId);assert.equal((await f.upstream.listTeams()).rooms.length,1);const reopened=new OnboardingService(f.store,f.coordinator,f.upstream);assert.equal(reopened.snapshot().status,'done');assert.equal(reopened.snapshot().roomId,results[0].roomId);assert.equal((await f.upstream.getTeam(results[0].roomId)).room.title,'小K助理');}finally{await f.close();}});
test('public invite is not authority; private claimant proof and exact visible hash need user approval',async()=>{const f=await setup();try{const before=(await f.upstream.listBots()).agents.length,c=await candidate(f);assert.equal((await f.upstream.listBots()).agents.length,before);assert.throws(()=>f.links.claim(c.invitation.id,{...c.claim,token:randomBytes(32).toString('hex')}),/agent_invite_claimed/);assert.throws(()=>f.links.session({...c.credential,token:randomBytes(32).toString('hex')}),/agent_authentication_required/);await assert.rejects(Promise.resolve().then(()=>f.links.rooms(c.credential)),/agent_approval_required/);await assert.rejects(f.links.approve({id:c.invitation.id,expectedHash:'changed'}),/agent_candidate_changed/);const results=await Promise.all(Array.from({length:5},()=>f.links.approve({id:c.invitation.id,expectedHash:c.view.approvalHash})));assert.equal(new Set(results.map(r=>r.roomId)).size,1);assert.equal((await f.upstream.listBots()).agents.length,before+1);assert.equal(f.store.binding(results[0].botId),null);assert.equal(f.links.view(c.invitation.id).receiving,false);assert.equal(JSON.stringify(f.links.view(c.invitation.id)).includes(c.credential.token),false);}finally{await f.close();}});
test('original agent reads and replies to its own room as itself; one logical reply cannot change id or body',async()=>{const f=await setup();try{const c=await connected(f),origin=await human(f,c.view.roomId);const read=await f.links.listen(c.credential,{roomId:c.view.roomId,after:0,wait:0});assert.equal(read.requests[0]!.messageId,origin.messageId);assert.equal(read.requests[0]!.redelivered,false);assert.equal((await f.links.listen(c.credential,{roomId:c.view.roomId,after:0,wait:0})).requests[0]!.redelivered,true);const first=await f.links.reply(c.credential,{roomId:c.view.roomId,originId:origin.messageId,text:'原会话已收到合成材料。'});assert.equal((await f.links.reply(c.credential,{roomId:c.view.roomId,originId:origin.messageId,text:'原会话已收到合成材料。'})).messageId,first.messageId);await assert.rejects(f.links.reply(c.credential,{roomId:c.view.roomId,originId:origin.messageId,text:'另一份答复'}),/agent_reply_conflict/);assert.throws(()=>f.links.reply(c.credential,{roomId:c.view.roomId,originId:origin.messageId,text:'x',botId:'forged'}),/unknown_field/);const messages=(await f.upstream.messages(c.view.roomId,0,100)).messages;assert.equal(messages.length,3);assert.equal(messages[0].sourceRef.kind,'bot_introduction');assert.equal(messages[2].sender.logicalAgentId,c.view.botId);assert.equal(messages[2].sourceRef.verifiedExecution,false);assert.equal(f.store.jobs(c.view.roomId).length,0);const other=await connected(f,'另一个Agent');await assert.rejects(f.links.listen(c.credential,{roomId:other.view.roomId,after:0,wait:0}),/agent_room_forbidden/);}finally{await f.close();}});
test('revoke fences a suspended read and lost reply receipt is reconciled without a second write',async()=>{const f=await setup();try{const c=await connected(f);const listening=f.links.listen(c.credential,{roomId:c.view.roomId,after:0,wait:5});const rejected=assert.rejects(listening,/agent_link_revoked/);await new Promise(r=>setTimeout(r,20));assert.equal((await f.links.revoke(c.invitation.id)).status,'revoked');await rejected;const second=await connected(f,'可恢复会话'),origin=await human(f,second.view.roomId);const send=f.upstream.externalReply.bind(f.upstream);let writes=0;f.upstream.externalReply=async(...args:any[])=>{writes++;await send(...args);throw new KTeamError('upstream_operation_unknown',503);};const result=await f.links.reply(second.credential,{roomId:second.view.roomId,originId:origin.messageId,text:'唯一答复'});assert.ok(result.messageId);await f.links.reply(second.credential,{roomId:second.view.roomId,originId:origin.messageId,text:'唯一答复'});assert.equal(writes,1);}finally{await f.close();}});
test('an existing Bot can switch to the original session and back without duplicating its room',async()=>{const f=await setup();try{const bot=await f.coordinator.createMember({name:'CTO',modelId:'fixture',requestId:'source-switch'},user);const c=await candidate(f,'CTO',bot.bot.id);assert.ok(f.store.binding(bot.bot.id));const active=await f.links.approve({id:c.invitation.id,expectedHash:c.view.approvalHash});assert.equal(active.botId,bot.bot.id);assert.equal(active.roomId,bot.roomId);assert.equal(f.store.binding(bot.bot.id),null);await f.coordinator.guardConversation(bot.roomId);await f.links.useSystem({botId:bot.bot.id});assert.ok(f.store.binding(bot.bot.id));await f.coordinator.guardConversation(bot.roomId);assert.equal((await f.upstream.listTeams()).rooms.length,1);assert.throws(()=>f.links.session(c.credential),/agent_link_revoked/);}finally{await f.close();}});
test('group creation is quiet and immediately accepts chat; renaming never starts work',async()=>{const f=await setup();try{assert.equal(normalizeTeamTitle('组建产品团队'),'产品团队');assert.equal(normalizeTeamTitle('产品团队组建'),'产品团队');const bot=await f.coordinator.createMember({name:'PM',modelId:'fixture',requestId:'group-goal'},user);const group=await f.coordinator.createGroup({title:'产品团队',memberAgentIds:[bot.bot.id],requestId:'draft-group'},user),roomId=group.room.roomId;assert.equal(f.store.settings(roomId)?.paused,false);assert.equal((await f.upstream.messages(roomId,0,100)).messages.length,0);assert.equal(f.store.jobs(roomId).length,0);await f.coordinator.editGroup({roomId,title:'产品团队',requestId:'rename'});assert.equal(f.store.jobs(roomId).length,0);const original=await human(f,roomId,'我们先讨论这个团队要解决什么问题');assert.ok(original.messageId);assert.equal((await f.upstream.messages(roomId,0,100)).messages.length,1);await assert.rejects(f.coordinator.editGroup({roomId,title:'产品团队',goal:'forced',start:true,requestId:'old-gate'}),/unknown_field/);}finally{await f.close();}});

test('activation rolls back local source, references and connected receipt together, and a retry resumes',async()=>{const f=await setup();try{const bot=await f.coordinator.createMember({name:'原子切换',modelId:'fixture',requestId:'atomic-source'},user),c=await candidate(f,'原子切换',bot.bot.id),save=f.store.setState.bind(f.store);let fail=true;f.store.setState=(key,value)=>{if(fail&&key==='external-bot:'+bot.bot.id)throw Error('injected_local_write_failure');return save(key,value);};await assert.rejects(f.links.approve({id:c.invitation.id,expectedHash:c.view.approvalHash}),/injected_local_write_failure/);assert.equal(f.links.view(c.invitation.id).status,'confirming');assert.ok(f.store.binding(bot.bot.id));assert.equal(f.store.state('external-bot:'+bot.bot.id),null);fail=false;const connected=await f.links.approve({id:c.invitation.id,expectedHash:c.view.approvalHash});assert.equal(connected.status,'connected');assert.equal((await f.links.rooms(c.credential)).rooms.length,1);assert.equal((await f.upstream.listTeams()).rooms.length,1);}finally{await f.close();}});
test('concurrent conflicting replies do not share success; definitive rejection can revoke without replay',async()=>{const f=await setup();try{const c=await connected(f),origin=await human(f,c.view.roomId),results=await Promise.allSettled(['A','B'].map(text=>f.links.reply(c.credential,{roomId:c.view.roomId,originId:origin.messageId,text})));assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.filter(r=>r.status==='rejected').length,1);assert.equal((await f.upstream.messages(c.view.roomId,0,100)).messages.length,3);const c2=await connected(f,'明确拒绝'),o2=await human(f,c2.view.roomId);let posts=0;f.upstream.externalReply=async()=>{posts++;throw new KTeamError('room_revision_conflict',409);};await assert.rejects(f.links.reply(c2.credential,{roomId:c2.view.roomId,originId:o2.messageId,text:'不会重发'}),/room_revision_conflict/);await assert.rejects(f.links.reply(c2.credential,{roomId:c2.view.roomId,originId:o2.messageId,text:'不会重发'}),/room_revision_conflict/);assert.equal(posts,1);assert.equal((await f.links.revoke(c2.invitation.id)).status,'revoked');}finally{await f.close();}});
test('a mixed group keeps hosted members after another Bot switches source; competing source approvals leave one current link',async()=>{const f=await setup();try{const a=await f.coordinator.createMember({name:'混合A',modelId:'fixture',requestId:'mixed-a'},user),b=await f.coordinator.createMember({name:'混合B',modelId:'fixture',requestId:'mixed-b'},user),c1=await candidate(f,'混合A',a.bot.id),c2=await candidate(f,'混合A',a.bot.id);await Promise.all([f.links.approve({id:c1.invitation.id,expectedHash:c1.view.approvalHash}),f.links.approve({id:c2.invitation.id,expectedHash:c2.view.approvalHash})]);const links=f.links.list().filter(l=>l.status==='connected');assert.equal(links.length,1);assert.equal(f.links.forBot(a.bot.id)?.id,links[0]!.id);const group=await f.coordinator.createGroup({title:'混合团队',goal:'',memberAgentIds:[a.bot.id,b.bot.id],requestId:'mixed-group'},user);assert.notEqual(f.store.settings(group.room.roomId)?.delivery,'external-agent');await f.links.useSystem({botId:a.bot.id});assert.ok(f.store.binding(a.bot.id));assert.ok(f.store.binding(b.bot.id));}finally{await f.close();}});
test('pause withholds external work and fences a reply suspended during scope reads while preserving prior receipts',async()=>{const f=await setup();try{const c=await connected(f),origin=await human(f,c.view.roomId);f.store.pause(c.view.roomId);assert.equal((await f.links.listen(c.credential,{roomId:c.view.roomId,after:0,wait:0})).requests.length,0);await assert.rejects(f.links.reply(c.credential,{roomId:c.view.roomId,originId:origin.messageId,text:'不能在暂停时发出'}),/team_paused/);f.store.resume(c.view.roomId);const sent=await f.links.reply(c.credential,{roomId:c.view.roomId,originId:origin.messageId,text:'唯一确认回复'});f.store.pause(c.view.roomId);assert.equal((await f.links.reply(c.credential,{roomId:c.view.roomId,originId:origin.messageId,text:'唯一确认回复'})).messageId,sent.messageId);f.store.resume(c.view.roomId);const next=await human(f,c.view.roomId,'第二条材料'),check=f.upstream.requireExternalMessages.bind(f.upstream);f.upstream.requireExternalMessages=async()=>{await check();f.store.pause(c.view.roomId);};await assert.rejects(f.links.reply(c.credential,{roomId:c.view.roomId,originId:next.messageId,text:'挂起中被暂停，不得发出'}),/team_paused/);assert.equal((await f.upstream.messages(c.view.roomId,0,100)).messages.filter((m:any)=>m.sourceRef?.kind==='external_agent_reply').length,1);}finally{await f.close();}});
test('canary: the pinned KSwarm resolves and registers an external CLI on every supported platform',async()=>{const f=await realUpstreams({agentClis:['codex']});try{const body={id:'kteam-canary-'+randomBytes(8).toString('hex'),name:'外部探针',description:'KTeam 团队成员',runtimeType:'codex',runtimeSource:'kteam-external-agent',capabilities:[],maxConcurrentTasks:1};
 const created=await f.upstream.createBot(body) as any;assert.equal(created.agent.runtimeType,'codex');}finally{await f.close();}});
test('Windows linking uses the fixed CLI discovery while invitations still need capability and explicit approval',async()=>{
 for(const platform of ['win32','darwin','linux'] as const)for(const driver of ['codex','kimi','zcode','other','xiaok'])assert.equal(agentLinkSupported(driver,platform),true,platform+' '+driver);
 assert.equal(agentLinkSupported('unknown','win32'),false);
 const f=await setup();try{const before=(await f.upstream.listBots()).agents.length,invitation=await f.links.invite({name:'fixture',driver:'codex',requestId:randomBytes(16).toString('hex')});assert.equal(invitation.status,'issued');assert.equal((await f.upstream.listBots()).agents.length,before);const count=f.links.list().length,probe=f.upstream.probe.bind(f.upstream);f.upstream.probe=async()=>({...await probe(),ready:false});await assert.rejects(f.links.invite({name:'unavailable',driver:'codex',requestId:randomBytes(16).toString('hex')}),/agent_service_upgrade_required/);assert.equal(f.links.list().length,count);assert.equal((await f.upstream.listBots()).agents.length,before);}finally{await f.close();}
});

test('the original session only shows a waiting notice for an outstanding direct submission',async()=>{
 const f=await setup();
 try{
  const c=await connected(f),roomId=c.view.roomId;
  assert.equal(f.links.forRoom(roomId)?.pendingOriginId,null);
  const delivered=await human(f,roomId);
  const originId=String(delivered.messageId);
  f.store.prepareSubmission('pending-indicator',roomId,'test',{});
  f.store.completeSubmission('pending-indicator',originId,false);
  assert.equal(f.links.forRoom(roomId)?.pendingOriginId,originId);
  assert.equal(f.links.forRoom(roomId)?.pendingPickedUp,false);
  const preview=await f.links.readiness(c.credential,{roomId,after:0,wait:0});
  assert.deepEqual(Object.keys(preview.requests[0]!).sort(),['answered','messageId','roomSequence']);
  assert.equal(f.links.forRoom(roomId)?.pendingPickedUp,false);
  const read=await f.links.listen(c.credential,{roomId,after:0,wait:0});
  assert.equal(read.requests[0]?.redelivered,false);
  assert.equal(f.links.forRoom(roomId)?.pendingPickedUp,true);
  await f.links.reply(c.credential,{roomId,originId,text:'已处理'});
  assert.equal(f.links.forRoom(roomId)?.pendingOriginId,null);
  assert.equal(f.links.forRoom(roomId)?.pendingPickedUp,false);
 }finally{await f.close();}
});
test('approved external sessions appear in the member picker until revoked',async()=>{
 const f=await setup();
 try{
  const c=await connected(f);
  const catalog=new CollaborationService(f.upstream,f.store);
  const entry=async()=>(await catalog.bots()).bots.find(bot=>bot.id===c.view.botId);
  assert.equal(f.store.binding(c.view.botId),null);
  assert.equal((await entry())?.directoryMember,true);
  await f.links.revoke(c.invitation.id);
  assert.equal((await entry())?.directoryMember,false);
 }finally{await f.close();}
});

test('group receipts track the addressed message without acknowledging it or exposing credentials',async()=>{
 const f=await setup();
 try{
  const a=await connected(f,'甲成员'),b=await connected(f,'乙成员');
  const group=await f.coordinator.createGroup({title:'回执测试',goal:'',requestId:'receipt-test-group',memberAgentIds:[a.view.botId,b.view.botId]},user);
  const roomId=group.room.roomId,origin=await human(f,roomId,'@甲成员 请核对');
  const originId=origin.messageId as string,ids=new Set([originId]);
  const receipts=()=>f.links.groupPickups(roomId,ids);
  assert.deepEqual(receipts(),[]);
  const revision=f.store.viewRevision(roomId);
  await f.links.listen(a.credential,{roomId,after:0,wait:0});
  assert.ok(f.store.viewRevision(roomId)>revision);
  assert.deepEqual(receipts(),[{originId,botId:a.view.botId,state:'picked'}]);
  assert.deepEqual(f.links.groupPickups(b.view.roomId,ids),[]);
  assert.deepEqual(f.links.groupPickups(roomId,new Set(['other'])),[]);
  await f.links.listen(a.credential,{roomId,after:0,wait:0});
  assert.equal(receipts().length,1);
  await f.links.reply(a.credential,{roomId,originId,text:'已核对'});
  assert.deepEqual(receipts(),[{originId,botId:a.view.botId,state:'sent'}]);
 }finally{await f.close();}
});

test('group message projection retains only validated mention addresses, without the envelope',async()=>{
 const {projectMessage}=await import('../src/service/conversation-pages.js');
 const mentions=['agent://kteam.local/example'];
 const row={sender:{kind:'user'},text:'请核对',sourceRef:{kind:'aimp_l0',envelope:{mentions,body:'hidden'}}};
 const message=projectMessage(row);
 assert.deepEqual(message.mentions,mentions);
 assert.equal(message.envelope,undefined);
 assert.equal(projectMessage({...row,sender:{kind:'agent'}}).mentions,undefined);
});
