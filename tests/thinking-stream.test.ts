import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {sharedRuntime} from '../src/runtime/native.js';
import {projectWork} from '../src/service/work-projection.js';

test('non-K3 reasoning streams as assistant_thinking and projects to the UI job',async()=>{
 const root=mkdtempSync(join(tmpdir(),'kteam-thinking-')),before=process.env.KTEAM_MODEL_CONFIG_DIR,originalFetch=globalThis.fetch;
 process.env.KTEAM_MODEL_CONFIG_DIR=root;
 try{
  const core=await sharedRuntime();
  globalThis.fetch=async()=>{
   const chunks=[
    {choices:[{index:0,delta:{role:'assistant',reasoning_content:'先核对材料，'},finish_reason:null}]},
    {choices:[{index:0,delta:{reasoning_content:'再给出结论。'},finish_reason:null}]},
    {choices:[{index:0,delta:{content:'最终回复'},finish_reason:null}]},
    {choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:12,completion_tokens:8}},
   ];
   return new Response(chunks.map(chunk=>'data: '+JSON.stringify({id:'thinking-fixture',object:'chat.completion.chunk',model:'deepseek-flash',...chunk})+'\n\n').join('')+'data: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
  };
  const adapter=core.createAdapter({schemaVersion:2,defaultProvider:'fixture',defaultModelId:'fixture',providers:{fixture:{type:'custom',protocol:'openai_legacy',apiKey:'SYNTHETIC_TEST_KEY',baseUrl:'https://fixture.example/v1'}},models:{fixture:{provider:'fixture',model:'deepseek-flash'}}});
  const registry=new core.ToolRegistry({},[]),events:any[]=[],session=new core.AgentSessionState();
  await new core.AgentRuntime({adapter,registry,session,controller:new core.AgentRunController(),systemPrompt:'Synthetic fixture',maxIterations:1}).run('Synthetic task',(event:any)=>events.push(event));
  assert.equal(events.filter(event=>event.type==='assistant_thinking').map(event=>event.delta).join(''),'先核对材料，再给出结论。');
  assert.equal(events.filter(event=>event.type==='assistant_text').map(event=>event.delta).join(''),'最终回复');
  const projected=projectWork({partialThinking:'先核对材料，再给出结论。'});
  assert.equal(projected.partialThinking,'先核对材料，再给出结论。');
 }finally{
  globalThis.fetch=originalFetch;
  if(before===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=before;
  rmSync(root,{recursive:true,force:true});
 }
});
