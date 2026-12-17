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

test('迟到的媒体回执先排空再恢复，不能被同一份音频冒领，关闭时取消等待',async t=>{
 const client=new VoiceMedia(),host=new VoiceMedia();
 t.after(()=>{client.close();host.close();});
 await client.offer(offer=>host.answer(offer));
 for(let i=0;i<160&&(!client.ready||!host.ready);i++)await wait(20);
 assert.ok(client.ready&&host.ready);
 const channel=host['channels'].get('audio')!;
 const send=channel.send.bind(channel);
 let ack:Parameters<typeof send>[0]|undefined;
 channel.send=raw=>{ack=raw;};
 const raw=randomBytes(640);
 assert.equal(await client.send('audio',raw),undefined);
 assert.ok(ack);
 assert.equal(await client.send('audio',raw),undefined);
 channel.send=send;
 send(ack);
 for(let i=0;i<100&&client['pending'].has('audio');i++)await wait(10);
 const fresh=await client.send('audio',raw);
 assert.ok(fresh&&fresh!=='rtc:'+ack);
 assert.equal(host.take('audio',fresh),raw.toString('base64'));
 assert.equal(client.stats.fallbacks,2);
 channel.send=()=>{};
 assert.equal(await client.send('audio',raw),undefined);
 client.close();
 assert.equal(client['pending'].size,0);
});
