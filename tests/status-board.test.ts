import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {statusBoardSharePage,statusBoardSnapshot} from '../src/protocol/status-board.js';
import {commandKinds,orderedWork,commandRooms,commandRoutes,stationsFor,routeStations} from '../src/protocol/command-map.js';
import {privateTempDir} from './helpers/private-temp.js';

const confidential={
 command:'printf fixture-command',
 key:'fixture-key-arbitrary-format',
 question:'fixture-private-question',
 task:'fixture-executable-task',
};
const snapshot=statusBoardSnapshot({
 jobs:[
  {id:'one',roomId:'room',state:'blocked',activeBotId:'member',reason:confidential.task},
  {id:'two',roomId:'room',state:'running',activeBotId:'member'},
 ],
 approvals:[{roomId:'room',toolName:'Bash',display:confidential.command}],
 questions:[{roomId:'room',question:confidential.question}],
 proposals:[{roomId:'room',title:confidential.task}],
 creations:[{roomId:'room',title:confidential.task}],
 workingBotIds:['member'],
 teams:null,
 rooms:{room:confidential.command},
 bots:{member:confidential.key},
 run:{at:'2026-01-01T00:00:00.000Z',failures:[{source:'teams',code:confidential.key}]},
});

test('work awaiting a current decision is only counted in the inbox block',()=>{
 const jobs=['approval-job','grouped-job','question-job','expired-job','other-job'].map(id=>({id,roomId:'room',state:'waiting'}));
 const approvals=[
  {roomId:'room',jobId:'approval-job',relatedJobIds:['grouped-job'],toolName:'bash',status:'pending',expiresAt:Date.parse('2026-01-02')},
  {roomId:'room',jobId:'expired-job',toolName:'bash',status:'pending',expiresAt:Date.parse('2025-12-31')},
 ];
 const questions=[{roomId:'peer',sourceRoomId:'room',jobId:'question-job',question:'Confirm this fixture'}];
 const source={jobs,approvals,questions,proposals:[],creations:[],workingBotIds:[],teams:1,rooms:{},bots:{},run:{at:'2026-01-01T00:00:00.000Z',failures:[]}};
 const awaiting=statusBoardSnapshot(source);
 assert.deepEqual(awaiting.blocks.inProgress.map(item=>item.jobId),['expired-job','other-job']);
 assert.equal(awaiting.numbers.needsYou,2);
 const resolved=statusBoardSnapshot({...source,approvals:[],questions:[],jobs:jobs.map(job=>job.id==='approval-job'?{...job,state:'delivered'}:job)});
 assert.equal(resolved.numbers.needsYou,0);
 assert.equal(resolved.numbers.inProgress,4);
});

test('share omits commands, secrets, questions and task content from all free-form fields',()=>{
 const html=statusBoardSharePage(snapshot);
 for(const value of Object.values(confidential))assert.ok(!html.includes(value));
 assert.doesNotMatch(html,/<(?:script|a|form|button)\b/i);
 for(const heading of ['进行中','受阻','待处理'])assert.ok(html.includes('<h2>'+heading+'</h2>'));
 assert.match(html,/团队指挥室/);
 assert.match(html,/关键数字/);
 assert.match(html,/部分来源读取未完成/);
});

test('command room shows partial and saved results without navigating to a missing room',async()=>{
 const output=await build({
  entryPoints:['desktop/renderer/src/status-board.tsx'],
  bundle:true,platform:'node',format:'esm',write:false,packages:'external',
  jsx:'automatic',loader:{'.css':'empty','.svg':'text'},define:{window:'{"kteam":{}}'},
 });
 const temporary=privateTempDir(join(process.cwd(),'node_modules/.kteam-status-render-'));
 try {
  const file=join(temporary,'render.mjs');
  writeFileSync(file,output.outputFiles[0]!.text);
  const {StatusBoardResults}=await import(pathToFileURL(file).href);
  const html=renderToStaticMarkup(createElement(StatusBoardResults,{snapshot,bots:[],rooms:[],error:'刷新团队指挥室失败'}));
  assert.match(html,/role="alert">刷新团队指挥室失败，仍显示上次保存的结果/);
  assert.match(html,/团队读取失败/);
  assert.match(html,/协作地图/);
  assert.doesNotMatch(html,/打开会话/);
  assert.match(html,/前往收件箱/);
  for(const heading of ['进行中','受阻','待处理','关键数字'])assert.ok(html.includes(heading));
  for(const label of ['待批准的工具操作','成员提问待回复','创建方案待确认','创建结果待核对'])assert.ok(html.includes(label));
 } finally {
  rmSync(temporary,{recursive:true,force:true});
 }
});

