import assert from 'node:assert/strict';
import {mkdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {test} from 'node:test';
import {directHtmlOutputs} from '../src/service/codex-direct-artifacts.js';
import {effectiveWorkspace} from '../src/service/kteam-space.js';
import {TeamStore} from '../src/service/team-store.js';
import {privateTempDir} from './helpers/private-temp.js';

test('native HTML receipts require changed bytes and a successful write in the same directory generation',
 {skip:process.platform!=='darwin'},()=>{
 const fixture=privateTempDir(join(homedir(),'.kteam-codex-output-')),root=join(fixture,'data');
 mkdirSync(root);
 const store=new TeamStore(root),botId='member',roomId='room';
 try{
  store.bind({botId,modelId:'local-agent:codex',kind:'local-native',model:'Codex',revision:1,fingerprint:'fixture'});
  store.configure({roomId,goal:'test',kind:'direct',mode:'auto',paused:false,quiet:false,revision:0,maxRuns:1,dailyCalls:1},0);
  store.setState('conversation:'+roomId,{kind:'direct',members:[{botId}]});
  const cwd=effectiveWorkspace(store,botId,roomId);
  const write=(name:string,value='hello')=>writeFileSync(join(cwd,name),'<html>'+value+'</html>');
  write('same.html');write('updated.html','old');
  const outputs=directHtmlOutputs(store,botId,roomId)!;
  store.enqueue('direct-output',roomId,'origin');
  const job=store.job('direct-output');
  mkdirSync(join(cwd,'site'));
  for(const path of ['same.html','updated.html','failed.html','unrelated.html','site/graph.html','hidden.html'])write(path);
  symlinkSync(join(cwd,'unrelated.html'),join(cwd,'link.html'));
  const shell=(path:string,exit_code=0)=>({type:'command_execution',status:'completed',exit_code,command:"/bin/zsh -lc 'echo example > "+path+"'"});
  outputs.observe({directSpaceRoot:'other',toolCalls:[shell('unrelated.html')]});
  outputs.observe({directSpaceRoot:cwd,toolCalls:[
   shell('site/graph.html'),shell('site/graph.html'),shell('link.html'),shell('failed.html',1),
   {type:'file_change',status:'failed',changes:[{path:'hidden.html',kind:'add'}]},
   {type:'file_change',status:'completed',changes:[{path:'same.html',kind:'update'},{path:'updated.html',kind:'update'}]},
  ]});
  outputs.save(job);outputs.save(job);
  assert.deepEqual(job.toolTrace.map((e:any)=>e.file.name),['graph.html','updated.html']);
  assert.equal(store.generatedFilesForJob(roomId,job.id).length,2);
  store.setState('deleted-conversation:'+roomId,true);
  assert.throws(()=>outputs.save(job),/native_workspace_changed/);
 }finally{store.close();rmSync(fixture,{recursive:true,force:true});}
});
