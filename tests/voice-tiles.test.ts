import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';
import sharp from 'sharp';
import {videoChoiceHint,type VideoSink} from '../desktop/assist-capture.js';
import {VoiceObservationPolicy} from '../desktop/voice-observation-policy.js';
import {VoiceBar} from '../desktop/voice-bar.js';
import {VoiceComputer} from '../desktop/voice-computer.js';
import {voiceSurface} from '../desktop/voice-controls.js';
import {VoiceTiles,type VoiceChange} from '../desktop/voice-tiles.js';
import {VoiceMedia} from '../src/service/voice-media.js';
import {VoiceFrames} from '../src/service/voice-frames.js';

type Upload=Parameters<VoiceTiles['offer']>[1];
const width=385,height=319;
async function frame(level=96,edit?:(rgb:Buffer)=>void,axRevision='stable'){
 const rgb=Buffer.alloc(width*height*3,level);
 edit?.(rgb);
 const png=await sharp(rgb,{raw:{width,height,channels:3}}).png().toBuffer();
 return {codec:'h264',format:'annexb',hardware:true,keyFrame:true,width:width+1,height:height+1,
  data:Buffer.from('encoded key'),stableHash:createHash('sha256').update(png).digest('hex'),
  identity:'window',axRevision,source:{width,height,png}} as const;
}
function recorder(){
 const uploads:{area:Parameters<Upload>[1];data:Buffer;id:string}[]=[];
 const send:Upload=async(bytes,area)=>{
  const id=randomUUID();
  uploads.push({area,data:Buffer.from(bytes),id});
  return id;
 };
 return {uploads,send};
}

test('确认过的关键帧才可去重，轻微全屏色偏不累计，控件变化强制刷新',async t=>{
 const tiles=new VoiceTiles(),{uploads,send}=recorder();
 t.after(()=>tiles.close());
 const first=await frame();
 const offered=tiles.offer(first,send);
 first.source.png.fill(0);first.data.fill(0);
 assert.equal((await offered)?.event,'key');
 assert.equal(uploads[0]!.data.toString(),'encoded key');
 assert.deepEqual(uploads[0]!.area,{size:{width,height}});
 assert.equal((await tiles.offer(await frame(),send))?.event,'same');
 assert.equal((await tiles.offer(await frame(97),send))?.event,'near');
 assert.equal((await tiles.offer(await frame(98),send))?.event,'key');
 assert.equal((await tiles.offer(await frame(97,undefined,'updated'),send))?.event,'key');
 assert.equal((await tiles.offer({...await frame(97,undefined,'updated'),identity:'other'},send))?.event,'key');
 assert.equal(uploads.length,4);
 assert.equal(JSON.stringify(tiles),'{}');
});

test('文字、单像素及贴边变化无损裁切，奇数尺寸不带补齐像素，局部帧有界',async t=>{
 const tiles=new VoiceTiles(),{uploads,send}=recorder();
 t.after(()=>tiles.close());
 await tiles.offer(await frame(),send);
 for(let i=1;i<=5;i++){
  const next=await frame(96,rgb=>{rgb[rgb.length-1]=96+i;});
  const result=await tiles.offer(next,send);
  const {area,data}=uploads[i]!;
  if(i===5){assert.equal(result?.event,'key');assert.ok('size' in area);break;}
  assert.equal(result?.event,'tile');
  assert.ok('tile' in area);
  const tile=area.tile;
  assert.equal(tile.base,uploads[i-1]!.id);
  assert.equal(tile.left+tile.width,width);
  assert.equal(tile.top+tile.height,height);
  const {data:pixels,info}=await sharp(data).raw().toBuffer({resolveWithObject:true});
  assert.equal(info.width,tile.width);assert.equal(info.height,tile.height);
  assert.equal(pixels.at(-1),96+i);
 }
});

