import {KTeamError} from '../errors.js';
import type {NativeOutput} from './local-agents.js';
import {nativeFailure,type ProcessResult} from './local-process.js';

export function codeBuddyArgs({sessionId,readonly,probe}:{
 sessionId?:string; readonly?:boolean; probe?:boolean;
}):string[]{
 const restricted=readonly||probe;
 return [
  '--print','--output-format','stream-json','--verbose',
  // CLI sign-in can save the enterprise endpoint in user settings.
  '--setting-sources','user',
  '--settings','{"disableAllHooks":true}',
  '--permission-mode',restricted?'plan':'dontAsk',
  ...(restricted?['--tools','','--strict-mcp-config','--mcp-config','{"mcpServers":{}}']:[]),
  ...(probe?['--no-session-persistence']:[]),
  ...(sessionId?['--resume',sessionId]:[]),
 ];
}

function tokens(value:unknown){
 return typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?value:0;
}

export function parseCodeBuddyOutput(frames:any[],result:ProcessResult):NativeOutput{
 const results=frames.filter(frame=>frame?.type==='result');
 const done=results[0];
 const errors=frames.filter(frame=>frame?.type==='error');
 if(result.code!==0||errors.length||done?.is_error===true){
  const diagnostics=[...errors.map(frame=>frame.message),...(Array.isArray(done?.errors)?done.errors:[])]
   .filter(value=>typeof value==='string').join('\n');
  throw new KTeamError(nativeFailure({...result,stdout:diagnostics}),503);
 }
 if(results.length!==1||frames.at(-1)!==done||done?.subtype!=='success'||done?.is_error!==false||
    !Array.isArray(done.permission_denials)||typeof done.result!=='string'||!done.result.trim())
  throw new KTeamError('native_response_invalid',502);
 if(done.permission_denials.length)throw new KTeamError('native_approval_required',409);
 const sessionId=done.session_id;
 const starts=frames.filter(frame=>frame?.type==='system'&&frame.subtype==='init');
 if(typeof sessionId!=='string'||!/^[-a-z0-9_]{8,160}$/i.test(sessionId)||
    starts.length!==1||starts[0].session_id!==sessionId)
  throw new KTeamError('native_session_invalid',502);
 const toolCalls=frames.flatMap(frame=>frame?.type==='assistant'&&Array.isArray(frame.message?.content)?
  frame.message.content.filter((block:any)=>block?.type==='tool_use'):[]);
 return {
  text:done.result.trim(),sessionId,toolCalls,
  model:typeof starts[0].model==='string'?starts[0].model:undefined,
  usage:{inputTokens:tokens(done.usage?.input_tokens),outputTokens:tokens(done.usage?.output_tokens)},
  usageReported:!!done.usage,
 };
}
