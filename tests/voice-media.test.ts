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
 client.stageScreen(image);
 for(let i=0;i<60&&client.stats.screenFrames<4;i++)await wait(10);
 assert.equal(client.stats.screenFrames,4);
 const oldAudio=await client.send('audio',pcm);
 assert.ok(oldAudio);
 client.clearWindow();host.clearWindow();
 assert.equal(host.take('audio',oldAudio),undefined);
 const fresh=await client.screen(image);
 assert.ok(fresh);
 assert.equal(client.stats.screenFrames,5);
 assert.equal(host.take('screen',fresh),image.toString('base64'));
 const late=client.send('screen',image);
 client.clearWindow();host.clearWindow();
 assert.equal(await late,undefined);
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

test('音频排队超时后调用方可立即清零，迟发数据仍按原摘要排空，下一轮同内容使用新回执',async t=>{
 const client=new VoiceMedia(),host=new VoiceMedia();
 t.after(()=>{client.close();host.close();});
 await client.offer(offer=>host.answer(offer));
 for(let i=0;i<160&&(!client.ready||!host.ready);i++)await wait(20);
 assert.ok(client.ready&&host.ready);
 const channel=client['channels'].get('audio')!;
 const send=channel.send.bind(channel);
 const wires:Buffer[]=[];
 // Hold a reference as the transport does when a fragment is queued.
 channel.send=raw=>{assert.ok(Buffer.isBuffer(raw));wires.push(raw);};
 const next=Buffer.alloc(256,42),source=Buffer.from(next);
 assert.equal(await client.send('audio',source),undefined);
 source.fill(0);
 assert.equal(await client.send('audio',next),undefined);
 assert.equal(wires.length,1);
 const queued=wires[0]!;
 assert.deepEqual(queued,next);
 channel.send=send;
 send(queued);
 for(let i=0;i<100&&client['pending'].has('audio');i++)await wait(10);
 assert.ok(client.ready&&host.ready);
 assert.equal(client['pending'].has('audio'),false);
 assert.deepEqual(queued,Buffer.alloc(next.length));
 const late=host['frames'].get('audio')?.ref;
 assert.ok(late);
 const fresh=await client.send('audio',next);
 assert.ok(fresh&&fresh!==late);
 assert.equal(host.take('audio',late),undefined);
 assert.equal(host.take('audio',fresh),next.toString('base64'));
 assert.deepEqual(next,Buffer.alloc(256,42));
 assert.equal(client.stats.fallbacks,2);
 assert.equal(client.stats.audioPackets,1);
});

test('画面和音频各保留一份在途数据，回执摘要错误时关闭连接并清零两份副本',async t=>{
 const client=new VoiceMedia(),host=new VoiceMedia();
 t.after(()=>{client.close();host.close();});
 await client.offer(offer=>host.answer(offer));
 for(let i=0;i<160&&(!client.ready||!host.ready);i++)await wait(20);
 assert.ok(client.ready&&host.ready);
 const wires:Buffer[]=[];
 for(const channel of client['channels'].values()){
  channel.send=raw=>{assert.ok(Buffer.isBuffer(raw));wires.push(raw);};
 }
 const data=Buffer.alloc(32,7);
 const sent=Promise.all([client.send('audio',data),client.send('screen',data)]);
 assert.equal(client['pending'].size,2);
 assert.equal(wires.length,2);
 assert.notEqual(wires[0],wires[1]);
 host['channels'].get('audio')!.send('938a2060-426c-4206-8a6d-3e1011bcf0f0:'+ '0'.repeat(64));
 assert.deepEqual(await sent,[undefined,undefined]);
 assert.equal(client.ready,false);
 assert.equal(client['pending'].size,0);
 for(const copy of wires)assert.deepEqual(copy,Buffer.alloc(32));
 assert.deepEqual(data,Buffer.alloc(32,7));
});
