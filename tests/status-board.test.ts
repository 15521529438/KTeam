import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {statusBoardSharePage,statusBoardSnapshot} from '../src/protocol/status-board.js';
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

test('share omits commands, secrets, questions and task content from all free-form fields',()=>{
 const html=statusBoardSharePage(snapshot);
 for(const value of Object.values(confidential))assert.ok(!html.includes(value));
 assert.doesNotMatch(html,/<(?:script|a|form|button)\b/i);
 for(const heading of ['进行中','受阻','等你批准'])assert.ok(html.includes('<h2>'+heading+'</h2>'));
 assert.match(html,/关键数字/);
 assert.match(html,/部分来源读取未完成/);
});

test('desktop results show failures alongside all four blocks and the saved refresh time',async()=>{
 const output=await build({
  entryPoints:['desktop/renderer/src/status-board.tsx'],
  bundle:true,platform:'node',format:'esm',write:false,packages:'external',
  loader:{'.css':'empty'},define:{window:'{"kteam":{}}'},
 });
 const temporary=privateTempDir(join(process.cwd(),'node_modules/.kteam-status-render-'));
 try {
  const file=join(temporary,'render.mjs');
  writeFileSync(file,output.outputFiles[0]!.text);
  const {StatusBoardResults}=await import(pathToFileURL(file).href);
  const html=renderToStaticMarkup(createElement(StatusBoardResults,{snapshot,error:'刷新状态板失败'}));
  assert.match(html,/role="alert">刷新状态板失败，仍显示上次保存的结果/);
  assert.match(html,/团队读取失败/);
  assert.match(html,/2026-01-01T00:00:00.000Z/);
  for(const heading of ['进行中','受阻','等你批准','关键数字'])assert.ok(html.includes('<h2>'+heading+'</h2>'));
  for(const label of ['待批准的工具操作','成员提问待回复','创建方案待确认','创建结果待核对'])assert.ok(html.includes(label));
 } finally {
  rmSync(temporary,{recursive:true,force:true});
 }
});
