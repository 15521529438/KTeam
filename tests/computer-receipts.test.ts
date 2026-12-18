import assert from 'node:assert/strict';
import {test} from 'node:test';
import {blockCodes,blockReason,type BlockCode} from '../src/protocol/block-codes.js';
import {computerReceipts} from '../src/runtime/computer-receipts.js';

const window={pid:5,window_id:'7'};
const tool=computerReceipts();
function result(data:unknown) {return {structuredContent:data,text:'probe',summary:'probe',images:[]};}
const input={action:'capture',...window};
function snapshot(n:number,entries=178) {
 const snapshot_id='s0000000'+n;
 return {pid:5,window_id:7,snapshot_id,elements_complete:true,returned_element_count:entries,
  total_element_count:entries,truncated:false,elements:Array.from({length:entries},(_,element_index)=>({
   role:element_index===0?'AXWindow':'AXCheckBox',element_index,element_token:snapshot_id+':'+element_index,
   label:'row-'+element_index,selected:false,frame:{w:3,h:2,x:4,y:element_index*2}
  }))};
}
const never=async()=>{throw Error('unexpected driver dispatch');};
test('click and scroll expose a single outcome independent of approval execution and refuse ambiguous acknowledgements',async()=>{
 for(const action of ['click','scroll']){
  const data={action,...window};
  for(const [effect,expected] of [['confirmed','applied'],['applied','applied'],['not_applied','not_applied'],
    ['unverifiable','blocked'],['refused','blocked'],[undefined,'blocked'],['unregistered','blocked']] as const){
   let calls=0;
   const reply=JSON.parse(await tool(data,async()=>{
    calls++;
    return JSON.stringify({ok:true,execution:'unknown',result:result({effect,summary:'driver response'})});
   }));
   assert.equal(calls,1);assert.equal(reply.effect,expected);
   assert.equal(reply.ok,expected==='applied');assert.equal(reply.nativeEffect,effect);
   assert.equal(reply.execution,'unknown');
   if(expected==='blocked')assert.equal(reply.nextStep,blockReason(reply.code).nextStep);
  }
  const failure=JSON.parse(await tool(data,async()=>{throw Object.assign(Error('transport interrupted'),{code:'EPIPE'});}));
  assert.equal(failure.effect,'blocked');assert.equal(failure.message,'transport interrupted');assert.equal(failure.nativeCode,'EPIPE');
  assert.equal(failure.retryable,false);
  const rejected=JSON.parse(await tool(data,async()=>JSON.stringify({ok:false,action:'other',effect:'unverifiable',
   code:'COMPUTER_USE_CONNECTION_RECOVERY_FAILED',retryable:true,nextStep:'retry',message:'Connection error'})));
  assert.equal(rejected.effect,'blocked');assert.equal(rejected.action,action);
  assert.equal(rejected.nativeRetryable,true);assert.equal(rejected.nativeNextStep,'retry');
  assert.equal(rejected.retryable,blockReason(rejected.code).retryable);assert.equal(rejected.nextStep,blockReason(rejected.code).nextStep);
  const mismatch=JSON.parse(await tool(data,async()=>JSON.stringify({ok:true,result:result({effect:'confirmed',pid:6})})));
  assert.equal(mismatch.code,'ax_target_unresolved');
 }
});

test('AX cursor covers 178 rows without a second observation, is idempotent and remains bound to the approved snapshot',async()=>{
 const tree=snapshot(1);
 const first=JSON.parse(await tool(input,async()=>JSON.stringify({ok:true,result:{...result(tree),text:'full hidden tail'}})));
 assert.ok(first.cursor);assert.equal(first.cursor,first.result.structuredContent.cursor);
 assert.ok(!JSON.stringify(first).includes('row-177')&&!JSON.stringify(first).includes('full hidden tail'));
 const next={...input,cursor:first.cursor};
 const expired=(raw:string)=>assert.deepEqual(JSON.parse(raw),{ok:false,effect:'blocked',action:'capture',...blockReason('cursor_expired')});
 expired(await computerReceipts()(next,never));
 for(const change of [{pid:6},{window_id:'8'},{cursor:'other'},{action:'click'},{query:'hidden'},{screenshot_out_file:'test.png'}])
  expired(await tool({...next,...change},never));
 assert.equal(await tool(next,never),await tool(next,never));
 const rows=first.result.structuredContent.elements;
 let page=first;
 while(page.cursor){
  page=JSON.parse(await tool({...input,cursor:page.cursor},never));
  assert.equal(page.result.structuredContent.snapshot_id,tree.snapshot_id);
  rows.push(...page.result.structuredContent.elements);
 }
 assert.deepEqual(rows,tree.elements);
 await tool(input,async()=>JSON.stringify({ok:true,result:result(snapshot(2))}));
 expired(await tool(next,never));
 const partial=JSON.parse(await tool(input,async()=>JSON.stringify({ok:true,result:result({...tree,truncated:true})})));
 assert.equal(partial.code,'ax_snapshot_incomplete');assert.equal(partial.ok,false);
});