test('短暂提示出现和消失各提交一次，两端单像素变化在同一张无损拼图中',async t=>{
 const tiles=new VoiceTiles(),{uploads,send}=recorder();
 t.after(()=>tiles.close());
 const start=await frame(),square=await frame(96,rgb=>{
  for(let y=32;y<96;y++)rgb.fill(132,(y*width+32)*3,(y*width+96)*3);
 });
 await tiles.offer(start,send);
 assert.equal((await tiles.offer(square,send))?.event,'tile');
 assert.equal((await tiles.offer(start,send))?.event,'tile');
 for(const {area} of uploads.slice(1)){
  assert.ok('tile' in area);
  assert.deepEqual(area.tile,{base:area.tile.base,left:0,top:0,width:128,height:128,fullWidth:width,fullHeight:height});
 }
 const distant=await frame(96,rgb=>{rgb[0]=97;rgb[rgb.length-1]=97;});
 const result=await tiles.offer(distant,send);
 assert.equal(result?.reason,'multi');assert.equal(result?.regions,2);
 const {area,data}=uploads[3]!;
 assert.ok('tile' in area);
 assert.equal(area.tile.base,uploads[2]!.id);
 assert.deepEqual(area.tile.regions,[
  {left:0,top:0,width:64,height:64},{left:352,top:256,width:33,height:63}
 ]);
 const {data:rgb,info}=await sharp(data).raw().toBuffer({resolveWithObject:true});
 assert.equal(info.width,64);assert.equal(info.height,131);
 assert.equal(rgb[0],97);
 assert.equal(rgb[(130*64+32)*3+2],97);
 assert.ok(rgb.subarray(64*64*3,68*64*3).every(n=>n===128));
 assert.equal(rgb.at(-1),128);
});

test('保留微小红点、勾选标记和低对比度禁用状态，结构相似不代表内容未变',async t=>{
 const tiles=new VoiceTiles(),{uploads,send}=recorder(),changes:VoiceChange[]=[];
 t.after(()=>tiles.close());
 const notify=(change:VoiceChange)=>{changes.push(change);return true;};
 const base=await frame();
 assert.equal((await tiles.offer(base,send,notify))?.reason,'initial');
 const red=await frame(96,rgb=>{rgb.set([255,0,0],(width*36+36)*3);});
 assert.equal((await tiles.offer(red,send,notify))?.reason,'delta');
 assert.deepEqual((await sharp(uploads[1]!.data).raw().toBuffer()).subarray((96*36+36)*3,(96*36+36)*3+3),Buffer.from([255,0,0]));
 const controls=await frame(96,rgb=>{
  rgb.set([255,0,0],(width*36+36)*3);
  for(let x=0;x<6;x++)rgb.fill(0,((36+Math.min(x,4-x))*width+36+x)*3,((36+Math.min(x,4-x))*width+37+x)*3);
  for(let y=224;y<256;y++)rgb.fill(104,(width*y+320)*3,(width*y+352)*3);
 },'changed');
 assert.equal((await tiles.offer(controls,send,notify))?.reason,'multi');
 const rgb=await sharp(uploads[2]!.data).raw().toBuffer();
 assert.equal(rgb[(36*96+36)*3],0);
 assert.equal(rgb[((96+4+32)*96+32)*3],104);
 assert.equal(changes[0]!.subtle,true);
 assert.equal(changes[1]!.axChanged,true);
 const dimmed=await frame(96,rgb=>{
  for(let y=224;y<256;y++)rgb.fill(104,(width*y+320)*3,(width*y+352)*3);
 },'changed');
 await tiles.offer(dimmed,send,notify);
 await tiles.offer(await frame(96,undefined,'changed'),send,notify);
 assert.equal(changes[3]!.subtle,true);
 assert.equal(changes[3]!.changedRatio,1024/(width*height));
 assert.equal(changes[3]!.reason,'delta');
});

test('采样推迟保留已确认基准，直接借用 RGB 时不持有采集缓冲，跨窗必须重建',async t=>{
 const tiles=new VoiceTiles(),{uploads,send}=recorder();
 t.after(()=>tiles.close());
 const initial=await frame(),rgb=Buffer.alloc(width*height*3,96);
 const sendInitial=tiles.offer({...initial,rgb},send,()=>false);
 rgb.fill(0);
 assert.equal((await sendInitial)?.event,'key');
 // An AX-only change must remain detectable if visual demand arrives
 // after a local-only sample. No coordinates or pixels enter the policy.
 const axOnly=await frame(96,undefined,'new-layout');
 assert.deepEqual(await tiles.offer(axOnly,send,diff=>diff.reason!=='ax'),{event:'skipped',bytes:0,retained:true});
 assert.equal((await tiles.offer(initial,send))?.event,'same');
 const next=await frame(96,pixels=>{pixels[89]=123;});
 assert.deepEqual(await tiles.offer(next,send,()=>false),{event:'skipped',bytes:0,retained:true});
 assert.equal((await tiles.offer(initial,send))?.event,'same');
 assert.equal((await tiles.offer(next,send))?.reason,'delta');
 const area=uploads[1]!.area;
 assert.ok('tile' in area&&area.tile.base===uploads[0]!.id);
 assert.equal((await tiles.offer({...next,identity:'elsewhere'},send,()=>false))?.reason,'window');
 assert.equal((await tiles.offer({...initial,rgb:Buffer.alloc(5)},send))?.event,'skipped');
 assert.equal((await tiles.offer(initial,send))?.reason,'initial');
});

