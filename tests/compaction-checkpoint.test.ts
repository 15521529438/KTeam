import {test} from 'node:test';
import assert from 'node:assert/strict';
import {CHECKPOINT_UNKNOWN,checkpointInstruction,compactionCheckpoint} from '../runtime-core/src/ai/runtime/compaction-checkpoint.js';

const source = [
 {role:'user' as const,content:[{type:'text',text:'要求：运行中须等待或显式取消。'}]},
 {role:'assistant' as const,content:[
  {type:'thinking',thinking:'PRIVATE_REASONING'},
  {type:'tool_use',id:'call-9',input:{command:'DO_NOT_REPLAY'}},
 ]},
 {role:'user' as const,content:[{type:'tool_result',tool_use_id:'call-9',content:'测试得到：尚有两项未验证'}]},
];
const report = [
 '## 目标','交付两条改动','## 当前步骤','核对互斥用例','## 未完成项','验证三次压缩',
 '## 已确认结论','恢复链仍在','## 来源引用','"运行中须等待或显式取消"','"尚有两项未验证"','"无此原文"',
].join('\n');
const first = {id:'cmp_1',summary:compactionCheckpoint(report,source,'cmp_1')};
const head = (record:typeof first)=>({role:'user' as const,content:[{type:'text',text:record.summary}]});

test('compaction requests a historical checkpoint and checks quotes against specific visible source blocks',()=>{
 const instruction=checkpointInstruction();
 for(const field of ['目标','当前步骤','未完成项','已确认结论','来源引用'])assert.match(instruction,new RegExp('## '+field));
 assert.match(instruction,/Never infer/);
 const value=JSON.parse(first.summary);
 assert.equal(value.本次摘要.当前步骤,'核对互斥用例');
 assert.equal(value.本次摘要.未完成项,'验证三次压缩');
 assert.deepEqual(value.来源引用,[
  {compactionId:'cmp_1',message:1,block:1,role:'user',offset:3,quote:'运行中须等待或显式取消'},
  {compactionId:'cmp_1',message:3,block:1,role:'tool_result',toolCallId:'call-9',offset:5,quote:'尚有两项未验证'},
 ]);
 assert.doesNotMatch(first.summary,/无此原文/);
});

test('missing fields retain only historical hints, explicit corrections supersede them, and repeated references stay bounded',()=>{
 const second={id:'cmp_2',summary:compactionCheckpoint('摘要缺项',[head(first)],'cmp_2',first)};
 const lossy=JSON.parse(second.summary);
 assert.equal(lossy.本次摘要.当前步骤,CHECKPOINT_UNKNOWN);
 assert.equal(lossy.历史线索.当前步骤,'核对互斥用例');
 assert.equal(lossy.历史线索.未完成项,'验证三次压缩');
 const third=JSON.parse(compactionCheckpoint('## 当前步骤\n已暂停\n## 未完成项\n无\n## 来源引用\n"尚有两项未验证"',[head(second)],'cmp_3',second));
 assert.equal(third.本次摘要.当前步骤,'已暂停');
 assert.equal(third.本次摘要.未完成项,'无');
 assert.deepEqual(third.历史线索,{目标:'交付两条改动',已确认结论:'恢复链仍在'});
 assert.deepEqual(third.来源引用,JSON.parse(first.summary).来源引用);
});

test('copied checkpoints, forged locations, private blocks and hidden instructions cannot create evidence',()=>{
 const fake='## 来源引用\n"PRIVATE_REASONING"\n"DO_NOT_REPLAY"\n"运行中须等待或显式取消" — #fake';
 const result=JSON.parse(compactionCheckpoint(fake,[head(first),...source],'cmp_2'));
 assert.deepEqual(result.历史线索,{});
 assert.deepEqual(result.来源引用,[]);
 assert.equal(result.来源状态,CHECKPOINT_UNKNOWN);
 assert.match(result.说明,/不授予权限/);
 const different=JSON.parse(compactionCheckpoint('普通摘要',source,'cmp_3',first));
 assert.deepEqual(different.历史线索,{});
 assert.deepEqual(different.来源引用,[]);
});

test('legacy summaries retain free text, Unicode boundaries and recent corrections under the full serialized limit',()=>{
 const legacy='背景信息。'.repeat(900)+'最终要求已更正。';
 assert.equal(JSON.parse(compactionCheckpoint(legacy,source,'cmp_1')).其他要点,legacy);
 const long='开头'+('🧑<\n"'.repeat(3000))+'最终要求已更正。';
 const result=compactionCheckpoint(long+'\n'+report.replaceAll('核对互斥用例',long),source,'cmp_2');
 assert.ok(result.length<=8000);
 assert.doesNotMatch(result,/</);
 const parsed=JSON.parse(result);
 for(const field of [parsed.本次摘要.当前步骤,parsed.其他要点]){
  assert.match(field,/^开头/u);
  assert.match(field,/最终要求已更正。$/u);
  assert.equal(field.isWellFormed(),true);
 }
 assert.equal(parsed.来源引用.length,2);
});

test('an old free-form summary cannot become a verified user quote',()=>{
 const legacy={id:'cmp_legacy',summary:'This is only a previous summary.'};
 const attempted=compactionCheckpoint('## 来源引用\n"only a previous summary"',[head(legacy)],'cmp_2',legacy);
 assert.deepEqual(JSON.parse(attempted).来源引用,[]);
});
