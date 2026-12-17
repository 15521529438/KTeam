import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import sharp from 'sharp';
import {WindowOCR,WindowStream,type StreamWindow} from '../desktop/assist-stream.js';

const posix={skip:process.platform==='win32'};
const ref:StreamWindow={pid:123,window:45,stamp:'launch',bundle:'test.app',app:'App',
 document:'file:///plan',x:-200,y:40,width:400,height:200};
const title='视图',signal=new AbortController().signal;
type Mode='reply'|'split'|'partial'|'eof'|'extra'|'alpha'|'invalid'|'long'|'wait';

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
  ...(image?{pixelWidth:2,pixelHeight:1,bytes:8}:{}),
  ...(mode==='wait'&&command==='check'?{revision:'2'}:patch)};
 const line=Buffer.from(JSON.stringify(header)+'\\n');
 const pixels=image?Buffer.from([30,20,10,255,90,80,70,mode==='alpha'?254:255]):Buffer.alloc(0);
 const packet=Buffer.concat([line,pixels]);
 const mark=()=>appendFileSync(log,process.pid+' '+command+'\\n');
 if(mode==='partial')return process.stdout.write(packet.subarray(0,-1),mark);
 mark();
 if(mode==='wait'&&command.startsWith('wait ')&&patch.stall)return;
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
 const {stream,log}=fixture(t)('split',{frontmost:false});
 await assert.rejects(stream.check(AbortSignal.abort()),/assist_cancelled/);
 assert.equal(existsSync(log),false);
 assert.deepEqual(await stream.check(signal),{title,document:ref.document,frontmost:false});
 const pending=stream.frame(title,signal);
 await assert.rejects(stream.check(signal),/assist_changed/);
 const {png,width,height}=await pending;
 assert.deepEqual([width,height],[2,1]);
 assert.equal((await sharp(png).metadata()).format,'png');
 assert.deepEqual([...await sharp(png).raw().toBuffer()],[10,20,30,70,80,90]);
 assert.deepEqual(await stream.check(signal),{title,document:ref.document,frontmost:false});
 assert.match(readFileSync(log,'utf8'),/^(\d+) check\n\1 frame\n\1 check\n$/);
});

test('单窗流拒绝窗口身份、文档、坐标变化和异常检查头，区分目标变化与原生流不可用',posix,async t=>{
 const create=fixture(t);
 for(const patch of [{pid:124},{window:46},{stamp:'restart'},{bundle:'other'},{app:'App2'},
  {document:'file:///other'},{document:null},{x:-199},{y:41},{width:401},{height:201},
  {title:1},{bytes:0},{failed:true,changed:true},{revision:42},{revision:'18446744073709551616'},{revision:'-1'}]){
  const {stream}=create('reply',patch);
  await assert.rejects(stream.check(signal),/assist_changed/,JSON.stringify(patch));
  await assert.rejects(stream.check(signal),/assist_stream_unavailable/);
 }
 const {stream}=create('reply',{failed:true});
 await assert.rejects(stream.check(signal),/assist_stream_unavailable/);
});

test('变化序号保留完整精度，同一窗口等待已发生的变化或无变化，到期后仍须重新核验',posix,async t=>{
 const {stream,log}=fixture(t)('wait',{revision:'18446744073709551615'});
 const checked=await stream.check(signal);
 assert.equal(checked.revision,'2');
 for(const invalid of ['','02','0\nframe','-1','18446744073709551616']){
  await assert.rejects(stream.waitForChange(invalid,signal),/assist_changed/);
 }
 await assert.rejects(stream.waitForChange(checked.revision,AbortSignal.abort()),/assist_cancelled/);
 assert.equal(await stream.waitForChange(checked.revision,signal),true);
 assert.equal(await stream.waitForChange('18446744073709551615',signal),false);
 assert.match(readFileSync(log,'utf8'),/^(\d+) check\n\1 wait 2\n\1 wait 18446744073709551615\n$/);
});

