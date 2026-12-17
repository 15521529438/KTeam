import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {test} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';
import {VoiceMedia,mediaSignal} from '../src/service/voice-media.js';

test('本机 WebRTC 隔离音频和屏幕，原始字节、重复内容及关闭都能核验',async t=>{
 const ctl=new AbortController();
 const client=new VoiceMedia(),host=new VoiceMedia(ctl.signal);
 t.after(()=>{client.close();host.close();});
 assert.equal(await client.send('screen',Buffer.from('early')),undefined);
 await client.offer(async offer=>{
  assert.deepEqual(Object.keys(offer).sort(),['fingerprint','password','port','user']);
  for(const bad of [{address:'192.0.2.1'},{user:offer.user+'\r\na=candidate:invalid'},{port:0},{fingerprint:'sha-1'}])
   assert.equal(mediaSignal.safeParse({...offer,...bad}).success,false);
  return host.answer(offer);
 });
 for(let i=0;i<160&&(!client.ready||!host.ready);i++)await wait(20);
 assert.ok(client.ready&&host.ready);
 const pcm=randomBytes(6400),image=randomBytes(100000);
 const [a,b]=await Promise.all([client.send('audio',pcm),client.send('screen',image)]);
 assert.ok(a&&b);
 assert.equal(host.take('audio',b),undefined);
 assert.equal(host.take('audio',a),pcm.toString('base64'));
 assert.equal(host.take('audio',a),undefined);
 const c=await client.send('screen',image);
 assert.ok(c&&c!==b);
 assert.equal(host.take('screen',b),undefined);
 assert.equal(host.take('screen',c),image.toString('base64'));
 assert.deepEqual(client.stats,{audioBytes:6400,screenBytes:200000,audioPackets:1,screenFrames:2,fallbacks:1});
 client.stageScreen(image);
 const staged=await client.screen(image);
 assert.ok(staged);
 assert.equal(host.take('screen',staged),image.toString('base64'));
 assert.equal(client.stats.screenFrames,3);
 const pending=await client.send('audio',pcm);
 assert.ok(pending);
 ctl.abort();
 assert.equal(host.take('audio',pending),undefined);
 client.close();
 assert.equal(await client.send('audio',pcm),undefined);
});

test('不使用外部信令、协商失败时关闭媒体通道并允许上层按需回退',async()=>{
 const client=new VoiceMedia();
 await assert.rejects(client.offer(async()=>{throw Error('no peer');}),/assist_media_closed/);
 assert.equal(client.ready,false);
 assert.equal(await client.send('screen',Buffer.alloc(50)),undefined);
 assert.equal(client.stats.fallbacks,1);
});
