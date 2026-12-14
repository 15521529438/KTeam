import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {join,resolve} from 'node:path';
import {mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {realUpstreams} from './helpers/real-upstreams.js';
import {sharedRuntime,modelIdentity} from '../src/runtime/native.js';
import {TeamStore} from '../src/service/team-store.js';
import {ConversationService} from '../src/service/conversation.js';
import {PeerExchanges} from '../src/service/peer-exchanges.js';
import {commandRooms,commandRoutes} from '../src/protocol/command-map.js';
import {StatusBoard} from '../src/service/status-board.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {ToolApprovals} from '../src/service/tool-approvals.js';
import {TeamAutomation} from '../src/service/automation.js';
import {saveBotProfile} from '../src/service/bot-profile.js';
import {activityRecords,readableActivityEvents} from '../src/protocol/activity-records.js';
import {CollaborationService,LOCAL_HUMAN} from '../src/service/collaboration.js';

test('the original HTTP adapter, AgentRuntime and SessionStore yield after a real handoff tool and restore its receipt',async()=>{
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');const f=await realUpstreams(),configRoot=join(f.root,'config'),hostRoot=join(f.root,'host');mkdirSync(configRoot);mkdirSync(hostRoot);
 const previous={config:process.env.KTEAM_MODEL_CONFIG_DIR,plugins:process.env.KTEAM_DISABLE_GLOBAL_PLUGINS};process.env.KTEAM_MODEL_CONFIG_DIR=configRoot;process.env.KTEAM_DISABLE_GLOBAL_PLUGINS='1';
 let targets:string[]=[],reportPath='',prematurePath='',parentRequests=0,restoredReceipt=false;const errors:string[]=[];
 let allowReplies!:()=>void;
 const replies=new Promise<void>(resolve=>{allowReplies=resolve;});
 const server=createServer(async(req,res)=>{try{
  let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw),content=body.messages?.filter((message:any)=>message.role==='user').at(-1)?.content;let prompt:any;
  try{prompt=JSON.parse(typeof content==='string'?content:'');}catch{}
  if(prompt?.sourceConversation)await replies;
  const parent=prompt?.currentMessage&&!prompt?.sourceConversation;
  const delegate=parent&&!prompt.handoff&&body.tools?.some((tool:any)=>tool.function?.name==='delegate_work');
  const writeReport=parent&&prompt.handoff&&!body.messages.some((message:any)=>message.role==='tool'&&String(message.content).includes('已写入:'));
  if(parent){parentRequests++;if(prompt.handoff)restoredReceipt=body.messages.some((message:any)=>message.role==='tool'&&String(message.content).includes('waiting'))&&body.messages.some((message:any)=>message.role==='assistant'&&message.tool_calls?.some((call:any)=>call.function.name==='delegate_work'));}
  res.writeHead(200,{'content-type':'text/event-stream'});
  const delta=delegate?{role:'assistant',tool_calls:[{index:0,id:'handoff-native-call',type:'function',function:{name:'delegate_work',arguments:JSON.stringify({requests:targets.map(botId=>({botId,message:'独立核对合成资料并返回结果。'})),doneWhen:'两位成员分别返回核对结果。'})}},{index:1,id:'premature-write',type:'function',function:{name:'write',arguments:JSON.stringify({file_path:prematurePath,content:'must not execute before member results'})}}]}:writeReport?{role:'assistant',tool_calls:[{index:0,id:'handoff-native-write',type:'function',function:{name:'write',arguments:JSON.stringify({file_path:reportPath,content:'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>合成交接报告</title><h1>合成交接报告</h1><p>两位成员已独立核对合成资料，结果交回原工作。</p></html>'})}}]}:{role:'assistant',content:prompt?.handoff?'已依据两位成员的实际结果完成汇总，待你核对。':prompt?.sourceConversation?'已独立核对合成资料，未发现额外缺口。':'已记录合成任务事实。'};
  res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture-model',choices:[{index:0,delta,finish_reason:null}]})+'\n\n');
  res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture-model',choices:[{index:0,delta:{},finish_reason:delegate||writeReport?'tool_calls':'stop'}],usage:{prompt_tokens:10,completion_tokens:5}})+'\n\n');res.end('data: [DONE]\n\n');
 }catch(error){errors.push(String(error));res.writeHead(500);res.end('fixture failure');}});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const store=new TeamStore(hostRoot),approvals=new ToolApprovals(store);let automation:TeamAutomation|undefined;
 try{
  const core=await sharedRuntime(),config=await core.loadConfig();config.providers.openai={...(config.providers.openai??{}),protocol:'openai_legacy',apiKey:'fixture-key',baseUrl:'http://127.0.0.1:'+(server.address() as any).port+'/v1'};config.models['handoff-test']={provider:'openai',model:'fixture-model'};config.defaultModelId='handoff-test';writeFileSync(join(configRoot,'config.json'),JSON.stringify(config));
  const coordinator=new TeamCoordinator(f.upstream,store,1,{catalog:async()=>({defaultModelId:'handoff-test'}),identity:modelIdentity}),bots=[];
  for(const name of ['负责人','资料员','审阅员']){const bot=(await coordinator.createMember({name,modelId:'handoff-test',requestId:'native-'+name},{requestSource:'user'})).bot,workspace=join(f.root,'workspace-'+bot.id);mkdirSync(workspace);await saveBotProfile(f.upstream,store,{botId:bot.id,expectedRevision:0,description:name+'的合成范围',instructions:'只处理合成验收材料。',participation:'auto',workspace,followup:false});bots.push(bot);}
  targets=bots.slice(1).map(bot=>bot.id);reportPath=join(f.root,'workspace-'+bots[0]!.id,'handoff-report.html');prematurePath=join(f.root,'workspace-'+bots[0]!.id,'premature.txt');const roomId=(await coordinator.createGroup({title:'原运行器交接验收',memberAgentIds:bots.map(bot=>bot.id),requestId:'native-handoff-team'},{requestSource:'user'})).room.roomId;
  const origin=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_dddddddddddddddddddddddddddddddd',room_id:roomId,thread_id:'native-source',from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'@负责人 请委派两位成员核对，再生成合成交接报告并汇总。'});store.enqueue('native-handoff-root',roomId,String(origin.messageId));
  automation=new TeamAutomation(f.upstream,store,1,undefined,coordinator,undefined,undefined,approvals);
  await automation.tick();assert.equal(store.job('native-handoff-root').state,'waiting',JSON.stringify(store.job('native-handoff-root')));assert.equal(parentRequests,1,'yield must precede another parent HTTP request');const waitingRecord=activityRecords([store.job('native-handoff-root')],roomId)[0]!,steps=readableActivityEvents(waitingRecord);assert.equal(steps.filter(step=>step.name==='delegate_work').length,1);assert.ok(steps.some(step=>step.type==='run_aborted'&&step.state==='waiting'&&step.observedState==='failed'));assert.ok(waitingRecord.events.some(event=>event.type==='usage_updated'),'technical facts must stay available in Events/Raw');
  const conversations=new ConversationService(hostRoot,f.upstream,store);
  const reader=new PeerExchanges(f.upstream,store);
  const board=new StatusBoard({
   store,scope:id=>conversations.scope(id),peerExchanges:reader,approvals:()=>approvals.list(),questions:()=>automation!.privateChats!.questions(),
   proposals:()=>coordinator.proposals(),creations:()=>coordinator.pendingCreations(),workingBotIds:()=>store.workingBotIds(),
   rooms:async()=>(await f.upstream.listTeams()).rooms,bots:async()=>(await f.upstream.listBots()).agents,now:Date.now,
  });
  const waiting=await board.refresh();
  const saved=board.view(),memberIds=bots.map(bot=>bot.id);
  const readRoutes=async()=>{
   const ids=store.workPage(roomId).jobs.map(job=>job.originId);
   const {exchanges}=await reader.list(roomId,{originIds:ids});
   return commandRoutes(exchanges,ids,memberIds);
  };
  assert.deepEqual((await readRoutes()).map(line=>line.kind),['request','request']);
  const children=waiting.blocks.inProgress.filter(item=>item.jobId!=='native-handoff-root');
  assert.equal(children.length,2);
  assert.deepEqual(commandRooms(waiting).map(room=>[room.roomId,room.entries.length]),[[roomId,3]]);
  for(const child of children){
   assert.equal(child.sourceRoomId,roomId);
   assert.equal(child.sourceRoomTitle,'原运行器交接验收');
   assert.equal(child.roomId,store.job(child.jobId).roomId);
   assert.notEqual(child.roomId,roomId);
  }
  allowReplies();
  assert.equal(existsSync(prematurePath),false,'later tools in the same model response must not run while waiting');assert.equal(approvals.list().length,0);const until=Date.now()+90000;while(store.jobs().some(job=>job.trigger==='peer'&&!['delivered','blocked','unknown','stopped'].includes(job.state))&&Date.now()<until)await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(store.jobs().some(job=>job.trigger==='peer'&&!['delivered','blocked','unknown','stopped'].includes(job.state)),false,'original peer work must reach a known terminal state before the test ticks the waiting parent');
  const continuation=automation.tick();const approvalDeadline=Date.now()+90000;while(!approvals.list().length&&Date.now()<approvalDeadline)await new Promise(resolve=>setTimeout(resolve,20));const pending=approvals.list()[0];assert.ok(pending,JSON.stringify(store.job('native-handoff-root')));assert.equal(pending.toolName,'write');assert.equal(existsSync(reportPath),false);await approvals.decide({id:pending.id,expectedHash:pending.hash,decision:'allow_once'});await continuation;await automation.tick();const root=store.job('native-handoff-root');assert.equal(root.state,'delivered',JSON.stringify(root));assert.equal(root.handoffResume.readonly,false,JSON.stringify(store.jobs()));assert.equal(parentRequests,3);assert.match(readFileSync(reportPath,'utf8'),/合成交接报告/);assert.equal(restoredReceipt,true,'the original session lost its tool result across the waiting boundary');assert.equal(root.results.length,1);assert.equal(existsSync(prematurePath),false);assert.deepEqual(errors,[]);
  assert.deepEqual((await readRoutes()).map(line=>line.kind),['result','result','request','request']);
  assert.deepEqual(board.view(),saved);
  const snapshot=await board.refresh();
  assert.deepEqual(snapshot.origins,[{roomId,originIds:[origin.messageId]}]);
  const {originIds}=snapshot.origins[0]!;
  const {exchanges}=await reader.list(roomId,{originIds});
  assert.equal(exchanges.length,2);
  const ownerId=bots[0]!.id,routes=commandRoutes(exchanges,originIds,bots.map(bot=>bot.id));
  assert.equal(snapshot.numbers.teams,1);
  for(const child of children){
   const delivered=snapshot.blocks.completed?.find(item=>item.jobId===child.jobId);
   assert.equal(delivered?.sourceRoomId,roomId);
   assert.equal(delivered?.botId,child.botId);
  }
  assert.equal(routes.length,4);
  assert.deepEqual(routes.map(line=>line.kind),['result','result','request','request']);
  for(const target of targets){
   assert.ok(routes.some(route=>route.kind==='request'&&route.from===ownerId&&route.to===target));
   assert.ok(routes.some(route=>route.kind==='result'&&route.from===target&&route.to===ownerId));
  }
  for(const exchange of exchanges)for(const line of exchange.handoffs??[])assert.ok(!JSON.stringify(board.view()).includes(line.text));
  const child=store.job(children[0]!.jobId);
  store.enqueue('unconfirmed-copy',child.roomId,child.originId);
  store.save({...child,id:'unconfirmed-copy',state:'blocked'});
  const unconfirmed=(await board.refresh()).blocks.blocked.find(item=>item.jobId==='unconfirmed-copy');
  assert.ok(unconfirmed);
  assert.equal(unconfirmed.sourceRoomId,undefined);
  assert.equal(unconfirmed.roomTitle,undefined);
 }finally{allowReplies();approvals.close();await automation?.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));store.close();for(const[key,value]of Object.entries({KTEAM_MODEL_CONFIG_DIR:previous.config,KTEAM_DISABLE_GLOBAL_PLUGINS:previous.plugins}))if(value===undefined)delete process.env[key];else process.env[key]=value;await f.close();}
});
