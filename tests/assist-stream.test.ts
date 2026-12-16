import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import sharp from 'sharp';
import {WindowStream,type StreamWindow} from '../desktop/assist-stream.js';

const posix={skip:process.platform==='win32'};
const ref:StreamWindow={pid:123,window:45,stamp:'launch',bundle:'test.app',app:'App',
 document:'file:///plan',x:-200,y:40,width:400,height:200};
const title='视图',signal=new AbortController().signal;
type Mode='reply'|'split'|'partial'|'eof'|'extra'|'alpha'|'invalid'|'long';

function fixture(t:TestContext){
 const dir=mkdtempSync(join(tmpdir(),'kteam-stream-test-'));
 const helper=join(dir,'helper.cjs');
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 // Only this test's child receives the protocol. No screen or permission APIs are involved.
 writeFileSync(helper,`#!/usr/bin/env node
const {appendFileSync}=require('node:fs');
require('node:assert/strict').deepEqual(process.argv.slice(2),['--assist-stream','123','45']);
const {mode,patch,log}=require(__filename+'.json');
require('node:readline').createInterface({input:process.stdin}).on('line',command=>{
 const image=command==='frame';
 const header={...${JSON.stringify(ref)},title:${JSON.stringify(title)},
  ...(image?{pixelWidth:2,pixelHeight:1,bytes:8}:{}),...patch};
 const line=Buffer.from(JSON.stringify(header)+'\\n');
 const pixels=image?Buffer.from([30,20,10,255,90,80,70,mode==='alpha'?254:255]):Buffer.alloc(0);
 const packet=Buffer.concat([line,pixels]);
 const mark=()=>appendFileSync(log,process.pid+' '+command+'\\n');
 if(mode==='partial')return process.stdout.write(packet.subarray(0,-1),mark);
 mark();
 if(mode==='eof')return process.stdout.end(packet.subarray(0,-1),()=>process.exit(0));
 if(mode==='invalid')return process.stdout.write('{bad}\\n');
 if(mode==='long')return process.stdout.write(' '.repeat(16385));
 if(mode==='extra')return process.stdout.write(Buffer.concat([packet,Buffer.of(1)]));
 if(mode!=='split'||!image)return process.stdout.write(packet);
 const middle=line.indexOf('视')+1;
 process.stdout.write(line.subarray(0,middle));
 setTimeout(()=>process.stdout.write(packet.subarray(middle,line.length+3)),10);
 setTimeout(()=>process.stdout.write(pixels.subarray(3)),20);
});
`,{mode:0o700});
 let index=0;
 return (mode:Mode,patch:Record<string,unknown>={})=>{
  const log=join(dir,++index+'.log');
  writeFileSync(helper+'.json',JSON.stringify({mode,patch,log}));
  const stream=new WindowStream(helper,ref);
  t.after(()=>stream.close());
  return {stream,log};
 };
}

async function waitUntil(done:()=>boolean){
 const until=Date.now()+2000;
 while(!done()){
  assert.ok(Date.now()<until,'窗口采集子进程未按期进入预期状态');
  await delay(10);
 }
}

test('单窗流在同一进程串行检查和取帧，拼接分段 UTF-8 与 BGRA 并验证 PNG 像素',posix,async t=>{
 const {stream,log}=fixture(t)('split');
 await assert.rejects(stream.check(AbortSignal.abort()),/assist_cancelled/);
 assert.equal(existsSync(log),false);
 assert.deepEqual(await stream.check(signal),{title,document:ref.document});
 const pending=stream.frame(title,signal);
 await assert.rejects(stream.check(signal),/assist_changed/);
 const {png,width,height}=await pending;
 assert.deepEqual([width,height],[2,1]);
 assert.equal((await sharp(png).metadata()).format,'png');
 assert.deepEqual([...await sharp(png).raw().toBuffer()],[10,20,30,70,80,90]);
 assert.deepEqual(await stream.check(signal),{title,document:ref.document});
 assert.match(readFileSync(log,'utf8'),/^(\d+) check\n\1 frame\n\1 check\n$/);
});

test('单窗流拒绝窗口身份、文档、坐标变化和异常检查头，区分目标变化与原生流不可用',posix,async t=>{
 const create=fixture(t);
 for(const patch of [{pid:124},{window:46},{stamp:'restart'},{bundle:'other'},{app:'App2'},
  {document:'file:///other'},{document:null},{x:-199},{y:41},{width:401},{height:201},
  {title:1},{bytes:0},{failed:true,changed:true}]){
  const {stream}=create('reply',patch);
  await assert.rejects(stream.check(signal),/assist_changed/,JSON.stringify(patch));
  await assert.rejects(stream.check(signal),/assist_stream_unavailable/);
 }
 const {stream}=create('reply',{failed:true});
 await assert.rejects(stream.check(signal),/assist_stream_unavailable/);
});

test('单窗流拒绝标题和像素异常、越界、非完整或多余的数据，并停用旧管道',posix,async t=>{
 const create=fixture(t);
 const cases:[Mode,Record<string,unknown>][]=[
  ['reply',{title:'其他'}],['reply',{pixelWidth:1153,bytes:4612}],['reply',{pixelHeight:0,bytes:0}],
  ['reply',{pixelWidth:1.5,bytes:6}],['reply',{bytes:7}],['alpha',{}],['extra',{}],
  ['invalid',{}],['long',{}],['eof',{}]
 ];
 for(const [mode,patch] of cases){
  const {stream}=create(mode,patch);
  await assert.rejects(stream.frame(title,signal),mode==='eof'?/assist_stream_unavailable/:/assist_changed/,mode+JSON.stringify(patch));
  await assert.rejects(stream.check(signal),/assist_stream_unavailable/);
 }
});

test('接收半帧时取消、关闭或超时均回收子进程，不会复用残留字节',posix,async t=>{
 const create=fixture(t);
 for(const action of ['abort','close','timeout']){
  const {stream,log}=create('partial');
  const controller=new AbortController();
  const pending=assert.rejects(stream.frame(title,controller.signal),
    action==='abort'?/assist_cancelled/:/assist_stream_unavailable/);
  await waitUntil(()=>existsSync(log)&&readFileSync(log,'utf8').includes(' frame\n'));
  const pid=Number(readFileSync(log,'utf8').split(' ')[0]);
  if(action==='abort')controller.abort();
  if(action==='close'){stream.close();stream.close();}
  await pending;
  await assert.rejects(stream.check(signal),/assist_stream_unavailable/);
  await waitUntil(()=>{
   try{process.kill(pid,0);return false;}
   catch(error){return (error as NodeJS.ErrnoException).code==='ESRCH';}
  });
 }
});
