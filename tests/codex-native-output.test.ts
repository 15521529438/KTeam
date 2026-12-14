import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseNativeOutput} from '../src/runtime/local-agents.js';

const message="The 'test-model' model is not supported when using Codex with a ChatGPT account.";
const error={type:'error',message};
const failed={type:'turn.failed',error:{message}};
const started={type:'thread.started',thread_id:'12345429-0000-4000-8000-000000000000'};
const result=(frames:unknown[],code=1,stderr='')=>({stdout:frames.map(frame=>JSON.stringify(frame)).join('\n'),code,stderr});

test('Codex reports unsupported model from structured failures despite numeric thread IDs',()=>{
 for(const frames of [[error],[failed],[error,failed]]){
  assert.throws(()=>parseNativeOutput('codex',result([started,...frames])),{
   code:'native_model_unsupported',message:'native_model_unsupported',details:undefined,
  });
 }
 assert.throws(()=>parseNativeOutput('codex',result([started,{type:'error',message:'unknown'}])),{code:'native_execution_failed'});
 assert.throws(()=>parseNativeOutput('codex',result([started,{type:'error',message:'not logged in'}])),{code:'native_login_required'});
});

test('Codex does not interpret quoted text, tool output or stderr as model rejection',()=>{
 const quote={type:'item.completed',item:{type:'agent_message',text:JSON.stringify(error)}};
 const tool={type:'item.completed',item:{type:'command_execution',aggregated_output:message}};
 assert.throws(()=>parseNativeOutput('codex',result([quote,tool,{type:'error',message:[message]}],1,message)),{code:'native_execution_failed'});
 assert.equal(parseNativeOutput('codex',result([quote],0)).text,quote.item.text);
 assert.throws(()=>parseNativeOutput('kimi',result([error])),{code:'native_execution_failed'});
});
