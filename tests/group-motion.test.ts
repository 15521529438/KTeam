import assert from 'node:assert/strict';
import {test} from 'node:test';
import {rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {privateTempDir} from './helpers/private-temp.js';

test('group header updates only its own room and moves only for authorized fresh activity',async t=>{
 const bundle=await build({
  stdin:{contents:`
   export {activityFeed,peerGesture} from './use-group-activity';
   export {GroupActivityStage} from './group-activity-stage';
  `,resolveDir:join(process.cwd(),'desktop/renderer/src')},
  bundle:true,platform:'node',format:'esm',write:false,packages:'external',jsx:'automatic',loader:{'.css':'empty','.svg':'text'},
 });
 const root=privateTempDir(join(process.cwd(),'node_modules/.kteam-group-motion-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const file=join(root,'header.mjs');
 writeFileSync(file,bundle.outputFiles[0]!.text);
 const {activityFeed,peerGesture,GroupActivityStage}=await import(pathToFileURL(file).href);
 const members=['a','b','c','d','e','f'],ids=new Set(members),bots=members.map(id=>({id,name:id,binding:{kind:'local-native'}}));
 const initial={roomId:'group',generation:1,ready:true,complete:true,members,foreground:true,work:new Map(),impulses:[]};
 const frame=activityFeed(initial);
 const render=(connected=true)=>renderToStaticMarkup(createElement(GroupActivityStage,{frame,bots,configuredModels:[],connected}));
 let notifications=0;
 const stop=frame.subscribe(()=>notifications++);
 frame.publish({...initial,roomId:'other',members:[]});
 frame.publish({...initial,generation:0,ready:false});
 frame.publish({...initial,work:new Map(),members:members.slice()});
 assert.equal(frame.getSnapshot(),initial);
 assert.equal(notifications,0);
 const resting=render();
 assert.doesNotMatch(resting,/data-gesture=/);
 assert.equal(resting.match(/class="group-activity-actor"/g)?.length,5);
 const work=new Map(members.map(id=>[id,{kind:'busy'}]));
 frame.publish({...initial,work});
 frame.publish({...initial,work:new Map(work)});
 assert.equal(notifications,1);
 assert.equal(render().match(/data-task=/g)?.length,2);

 const now=Date.now(),at=new Date(now-200).toISOString();
 const prior={id:'peer',originId:'origin',rootJobId:'root',participantIds:['a','e'],messageCount:1};
 const line={messageId:'reply',from:'e',to:'a',kind:'result',at,text:'private text'};
 const exchange={...prior,messageCount:2,handoffs:[line]};
 const event=peerGesture(prior,exchange,ids,now);
 assert.equal(peerGesture(undefined,exchange,ids,now),undefined);
 assert.equal(peerGesture(exchange,exchange,ids,now),undefined);
 assert.equal(peerGesture(prior,exchange,new Set(['a']),now),undefined);
 assert.equal(peerGesture(prior,{...exchange,originId:'another'},ids,now),undefined);
 assert.equal(peerGesture(prior,{...exchange,messageCount:3},ids,now).handoff,undefined);
 assert.equal(peerGesture({...prior,handoffs:[line]},exchange,ids,now).handoff,undefined);
 for(const changed of [{to:'c'},{from:'a'},{at:undefined},{at:new Date(now-6001).toISOString()}]){
  assert.equal(peerGesture(prior,{...exchange,handoffs:[{...line,...changed}]},ids,now).handoff,undefined);
 }
 assert.deepEqual(event.bots,['e','a']);
 assert.equal(event.handoff,'result');
 assert.ok(!JSON.stringify(event).includes('private text'));
 const active={...initial,work,impulses:[{...event,start:now,end:now+5000}]};
 frame.publish(active);
 assert.equal(notifications,2);
 const peer=render();
 assert.doesNotMatch(peer,/data-task=/);
 assert.match(peer,/data-flow="left"/);
 assert.match(peer,/a，收到交接结果/);
 assert.match(peer,/e，发回交接结果/);
 assert.equal(peer.match(/data-gesture="peer"/g)?.length,2);
 assert.doesNotMatch(render(false),/data-gesture|data-flow|交接结果/);
 frame.publish({...active,foreground:false});
 assert.doesNotMatch(render(),/data-gesture|data-flow|交接结果/);
 frame.publish({...active,work:new Map([['a',{kind:'attention'}]])});
 assert.match(render(),/a，等待确认或处理/);
 assert.doesNotMatch(render(),/data-flow|交接结果/);
 frame.publish({...initial,ready:false,complete:false});
 assert.doesNotMatch(render(),/data-gesture|data-flow|交接结果/);
 frame.publish(initial);
 assert.equal(render(),resting);
 stop();
 const count=notifications;
 frame.publish(active);
 assert.equal(notifications,count);
});
