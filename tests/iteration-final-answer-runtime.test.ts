import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {privateTempDir} from './helpers/private-temp.js';
import {createHarness} from '../src/runtime/harness.js';
import {harnessLocation} from '../src/runtime/harness-storage.js';
import {KTeamError} from '../src/errors.js';
import {nativeTurn,sharedRuntime} from '../src/runtime/native.js';

const finalAnswer = '已有查证结果，剩余部分待核实。';
const toolCall = {
 index:0,id:'call_fixture',type:'function',
 function:{name:'read_fixture',arguments:'{}'},
};

for(const scenario of ['answer','tool','empty','truncated','denied','early-answer','long-run'] as const){
 test('last iteration of a hosted turn: '+scenario,async()=>{
  const root=privateTempDir(join(tmpdir(),'kteam-final-answer-'));
  const previousConfig=process.env.KTEAM_MODEL_CONFIG_DIR;
  process.env.KTEAM_MODEL_CONFIG_DIR=root;
  const requests:any[]=[];
  const onText:string[]=[];
  let executions=0,admissions=0;
  const provider=createServer(async(req,res)=>{
   let raw='';
   for await(const chunk of req)raw+=chunk;
   requests.push(JSON.parse(raw));
   const first=requests.length===1;
   const asksForTool=scenario==='long-run'?requests.length<33:scenario==='tool'||first&&scenario!=='early-answer';
   const content=first&&asksForTool?'中间进度。':!first&&scenario==='empty'?undefined:finalAnswer;
   const reason=asksForTool?'tool_calls':!first&&scenario==='truncated'?'length':'stop';
   res.writeHead(200,{'content-type':'text/event-stream'});
   const send=(delta:unknown,finish_reason:string|null)=>res.write('data: '+JSON.stringify({
    id:'fixture-'+requests.length,choices:[{index:0,delta,finish_reason}],
   })+'\n\n');
   send({role:'assistant',content,...(asksForTool?{tool_calls:[{...toolCall,id:toolCall.id+requests.length}]}:{})},null);
   send({},reason);
   res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(ready=>provider.listen(0,'127.0.0.1',ready));
  try{
   const address=provider.address();
   assert(address&&typeof address!=='string');
   const config=await (await sharedRuntime()).loadConfig();
   config.providers.openai={protocol:'openai_legacy',apiKey:'fixture',baseUrl:'http://127.0.0.1:'+address.port+'/v1'};
   config.models.fixture={provider:'openai',model:'fixture'};
   config.defaultModelId='fixture';
   writeFileSync(join(root,'config.json'),JSON.stringify(config));
   const turn=nativeTurn({
    modelId:'fixture',system:'根据工具回执回答。',prompt:'读一次并交付查证结果。',maxIterations:scenario==='long-run'?33:2,finalAnswerOnLimit:true,
    tools:[{
     permission:'safe',
     definition:{name:'read_fixture',description:'Read a fixture',inputSchema:{type:'object',properties:{}}},
     execute:async()=>{executions++;return 'VERIFIED_SOURCE_RECEIPT';},
    }],
    onRequest:()=>{
     admissions++;
     if(scenario==='denied'&&admissions>=2)throw Object.assign(Error('fixture_admission_denied'),{status:403});
    },
    onText:text=>onText.push(text),signal:AbortSignal.timeout(10000),
   });
   if(scenario==='long-run'){
    assert.equal((await turn).text,finalAnswer);
    assert.equal(executions,32);
    assert.equal(admissions,33);
    const reminders=requests.filter(req=>JSON.stringify(req.messages).includes('最多还可用'));
    assert.equal(reminders.length,1);
    assert.equal(requests[22],reminders[0]);
    assert.match(JSON.stringify(requests[22].messages),/最多还可用 10 轮工具/);
    assert(requests[22].tools.length>0);
    assert.equal(requests[32].tools?.length??0,0);
    assert.equal(requests[32].messages.at(-1).role,'user');
    return;
   }
   if(scenario==='answer'||scenario==='early-answer')assert.equal((await turn).text,finalAnswer);
   else if(scenario==='denied')await assert.rejects(turn,(error:Error)=>/fixture_admission_denied/.test(String(error.cause??error)));
   else if(scenario==='truncated')await assert.rejects(turn,/provider_incomplete|incomplete/i);
   else await assert.rejects(turn,/iteration_budget_exhausted/);

   assert.equal(executions,scenario==='early-answer'?0:1);
   assert.equal(admissions,scenario==='early-answer'?1:2);
   assert.equal(requests.length,['early-answer','denied'].includes(scenario)?1:2);
   assert(requests[0].tools.some((entry:any)=>entry.function?.name==='read_fixture'));
   if(requests[1]){
    assert.equal((requests[1].tools??[]).length,0);
    assert.match(JSON.stringify(requests[1].messages),/本轮工具执行已到轮次上限/);
    assert.match(JSON.stringify(requests[1].messages),/VERIFIED_SOURCE_RECEIPT/);
    assert(onText.includes(''));
   }
  }finally{
   provider.closeAllConnections();
   await new Promise<void>(closed=>provider.close(()=>closed()));
   if(previousConfig===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;
   else process.env.KTEAM_MODEL_CONFIG_DIR=previousConfig;
   rmSync(root,{recursive:true,force:true});
  }
 });
}

for(const scenario of ['recovered','repeated','budget-denied','cancelled','structured-call'] as const){
 test('tool-free closing answer rejects streamed tool markup before persistence: '+scenario,async()=>{
  const root=privateTempDir(join(tmpdir(),'kteam-closing-')),workspace=join(root,'workspace');
  const previous={KTEAM_MODEL_CONFIG_DIR:process.env.KTEAM_MODEL_CONFIG_DIR,KTEAM_DISABLE_GLOBAL_PLUGINS:process.env.KTEAM_DISABLE_GLOBAL_PLUGINS};
  process.env.KTEAM_MODEL_CONFIG_DIR=root;
  process.env.KTEAM_DISABLE_GLOBAL_PLUGINS='1';
  mkdirSync(workspace);
  writeFileSync(join(workspace,'proof.txt'),'RECEIPT_ONCE');
  const scope={root:join(root,'host'),roomId:'room',botId:'member',profileRevision:1,bindingRevision:1,fingerprint:'fixture'};
  const requests:any[]=[],events:any[]=[],witnesses:any[]=[],previews:string[]=[];
  const stop=new AbortController();
  const signal=AbortSignal.any([stop.signal,AbortSignal.timeout(20000)]);
  const provider=createServer(async(req,res)=>{
   let raw='';
   for await(const chunk of req)raw+=chunk;
   requests.push(JSON.parse(raw));
   const first=requests.length===1,repair=requests.length===3;
   const tool=first||repair&&scenario==='structured-call';
   res.writeHead(200,{'content-type':'text/event-stream'});
   const send=(delta:unknown,finish_reason:string|null=null)=>res.write('data: '+JSON.stringify({
    id:'response-'+requests.length,choices:[{index:0,delta,finish_reason}],
    ...(finish_reason?{usage:{prompt_tokens:10,completion_tokens:2}}:{}),
   })+'\n\n');
   if(tool)send({role:'assistant',tool_calls:[{index:0,id:'read-'+requests.length,type:'function',
    function:{name:'read',arguments:JSON.stringify({file_path:join(workspace,'proof.txt')})}}]});
   else if(repair&&scenario==='recovered')send({role:'assistant',content:finalAnswer});
   else{
    send({role:'assistant',content:'DISCARDED_DRAFT<｜｜DS'});
    send({content:'ML｜｜ calls>\n<｜｜DSML｜｜ invoke name="bash">PRIVATE_ARGUMENT</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>'});
    if(repair&&scenario==='cancelled'){
     setTimeout(()=>stop.abort(Error('fixture_cancelled')),40);
     return;
    }
   }
   send({},tool?'tool_calls':'stop');
   res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(ready=>provider.listen(0,'127.0.0.1',ready));
  try{
   const address=provider.address();
   assert(address&&typeof address!=='string');
   const core=await sharedRuntime(),config=await core.loadConfig();
   config.providers.openai={protocol:'openai_legacy',apiKey:'fixture',baseUrl:'http://127.0.0.1:'+address.port+'/v1'};
   config.models.fixture={provider:'openai',model:'fixture'};
   config.defaultModelId='fixture';
   writeFileSync(join(root,'config.json'),JSON.stringify(config));
   const harness=await createHarness({scope,workspace,signal,assertCurrent:async()=>{},onTool:event=>events.push(event)});
   let admissions=0;
   const turn=nativeTurn({modelId:'fixture',prepareRuntime:harness.prepare,system:'根据工具回执回答。',prompt:'读一次并交付查证结果。',
    signal,maxIterations:2,finalAnswerOnLimit:true,onText:text=>previews.push(text),
    onRequestWitness:witness=>{witnesses.push(witness);},onRequest:()=>{
     if(++admissions>2&&scenario==='budget-denied')throw new KTeamError('team_budget_exhausted',409);
    }});
   if(scenario==='recovered'){
    const result=await turn;
    assert.equal(result.text,finalAnswer);
    assert.deepEqual(result.usage,{inputTokens:30,outputTokens:6});
   }else if(scenario==='repeated'){
    await assert.rejects(turn,(error:any)=>error.code==='model_response_protocol_invalid'&&error.details?.causeCode==='final_answer_tool_markup');
   }else if(scenario==='budget-denied')await assert.rejects(turn,(error:any)=>error.code==='team_budget_exhausted');
   else if(scenario==='cancelled')await assert.rejects(turn,/fixture_cancelled/);
   else await assert.rejects(turn,/iteration_budget_exhausted/);
   const sent=scenario==='budget-denied'?2:3;
   assert.equal(admissions,3);
   assert.equal(requests.length,sent);
   assert.equal(new Set(witnesses.filter(w=>w.phase==='responded').map(w=>w.attemptId)).size,sent);
   assert.equal(events.filter(e=>e.type==='tool_started').length,1);
   assert.equal(events.filter(e=>e.type==='run_completed').length,Number(scenario==='recovered'||scenario==='structured-call'));
   for(const request of requests.slice(1)){
    assert.equal(request.tools?.length??0,0);
    assert.equal(JSON.stringify(request.messages).split('RECEIPT_ONCE').length-1,1);
    assert.equal(request.messages.at(-1).role,'user');
   }
   assert.equal(requests[1].messages.filter((m:any)=>m.role==='tool'&&m.content.includes('RECEIPT_ONCE')).length,1);
   if(requests[2]){
    assert.match(JSON.stringify(requests[2].messages),/上一份总结含有未执行的工具请求/);
    assert.deepEqual(requests[2].messages.filter((m:any)=>m.role!=='system').map((m:any)=>m.role),['user']);
    const report=requests[2].messages.at(-1).content;
    assert.match(report,/读一次并交付查证结果/);
    assert.match(report,/RECEIPT_ONCE/);
    assert.doesNotMatch(report,/tool_calls|tool_use_id|read-1|proof\.txt/);
   }
   const {directory,identity}=harnessLocation(scope,workspace);
   const snapshot=await new core.FileSessionStore(join(directory,'sessions')).load('kteam_'+identity);
   const history=JSON.stringify(snapshot.messages);
   assert.equal(history.split('RECEIPT_ONCE').length-1,1);
   assert.equal(history.includes(finalAnswer),scenario==='recovered');
   assert.doesNotMatch(JSON.stringify({previews,requests,history}),/DISCARDED_DRAFT|PRIVATE_ARGUMENT/);
  }finally{
   provider.closeAllConnections();
   await new Promise<void>(closed=>provider.close(()=>closed()));
   for(const [name,value] of Object.entries(previous))if(value===undefined)delete process.env[name];else process.env[name]=value;
   rmSync(root,{recursive:true,force:true});
  }
 });
}
