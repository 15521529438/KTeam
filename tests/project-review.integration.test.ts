import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {mkdirSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {ConversationService} from '../src/service/conversation.js';
import {BusinessFollowups} from '../src/service/business-followup.js';
import {CollaborationService,LOCAL_HUMAN} from '../src/service/collaboration.js';
import {WorkFacts} from '../src/service/work-facts.js';
import {TeamStore} from '../src/service/team-store.js';
import {ProjectReview} from '../src/service/project-review.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {modelIdentity,sharedRuntime} from '../src/runtime/native.js';
import {realUpstreams} from './helpers/real-upstreams.js';

test('项目四种协作模式在真实服务重启读回、拒绝伪造及旧版本、按实际请求计费、质量门禁绑定提交',{timeout:90000},async()=>{
 const f=await realUpstreams(),root=join(f.root,'config'),old=process.env.KTEAM_MODEL_CONFIG_DIR;
 mkdirSync(root);process.env.KTEAM_MODEL_CONFIG_DIR=root;
 const observed:string[][]=[[],[]],markers=[randomUUID(),randomUUID()];let failNext=false;
 const servers=observed.map((calls,i)=>createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;
  const body=JSON.parse(raw);
  assert.equal(body.tools?.length??0,0);calls.push(raw);
  const verdict=failNext?'reject':'pass';failNext=false;
  const reply=JSON.stringify({verdict,reason:markers[i]});
  res.writeHead(200,{'content-type':'text/event-stream'});
  res.end('data: '+JSON.stringify({id:randomUUID(),choices:[{index:0,delta:{role:'assistant',content:reply},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
 }));
 const store=new TeamStore(f.root);
 try{
  const core=await sharedRuntime(),config=await core.loadConfig();
  for(const [i,server] of servers.entries()){
   await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
   config.providers['provider'+i]={protocol:'openai_legacy',apiKey:'fixture',baseUrl:'http://127.0.0.1:'+(server.address() as any).port+'/v1'};
   config.models['model'+i]={provider:'provider'+i,model:i?'qwen-test':'gpt-test'};
  }
  config.defaultModelId='model0';writeFileSync(join(root,'config.json'),JSON.stringify(config));
  const owner={requestSource:'user'},coordinator=new TeamCoordinator(f.upstream,store,1,{identity:modelIdentity,catalog:async()=>({defaultModelId:'model0'})});
  const ids:string[]=[];
  for(const [i,name] of ['开发','验收甲','验收乙'].entries()){
   const member=await coordinator.createMember({name,modelId:i===2?'model1':'model0',requestId:'actor'+i},owner);
   ids.push(member.bot.id);
  }
  const room=(await coordinator.createGroup({title:'评审验证',memberAgentIds:ids,requestId:'group'},owner)).room.roomId;
  let service=new ProjectReview(f.upstream,store),v:any=await service.view(room);
  const args=(action:string,extra={})=>({action,requestId:randomUUID(),expectedRevision:v.revision,roomRevision:v.roomRevision,workspaceRevision:v.workspaceRevision,linkRevision:v.linkRevision,...extra});
  const change=async(action:string,extra={})=>v=await service.change(room,args(action,extra));
  const packet={goal:'核对本次交付',candidate:'本轮冻结输入',producerId:ids[0],reviewerIds:ids.slice(1)};
  await assert.rejects(change('configure',{...packet,mode:'independent',requestSource:'user'}),/unknown_field/);
  await assert.rejects(change('configure',{...packet,mode:'independent',reviewerIds:[ids[1],ids[1]]}),/members/);
  for(const mode of ['adversarial','independent','competition','division']){
   const start=args('configure',{...packet,mode});
   if(mode==='independent'){
    const changeUpstream=f.upstream.changeCollaboration.bind(f.upstream);
    f.upstream.changeCollaboration=async(...args:any[])=>{
     const reply=await changeUpstream(...args);
     if(args[3]==='configure')throw Error('lost_configuration_response');
     return reply;
    };
    await assert.rejects(service.change(room,start),/lost_configuration_response/);
    f.upstream.changeCollaboration=changeUpstream;
    service=new ProjectReview(f.upstream,store);
    const recovered=await service.view(room) as any;
    assert.equal(recovered.mode,mode);assert.equal(recovered.linkRevision,v.linkRevision+1);
    assert.equal(recovered.revision,1);
   }
   v=await service.change(room,start);assert.equal(v.revealed,false);assert.equal(v.opinions,undefined);
   assert.equal((await service.change(room,start) as any).revision,v.revision);
   const stale=args('review');
   await assert.rejects(change('accept'),/not_revealed/);
   if(mode==='adversarial'){
    const mutate=f.upstream.changeCollaboration.bind(f.upstream);let once=true;
    f.upstream.changeCollaboration=async(...args:any[])=>{
     const reply=await mutate(...args);
     if(once&&args[3]==='seal'){once=false;throw Error('crash_after_seal');}return reply;
    };
    await assert.rejects(change('review'),/crash_after_seal/);
    service=new ProjectReview(f.upstream,store);v=await service.view(room);
    assert.equal(v.submitted,1);assert.equal(v.opinions,undefined);
   }
   await change('review');
   assert.equal(v.revealed,true);assert.equal(v.independentCount,2);
   assert.equal(v.budget.spent.calls,['competition','adversarial'].includes(mode)?4:2);
   if(mode==='adversarial'){
    assert.equal(v.challenges.length,2);
    assert(!observed[0]![0]!.includes(markers[1]!)&&!observed[1]![0]!.includes(markers[0]!));
    assert(observed[0]![1]!.includes(markers[1]!)&&observed[1]![1]!.includes(markers[0]!));
   }
   if(mode==='competition')assert(ids.includes(v.winner));
   await assert.rejects(service.change(room,stale),/stale/);
   service=new ProjectReview(f.upstream,store);
   await change('accept');assert.equal(v.accepted,true);
  }
  await change('configure',{...packet,mode:'independent'});failNext=true;
  await change('review');assert.equal(v.issues.length,1);
  await assert.rejects(change('accept'),/review_rejected|issue_pending/);
  failNext=true;
  await assert.rejects(change('resolve',{issueId:v.issues[0].id,evidence:'尚未重现，未提供证据'}),/issue_pending/);
  v=await service.view(room);assert.equal(v.issues.length,1);
  await assert.rejects(change('accept'),/review_rejected|issue_pending/);
  await change('resolve',{issueId:v.issues[0].id,evidence:'按冻结输入重新核对初始条件并提供反证'});await change('accept');
  if(process.platform==='darwin'){
   const path=join(f.root,'repo');mkdirSync(path);
   const git=(...a:string[])=>execFileSync('/usr/bin/git',['-c','core.hooksPath=/dev/null','-c','user.name=Test','-c','user.email=test@example.invalid',...a],{cwd:path,env:{HOME:f.root,PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1'}}).toString().trim();
   git('init','-q');git('commit','--allow-empty','-qm','base');
   writeFileSync(join(path,'main.test.js'),"require('node:test')('验收',()=>require('node:assert/strict').equal(3,1+2))");git('add','main.test.js');
   store.setState('team-workspace:'+room,{path,revision:1});v=await service.view(room);
   await change('configure',{...packet,mode:'division',tests:['main.test.js'],target:'local-only'});
   await assert.rejects(change('commit'),/acceptance_required/);
   await change('test');assert.equal(v.tests.length,2);
   await assert.rejects(change('review'),/patch_permission_required/);
   await change('review',{sharePatch:true});await change('accept');
   writeFileSync(join(path,'extra'),'unrelated');git('add','extra');
   await assert.rejects(change('commit'),/candidate_changed/);git('restore','--staged','extra');
   const mutate=f.upstream.changeCollaboration.bind(f.upstream);
   let lost=true;
   f.upstream.changeCollaboration=async(...args:any[])=>{
    const result=await mutate(...args);
    if(lost&&args[3]==='beginEffect'){lost=false;throw Error('lost_registration');}
    return result;
   };
   await assert.rejects(change('commit'),/lost_registration/);
   service=new ProjectReview(f.upstream,store);v=await service.view(room);
   const registeredId=v.commit.id;
   assert(!v.commit.notRegistered);await change('verify');assert(v.commit.absent&&!v.commit.verified);
   await assert.rejects(change('commit'),/acceptance_required/);
   assert(!git('branch','--list','codex/local-only'));
   await change('configure',{...packet,mode:'division',tests:['main.test.js'],target:'local-only'});
   await change('test');await change('review',{sharePatch:true});await change('accept');
   let once=true;
   f.upstream.changeCollaboration=async(...args:any[])=>{
    if(once&&args[3]==='beginEffect'){once=false;throw Error('interrupted_before_gateway');}
    return mutate(...args);
   };
   await assert.rejects(change('commit'),/interrupted_before_gateway/);
   service=new ProjectReview(f.upstream,store);v=await service.view(room);
   const expected=v.commit.id;assert(v.commit.notRegistered);assert.equal(expected,registeredId);
   await change('commit');const id=v.commit.id;assert.equal(id,expected);
   await assert.rejects(change('commit'),/acceptance_required/);
   git('add','extra');await change('verify');assert(v.commit.verified);assert.equal(git('rev-parse','codex/local-only'),id);
   git('update-ref','refs/heads/codex/local-only','HEAD',id);
   v=await service.view(room);assert(v.stale&&!v.accepted&&!v.commit.verified);
   const facts=new WorkFacts(f.upstream,store,(room,link)=>service.evidenceCurrent(room,link));
   assert.equal((await facts.list()).items.find(x=>x.kind==='project').status,'验收依据已变化');
  }
  const facts=new WorkFacts(f.upstream,store,(room,link)=>service.evidenceCurrent(room,link));
  const message=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_'+'7'.repeat(32),room_id:room,
   thread_id:'report',from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'验收指定月份及版本'});
  const messageId=String(message.messageId),followups=new BusinessFollowups(new ConversationService(f.root,f.upstream,store),f.upstream,store);
  service=new ProjectReview(f.upstream,store,followups);
  const criteria=['月报版本生成','发出回执','指定财务确认收到','经办人独立操作'];
  let rev=0;
  const update=async(action:unknown)=>{await followups.change({roomId:room,messageId,expectedRevision:rev,action});rev++;};
  await update({kind:'create',plans:criteria.map(title=>({title:'客户甲 9 月报 v3｜'+title,obstacle:'facts',dueAt:Date.now()+3600000,leadMinutes:15}))});
  v=await service.view(room);
  const signers=['交付员','发送员','指定财务','经办人'];
  const business={...packet,mode:'division',goal:'本期月报交付',candidate:'客户甲 9 月报 v3',outcomeId:messageId,signers};
  await assert.rejects(change('configure',{...business,outcomeRevision:rev}),/evidence_missing/);
  for(const [index,label] of criteria.entries()){
   await update({kind:'update',index,change:{kind:'report',text:business.candidate+'｜'+label}});
   await update({kind:'update',index,change:{kind:'accept',by:signers[index],text:business.candidate+'｜'+label+' 复核记录',occurredAt:Date.now()}});
  }
  await assert.rejects(change('configure',{...business,outcomeRevision:rev,candidate:'客户甲 8 月报 v2'}),/evidence_scope/);
  await assert.rejects(change('configure',{...business,outcomeRevision:rev,signers:[...signers.slice(0,3),'主管']}),/evidence_scope/);
  await change('configure',{...business,outcomeRevision:rev});
  assert.equal(v.businessCount,4);const before=(await facts.list()).items.find(x=>x.kind==='project');
  await change('expand',{limit:25});assert.equal(v.budget.limits.calls,25);
  await assert.rejects(facts.locate({roomId:room,id:before.id,version:before.version}),/work_fact_changed/);
  const authority=async()=> (await f.upstream.projectCollaboration(store.state('collaboration-link:'+room).projectId)).collaboration;
  const correct=()=>update({kind:'update',index:2,change:{kind:'correct',text:'实际为上期回执',obstacle:'changed'}});
  const reopen=async()=>{
   await update({kind:'update',index:2,change:{kind:'report',text:business.candidate+'｜指定财务确认收到'}});
   await update({kind:'update',index:2,change:{kind:'accept',by:signers[2],text:business.candidate+'｜本期新回执',occurredAt:Date.now()}});
   v=await service.view(room);
   await change('configure',{...business,outcomeRevision:rev});await change('review');
  };
  const assertWithdrawn=async()=>{
   const actual=await authority();
   assert.equal(actual.accepted,false);
   assert.equal(actual.acceptance,null);
   assert(!actual.evidence.some((e:any)=>e.kind==='outcomes'));
   v=await service.view(room);assert(v.stale);assert(!v.accepted);
  };
  await change('review');await change('accept');assert(v.accepted);
  await correct();await assertWithdrawn();
  // Pause the real HTTP exchange on either side of the authority's write. A second
  // caller corrects exactly one local criterion while the first call is outstanding.
  const send=f.upstream.changeCollaboration.bind(f.upstream);
  for(const boundary of ['before-evidence','before-accept','after-accept']){
   await reopen();
   let reached!:()=>void,resume!:()=>void;
   const atBoundary=new Promise<void>(done=>{reached=done;});
   const release=new Promise<void>(done=>{resume=done;});
   f.upstream.changeCollaboration=async(...args:any[])=>{
    if('before-'+args[3]===boundary){reached();await release;}
    const response=await send(...args);
    if('after-'+args[3]===boundary){reached();await release;}
    return response;
   };
   const request=args('accept');
   const accepting=service.change(room,request);
   try{
    await Promise.race([atBoundary,accepting.then(()=>assert.fail('accept bypassed the evidence boundary'))]);
    assert.equal((await authority()).accepted,boundary==='after-accept');
    await correct();
   }finally{resume();f.upstream.changeCollaboration=send;}
   await assert.rejects(accepting,/evidence_changed/);
   await assertWithdrawn();
   await assert.rejects(service.change(room,request),/stale|evidence_changed|evidence_missing/);
  }
  await reopen();await change('accept');
  f.upstream.changeCollaboration=async(...args:any[])=>{
   if(args[3]==='withdrawEvidence')throw Error('offline');
   return send(...args);
  };
  await correct();
  assert.equal((await authority()).accepted,true);
  v=await service.view(room);assert(v.stale&&!v.accepted);
  f.upstream.changeCollaboration=send;
  const restored=new BusinessFollowups(new ConversationService(f.root,f.upstream,store),f.upstream,store);
  await restored.reconcileOutcomes();
  await assertWithdrawn();
  const finalRevision=(await authority()).revision;
  await restored.reconcileOutcomes();
  assert.equal((await authority()).revision,finalRevision);
  await change('configure',{...packet,mode:'division'});await change('stop');
  await assert.rejects(change('review'),/unavailable/);
 }finally{
  if(old===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=old;
  for(const server of servers){server.closeAllConnections();server.close();}
  store.close();await f.close();
 }
});