test('变化过于分散时发送完整关键帧，不能因限制区域数量截断变化',async t=>{
 const tiles=new VoiceTiles(),{uploads,send}=recorder();
 t.after(()=>tiles.close());
 await tiles.offer(await frame(),send);
 const many=await frame(96,rgb=>{
  for(const at of [0,width-1,150*width+160,(height-1)*width,height*width-1])rgb[at*3]=97;
 });
 assert.equal((await tiles.offer(many,send))?.reason,'spread');
 assert.ok('size' in uploads[1]!.area);
});

test('回执缺失、旧回执、损坏输入和异常发送均撤销基线，后续可以重建',async t=>{
 const tiles=new VoiceTiles(),{uploads,send}=recorder();
 t.after(()=>tiles.close());
 const start=await frame(),next=await frame(96,rgb=>{rgb[512]=196;});
 for(const reject of [async()=>undefined,async()=>uploads.at(-1)!.id,async()=>{throw Error('offline');}]){
  await tiles.offer(start,send);
  assert.equal((await tiles.offer(next,reject))?.event,'skipped');
  assert.equal((await tiles.offer(next,send))?.event,'key');
 }
 const invalid={...next,stableHash:'invalid',source:{...next.source,png:Buffer.from('invalid')}};
 assert.equal((await tiles.offer(invalid,send))?.event,'skipped');
 assert.equal((await tiles.offer(next,send))?.event,'key');
 assert.equal((await tiles.offer({...invalid,width:9999},send))?.event,'skipped');
 assert.equal((await tiles.offer(next,send))?.event,'key');
});

test('明确背压只能保留原已确认像素，拒收的全图及局部图不能成为下一帧的基准',async t=>{
 const tiles=new VoiceTiles(),{uploads,send}=recorder();
 t.after(()=>tiles.close());
 const first=await frame(),next=await frame(96,rgb=>{rgb[120]=220;});
 await tiles.offer(first,send);
 const base=uploads[0]!.id;
 const refuse:Upload=async()=>({retained:base});
 for(const rejected of [next,await frame(191),next]){
  assert.deepEqual(await tiles.offer(rejected,refuse),{event:'skipped',bytes:0,retained:true});
  assert.equal((await tiles.offer(first,send))?.event,'same');
 }
 assert.equal((await tiles.offer(next,send))?.event,'tile');
 const area=uploads[1]!.area;
 assert.ok('tile' in area&&area.tile.base===base);
 assert.deepEqual(await tiles.offer(first,refuse),{event:'skipped',bytes:0});
 assert.equal((await tiles.offer(first,send))?.event,'key');
 const other={...next,identity:'other'};
 assert.deepEqual(await tiles.offer(other,async()=>({retained:uploads.at(-1)!.id})),{event:'skipped',bytes:0});
 assert.equal((await tiles.offer(first,send))?.event,'key');
});

test('一帧在途，关闭后迟到回执不会恢复旧画面，传输缓存及时擦除',async()=>{
 const tiles=new VoiceTiles(),first=await frame();
 let resume!:(id:string)=>void,receive!:(data:Buffer)=>void;
 const pending=new Promise<string>(resolve=>{resume=resolve;});
 const received=new Promise<Buffer>(resolve=>{receive=resolve;});
 const task=tiles.offer(first,bytes=>{receive(bytes);return pending;});
 const bytes=await received;
 assert.equal(await tiles.offer(first,async()=>assert.fail()),undefined);
 tiles.close();
 assert.deepEqual(bytes,Buffer.alloc(bytes.length));
 resume(randomUUID());
 assert.equal(await task,undefined);
 assert.equal(await tiles.offer(first,async()=>assert.fail()),undefined);
});