test('command map scopes work by ID, keeps unscoped requests separate, and handles old snapshots',()=>{
 const view=structuredClone(snapshot);
 const work=view.blocks.inProgress[0]!;
 const blocked=view.blocks.blocked[0]!;
 work.botId='same-name-other-id';
 work.roomId='peer';
 work.sourceRoomId='room';
 work.sourceRoomTitle='群';
 view.blocks.needsYou.forEach(item=>{item.roomId='';});
 const rooms=commandRooms(view);
 assert.equal(rooms.length,5);
 const group=rooms.find(room=>room.roomId==='room')!;
 assert.equal(group.entries.length,2);
 assert.equal(stationsFor(group,new Map()).length,2);
 work.botId=blocked.botId;
 assert.equal(stationsFor(group,new Map()).length,1);
 delete work.botId;
 delete blocked.botId;
 assert.equal(stationsFor(group,new Map()).length,2);
 assert.equal(commandRooms(view,'inProgress')[0]!.title,'群');
 assert.equal(commandRooms(view,'needsYou').length,4);
 assert.equal(work.roomId,'peer');
});

test('only distinct handoff receipts within the selected group and current members yield routes',()=>{
 const request={from:'a',to:'b',messageId:'message-1',kind:'request' as const,text:'private'};
 const result={from:'b',to:'a',messageId:'message-2',kind:'result' as const,text:'private'};
 const exchange={id:'e',originId:'o',rootJobId:'job',participantIds:['a','b'],state:'complete' as const,createdAt:'',messageCount:2,handoffs:[request,result]};
 const routes=commandRoutes([exchange,exchange],['o'],['a','b']);
 assert.deepEqual(routes.map(route=>route.kind),['result','request']);
 assert.ok(!JSON.stringify(routes).includes('private'));
 assert.deepEqual(commandRoutes([exchange],['another'],['a','b']),[]);
 assert.deepEqual(commandRoutes([exchange],['o'],['a']),[]);
 assert.deepEqual(commandRoutes([{...exchange,handoffs:undefined},{...exchange,sentTo:{botId:'b'}},
  {...exchange,participantIds:['a','c']},{...exchange,handoffs:[{...request,to:'a'}]}],['o'],['a','b','c']),[]);
});

test('queued work uses only a matching handoff recipient and stays separate from an unrelated job',()=>{
 const view=statusBoardSnapshot({
  jobs:[{id:'one',roomId:'peer',state:'queued'},{id:'two',roomId:'peer',state:'queued',activeBotId:'other'},
    {id:'three',roomId:'another',state:'queued'}],
  approvals:[],questions:[],proposals:[],creations:[],workingBotIds:[],teams:1,
  rooms:{group:'群'},bots:{bot:'成员',other:'其他'},run:{at:'2026-01-01',failures:[]},
  handoffs:new Map(['one','two','three'].map(id=>[id,{roomId:'peer',sourceRoomId:'group',botId:'bot'}])),
 });
 assert.deepEqual(view.blocks.inProgress.map(item=>[item.botId,item.sourceRoomId]),[['bot','group'],['other',undefined],[undefined,undefined]]);
});

test('a route spanning two map pages keeps both ends visible and preserves all stations',()=>{
 const nodes=Array.from({length:9},(_,i)=>({key:String(i),botId:String(i),name:'同名',entries:[]}));
 const route={from:'2',to:'8',kind:'request' as const,messageId:'delivery'};
 assert.deepEqual(routeStations(nodes,route).map(n=>n.key),['2','8','0','1','3','4','5','6','7']);
 assert.equal(routeStations(nodes,{...route,to:'removed'}),nodes);
 assert.equal(nodes[0]?.key,'0');
});

