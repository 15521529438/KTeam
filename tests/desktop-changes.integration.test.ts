import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {DesktopChanges} from '../src/service/desktop-changes.js';
import {TeamStore} from '../src/service/team-store.js';
import {realUpstreams} from './helpers/real-upstreams.js';
import {hostRequest} from '../src/service/client.js';
import {initConfig} from '../src/service/config.js';
import {startHost} from '../src/service/server.js';
import {createDesktopAPI,dispatchDesktop} from '../desktop/semantic-api.js';

test('view changes observe committed revisions only and cover the gap between waits',async()=>{
 const root=mkdtempSync(join(tmpdir(),'desktop-changes-'));
 const changes:DesktopChanges=new DesktopChanges(randomUUID(),()=>store.viewRevision());
 const store=new TeamStore(root,changes.notify);
 const read=(cursor?:string)=>changes.wait({cursor},new AbortController().signal);
 try{
  const initial=await read();
  assert.equal(initial.changed,false);
  const follow=read(initial.cursor);
  assert.throws(()=>store.transaction(()=>{store.setState('probe',1);throw Error('rollback');}),/rollback/);
  await delay(135);
  store.transaction(()=>{store.setState('probe',2);store.setState('probe',3);});
  const committed=await follow;
  assert.equal(committed.changed,true);
  assert.equal(committed.upstreamChanged,false);
  assert.equal(committed.cursor,(await read()).cursor);
  changes.upstreamWrite();
  assert.equal((await read(committed.cursor)).upstreamChanged,true);
  const restarted=new DesktopChanges(randomUUID(),()=>store.viewRevision());
  assert.equal((await restarted.wait({cursor:committed.cursor},new AbortController().signal)).upstreamChanged,true);
  restarted.close();
 }finally{changes.close();store.close();rmSync(root,{recursive:true,force:true});}
});

test('bounded desktop watches release on cancellation, timeout and host shutdown',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const changes=new DesktopChanges(randomUUID(),()=>1);
 const controller=new AbortController();
 const {cursor}=await changes.wait({},controller.signal);
 const read=()=>changes.wait({cursor},controller.signal);
 const readers=Array.from({length:8},read);
 await assert.rejects(read(),/desktop_watch_busy/);
 controller.abort();
 for(const result of await Promise.all(readers))assert.equal(result.changed,false);
 const pending=()=>changes.wait({cursor},new AbortController().signal);
 const quiet=pending();
 t.mock.timers.tick(15000);
 assert.equal((await quiet).changed,false);
 const closing=assert.rejects(pending(),/host_closing/);
 changes.close();
 await closing;
 await assert.rejects(pending(),/host_closing/);
});

test('only authenticated desktop can watch changes and no content crosses the wake channel',async()=>{
 const f=await realUpstreams();
 let host:Awaited<ReturnType<typeof startHost>>|undefined;
 try{
  initConfig(f.root,{version:1,brokerUrl:f.upstream.options.brokerUrl,kswarmUrl:f.upstream.options.kswarmUrl});
  host=await startHost({root:f.root,upstream:f.upstream.options});
  const api=createDesktopAPI((route,value)=>hostRequest(f.root,'kteam-main',route,value));
  await assert.rejects(hostRequest(f.root,'kteam-companion','/v1/conversation-view/watch',{}),/conversation_view_forbidden/);
  await assert.rejects(api.watchDesktopChanges({requestSource:'user'}),/unknown_field/);
  await assert.rejects(api.watchDesktopChanges({cursor:'invalid'}),/desktop_cursor_invalid/);
  const {cursor}=await dispatchDesktop(api,'watchDesktopChanges',[{}]) as {cursor:string};
  const watching=api.watchDesktopChanges({cursor});
  await api.pauseAll();
  const result=await watching;
  assert.equal(result.changed,true);
  assert.deepEqual(Object.keys(result).sort(),['changed','cursor','ok','upstreamChanged']);
  assert.notEqual(result.cursor,cursor);
 }finally{await host?.close();await f.close();}
});
