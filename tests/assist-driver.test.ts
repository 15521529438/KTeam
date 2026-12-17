import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {AssistDriver} from '../desktop/assist-driver.js';

function latch(){
 let release!:()=>void;
 const wait=new Promise<void>(resolve=>{release=resolve;});
 return {wait,release};
}
const shot=(n:number)=>({n,frame:{png:Buffer.from([n])}});
function setup(idle?:number){
 const owner={},signal=new AbortController().signal;
 const binary={command:'/example/driver',version:'1'};
 const log:string[]=[];
 let next=0;
 const driver=new AssistDriver(async()=>{
  const n=++next;
  log.push('open'+n);
  return {n,async close(){
   await Promise.resolve();
   log.push('close'+n);
  }};
 },idle);
 const authorize=async()=>{log.push('check');return binary;};
 const read=async({n}:{n:number})=>{log.push('read'+n);return shot(n);};
 const run=(scope=owner,active=signal)=>driver.run(scope,active,authorize,read);
 return {driver,run,log,owner,signal,binary,authorize,read};
}

test('同一授权窗口只复用连接，每次独立校验，读取与动作复核不交叠',async()=>{
 const {driver,run,log,owner,signal,authorize}=setup();
 const start=latch(),finish=latch();
 const first=driver.run(owner,signal,authorize,async({n})=>{
  start.release();await finish.wait;
  log.push('verified');return shot(n);
 });
 await start.wait;
 const second=run();
 await Promise.resolve();
 assert.deepEqual(log,['check','open1']);
 finish.release();
 const [a,b]=await Promise.all([first,second]);
 assert.equal(a.n,b.n);assert.notEqual(a.frame.png,b.frame.png);
 await driver.reset();await driver.reset();
 assert.deepEqual(log,['check','open1','verified','check','read1','close1']);
});

test('窗口引用、二进制版本或路径变化时，先释放旧连接再建立新连接',async()=>{
 const {driver,run,log,binary}=setup();
 const other={};
 assert.equal((await run()).n,1);
 assert.equal((await run(other)).n,2);
 binary.version='2';
 assert.equal((await run(other)).n,3);
 binary.command='/example/new';
 assert.equal((await run(other)).n,4);
 await driver.reset();
 assert.deepEqual(log.filter(v=>/open|close/.test(v)),['open1','close1','open2','close2','open3','close3','open4','close4']);
});

test('校验失败、读取超时、派发结果不明均撤销连接，不重试失败步骤，允许后续独立观察',async()=>{
 const {driver,run,owner,signal,log,authorize,read}=setup();
 await run();
 await assert.rejects(driver.run(owner,signal,async()=>{throw Error('assist_permission');},read),/assist_permission/);
 assert.equal(log.at(-1),'close1');
 for(const code of ['timeout','assist_effect_unknown']){
  let calls=0;
  await assert.rejects(driver.run(owner,signal,authorize,async()=>{calls++;throw Error(code);}),new RegExp(code));
  assert.equal(calls,1);assert.match(log.at(-1)!,/^close/);
 }
 assert.equal((await run()).n,4);
 await driver.reset();
});

test('切换或关闭窗口立即撤销未完成采集，擦除迟到的帧并阻止旧队列继续执行',async()=>{
 for(const switchWindow of [true,false]){
  const {driver,run,owner,signal,log,authorize}=setup();
  const start=latch(),finish=latch(),late=shot(1);
  const first=driver.run(owner,signal,authorize,async(_,active)=>{
   start.release();await finish.wait;
   assert.ok(active.aborted);return late;
  });
  await start.wait;
  const stale=run();
  const next=switchWindow?run({}):driver.reset();
  finish.release();
  await Promise.all([assert.rejects(first,/assist_cancelled/),assert.rejects(stale,/assist_cancelled/),next]);
  assert.equal(late.frame.png[0],0);
  assert.deepEqual(log,switchWindow?['check','open1','close1','check','open2','read2']:['check','open1','close1']);
  await driver.reset();
 }
});

test('等待连接时取消会回收迟到的进程，不进入任何工具调用',async()=>{
 const start=latch(),finish=latch(),controller=new AbortController();
 let samples=0,closed=0;
 const driver=new AssistDriver(async()=>{
  start.release();await finish.wait;
  return {async close(){closed++;}};
 });
 const job=driver.run({},controller.signal,async()=>({command:'x',version:'1'}),async()=>{samples++;return shot(1);});
 await start.wait;
 controller.abort();finish.release();
 await assert.rejects(job,/assist_cancelled/);
 await driver.reset();
 assert.equal(samples,0);assert.equal(closed,1);
});

test('空闲超时和上轮取消均能回收，新的有效读取不会被上轮信号取消',async()=>{
 const {driver,run,log,owner}=setup(10);
 const first=new AbortController();
 await run(owner,first.signal);
 const queued=run();
 first.abort();
 assert.equal((await queued).n,2);
 await delay(35);
 assert.deepEqual(log.filter(v=>v.startsWith('close')),['close1','close2']);
 const latest=new AbortController();
 assert.equal((await run(owner,latest.signal)).n,3);
 latest.abort();
 await delay(0);
 assert.equal(log.at(-1),'close3');
 await driver.reset();
});