test('the same observed checkbox and a coherent scroll displacement can establish a positive effect, never an unrelated update',async()=>{
 for(const action of ['click','scroll'])for(const mode of ['same','changed','other-target','truncated','ambiguous']){
  const before=snapshot(1,4),after=snapshot(2,4);
  await tool(input,async()=>JSON.stringify({ok:true,result:result(before)}));
  const target=mode==='other-target'?2:1;
  if(mode!=='same'){
   after.elements[target]!.selected=true;
   for(const row of after.elements.slice(target))row.frame.y+=30;
   if(action==='click')after.elements[target]!.frame.y-=30;
  }
  if(mode==='truncated')after.truncated=true;
  if(mode==='ambiguous')after.elements[2]!.label=after.elements[1]!.label;
  const reply=JSON.parse(await tool({...window,action,element_index:'1',snapshot_id:before.snapshot_id,direction:'up',capture_after:true},
   async()=>JSON.stringify({ok:true,result:result({effect:'unverifiable'}),captureAfter:result(after)})));
  assert.equal(reply.effect,mode==='changed'?'applied':'blocked',action+' '+mode);
  assert.equal(reply.nativeEffect,'unverifiable');
 }
});

test('block codes include existing causes and reject prototype keys and unknown values',()=>{
 for(const code of ['space_unavailable','member_workspace_unavailable','tool_approval_expired','tool_approval_changed',
  'tool_permission_once_required','tool_command_changed','tool_directory_changed','handoff_wait_expired','stale_harness_owner',
  'runtime_changed_before_execution','tool_approval_result_unknown','bot_private_scope_denied','not_primary_answer','duplicate_answer',
  'cursor_expired','ax_target_unresolved'] as const){
  const reason=blockReason(code);
  assert.equal(typeof reason.retryable,'boolean');assert.ok(reason.nextStep.length);assert.equal(reason.code,code);
  assert.deepEqual(blockCodes.find(entry=>entry.code===code),reason);
 }
 for(const code of ['constructor','__proto__','future_code'])assert.throws(()=>blockReason(code as BlockCode),/invalid_block_code/);
});

test('a slow old capture cannot replace a newer cursor, and cancellation never turns into a receipt',async()=>{
 const submit=computerReceipts();
 let release!:(s:string)=>void;
 const waiting=new Promise<string>(done=>{release=done;});
 const old=submit(input,()=>waiting);
 const fresh=JSON.parse(await submit(input,async()=>JSON.stringify({ok:true,result:result(snapshot(2))})));
 release(JSON.stringify({ok:true,result:result(snapshot(1))}));
 assert.equal(JSON.parse(await old).code,'cursor_expired');
 assert.equal(JSON.parse(await submit({...input,cursor:fresh.cursor},never)).result.structuredContent.snapshot_id,'s00000002');
 const stop=new AbortController();
 await assert.rejects(submit({...window,action:'click'},async()=>{stop.abort(Error('stop'));throw Error('connection lost');},stop.signal),/stop/);
});

test('a failed optional observation cannot replace a confirmed action or expose another window',async()=>{
 const submit=computerReceipts();
 for(const follow of [result({...snapshot(1),window_id:9}),{error:'driver timed out'}]){
  const receipt=JSON.parse(await submit({...window,action:'click',capture_after:true},
   async()=>JSON.stringify({ok:true,result:result({effect:'confirmed'}),captureAfter:follow})));
  assert.equal(receipt.effect,'applied');assert.equal(receipt.ok,true);
  assert.equal(receipt.captureAfter.effect,'blocked');
  assert.ok(!JSON.stringify(receipt).includes('row-177'));
 }
});
