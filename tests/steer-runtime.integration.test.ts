import {test} from 'node:test';import assert from 'node:assert/strict';
import {createServer,type ServerResponse} from 'node:http';import {mkdirSync,writeFileSync} from 'node:fs';import {join,resolve} from 'node:path';
import {realUpstreams} from './helpers/real-upstreams.js';import {sharedRuntime,modelIdentity} from '../src/runtime/native.js';import {TeamStore} from '../src/service/team-store.js';import {TeamCoordinator} from '../src/service/coordination.js';import {TeamAutomation} from '../src/service/automation.js';import {saveBotProfile} from '../src/service/bot-profile.js';import {CollaborationService,LOCAL_HUMAN} from '../src/service/collaboration.js';import {intentHash} from '../src/protocol/aimp.js';
const pause=()=>new Promise(resolve=>setTimeout(resolve,10));
async function until(check:()=>boolean){const end=Date.now()+20000;while(!check()&&Date.now()<end)await pause();assert(check(),'bounded runtime boundary');}
function answer(res:ServerResponse,text:string){res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: '+JSON.stringify({id:'steer-fixture',choices:[{index:0,delta:{role:'assistant',content:text},finish_reason:null}]})+'\n\n');res.end('data: '+JSON.stringify({id:'steer-fixture',choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1}})+'\n\ndata: [DONE]\n\n');}
test('ordinary messages steer a recovered real HTTP runtime during streamed answers, with one authoritative work and no lost followups',async()=>{
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');const f=await realUpstreams(),root=join(f.root,'host'),configRoot=join(f.root,'config'),workspace=join(f.root,'workspace');for(const dir of [root,configRoot,workspace])mkdirSync(dir);
 const previous=process.env.KTEAM_MODEL_CONFIG_DIR;process.env.KTEAM_MODEL_CONFIG_DIR=configRoot;const responses:ServerResponse[]=[],requests:any[]=[],errors:string[]=[];let decisions=0;
 const server=createServer(async(req,res)=>{try{let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw),user=body.messages.filter((m:any)=>m.role==='user').at(-1),prompt=JSON.parse(user.content);
  if(prompt.facts?.kind==='message_handling_decision'){decisions++;assert(prompt.choices.some((c:any)=>c.id==='append_0'),'recovered turns must advertise actual steering');answer(res,JSON.stringify({chosen:'append_0'}));return;}
  requests.push(body);responses.push(res);
 }catch(error){errors.push(String(error));answer(res,'fixture failed');}});
 await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));const store=new TeamStore(root);let automation:TeamAutomation|undefined;
 try{const core=await sharedRuntime(),config=await core.loadConfig();config.providers.openai={...(config.providers.openai??{}),protocol:'openai_legacy',apiKey:'fixture',baseUrl:'http://127.0.0.1:'+(server.address() as any).port+'/v1'};config.models['steer-fixture']={provider:'openai',model:'steer-fixture'};config.defaultModelId='steer-fixture';writeFileSync(join(configRoot,'config.json'),JSON.stringify(config));
  const coordinator=new TeamCoordinator(f.upstream,store,1,{catalog:async()=>({defaultModelId:'steer-fixture'}),identity:modelIdentity}),member=await coordinator.createMember({name:'连续输入验证员',modelId:'steer-fixture',requestId:'steer-member'},{requestSource:'user'});await saveBotProfile(f.upstream,store,{botId:member.bot.id,expectedRevision:0,description:'隔离合成范围',instructions:'完成测试要求',participation:'auto',workspace,followup:false});
  const send=async(letter:string,text:string)=>{const envelope={aimp:'1.0',id:'msg_'+letter.repeat(32),room_id:member.roomId,thread_id:'steer',from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:text};const result=await new CollaborationService(f.upstream).send(envelope,current=>store.prepareSubmission(envelope.id,member.roomId,intentHash(current),current));return {id:envelope.id,messageId:String(result.messageId)};};
  const source=await send('1','核对合成范围并给出一份最终结果。');store.completeSubmission(source.id,source.messageId);const prior=store.jobs(member.roomId)[0];
  store.save({...prior,state:'blocked',reason:'model_response_protocol_invalid'});
  store.enqueueFollowup({id:'recovered',roomId:member.roomId,originId:prior.originId,recoveryOf:prior.id,trigger:'recovery',handoffVersion:8,recoveryBotIds:[member.bot.id],recoveryBindings:{[member.bot.id]:store.binding(member.bot.id)},recoveryContext:{sourceJobId:prior.id}});
  const queued=store.job('recovered');
  const onlyRecovered=()=>{
   assert.equal(store.job(prior.id).state,'blocked');
   assert.deepEqual(store.jobs(member.roomId).filter(j=>j.id!==prior.id).map(j=>j.id),[queued.id]);
  };
  automation=new TeamAutomation(f.upstream,store,1,undefined,coordinator);const running=automation.tick();await until(()=>responses.length===1);
  for(const [index,letter]of ['a','b','c'].entries()){
   const next=await send(letter,'补充约束 STEER_'+index);await automation.automatic!.accept(member.roomId,next.id,next.messageId);await automation.automatic!.settle();const receipt:any=automation.inputs!.receipts(member.roomId).find(op=>op.messageId===next.messageId);assert.equal(receipt?.status,'waiting_boundary');onlyRecovered();
   answer(responses[index]!,'本轮已核对 '+index);await until(()=>responses.length===index+2);assert(JSON.stringify(requests[index+1]).includes('STEER_'+index));assert.equal(store.workInputCount(member.roomId,queued.id),0,'consumed inputs release pending capacity');
  }
  answer(responses[3]!,'最终结果已包含 STEER_0 STEER_1 STEER_2。');await running;await automation.tick();assert.equal(store.job(queued.id).state,'delivered',JSON.stringify(store.job(queued.id)));assert.equal(decisions,3);onlyRecovered();assert(store.state('root-work-budget:'+prior.id)?.calls>=4);assert.equal(automation.inputs!.receipts(member.roomId).filter(op=>op.status==='completed').length,3);const actual=(await f.upstream.messages(member.roomId,0,100)).messages.filter((m:any)=>m.sourceRef?.kind==='aimp_reply');assert.equal(actual.length,1);assert.match(actual[0].text,/STEER_2/);assert.deepEqual(errors,[]);
 }finally{for(const res of responses)if(!res.writableEnded)res.end();await automation?.close();server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));store.close();if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previous;await f.close();}
});