test('ordinary delivery, attention, uncertain stops and quiet turns are distinct without including arbitrary job data',()=>{
 const jobs=[
  {id:'ok',state:'delivered',trigger:'routine',finishedAt:'2026-01-02T12:00:00Z',results:[{text:confidential.key}]},
  {id:'ok',state:'delivered'},
  {id:'check',state:'delivered',needsReview:true},
  {id:'pending',state:'delivered'},
  {id:'uncertain',state:'stopped',stopResultUnknown:true},
  {id:'pause',state:'held'},{id:'stop',state:'stopped'},{id:'cancel',state:'cancelled'},
  {id:'dispatch',state:'noop',reason:'group_discussion_dispatched'},
  {id:'quiet',state:'noop',trigger:confidential.command,reason:confidential.command},
  {id:'new',state:'delivered',finishedAt:'2026-01-03T10:00:00Z'},
  {id:'run',state:'running',createdAt:'invalid'},
 ].map(item=>({...item,roomId:'room',activeBotId:'member'}));
 const result=statusBoardSnapshot({jobs,approvals:[{roomId:'room',jobId:'pending'}],
  questions:[],proposals:[],creations:[],workingBotIds:['member'],teams:1,
  rooms:{room:'协作'},bots:{member:'成员'},run:{at:'2026-01-04',failures:[]}});
 assert.deepEqual(result.blocks.completed?.map(item=>item.jobId),['new','ok']);
 assert.equal(result.blocks.completed?.[1]?.activity,'例行任务');
 assert.equal(result.blocks.inProgress[0]?.createdAt,undefined);
 assert.deepEqual(result.blocks.blocked.map(item=>item.jobId),['check','uncertain']);
 assert.equal(result.blocks.inactive?.length,5);
 assert.equal(result.blocks.inactive?.find(item=>item.jobId==='dispatch')?.label,'已派发讨论');
 assert.equal(result.numbers.needsYou,1);
 assert.equal(result.limited,false);
 assert.deepEqual(orderedWork(commandRooms(result)).slice(0,5).map(row=>row.entry.kind),commandKinds);
 assert.deepEqual(commandRooms(result,'completed').map(room=>room.entries.length),[2]);
 assert.equal(stationsFor(commandRooms(result,'completed')[0]!,new Map()).length,1);
 const html=statusBoardSharePage(result);
 assert.match(html,/<h2>已交付<\/h2>/);
 assert.match(html,/<h2>其他状态<\/h2>/);
 for(const token of [confidential.key,confidential.command])assert.ok(!JSON.stringify(result).includes(token));
 for(const token of ['例行任务','2026-01-02T12','已派发讨论的原文','协作'])assert.ok(!html.includes(token));
});

test('mixed rooms put one row per state first, then work across rooms by time, with legacy snapshots still usable',()=>{
 const room=(id:string,index:number)=>({id,roomId:id[0],state:'delivered',finishedAt:'2026-01-0'+index+'T12:00:00Z'});
 const jobs=[room('a1',1),room('b2',2),room('b4',4),room('a3',3),{id:'issue',roomId:'a',state:'blocked'}];
 const view=statusBoardSnapshot({jobs,approvals:[],questions:[],proposals:[],creations:[],workingBotIds:[],teams:2,rooms:{},bots:{},run:{at:'2026-01-05',failures:[]}});
 const rows=orderedWork(commandRooms(view));
 assert.deepEqual(rows.map(row=>'jobId' in row.entry.item&&row.entry.item.jobId),['b4','issue','a3','b2','a1']);
 delete view.blocks.completed;delete view.blocks.inactive;delete view.numbers.completed;delete view.numbers.inactive;
 assert.deepEqual(commandRooms(view,'completed'),[]);
 assert.equal(orderedWork(commandRooms(view)).length,1);
 assert.doesNotThrow(()=>statusBoardSharePage(view));
});
