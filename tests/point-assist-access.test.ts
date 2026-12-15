import assert from 'node:assert/strict';
import {test} from 'node:test';
import {MainMicrophone,panelRequest,panelVoice,sameTarget} from '../desktop/point-assist-access.js';
import {PointSession} from '../desktop/point-session.js';

const target={roomId:'private',botId:'bot',name:'助理'};

test('浮窗只接受本人已选成员对应的原私聊和窗口协作操作',()=>{
 for(const action of ['list','start']){
  const input={action,roomId:target.roomId,botId:target.botId};
  assert.equal(panelRequest(target,input),input);
  for(const record of [{...input,roomId:'other'},{...input,botId:'other'},{action}]){
   assert.throws(()=>panelRequest(target,record),/assist_changed/);
  }
 }
 for(const action of ['ask','followup','interrupt','heartbeat','stop','cancelStart']){
  const input={action,assistId:'current'};
  assert.equal(panelRequest(target,input),input);
 }
 for(const action of ['send','openWebLink','assistWrite','__proto__','begin','live',null]){
  assert.throws(()=>panelRequest(target,{action}),/assist_invalid/);
 }
 assert.ok(sameTarget(target,{...target}));
 for(const other of [{...target,botId:'b'},{...target,roomId:'2'},{...target,name:'其他'}])assert.ok(!sameTarget(target,other));
});

test('浮窗仅披露语音目的域、模型与版本，缺失目标仍可用文字',()=>{
 const config={revision:'r1',settings:{mail:{account:'private'},voice:{asrEnabled:true,apiKey:'hidden',defaultProfileId:'a',
  profiles:{a:{baseUrl:'https://user:pw@example.org:8443/key?secret=1',model:'m'},b:{baseUrl:'https://other.org'}}}}};
 assert.deepEqual(panelVoice(config),{revision:'r1',settings:{voice:{asrEnabled:true,baseUrl:'https://example.org:8443',model:'m'}}});
 config.settings.voice.profiles.a.baseUrl='file:///private';
 const disabled={settings:{voice:{asrEnabled:false}}};
 assert.deepEqual(panelVoice(config),disabled);
 config.settings.voice.defaultProfileId='other';
 assert.deepEqual(panelVoice(config),disabled);
 assert.deepEqual(panelVoice(undefined),disabled);
});

test('主窗和协作浮窗互斥，过期的释放通知不能终止新录音',()=>{
 const mic=new MainMicrophone();
 assert.equal(mic.acquire(true),undefined);
 assert.equal(mic.active,false);
 const first=mic.acquire(false);
 assert.ok(first&&mic.active);
 assert.equal(mic.acquire(false),undefined);
 mic.release(first);
 const second=mic.acquire(false);
 assert.ok(second&&second!==first);
 mic.release(first);
 assert.ok(mic.active);
 mic.clear();
 assert.equal(mic.active,false);
});

test('随处问协作请求去重，原通话和其他协作占用时保留输入，解除后可重试',async()=>{
 for(const code of ['voice_busy','assist_busy']){
  const events:any[]=[],api={
   bots:async()=>({bots:[{id:'bot',name:'助理',binding:{revision:1},isAssistant:true}]}),
   ensureAssistant:async()=>({ok:true,state:'ready',roomId:'private',botId:'bot'}),
  };
  let attempts=0;
  const session=new PointSession(api as any,event=>events.push(event),(roomId,member)=>{
   assert.deepEqual({roomId,...member},target);
   if(!attempts++)throw Error(code);
  });
  await session.receive({type:'list'});
  const request={type:'assist',bot:'bot'};
  await Promise.all([session.receive(request),session.receive(request)]);
  assert.equal(attempts,1);
  assert.equal(events.at(-1).type,'error');
  assert.match(events.at(-1).text,code==='voice_busy'?/通话/:/已有/);
  await session.receive(request);
  assert.equal(events.at(-1).type,'dismiss');
  assert.equal(attempts,2);
  session.close();
 }
});

test('语音快捷键仅读取现有内置私聊的标识和名称，不创建对话或公开历史',async()=>{
 const {voiceAssistChoices,assistSettingsPage}=await import('../desktop/point-assist-access.js');
 const member={id:'bot',name:'助理 · KTeam abc123',binding:{kind:'xiaok-hosted'},isAssistant:true,token:'hidden'};
 const direct={roomId:'private',botId:'bot',kind:'assistant',lastMessage:{text:'private-history'}};
 const choices=voiceAssistChoices([
  {roomId:'second',kind:'direct',botId:'other'},{...direct,roomId:'extra',kind:'direct'},direct,direct,
  {...direct,roomId:'extra2',kind:'direct'},{roomId:'third',kind:'direct',botId:'other'},
  {...direct,roomId:'group',kind:'group'},{...direct,roomId:'out',delivery:'external-agent'},
  {...direct,roomId:'removed',botId:'removed'},{...direct,roomId:'outside',botId:'outside'},
  {...direct,roomId:'unknown',botId:'missing'},
 ],[member,{...member,id:'removed',archivedAt:1},{...member,id:'outside',binding:{kind:'local-native'}},
  {...member,id:'other',name:'其他成员',isAssistant:false}]);
 assert.deepEqual(choices,[target,{roomId:'second',botId:'other',name:'其他成员'}]);
 assert.ok(sameTarget(choices[0]!,target));
 assert.deepEqual(voiceAssistChoices([],[]),[]);
 for(const value of ['voice','models','computer'])assert.equal(assistSettingsPage(value),value);
 for(const value of [true,'__proto__','file:///tmp','permissions',{},['voice']])assert.equal(assistSettingsPage(value),undefined);
});
