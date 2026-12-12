import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {privateTempDir} from './helpers/private-temp.js';

test('the command map enriches legacy records by scoped work ID and only highlights new dated receipts',async()=>{
 const bundle=await build({
  entryPoints:['desktop/renderer/src/use-command-routes.ts'],
  bundle:true,platform:'node',format:'esm',write:false,packages:'external',define:{window:'{"kteam":{}}'},
 });
 const root=privateTempDir(join(process.cwd(),'node_modules/.kteam-routes-'));
 try {
  const path=join(root,'lookup.mjs');
  writeFileSync(path,bundle.outputFiles[0]!.text);
  const {routeLookup,freshRoutes}=await import(pathToFileURL(path).href);
  const legacy={roomId:'current',jobId:'work',memberName:'同名'};
  const saved={blocks:{inProgress:[legacy,{...legacy,jobId:'former'}],blocked:[{...legacy,jobId:'peer',roomId:'hidden',sourceRoomId:'current'}]}};
  const job={roomId:'current',id:'work',originId:'new',activeBotId:'one'};
  const records=[job,{...job,roomId:'other',originId:'outside',activeBotId:'two'},
   {...job,id:'former',activeBotId:'removed'},{...job,id:'peer',originId:'x'.repeat(161)}];
  const lookup=routeLookup('current',['one','two'],records,saved);
  assert.deepEqual([...lookup.jobBots],[['work','one']]);
  assert.ok(!('botId' in legacy));
  assert.deepEqual(lookup.originIds,['new']);
  const origins=[{roomId:'other',originIds:['other']},{roomId:'current',originIds:['new','saved']}];
  assert.deepEqual(routeLookup('current',[],records,{...saved,origins}).originIds,['new','saved']);

  const now=Date.parse('2026-12-12T10:00:00Z');
  const first={messageId:'first',at:new Date(now-2000).toISOString()};
  const next={messageId:'next',at:new Date(now-500).toISOString()};
  const rows=[next,first,{messageId:'undated'},{messageId:'old',at:new Date(now-5000).toISOString()}];
  assert.deepEqual(freshRoutes([],rows,0,now),[]);
  assert.deepEqual(freshRoutes([first],rows,now-3000,now),[next]);
  assert.deepEqual(freshRoutes(rows,[...rows],now-3000,now),[]);
  assert.deepEqual(freshRoutes([],rows,now-3000,now+30000),[]);
 } finally {
  rmSync(root,{recursive:true,force:true});
 }
});