test('只有前台窗口的安全可选项才生成准备提示，提示不包含控件数据',()=>{
 const choice=(id:number)=>({id,role:'AXRadioButton',value:'未选中',label:'视图'+id,actions:['click' as const]});
 const pair=[choice(1),choice(2)];
 assert.deepEqual(videoChoiceHint(true,pair),{choiceReady:true});
 for(const front of [false,undefined])assert.deepEqual(videoChoiceHint(front,pair),{});
 for(const extra of [{label:'视图1'},{label:'删除'},{value:'已选中'},{role:'AXButton'},{actions:[]}]){
  assert.deepEqual(videoChoiceHint(true,[choice(1),{...choice(2),...extra}]),{});
 }
 assert.deepEqual(videoChoiceHint(true,Array.from({length:9},(_,i)=>choice(i+1))),{});
 const others=Array.from({length:98},(_,i)=>({...choice(i+3),role:'AXButton'}));
 assert.deepEqual(videoChoiceHint(true,[...pair,...others]),{});
});

test('实际 WebRTC 传输限定到本次说话，取消、迟到和打断后不可复用旧局部帧',async t=>{
 const host=new VoiceMedia(),first=await frame(),next=await frame(96,rgb=>{rgb[2000]=196;});
 let sink:VideoSink|undefined,frames=new VoiceFrames(),refused=false;
 const signal=new AbortController().signal;
 let release!:()=>void;
 const stalled=new Promise<void>(resolve=>{release=resolve;});
 let opening:(()=>Promise<void>)|undefined,finishing:(()=>Promise<void>)|undefined;
 const hints:unknown[]=[];
 const uploads:{clip:string;bytes:Buffer;tile?:{base:string};base:string}[]=[];
 const bar=new VoiceBar(async(_route,raw)=>{
  const body=raw as any;
  if(body.action==='inspectVoice')return {ok:true,stamp:'host',provider:'https://model.test',asr:'https://audio.test',
   model:'vision',streaming:true,realtime:'visual'};
  if(body.action==='beginVoice')return {ok:true,media:'rtc-v1',realtime:true,localNavigation:true};
  if(body.action==='voiceMedia')return {ok:true,answer:await host.answer(body.offer)};
  if(body.action==='voiceAudio'&&body.packet.action==='start'){
   await opening?.();
   frames.close();frames=new VoiceFrames();
   return {ok:true,id:randomUUID()};
  }
  if(body.action==='voiceAudio'&&body.packet.action==='finish'){
   await finishing?.();
   return {ok:true,text:''};
  }
  if(body.action==='voiceVideo'){
   hints.push(Object.hasOwn(body,'choiceReady')?body.choiceReady:'absent');
   assert.ok(!('controls' in body));
   if(!refused&&uploads.length===1){
    assert.equal(host.discardScreen(body.frame+'0'),false);
    assert.equal(host.discardScreen(body.frame),true);
    assert.equal(host.discardScreen(body.frame),false);
    assert.equal(host.take('screen',body.frame),undefined);
    refused=true;
    return {ok:true,skipped:true,backpressure:true,clip:body.clip,retained:frames.retained(body)};
   }
   const bytes=Buffer.from(host.take('screen',body.frame)!,'base64');
   const base=await frames.deliver(body,bytes,signal,async picture=>picture.media===(body.tile?'image/png':'image/jpeg'),
    ()=>sharp(first.source.png).extend({right:1,bottom:1}).jpeg().toBuffer());
   if(!base)return {ok:true,skipped:true};
   uploads.push({clip:body.clip,bytes,tile:body.tile,base});
   if(uploads.length===3)await stalled;
   return {ok:true,base};
  }
  return {ok:true};
 },()=>0,()=>new VoiceComputer({
  async controlList(){return [{id:randomUUID(),label:'窗口',app:'应用',frontmost:true}];},
  async observe(){
   const png=Buffer.from(first.source.png);
   const {surface}=voiceSurface('应用','窗口',{x:0,y:0,width,height},[],png);
   return {app:'应用',surface,frame:{png,width,height}};
  },
  setVideoSink(value){sink=value;},
  async perform(){assert.fail('不能凭视频执行操作');},close(){}
 }));
 t.after(()=>{release();bar.close();host.close();frames.close();});
 const call=async(input:unknown):Promise<any>=>bar.invoke({roomId:'r',botId:'b'},input);
 const {stamp}=await call({action:'inspect',control:true});
 const {id}=await call({action:'begin',control:true,confirmed:true,stamp,realtime:true});
 async function until(test:()=>boolean){
  for(let i=0;i<400&&!test();i++)await wait(10);
  assert.ok(test());
 }
 const session=bar['current']!;
 await until(()=>host.ready&&!!session.media?.ready);
 assert.equal(sink,undefined);
 const speech=async()=>{await call({action:'speechStart',id});return sink!;};
 // Delayed start A and its eventual cancellation cannot give B an
 // upload ticket or close B. The same holds when B finishes during C.
 const initial=await speech();
 let resume!:()=>void;
 opening=()=>new Promise<void>(resolve=>{resume=resolve;});
 const slow=call({action:'audio',id,packet:{action:'start'}});
 await until(()=>!!resume);
 await call({action:'speechEnd',id,quiet:0});
 const middle=await speech();
 resume();opening=undefined;
 const stale=(await slow).id;
 assert.equal(initial.ready?.(),false);
 assert.equal(middle.ready?.(),false);
 middle(first);
 assert.equal(uploads.length,0);
 await call({action:'audio',id,packet:{action:'cancel',id:stale}});
 assert.equal(sink,middle);
 const second=(await call({action:'audio',id,packet:{action:'start'}})).id;
 assert.equal(middle.ready?.(),true);
 await call({action:'speechEnd',id,quiet:0});
 let finish!:()=>void;
 finishing=()=>new Promise<void>(resolve=>{finish=resolve;});
 const closing=call({action:'audio',id,packet:{action:'finish',id:second,sequence:0,pcm:'AAA='}});
 await until(()=>!!finish);
 const old=await speech();
 finish();await closing;
 assert.equal(sink,old);
 assert.equal(old.ready?.(),false);
 old(first);
 const clip=(await call({action:'audio',id,packet:{action:'start'}})).id;
 assert.equal(old.ready?.(),true);
 assert.equal(uploads.length,0);
 old({...first,choiceReady:true});await until(()=>uploads.length===1&&!session.video?.busy);
 assert.equal(uploads[0]!.clip,clip);
 assert.deepEqual(uploads[0]!.bytes,first.data);
 old(next);await until(()=>refused&&!session.video?.busy);
 assert.equal(uploads.length,1);
 old({...next,choiceReady:true});await until(()=>uploads.length===2&&!session.video?.busy);
 assert.equal(uploads[1]!.tile?.base,uploads[0]!.base);
 assert.equal((await sharp(uploads[1]!.bytes).metadata()).format,'png');
 old(first);await until(()=>uploads.length===3&&!!session.video?.busy);
 assert.equal(old.ready?.(),false);
 await call({action:'speechCancel',id});
 await call({action:'audio',id,packet:{action:'cancel',id:clip}});
 assert.equal(sink,undefined);
 const current=await speech();
 const fresh=(await call({action:'audio',id,packet:{action:'start'}})).id;
 assert.equal(old.ready?.(),false);
 assert.equal(current.ready?.(),true);
 old(first);current(next);
 await until(()=>uploads.length===4&&!session.video?.busy);
 assert.equal(uploads[3]!.clip,fresh);
 assert.equal(uploads[3]!.tile,undefined);
 release();
 current(first);await until(()=>uploads.length===5&&!session.video?.busy);
 assert.equal(uploads[4]!.tile?.base,uploads[3]!.base);
 await call({action:'interrupt',id,sequence:1});
 assert.equal(current.ready?.(),false);
 current(first);
 assert.equal(sink,undefined);
 assert.equal(uploads.length,5);
 assert.deepEqual(hints,[true,'absent',true,'absent','absent','absent']);
});


test('推迟动画期间的整帧后，观察意图恢复时能采到稳定终态，后续静止画面去重',async t=>{
 const tiles=new VoiceTiles(),{uploads,send}=recorder();
 t.after(()=>tiles.close());
 let at=0;
 const demand=new VoiceObservationPolicy(true,()=>at);
 const accept=(change:VoiceChange)=>demand.admit(change);
 const initial=await frame();
 assert.equal((await tiles.offer(initial,send,accept))?.reason,'initial');
 demand.accepted();
 for(const level of [107,118,129]){
  at+=350;
  assert.deepEqual(await tiles.offer(await frame(level),send,accept),{event:'skipped',bytes:0,retained:true});
 }
 assert.equal(uploads.length,1);
 assert.equal(demand.partial('刚才屏幕上有什么变化？'),true);
 const finished=await frame(129);
 assert.equal((await tiles.offer(finished,send,accept))?.reason,'spread');
 demand.accepted();
 assert.equal((await tiles.offer(finished,send,accept))?.event,'same');
 assert.equal(uploads.length,2);
});
