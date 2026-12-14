import{spawn}from'node:child_process';
import{resolve}from'node:path';
import{writeFileSync,readFileSync}from'node:fs';const args=process.argv.slice(2),stream=args.includes('--input-format'),promptFile=args.indexOf('--prompt-file'),prompt=(promptFile>=0?readFileSync(args[promptFile+1],'utf8'):stream?JSON.parse(readFileSync(0,'utf8')).message.content:args.includes('--print')?readFileSync(0,'utf8'):undefined)??args.find(a=>a.includes('KTEAM_READY_'))??args.at(-1)??'',nonce=/KTEAM_READY_[a-f0-9]+/.exec(prompt)?.[0],mode=process.env.KTEAM_FIXTURE_MODE??'normal',driver=process.env.KTEAM_FIXTURE_DRIVER??'codex',session='native_fixture_session_123';
if(driver==='codex'&&mode==='model-refused'){
 console.log(JSON.stringify({type:'error',message:"The 'unavailable' model is not supported when using Codex with a ChatGPT account."}));
 process.exit(1);
}
if(driver==='codex'&&mode==='direct-html'&&!nonce){
 const path=resolve('report.html');
 const filesystem=args.find(arg=>arg.startsWith('permissions.kteam-scoped.filesystem='));
 if(!filesystem?.includes(JSON.stringify(process.cwd())+'="write"'))throw Error('missing_member_workspace_write');
 console.log(JSON.stringify({type:'thread.started',thread_id:session}));
 writeFileSync(path,'<!doctype html><html><body>本轮报告</body></html>',{flag:'wx'});
 console.log(JSON.stringify({type:'item.completed',item:{id:'item_0',type:'file_change',status:'completed',changes:[
  {path,kind:'add'},
  {path:resolve('stale.html'),kind:'update'},
  {path:resolve('..','outside.html'),kind:'add'}
 ]}}));
 console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'已生成 report.html。'}}));
 console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:10,output_tokens:2}}));
 process.exit(0);
}
if(mode==='descendant'||mode==='success-descendant'){const descendant=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000);"],{stdio:'ignore',detached:false});writeFileSync('descendant.pid',String(descendant.pid));console.log(JSON.stringify({type:'thread.started',thread_id:session}));if(mode==='success-descendant')setTimeout(()=>process.exit(0),100);else setInterval(()=>{},1000);}else if(args.includes('--version')){console.log('fixture 1.0');process.exit(0);}if(mode==='wait'){console.log(JSON.stringify({type:'thread.started',thread_id:session}));setInterval(()=>{},1000);}else if(mode==='side-effect-then-fail'){writeFileSync('effect.txt','one synthetic write');console.error('synthetic transport failed after action');process.exitCode=1;}else{const router=prompt.includes('你是团队相关性路由器')?/\"id\":\"(kteam-[^\"]+)/.exec(prompt)?.[1]:undefined;const text=mode==='bad-probe'?'wrong readiness reply':nonce??(mode==='private-relay'?(prompt.includes('kteam_host_action_results')?'SYNTHETIC_PRIVATE_RELAY_CONTINUED':'<kteam-question>{"question":"选择验收范围","options":["本轮变更","完整产品"]}</kteam-question>'):router?JSON.stringify({members:[router],reason:'native routing fixture'}):'SYNTHETIC_NATIVE_REPLY');if(driver==='codex'){console.log(JSON.stringify({type:'thread.started',thread_id:session}));console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}));console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:10,output_tokens:2}}));}else if(driver==='antigravity'){const conversation_id=mode==='wrong-native-session'?'2cc2f40f-9988-44b0-a20c-a32389045672':'2cc2f40f-9988-44b0-a20c-a32389045671';console.log(JSON.stringify({event:'init',conversation_id,init:{}}));console.log(JSON.stringify({event:'result',result:{conversation_id,status:'SUCCESS',response:text,usage:{input_tokens:10,output_tokens:2}}}));}else if(driver==='grok'){
 const sessionId=mode==='wrong-native-session'?'ea799753-e341-4372-8a92-484355085cab':'ea799753-e341-4372-8a92-484355085caa';
 if(process.env.GROK_WORKFLOWS==='0'&&mode!=='grok-missing-inventory'){
  console.log(JSON.stringify({type:'available_commands',tools:mode==='grok-unexpected-tools'?['web_search','run_terminal_command']:['web_search']}));
 }
 if(mode==='headless-approval'||mode==='unexplained-cancel'){
  console.log(JSON.stringify({type:'tool_call_update',toolCallId:'fixture-call',status:'failed'}));
  if(mode==='headless-approval')console.error('permission required: Execute `date -u` was not run, as a headless run cannot ask for approval');
  console.log(JSON.stringify({type:'end',stopReason:'cancelled',sessionId}));
  process.exitCode=0;
 }else{
 if(mode==='grok-used-tool')console.log(JSON.stringify({type:'tool_call',toolName:'read_file'}));
 console.log(JSON.stringify({type:'text',data:text.slice(0,5)}));
 console.log(JSON.stringify({type:'text',data:text.slice(5)}));
 console.log(JSON.stringify({type:'end',stopReason:'end_turn',sessionId,usage:{input_tokens:10,output_tokens:2}}));
 }
}else if(driver==='codebuddy'){
 const session_id=mode==='wrong-native-session'?'bc58d476-ef9a-4d49-bedd-5130251c004e':'bc58d476-ef9a-4d49-bedd-5130251c004d';
 console.log(JSON.stringify({type:'system',subtype:'init',session_id,model:'fixture-model'}));
 if(mode==='login-required'){
  console.log(JSON.stringify({type:'assistant',session_id,message:{content:[{type:'text',text:'Authentication required'}]}}));
  console.log(JSON.stringify({type:'result',subtype:'error_during_execution',session_id,is_error:true,errors:['Authentication required']}));
 }else{
  console.log(JSON.stringify({type:'assistant',session_id,message:{content:[{type:'text',text}]}}));
  console.log(JSON.stringify({type:'result',subtype:'success',session_id,is_error:false,result:text,permission_denials:[],usage:{input_tokens:10,output_tokens:2}}));
 }
}else if(driver==='kimi'){console.log(JSON.stringify({type:'system',subtype:'init',session_id:session}));console.log(JSON.stringify({type:'assistant',message:{content:[{type:'text',text}]}}));console.log(JSON.stringify({type:'result',result:text,session_id:session}));}else console.log(JSON.stringify({sessionId:session,text,usage:{inputTokens:10,outputTokens:2},tool_calls:[]}));}
