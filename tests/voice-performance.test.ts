import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {existsSync,linkSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {VoicePerformance} from '../desktop/voice-performance.js';

function fixture(t:TestContext){
 const root=mkdtempSync(join(tmpdir(),'kteam-voice-metrics-'));
 const file=join(root,'voice-performance.jsonl');
 const metrics=new VoicePerformance(root);
 t.after(()=>{metrics.stop();rmSync(root,{recursive:true,force:true});});
 const read=()=>readFileSync(file,'utf8').trimEnd().split('\n').map(row=>JSON.parse(row) as Record<string,number>);
 return {root,file,metrics,read};
}

test('语音性能仅在已开启期间记录，按序号一次写入，停止后不收迟到记录，新周期可重新计数',async t=>{
 const {root,metrics,read,file}=fixture(t);
 metrics.record({sequence:1});
 metrics.start();
 assert.equal(existsSync(file),false);
 await delay(10);
 metrics.record({sequence:1,verified:1,rtc:1,stopToEffectMs:12.5});
 metrics.record({sequence:1,verified:2});
 metrics.record({sequence:0});
 metrics.record({sequence:2,failed:1});
 metrics.stop();metrics.stop();
 metrics.record({sequence:3});
 metrics.start();
 metrics.record({sequence:1,rtc:0});
 metrics.stop();
 const rows=read();
 assert.deepEqual(rows.map(row=>row.sequence),[1,2,1]);
 assert.equal(rows[0]!.stopToEffectMs,12.5);
 assert.equal(rows[0]!.verified,1);
 assert.equal(rows[0]!.rtc,1);
 assert.equal(rows[1]!.failed,1);
 assert.equal(rows[2]!.rtc,0);
 assert.ok(rows[0]!.intervalMs!>=1);
 for(const row of rows){
  for(const name of ['cpuMs','cpuUserMs','cpuSystemMs','cpuPercent','voluntarySwitches','involuntarySwitches','intervalMs']){
   assert.ok(Number.isFinite(row[name])&&row[name]!>=0,name);
  }
  assert.ok(Math.abs(row.cpuMs!-row.cpuUserMs!-row.cpuSystemMs!)<1e-6);
  assert.ok(row.rssBytes!>0&&Number.isFinite(row.rssDeltaBytes));
 }
 if(process.platform!=='win32')assert.equal(statSync(file).mode&0o777,0o600);
 assert.deepEqual(readdirSync(root),['voice-performance.jsonl']);
});

test('只记录白名单中的有限数值，拒绝原型字段、访问器、正文、媒体、标识和外部指定的进程指标',t=>{
 const {metrics,read,file}=fixture(t);
 const fields={sequence:2,spokenMs:123,stopToPlanMs:1,stopToDispatchMs:2,stopToEffectMs:3,stopToAnswerMs:4,elapsedMs:5,
  tailHintLeadMs:180,nativeObservations:1,localPlans:3,localReceiptMs:22,firstApprovalMs:4,approvalMs:6,verified:1,interruptions:2,observations:3,observeMs:7,prefetched:1,calls:1,inputTokens:100,outputTokens:8,
  usageReported:1,corrected:1,modelMs:9,audioBytes:55,screenBytes:66,audioPackets:5,screenFrames:3,fallbacks:1,rtc:1,failed:0};
 metrics.start();
 metrics.record({roomId:44,window:55,session:66,text:77,token:88});
 assert.equal(existsSync(file),false);
 let invoked=false;
 const invalid=Object.assign(Object.create({spokenMs:44}),{sequence:1,window:123,room:423,session:734,screen:'private',
  rtc:NaN,audioBytes:Infinity,screenBytes:-2,cpuPercent:-1,atMs:-2,failed:false,calls:'private',toJSON(){invoked=true;return 'private';}});
 Object.defineProperty(invalid,'inputTokens',{get(){invoked=true;return 8;}});
 metrics.record(invalid);
 metrics.record(fields);
 assert.equal(invoked,false);
 const [a,b]=read();
 assert.ok(a&&b);
 for(const key of ['window','room','session','screen','rtc','audioBytes','screenBytes','failed','calls','spokenMs','inputTokens'])assert.equal(Object.hasOwn(a,key),false,key);
 assert.notEqual(a.cpuPercent,-1);assert.notEqual(a.atMs,-2);
 assert.ok(Object.values(a).every(Number.isFinite)&&Object.values(b).every(Number.isFinite));
 for(const [key,value] of Object.entries(fields))assert.equal(b[key],value,key);
});

test('性能文件独立限量，修正旧权限并从截断行和写入失败中恢复',t=>{
 const {metrics,read,file,root}=fixture(t);
 metrics.start();
 mkdirSync(file);
 assert.doesNotThrow(()=>metrics.record({sequence:1}));
 rmSync(file,{recursive:true});
 writeFileSync(file,'{\n'.repeat(256*1024),{mode:0o644});
 metrics.record({sequence:2});
 assert.ok(statSync(file).size<=512*1024);
 if(process.platform!=='win32')assert.equal(statSync(file).mode&0o777,0o600);
 assert.deepEqual(read().map(x=>x.sequence),[2]);
 writeFileSync(file,'{"sequence":');
 metrics.record({sequence:3});
 assert.deepEqual(read().map(x=>x.sequence),[3]);
 const restored=readFileSync(file,'utf8');
 metrics.record({sequence:4});
 assert.ok(readFileSync(file,'utf8').startsWith(restored));
 assert.deepEqual(read().map(x=>x.sequence),[3,4]);
 assert.deepEqual(readdirSync(root),['voice-performance.jsonl']);
});

test('性能文件不跟随软链接或写入多重硬链接', {skip:process.platform==='win32'},t=>{
 const {metrics,root,file,read}=fixture(t);
 const other=join(root,'ordinary');
 writeFileSync(other,'unchanged');
 const mode=statSync(other).mode;
 metrics.start();
 symlinkSync(other,file);
 metrics.record({sequence:1});
 unlinkSync(file);
 linkSync(other,file);
 metrics.record({sequence:2});
 assert.equal(readFileSync(other,'utf8'),'unchanged');
 assert.equal(statSync(other).mode,mode);
 unlinkSync(file);
 metrics.record({sequence:3});
 assert.equal(read()[0]!.sequence,3);
});

test('首帧只记录本段各阶段的首次到达，缺失的回执和下一段不补记',async t=>{
 const {metrics,read}=fixture(t);
 const {VoiceTiming}=await import('../desktop/voice-timing.js');
 let now=500;
 const timing=new VoiceTiming(()=>now,metrics);
 timing.start();
 now+=8;timing.frame('videoClipMs');
 now+=87;timing.frame('videoFirstSampleMs');
 now+=50;timing.frame('videoFirstSampleMs');timing.frame('videoFirstTicketMs');
 now+=35;timing.frame('videoFirstBaseMs');
 now+=12;timing.frame('videoFirstBaseMs');
 timing.end(0);timing.turn(1).finish();
 timing.start();
 now+=42;timing.frame('videoClipMs');
 timing.end(0);timing.frame('videoFirstBaseMs');timing.turn(2).finish();timing.close();
 const [a,b]=read();
 assert.ok(a&&b);
 assert.deepEqual([a.videoClipMs,a.videoFirstSampleMs,a.videoFirstTicketMs,a.videoFirstBaseMs],[8,95,145,180]);
 assert.deepEqual([b.videoClipMs,b.videoFirstSampleMs,b.videoFirstTicketMs,b.videoFirstBaseMs],[42,undefined,undefined,undefined]);
});

test('首次派发与生效之间的并行耗时单独累计，下一步和下一段不能覆盖',async t=>{
 const {metrics,read}=fixture(t);
 const {VoiceTiming}=await import('../desktop/voice-timing.js');
 let now=500;
 const timing=new VoiceTiming(()=>now,metrics);
 timing.start();
 timing.video('key',5200);
 timing.video('same');
 timing.video('tile',100);
 timing.end(50);
 const first=timing.turn(1);
 first.metric('axRead',88);
 now+=70;
 first.metric('dispatch');
 first.metric('nativePinned',1);
 first.metric('axRead',25);first.metric('axRead',16);
 first.metric('repaintWait',50);first.metric('driverAck',64);first.metric('receiptCheck',54);
 now+=92;
 first.metric('verified');
 first.metric('dispatch');first.metric('driverAck',800);first.metric('nativeProven',1);
 first.metric('earlyReceipt',1);first.metric('axRead',233);first.metric('receiptCheck',9);
 now+=810;first.metric('verified');first.metric('axRead',13);
 first.finish();
 timing.start();timing.end(0);timing.turn(2).finish();timing.close();
 const [a,b]=read();
 assert.ok(a&&b);
 assert.equal(a.stopToEffectMs!-a.stopToDispatchMs!,92);
 assert.deepEqual([a.effect1Ms,a.effect2Ms,a.effect3Ms,b.effect1Ms],[92,810,undefined,undefined]);
 assert.deepEqual([a.axReadMs,a.repaintWaitMs,a.driverAckMs,a.receiptCheckMs],[41,50,64,54]);
 assert.deepEqual([a.driverAck2Ms,a.axRead2Ms,a.receiptCheck2Ms,a.nativeProven2,b.driverAck2Ms],[800,233,9,1,undefined]);
 assert.deepEqual([a.axReads,a.axFirstMs,a.axLastMs],[2,25,16]);
 assert.deepEqual([a.axReads2,a.axFirst2Ms,a.axLast2Ms,b.axReads],[1,233,233,undefined]);
 assert.deepEqual([a.earlyReceipt,a.earlyReceipt2,b.earlyReceipt2],[undefined,1,undefined]);
 assert.equal(a.nativePinned,1);assert.equal(a.nativeProven,undefined);
 assert.deepEqual([a.videoKeyFrames,a.videoDuplicates,a.videoTiles,a.videoKeyBytes,a.videoTileBytes],[1,1,1,5200,100]);
 assert.equal(b.driverAckMs,undefined);assert.equal(b.videoKeyFrames,undefined);
});

test('原生网页复核按实际完成的步骤独立记录，区分补读、未启用和中断，不跨轮复用',async t=>{
 const {metrics,read}=fixture(t);
 const {VoiceTiming}=await import('../desktop/voice-timing.js');
 const timing=new VoiceTiming(()=>500,metrics);
 timing.start();timing.end(0);
 const turn=timing.turn(1);
 turn.metric('dispatch');turn.metric('webInverse',0);turn.metric('verified');
 turn.metric('dispatch');turn.metric('webInverse',1);turn.metric('verified');
 turn.metric('webInverse',1);turn.metric('dispatch');turn.metric('verified');
 turn.metric('dispatch');turn.metric('webInverse',1);turn.finish(true,true);
 timing.start();timing.end(0);
 const next=timing.turn(2);
 next.metric('dispatch');next.metric('verified');next.finish();timing.close();
 const [first,second]=read();
 assert.ok(first&&second);
 assert.deepEqual([first.webInverse1,first.webInverse2,first.webInverse3,first.webInverse4],[0,1,undefined,undefined]);
 assert.equal(second.webInverse1,undefined);
});

test('语音失败只保留预定义数字分类，未知文本和已打断的错误均不记录原文',async t=>{
 const {metrics,read,file}=fixture(t);
 const {VoiceTiming}=await import('../desktop/voice-timing.js');
 const time=new VoiceTiming(()=>500,metrics);
 for(const [index,reason] of ['team_budget_exhausted','assist_model_rate_limit','private','assist_changed'].entries()){
  time.start();time.end(0);time.turn(index+1).finish(true,index===3,Error(reason));
 }
 time.close();
 assert.deepEqual(read().map(row=>row.failureKind),[1,3,0,undefined]);
 assert.doesNotMatch(readFileSync(file,'utf8'),/team_budget_exhausted|assist_model_rate_limit|private|assist_changed/);
});

test('按话段统计全图回退、组合区域、编码复用和推迟，不输出画面或转写',async t=>{
 const {metrics,read}=fixture(t);
 const {VoiceTiming}=await import('../desktop/voice-timing.js');
 const time=new VoiceTiming(()=>500,metrics);
 time.start();
 time.area('initial');time.area('spread');time.area('multi',3);
 time.video('reused');time.video('deferred');time.turn(1).finish();
 time.start();time.area('geometry');time.turn(2).finish();time.close();
 const [a,b]=read();
 assert.deepEqual([a!.videoInitial,a!.videoSpread,a!.videoMulti,a!.videoRegions,a!.videoReused,a!.videoDeferred],[1,1,1,3,1,1]);
 assert.deepEqual([a!.videoReason1,a!.videoReason2,a!.videoReason3,b!.videoReason1,b!.videoReason2],[1,5,9,3,undefined]);
 assert.equal(b!.videoGeometry,1);
 assert.equal(b!.videoReused,undefined);
});
