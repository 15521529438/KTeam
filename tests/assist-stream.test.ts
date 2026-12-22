import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import sharp from 'sharp';
import {AdaptiveVideoCadence,VideoEncodingCache,WindowOCR,WindowStream,type StreamWindow} from '../desktop/assist-stream.js';
import {isWindowVideo,maxVideoBytes} from '../src/protocol/window-video.js';
import {decodeVoiceVideo} from '../src/service/voice-video.js';

const posix={skip:process.platform==='win32'};
const ref:StreamWindow={pid:123,window:45,stamp:'launch',bundle:'test.app',app:'App',
 document:'file:///plan',x:-200,y:40,width:400,height:200};
const title='视图',signal=new AbortController().signal;
type Mode='reply'|'split'|'partial'|'eof'|'extra'|'alpha'|'invalid'|'long'|'wait'|'codec'|'button'|'cached'|'finishing'|'stuck';
const packet=Buffer.from('000000016780000000016880000000016580','hex');

function fixture(t:TestContext){
 const dir=mkdtempSync(join(tmpdir(),'kteam-stream-test-'));
 const helper=join(dir,'helper.cjs');
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 // Only this test's child receives the protocol. No screen or permission APIs are involved.
 writeFileSync(helper,`#!/usr/bin/env node
const {appendFileSync}=require('node:fs');
const {mode,patch,log,front}=require(__filename+'.json');
require('node:assert/strict').deepEqual(process.argv.slice(2),['--assist-stream','123','45',...(front?['front']:[])]);
let number=0;
require('node:readline').createInterface({input:process.stdin}).on('line',command=>{
 const requested=command.startsWith('video ');
 const video=command==='video'||requested,image=command==='frame'||command==='approval'||video;
 const pixels=image?Buffer.from([30,20,10,255,90,80,70,mode==='alpha'?254:255]):Buffer.alloc(0);
 if(video&&++number>=(patch.changeAt??Infinity))pixels[4]++;
 const cached=requested&&(patch.forge||require('node:crypto').createHash('sha256').update(pixels).digest('base64')===command.slice(6));
 const pin=command.startsWith('pin ')||command.startsWith('exp ')||command.startsWith('pnl '),prove=command==='prove';
 const frame=video&&!cached&&!patch.videoUnavailable?Buffer.from(patch.hex??'${packet.toString("hex")}','hex'):Buffer.alloc(0);
 const header={...${JSON.stringify(ref)},title:${JSON.stringify(title)},
  ...(image?{pixelWidth:2,pixelHeight:1,bytes:8}:{}),
  ...(mode==='cached'?{revision:String(number),...(cached?{videoCached:true,...patch.cached}:{})}:{}),
  ...(frame.length?{videoHardware:true,videoBytes:frame.length}:{}),
  ...(mode==='button'?{revision:prove?'3':'2',frontmost:false}:{}),
  ...(mode==='codec'&&!video?command==='prewarm'?{videoHardware:!patch.videoUnavailable}:{}:
      mode==='button'?command.startsWith('roi ')?{webReader:true,...patch.region}:command.startsWith('web ')?patch.web??{webInverse:true}:pin?patch.pin??{pinned:true}:prove?patch.prove??{proven:true}:{}:
      mode==='wait'&&command==='check'?{revision:'2'}:mode==='cached'?{}:patch)};
 if(image&&patch.backgroundFrame)header.frontmost=false;
 const line=Buffer.from(JSON.stringify(header)+'\\n');
 const packet=Buffer.concat([line,pixels,frame]);
 const mark=()=>appendFileSync(log,process.pid+' '+command+'\\n');
 if(mode==='partial')return process.stdout.write(packet.subarray(0,-1),mark);
 if(mode==='finishing'||mode==='stuck'){
  if(mode==='stuck')setInterval(()=>{},1000);
  process.stdin.once('end',()=>{
   appendFileSync(log,'eof\\n');
   if(mode==='finishing')setTimeout(()=>{
    process.stdout.write(Buffer.alloc(1024*1024,5),()=>appendFileSync(log,'finished\\n'));
   },40);
  });
  return mark();
 }
 mark();
 if(cached&&patch.hold)return setTimeout(()=>process.stdout.write(packet),60);
 if(mode==='button'&&(pin&&patch.stall==='pin'||prove&&patch.stall==='prove'))return;
 if(mode==='wait'&&command.startsWith('wait ')&&patch.stall)return;
 if(mode==='eof')return process.stdout.end(packet.subarray(0,-1),()=>process.exit(0));
 if(mode==='invalid')return process.stdout.write('{bad}\\n');
 if(mode==='long')return process.stdout.write(' '.repeat(16385));
 if(mode==='extra')return process.stdout.write(Buffer.concat([packet,Buffer.of(1)]));
 if(video&&frame.length){
  process.stdout.write(packet.subarray(0,line.length+3));
  setTimeout(()=>process.stdout.write(packet.subarray(line.length+3,-2)),5);
  return setTimeout(()=>process.stdout.write(packet.subarray(-2)),10);
 }
 if(mode!=='split'||!image)return process.stdout.write(packet);
 const middle=line.indexOf('视')+1;
 process.stdout.write(line.subarray(0,middle));
 setTimeout(()=>process.stdout.write(packet.subarray(middle,line.length+3)),10);
 setTimeout(()=>process.stdout.write(pixels.subarray(3)),20);
});
`,{mode:0o700});
 let index=0;
 return (mode:Mode,patch:Record<string,unknown>={},front=false)=>{
  const log=join(dir,++index+'.log');
  writeFileSync(helper+'.json',JSON.stringify({mode,patch,log,front}));
  // Check the newly created executable once with an empty input pipe.
  // Keep first-launch validation of a temporary script out of the protocol
  // tests. Each stream still starts its own process with the real timeout.
  if(index===1){
   assert.equal(execFileSync(helper,['--assist-stream','123','45',...(front?['front']:[])],{input:'',timeout:10000}).length,0);
   assert.equal(existsSync(log),false);
  }
  const stream=new WindowStream(helper,front?{...ref,frontTitle:title}:ref);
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

test('跟随前台在新流上重新核对标题、文档和前台身份，缺失或切换均不接收画面',posix,async t=>{
 const next=fixture(t);
 for(const patch of [{},{frontmost:false},{frontmost:true,title:'其他视图'},{frontmost:true,document:'file:///other'}]){
  const {stream}=next('reply',patch,true);
  await assert.rejects(stream.check(signal),/assist_changed/);
 }
 const changing=next('reply',{frontmost:true,backgroundFrame:true},true).stream;
 assert.equal((await changing.check(signal)).frontmost,true);
 await assert.rejects(changing.frame(title,signal),/assist_changed/);
 const {stream}=next('reply',{frontmost:true},true);
 assert.equal((await stream.check(signal)).frontmost,true);
 assert.equal((await stream.frame(title,signal)).width,2);
});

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

test('仅已绑定窗口可预热和附带视频，分段接收独立关键帧，原始复核图逐字节不变',posix,async t=>{
 const {stream,log}=fixture(t)('codec');
 await assert.rejects(stream.prewarmVideo(signal),/assist_changed/);
 await assert.rejects(stream.frame(title,signal,true),/assist_changed/);
 assert.equal(existsSync(log),false);
 await stream.check(signal);
 const single=await stream.frame(title,signal);
 assert.equal(single.video,undefined);
 assert.equal(await stream.prewarmVideo(signal),true);
 const withVideo=await stream.frame(title,signal,true);
 assert.deepEqual(withVideo.png,single.png);
 assert.deepEqual(withVideo.video,{codec:'h264',format:'annexb',hardware:true,keyFrame:true,width:2,height:2,data:packet});
 assert.deepEqual(await stream.frame(title,signal),single);
 assert.match(readFileSync(log,'utf8'),/^(\d+) check\n\1 frame\n\1 prewarm\n\1 video\n\1 frame\n$/);
});

test('同段已确认帧可省略双重编码，仍读取新序号，单色阶变化重新编码',posix,async t=>{
 const {stream}=fixture(t)('cached',{changeAt:4});
 const cache=new VideoEncodingCache();
 t.after(()=>cache.close());
 await stream.check(signal);
 const first=await stream.frame(title,signal,cache);
 const expected=Buffer.from(first.png);
 assert.deepEqual(first.video?.rgb,Buffer.from([10,20,30,70,80,90]));
 const settle=cache.stage({...first.video!,source:first});
 first.png.fill(0);first.video!.rgb!.fill(0);first.video!.data.fill(0);
 assert.equal((await stream.frame(title,signal,cache)).video?.reused,undefined);
 settle('key');
 const same=await stream.frame(title,signal,cache);
 assert.equal(same.revision,'3');
 assert.equal(same.video?.reused,true);
 assert.deepEqual(same.png,expected);
 assert.deepEqual(same.video?.data,packet);
 cache.stage({...same.video!,source:same})('same');
 const changed=await stream.frame(title,signal,cache);
 assert.equal(changed.video?.reused,undefined);
 assert.deepEqual(changed.video?.rgb,Buffer.from([10,20,30,70,80,91]));
 assert.deepEqual(await sharp(changed.png).raw().toBuffer(),changed.video!.rgb);
 cache.stage({...changed.video!,source:changed})('tile');
 const next=await stream.frame(title,signal,cache);
 assert.equal(next.video?.reused,true);
 assert.deepEqual(next.png,changed.png);
 cache.stage({...next.video!,source:next})('skipped');
 assert.equal((await stream.frame(title,signal,cache)).video?.reused,undefined);
});

test('新话段和新管道必须重新编码，停止后的在途回执不能恢复旧图',posix,async t=>{
 const create=fixture(t);
 const {stream,log}=create('cached',{hold:true});
 const cache=new VideoEncodingCache();
 const fresh=new VideoEncodingCache();
 t.after(()=>{cache.close();fresh.close();});
 await stream.check(signal);
 const first=await stream.frame(title,signal,cache);
 cache.stage({...first.video!,source:first})('key');
 const other=create('cached').stream;
 await other.check(signal);
 assert.equal((await other.frame(title,signal,cache)).video?.reused,undefined);
 const pending=stream.frame(title,signal,cache);
 await waitUntil(()=>readFileSync(log,'utf8').includes(' video '));
 cache.close();
 const retired=await pending;
 assert.equal(retired.video,undefined);
 assert.deepEqual(retired.png,first.png);
 const next=await stream.frame(title,signal,fresh);
 assert.equal(next.video?.reused,undefined);
 const settle=fresh.stage({...next.video!,source:next});
 fresh.close();settle('key');
 assert.equal((await stream.frame(title,signal,fresh)).video?.reused,undefined);
});

test('缓存回执必须与当次像素及完整尺寸一致，拒绝无请求的命中和冲突的编码声明',posix,async t=>{
 const create=fixture(t);
 for(const patch of [{changeAt:2,forge:true},{cached:{videoHardware:true}},
   {cached:{pixelWidth:1,pixelHeight:2}},{cached:{videoBytes:18}},{cached:{videoUnavailable:'hardware'}}]){
  const {stream}=create('cached',patch);
  const cache=new VideoEncodingCache();
  await stream.check(signal);
  const first=await stream.frame(title,signal,cache);
  cache.stage({...first.video!,source:first})('key');
  await assert.rejects(stream.frame(title,signal,cache),/assist_changed/);
  await assert.rejects(stream.check(signal),/assist_stream_unavailable/);
  cache.close();
 }
 const unrequested=create('codec',{videoCached:true}).stream;
 await unrequested.check(signal);
 await assert.rejects(unrequested.frame(title,signal,true),/assist_changed/);
});

test('无视频硬件或编码失败仍能复核图片，损坏视频、未声明视频和身份变化必须关闭管道',posix,async t=>{
 const create=fixture(t);
 for(const videoUnavailable of ['hardware','encoding']){
  const {stream}=create('codec',{videoUnavailable});
  await stream.check(signal);
  assert.equal(await stream.prewarmVideo(signal),false);
  const frame=await stream.frame(title,signal,true);
  assert.equal(frame.videoUnavailable,videoUnavailable);
  assert.equal(frame.video,undefined);
  assert.deepEqual((await stream.frame(title,signal)).png,frame.png);
 }
 for(const patch of [{videoBytes:maxVideoBytes+1},{videoHardware:false},{videoUnavailable:'unknown'},
   {videoUnavailable:'encoding',videoBytes:18},{hex:'ff'.repeat(18)},{title:'切换窗口'}]){
  const {stream}=create('codec',patch);
  await stream.check(signal);
  await assert.rejects(stream.frame(title,signal,true),/assist_changed/);
  await assert.rejects(stream.check(signal),/assist_stream_unavailable/);
 }
 const {stream}=create('reply',{videoHardware:true,videoBytes:18});
 await assert.rejects(stream.frame(title,signal),/assist_changed/);
});

test('视频间隔随内容静止、反压退避，变化或新会话及时恢复',()=>{
 const cadence=new AdaptiveVideoCadence();
 assert.equal(cadence.nextDelay(true),125);
 assert.deepEqual(Array.from({length:6},()=>cadence.nextDelay(false)),[250,500,1000,2000,4000,4000]);
 assert.equal(cadence.nextDelay(true,true),4000);
 assert.equal(cadence.nextDelay(true),125);
 assert.equal(cadence.nextDelay(false,true),1000);
 cadence.reset();
 assert.equal(cadence.nextDelay(false),250);
});

test('服务只接收受限的独立 Annex B 关键帧，未安装、取消或依赖旧帧时均不解码',async()=>{
 const idr=packet.subarray(12);
 assert.equal(isWindowVideo(packet),true);
 assert.equal(isWindowVideo(Buffer.concat([packet,idr])),true);
 for(const bad of [packet.subarray(1),packet.subarray(0,-1),Buffer.alloc(maxVideoBytes+1),
   Buffer.concat([packet.subarray(0,6),Buffer.alloc(4096,1),packet.subarray(6)]),
   Buffer.concat([packet,...Array<Buffer>(62).fill(idr)]),
   ...['0000016580','000000016180','000000016780','00000001e580','000000010580','0000000106']
    .map(hex=>Buffer.concat([packet,Buffer.from(hex,'hex')]))]){
  assert.equal(isWindowVideo(bad),false);
  await assert.rejects(decodeVoiceVideo(bad,signal),/voice_video_unavailable/);
 }
 await assert.rejects(decodeVoiceVideo(packet,AbortSignal.abort()),/assist_cancelled/);
 await assert.rejects(decodeVoiceVideo(packet,signal),/voice_video_unavailable/);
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

const button={x:-180.5,y:48,w:28,h:24,label:'显示侧边栏',inverse:'隐藏侧边栏'};
test('按钮区域版本只随绑定窗口的局部检查返回，拒绝跨窗、伪造证据和未授权目标',posix,async t=>{
 const create=fixture(t);
 const {stream,log}=create('button',{region:{regionRevision:'7'}});
 await assert.rejects(stream.check(signal,button),/assist_changed/);
 assert.equal((await stream.check(signal)).regionRevision,undefined);
 for(const patch of [{inverse:'发送'},{y:3},{token:'other'}])
  await assert.rejects(stream.check(signal,{...button,...patch}),/assist_changed/);
 const stamp=await stream.check(signal,button);
 assert.equal(stamp.regionRevision,'7');
 assert.equal(stamp.revision,'2');
 assert.equal(stamp.frontmost,false);
 assert.equal(readFileSync(log,'utf8').split(' roi ').length,2);
 for(const region of [{regionRevision:'-1'},{regionRevision:7},{webReader:null},{window:99},{webInverse:true},{frontmost:'yes'}]){
  const other=create('button',{region}).stream;
  await other.check(signal);
  await assert.rejects(other.check(signal,button),/assist_changed/);
 }
 const fake=create('reply',{regionRevision:'5'}).stream;
 await assert.rejects(fake.check(signal),/assist_changed/);
});
test('网页反向状态只接收绑定原窗的独立布尔结果，拒绝额外字段、越界、重复和取消',posix,async t=>{
 const create=fixture(t);
 const {stream}=create('button');
 await assert.rejects(stream.webInverse(button,signal),/assist_changed/);
 await stream.check(signal);
 for(const patch of [{label:'确认'},{x:500},{inverse:'发送'}])
  await assert.rejects(stream.webInverse({...button,...patch},signal),/assist_changed/);
 await stream.pin(button,signal);
 assert.ok(await stream.webInverse(button,signal));
 await assert.rejects(stream.prove(signal),/assist_changed/);
 const pending=assert.rejects(stream.webInverse(button,signal),/assist_changed/);
 await assert.rejects(stream.webInverse(button,signal),/assist_changed/);
 await pending;
 assert.ok(await stream.webInverse(button,signal));
 await assert.rejects(stream.webInverse(button,AbortSignal.abort()),/assist_cancelled/);
 const missed=create('button',{web:{webInverse:false}}).stream;
 await missed.check(signal);
 assert.equal(await missed.webInverse(button,signal),false);
 for(const web of [{},{webInverse:1},{webInverse:true,title:'另一窗口'},{webInverse:true,window:52},
  {webInverse:true,proven:true},{webInverse:true,bytes:0},{webInverse:true,revision:'-1'}]){
  const invalid=create('button',{web}).stream;
  await invalid.check(signal);
  await assert.rejects(invalid.webInverse(button,signal),/assist_changed/);
 }
});

test('仅绑定且已启动的窗口流可核验可逆按钮，等待和检查保留绑定，结果只取一次',posix,async t=>{
 const create=fixture(t);
 const inactive=create('reply');
 await inactive.stream.check(signal);
 await assert.rejects(inactive.stream.pin(button,signal),/assist_changed/);
 assert.match(readFileSync(inactive.log,'utf8'),/^\d+ check\n$/);
 const {stream,log}=create('button');
 await assert.rejects(stream.pin(button,signal),/assist_changed/);
 await assert.rejects(stream.prove(signal),/assist_changed/);
 assert.equal(existsSync(log),false);
 await stream.check(signal);
 assert.equal(await stream.pin(button,signal),true);
 assert.equal(await stream.waitForChange('2',signal),false);
 await stream.check(signal);
 const pending=stream.prove(signal);
 await assert.rejects(stream.prove(signal),/assist_changed/);
 assert.equal(await pending,true);
 await assert.rejects(stream.prove(signal),/assist_changed/);
 const encoded=Buffer.from(JSON.stringify(button)).toString('base64');
 assert.deepEqual(readFileSync(log,'utf8').trimEnd().split('\n').map(line=>line.replace(/^\d+ /u,'')),
  ['check','pin '+encoded,'wait 2','check','prove']);
});

test('原生面板仅接受具名入口和初始折叠布尔值，更换失败和重复读取均不能沿用旧绑定',posix,async t=>{
 const create=fixture(t);
 const {stream,log}=create('button');
 const target={x:-180.5,y:48,w:44,h:44,label:'Atlas',expanded:false};
 await assert.rejects(stream.pinLauncher(target,signal),/assist_changed/);
 await stream.check(signal);
 assert.equal(await stream.pinLauncher(target,signal),true);
 assert.equal(await stream.prove(signal),true);
 await assert.rejects(stream.prove(signal),/assist_changed/);
 const encoded=Buffer.from(JSON.stringify(target)).toString('base64');
 assert.deepEqual(readFileSync(log,'utf8').trimEnd().split('\n').map(line=>line.replace(/^\d+ /u,'')),
  ['check','pnl '+encoded,'prove']);
 for(const change of [{expanded:true},{label:'A B'},{label:'ab-12'},{label:'保存'},{x:999},{inverse:'收起'}]){
  assert.equal(await stream.pinLauncher(target,signal),true);
  await assert.rejects(stream.pinLauncher({...target,...change},signal),/assist_changed/);
  await assert.rejects(stream.prove(signal),/assist_changed/);
 }
 const bad=create('button',{pin:{pinned:true,window:99}}).stream;
 await bad.check(signal);
 await assert.rejects(bad.pinLauncher(target,signal),/assist_changed/);
 await assert.rejects(bad.prove(signal),/assist_changed/);
 assert.equal(await stream.pinLauncher(target,signal),true);
 assert.equal(await stream.prove(signal),true);
});

test('分节展开只发送同窗按钮和预期布尔状态，不能混用逆操作协议、复用或跨窗消费',posix,async t=>{
 const create=fixture(t);
 const {stream,log}=create('button');
 const section={x:-180.5,y:48,w:280,h:24,label:'地区安排',expanded:false};
 await assert.rejects(stream.pinSection(section,signal),/assist_changed/);
 await stream.check(signal);
 assert.equal(await stream.pinSection(section,signal),true);
 assert.equal(await stream.waitForChange('2',signal),false);
 assert.equal(await stream.prove(signal),true);
 await assert.rejects(stream.prove(signal),/assist_changed/);
 const encoded=Buffer.from(JSON.stringify(section)).toString('base64');
 assert.deepEqual(readFileSync(log,'utf8').trimEnd().split('\n').map(line=>line.replace(/^\d+ /u,'')),
  ['check','exp '+encoded,'wait 2','prove']);
 for(const change of [{x:2},{w:0},{expanded:0},{expanded:'0'},{inverse:'折叠'},{label:'保存'},{label:'标题\n'}]){
  await stream.pinSection({...section,expanded:true},signal);
  await assert.rejects(stream.pinSection({...section,...change} as typeof section,signal),/assist_changed/);
  await assert.rejects(stream.prove(signal),/assist_changed/);
 }
 const cancel=new AbortController();
 assert.equal(await stream.pinSection(section,cancel.signal),true);
 cancel.abort();
 await assert.rejects(stream.prove(signal),/assist_cancelled/);
 for(const pin of [{pinned:true,proven:true},{pinned:true,window:99},{pinned:1},{pinned:true,revision:-1}]){
  const other=create('button',{pin}).stream;
  await other.check(signal);
  await assert.rejects(other.pinSection(section,signal),/assist_changed/);
  await assert.rejects(other.prove(signal),/assist_changed/);
 }
 const lost=create('button',{pin:{pinned:false}}).stream;
 await lost.check(signal);
 assert.equal(await lost.pinSection(section,signal),false);
 await assert.rejects(lost.prove(signal),/assist_changed/);
});

test('拒绝越界、任意命令、非反向按钮及附带属性，失败或取新帧立即作废旧绑定',posix,async t=>{
 const {stream,log}=fixture(t)('button');
 await stream.check(signal);
 assert.equal(await stream.pin(button,signal),true);
 for(const patch of [{x:-201},{y:39},{x:174},{y:220},{h:3},{w:0},{w:Infinity},{x:NaN},
  {label:'显示侧边栏\nframe'},{inverse:'隐藏工具栏'},{label:'展开订单',inverse:'收起订单'},
  {label:'发送',inverse:'撤回'},{role:'AXButton'},{toJSON:()=>({command:'frame'})}]){
  await assert.rejects(stream.pin({...button,...patch},signal),/assist_changed/);
  await assert.rejects(stream.prove(signal),/assist_changed/);
 }
 assert.equal(await stream.pin({...button,label:'展开 预览面板',inverse:'收起 预览面板'},signal),true);
 await stream.frame(title,signal);
 await assert.rejects(stream.prove(signal),/assist_changed/);
 assert.match(readFileSync(log,'utf8'),/^(\d+) check\n\1 pin [A-Za-z0-9+/=]+\n\1 pin [A-Za-z0-9+/=]+\n\1 frame\n$/);
});

test('新绑定作废途中的旧结果，否定结果不可重试，后续可重新绑定',posix,async t=>{
 const create=fixture(t);
 const {stream}=create('button');
 await stream.check(signal);
 for(const proving of [false,true]){
  if(proving)await stream.pin(button,signal);
  const old=assert.rejects(proving?stream.prove(signal):stream.pin(button,signal),/assist_changed/);
  await assert.rejects(stream.pin(button,signal),/assist_changed/);
  await old;
  await assert.rejects(stream.prove(signal),/assist_changed/);
 }
 assert.equal(await stream.pin(button,signal),true);
 assert.equal(await stream.prove(signal),true);
 for(const pinned of [true,false]){
  const negative=create('button',{pin:{pinned},prove:{proven:false}}).stream;
  await negative.check(signal);
  assert.equal(await negative.pin(button,signal),pinned);
  if(pinned)assert.equal(await negative.prove(signal),false);
  await assert.rejects(negative.prove(signal),/assist_changed/);
  await negative.check(signal);
 }
});

test('按钮核验拒绝窗口、权限和文档变化及混淆应答，回收异常连接',posix,async t=>{
 const create=fixture(t);
 for(const [op,row] of [
  ['pin',{}],['pin',{pinned:'true'}],['pin',{pinned:true,title:'其他'}],['pin',{pinned:true,bytes:0}],
  ['prove',{proven:true,pinned:true}],['prove',{proven:1}],['prove',{proven:true,revision:'-1'}],
  ['prove',{proven:true,window:46}],['prove',{proven:true,document:'file:///other'}],
  ['prove',{proven:true,failed:true,changed:true}],['prove',{proven:true,command:'click'}]
 ] as const){
  const {stream}=create('button',{[op]:row});
  await stream.check(signal);
  if(op==='prove')await stream.pin(button,signal);
  await assert.rejects(op==='pin'?stream.pin(button,signal):stream.prove(signal),/assist_changed/);
  await assert.rejects(stream.check(signal),/assist_stream_unavailable/);
 }
});

test('取消原绑定或核验不能重取结果，途中取消销毁管道',posix,async t=>{
 const create=fixture(t);
 const {stream}=create('button');
 await stream.check(signal);
 const source=new AbortController();
 await stream.pin(button,source.signal);
 source.abort();
 await assert.rejects(stream.prove(signal),/assist_cancelled/);
 await assert.rejects(stream.prove(signal),/assist_changed/);
 await stream.pin(button,signal);
 await assert.rejects(stream.pin(button,AbortSignal.abort()),/assist_cancelled/);
 await assert.rejects(stream.prove(signal),/assist_changed/);
 for(const stall of ['pin','prove']){
  const {stream,log}=create('button',{stall});
  await stream.check(signal);
  if(stall==='prove')await stream.pin(button,signal);
  const controller=new AbortController();
  const pending=assert.rejects(stall==='pin'?stream.pin(button,controller.signal):stream.prove(controller.signal),/assist_cancelled/);
  await waitUntil(()=>readFileSync(log,'utf8').includes(' '+stall));
  controller.abort();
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

test('取消立即撤销取帧，旧进程收到 EOF 后可完成在途工作，迟到数据丢弃，卡住时限时回收',posix,async t=>{
 const create=fixture(t);
 for(const mode of ['finishing','stuck'] as const){
  const {stream,log}=create(mode);
  const cancel=new AbortController();
  const pending=assert.rejects(stream.frame(title,cancel.signal),/assist_cancelled/);
  await waitUntil(()=>existsSync(log)&&readFileSync(log,'utf8').includes(' frame\n'));
  const pid=Number(readFileSync(log,'utf8').split(' ')[0]);
  cancel.abort();
  await pending;
  stream.close();
  await assert.rejects(stream.check(signal),/assist_stream_unavailable/);
  await waitUntil(()=>{
   try{process.kill(pid,0);return false;}
   catch(error){return (error as NodeJS.ErrnoException).code==='ESRCH';}
  });
  assert.deepEqual(readFileSync(log,'utf8').trim().split('\n'),
   [pid+' frame','eof',...mode==='finishing'?['finished']:[]]);
 }
 const {stream}=create('reply');
 const {png}=await stream.frame(title,signal);
 assert.equal((await sharp(png).metadata()).width,2);
 png.fill(0);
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

function nativeHelper(t:TestContext){
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'kteam-window-vision-')));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const contents=join(dir,'KTeam.app','Contents');
 const helper=join(contents,'Helpers','KTeamPoint');
 mkdirSync(join(contents,'Helpers'),{recursive:true});
 execFileSync('xcrun',['--sdk','macosx','swiftc','-swift-version','5','-target',
   (process.arch==='arm64'?'arm64':'x86_64')+'-apple-macos12.0',
   'desktop/point-ask/AssistCapture.swift','desktop/point-ask/AssistStream.swift',
   'tests/fixtures/assist-stream/main.swift','-o',helper],{timeout:90000});
 return {helper,executable:join(contents,'MacOS','KTeam')};
}

test('离屏合成图经硬件 H.264 编码及服务端独立进程硬解 JPEG，取消和并发不会串帧',
 {skip:process.platform!=='darwin',timeout:120000},async t=>{
 const {helper,executable}=nativeHelper(t);
 const encoded=spawnSync(helper,['--video-encode'],{timeout:8000});
 if(encoded.status===77)return t.skip('此设备没有可用的硬件编码器');
 assert.equal(encoded.status,0);
 // Use a test-only bundle in an isolated Node process. Production code has
 // no helper path override, and the parent process is never modified.
 const check=String.raw`
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const {decodeVoiceVideo}=await import(process.argv[1]);
process.execPath=process.argv[2];
const data=readFileSync(0);
const controller=new AbortController(),signal=new AbortController().signal;
const take=()=>{
 const n=data.readUInt32BE(offset);
 offset+=4+n;
 return data.subarray(offset-n,offset);
};
let offset=0;
const first=take(),second=take();
assert.equal(offset,data.length);
const pending=assert.rejects(decodeVoiceVideo(first,controller.signal),/assist_cancelled/);
await assert.rejects(decodeVoiceVideo(first,signal),/voice_video_unavailable/);
controller.abort();
await pending;
for(const item of [second,first]){
 const jpeg=await decodeVoiceVideo(item,signal);
 const n=Buffer.alloc(4);
 n.writeUInt32BE(jpeg.length);
 process.stdout.write(n);
 process.stdout.write(jpeg);
}
`;
 const decoded=execFileSync(process.execPath,['--input-type=module','-e',check,
  new URL('../src/service/voice-video.js',import.meta.url).href,executable],{input:encoded.stdout,timeout:12000});
 let offset=0;
 for(let i=0;i<2;i++){
  const n=decoded.readUInt32BE(offset);
  offset+=4+n;
  const jpeg=decoded.subarray(offset-n,offset);
  const {data,info}=await sharp(jpeg).raw().toBuffer({resolveWithObject:true});
  assert.deepEqual([info.width,info.height,info.channels],[642,360,3]);
  const left=3*(100*info.width+60),right=3*(100*info.width+500);
  assert.ok(data[left]!>190&&data[left+2]!<60&&data[right]!<60&&data[right+2]!>190);
 }
 assert.equal(offset,decoded.length);
 for(const invalid of [Buffer.from('ffffffff','hex'),encoded.stdout.subarray(0,10),
    Buffer.concat([Buffer.of(0,0,0,18),Buffer.alloc(18)])]){
  assert.equal(spawnSync(helper,['--assist-video-jpeg'],{input:invalid,timeout:3000}).status,1);
 }
});

test('原生常驻 OCR 对多次离屏输入保留与单次识别相同的完整文字，不打开应用或获取屏幕',
 {skip:process.platform!=='darwin',timeout:120000},async t=>{
 const {helper}=nativeHelper(t);
 const ocr=new WindowOCR(helper);
 t.after(()=>ocr.close());
 for(const label of ['2048','4096']){
  const png=await sharp(Buffer.from('<svg width="800" height="150" xmlns="http://www.w3.org/2000/svg">'+
   '<rect width="800" height="150" fill="white"/><text x="40" y="95" font-size="52">KTeam '+label+'</text></svg>'))
   .png().toBuffer();
  const one=JSON.parse(execFileSync(helper,['--assist','ocr'],{input:png,encoding:'utf8',timeout:8000}));
  assert.ok(one.text.includes(label));
  assert.equal(await ocr.recognize(png,signal),one.text);
 }
});

test('分节确认仅用已绑定单窗的独立静帧，拒绝视频混合、取消和换窗',posix,async t=>{
 const {stream,log}=fixture(t)('split',{frontmost:true});
 await assert.rejects(stream.frame(title,signal,false,true),/assist_changed/);
 assert.equal(existsSync(log),false);
 await stream.check(signal);
 await assert.rejects(stream.frame(title,signal,true,true),/assist_changed/);
 await assert.rejects(stream.frame(title,AbortSignal.abort(),false,true),/assist_cancelled/);
 const first=await stream.frame(title,signal,false,true);
 assert.equal(first.video,undefined);
 assert.deepEqual(await stream.frame(title,signal,false,true),first);
 await assert.rejects(stream.frame(title+'2',signal,false,true),/assist_changed/);
 assert.match(readFileSync(log,'utf8'),/^(\d+) check\n\1 approval\n\1 approval\n\1 approval\n$/);
});