test('事件等待拒绝窗口和权限变化、缺失或伪造的序号，取消后回收旧连接',posix,async t=>{
 const create=fixture(t);
 for(const patch of [{title:'切换',revision:'3'},{window:99,revision:'2'},{failed:true,changed:true},
   {revision:'3\nframe'},{}]){
  const {stream}=create('wait',patch);
  await stream.check(signal);
  await assert.rejects(stream.waitForChange('2',signal),/assist_changed/);
  await assert.rejects(stream.check(signal),/assist_stream_unavailable/);
 }
 for(const cancel of [true,false]){
  const {stream,log}=create('wait',{stall:true});
  await stream.check(signal);
  const controller=new AbortController();
  const pending=assert.rejects(stream.waitForChange('2',controller.signal),
   cancel?/assist_cancelled/:/assist_stream_unavailable/);
  if(cancel){
   await waitUntil(()=>readFileSync(log,'utf8').includes(' wait 2\n'));
   controller.abort();
  }
  await pending;
  await assert.rejects(stream.check(signal),/assist_stream_unavailable/);
 }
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

test('单窗 OCR 串行复用进程，拒绝旧序号、越界或残缺文本，取消后只接收新请求',posix,async t=>{
 const dir=mkdtempSync(join(tmpdir(),'kteam-ocr-stream-'));
 const helper=join(dir,'helper.cjs'),log=helper+'.log';
 const ocr=new WindowOCR(helper);
 t.after(()=>{ocr.close();rmSync(dir,{recursive:true,force:true});});
 writeFileSync(helper,`#!/usr/bin/env node
const {appendFileSync,readSync}=require('node:fs');
require('node:assert/strict').deepEqual(process.argv.slice(2),['--assist','ocr-stream']);
const header=Buffer.alloc(8);
while(readSync(0,header)===8){
 const input=Buffer.alloc(header.readUInt32BE(4));
 if(readSync(0,input)!==input.length)process.exit(1);
 const op=input.at(-1);
 appendFileSync(__filename+'.log',process.pid+' '+op+'\\n');
 if(op===1)continue;
 if(op===2)header.writeUInt32BE(0);
 const bytes=op===3?Buffer.of(255):op===4?Buffer.alloc(16001):Buffer.from('核验\\n密码');
 header.writeUInt32BE(op===5?48001:bytes.length,4);
 process.stdout.write(header);
 if(op===6)process.exit(1);
 process.stdout.write(bytes);
}
`,{mode:0o700});
 const frame=(cmd:number)=>Buffer.from([137,80,78,71,13,10,26,10,cmd]);
 await assert.rejects(ocr.recognize(frame(0),AbortSignal.abort()),/assist_cancelled/);
 await assert.rejects(ocr.recognize(Buffer.alloc(8),signal),/assist_ocr/);
 assert.equal(existsSync(log),false);
 assert.equal(await ocr.recognize(frame(0),signal),'核验\n密码');
 assert.equal(await ocr.recognize(frame(0),signal),'核验\n密码');
 const controller=new AbortController();
 const canceled=assert.rejects(ocr.recognize(frame(1),controller.signal),/assist_cancelled/);
 await waitUntil(()=>readFileSync(log,'utf8').includes(' 1\n'));
 await assert.rejects(ocr.recognize(frame(0),signal),/assist_ocr/);
 controller.abort();
 await canceled;
 assert.match(readFileSync(log,'utf8'),/^(\d+) 0\n\1 0\n\1 1\n$/);
 for(const op of [2,3,4,5,6])await assert.rejects(ocr.recognize(frame(op),signal),/assist_ocr/);
 assert.equal(await ocr.recognize(frame(0),signal),'核验\n密码');
 ocr.close();ocr.close();
 await assert.rejects(ocr.recognize(frame(0),signal),/assist_ocr/);
});

test('原生常驻 OCR 对多次离屏输入保留与单次识别相同的完整文字，不打开应用或获取屏幕',
 {skip:process.platform!=='darwin',timeout:120000},async t=>{
 const dir=mkdtempSync(join(tmpdir(),'kteam-window-vision-'));
 const helper=join(dir,'KTeamPoint');
 const ocr=new WindowOCR(helper);
 t.after(()=>{ocr.close();rmSync(dir,{recursive:true,force:true});});
 execFileSync('xcrun',['--sdk','macosx','swiftc','-swift-version','5','-target',
   (process.arch==='arm64'?'arm64':'x86_64')+'-apple-macos12.0',
   'desktop/point-ask/AssistCapture.swift','desktop/point-ask/AssistStream.swift',
   'tests/fixtures/assist-stream/main.swift','-o',helper],{timeout:90000});
 for(const label of ['2048','4096']){
  const png=await sharp(Buffer.from('<svg width="800" height="150" xmlns="http://www.w3.org/2000/svg">'+
   '<rect width="800" height="150" fill="white"/><text x="40" y="95" font-size="52">KTeam '+label+'</text></svg>'))
   .png().toBuffer();
  const one=JSON.parse(execFileSync(helper,['--assist','ocr'],{input:png,encoding:'utf8',timeout:8000}));
  assert.ok(one.text.includes(label));
  assert.equal(await ocr.recognize(png,signal),one.text);
 }
});
