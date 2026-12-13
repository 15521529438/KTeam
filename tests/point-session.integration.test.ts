import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join,resolve} from 'node:path';
import {mkdirSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {realUpstreams} from './helpers/real-upstreams.js';
import {sharedRuntime,modelIdentity} from '../src/runtime/native.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {initConfig} from '../src/service/config.js';
import {startHost} from '../src/service/server.js';
import {hostRequest} from '../src/service/client.js';
import {createDesktopAPI} from '../desktop/semantic-api.js';
async function until<T>(read:()=>Promise<T|false|undefined>,timeoutMs=process.platform==='win32'?60000:20000){const end=Date.now()+timeoutMs;while(Date.now()<end){const value=await read();if(value)return value;await new Promise(resolve=>setTimeout(resolve,20));}throw Error('attachment_fixture_timeout');}
import {PointSession} from '../desktop/point-session.js';
test('随处问重开、追问和框选复用原助理会话，显式选择同名成员时仅投递到其原私聊',async()=>{
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 const f=await realUpstreams();
 const root=join(f.root,'host'),configRoot=join(f.root,'config'),previous=process.env.KTEAM_MODEL_CONFIG_DIR;
 mkdirSync(root,{mode:0o700});
 mkdirSync(configRoot,{mode:0o700});
 process.env.KTEAM_MODEL_CONFIG_DIR=configRoot;
 const {default:sharp}=await import('sharp');
 const requests:any[]=[];
 let release!:()=>void;
 const hold=new Promise<void>(resolve=>release=resolve);
 const provider=createServer(async(req,res)=>{
  let raw='';
  for await(const chunk of req)raw+=chunk;
  const request=JSON.parse(raw);
  const decision=raw.includes('message_handling_decision');
  if(!decision)requests.push(request);
  const delta={content:decision?JSON.stringify({chosen:'append_0'}):'合成回复 '+requests.length};
  res.writeHead(200,{'content-type':'text/event-stream'});
  const write=(choice:any)=>res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:request.model,choices:[choice]})+'\n\n');
  write({index:0,delta:{role:'assistant',...delta},finish_reason:null});
  if(!decision&&requests.length===5)await hold;
  write({index:0,delta:{},finish_reason:'stop'});
  res.end('data: [DONE]\n\n');
 });
 await new Promise<void>(resolve=>provider.listen(0,'127.0.0.1',resolve));
 let host:Awaited<ReturnType<typeof startHost>>|undefined;
 let session:PointSession|undefined;
 try{
  const core=await sharedRuntime();
  const config=await core.loadConfig();
  const endpoint='http://127.0.0.1:'+(provider.address() as any).port+'/v1';
  config.providers.fixture={protocol:'openai_legacy',apiKey:'fixture-key',baseUrl:endpoint};
  config.models.vision={provider:'fixture',model:'fixture-vision',capabilities:['image_in','tools']};
  config.defaultModelId='vision';
  writeFileSync(join(configRoot,'config.json'),JSON.stringify(config),{mode:0o600});
  const upstream=f.upstream.options;
  initConfig(root,{version:1,brokerUrl:upstream.brokerUrl,kswarmUrl:upstream.kswarmUrl,brokerTokenFile:join(root,'broker-token'),kswarmTokenFile:join(root,'kswarm-token')});
  writeFileSync(join(root,'broker-token'),upstream.brokerToken,{mode:0o600});
  writeFileSync(join(root,'kswarm-token'),upstream.kswarmToken,{mode:0o600});
  const store=new TeamStore(root),coordinator=new TeamCoordinator(f.upstream,store,1,{catalog:async()=>({defaultModelId:'vision'}),identity:modelIdentity});
  const vision=await coordinator.createMember({name:'小K',modelId:'vision',requestId:'vision-attachment-runtime'},{requestSource:'user'});
  const assistant=await coordinator.bootstrap({requestSource:'user'},{name:'小K',modelId:'vision'});
  store.setState('assistant-proactivity',{enabled:false});
  store.close();
  host=await startHost({root,upstream});
  const api=createDesktopAPI((route,value)=>hostRequest(root,'kteam-main',route,value));
  const other=await api.newConversation({botId:assistant.botId,requestId:'manual-assistant-chat'});
  const extra=await api.newConversation({botId:vision.bot.id,requestId:'manual-member-chat'});
  const roomIds=async()=> (await api.teams()).rooms.map((r:any)=>r.roomId).sort();
  const before=await roomIds();
  assert.deepEqual(before,[assistant.roomId,vision.roomId,other.roomId,extra.roomId].sort());
  const events:any[]=[];
  const opened:(string|undefined)[]=[];
  const reopen=async()=>{
   session?.close();
   const panel=new PointSession(api,e=>events.push(e),r=>opened.push(r));
   await panel.receive({type:'list'});
   assert.equal(events.at(-1).defaultBot,assistant.botId);
   assert.deepEqual(events.at(-1).members.map((m:any)=>[m.id,m.name]),[[assistant.botId,'小K'],[vision.bot.id,'小K']]);
   return panel;
  };
  session=await reopen();
  await session.receive({type:'ask',id:'bad',bot:'other',question:'越权'});
  assert.equal(events.at(-1).type,'error');
  assert.equal(requests.length,0);
  const image=await sharp({create:{width:80,height:100,channels:3,background:'green'}}).png().toBuffer();
  const input={type:'ask',id:'first',bot:assistant.botId,question:'合成问题',app:'示例日历',quote:'周四评审会议'};
  await Promise.all([session.receive(input),session.receive(input)]);
  await session.receive({type:'open',room:'other'});
  assert.equal(opened.at(-1),assistant.roomId);
  const answer=async(n:number)=>until(async()=>events.filter(e=>e.type==='answer')[n-1]);
  assert.equal((await answer(1)).text,'合成回复 1');
  const clicked=JSON.stringify(requests[0].messages);
  assert.match(clicked,/周四评审会议/);
  assert.match(clicked,/示例日历/);
  assert.doesNotMatch(clicked,/image_url|选取区域.png|绿色圆环/);
  await session.receive(input);
  assert.equal(requests.length,1);
  await session.receive({...input,id:'switch',bot:vision.bot.id});
  assert.equal(events.at(-1).type,'error');
  session=await reopen();
  await session.receive({type:'ask',id:'next',bot:assistant.botId,question:'继续分析'});
  assert.equal((await answer(2)).text,'合成回复 2');
  assert.match(JSON.stringify(requests[1].messages),/合成回复 1/);
  assert.doesNotMatch(JSON.stringify(requests[1].messages),/image_url/);
  await session.receive({type:'ask',id:'drag',bot:assistant.botId,question:'框选图表',capture:'region',image:image.toString('base64')});
  assert.equal((await answer(3)).text,'合成回复 3');
  assert.match(JSON.stringify(requests[2].messages),/image_url/);
  assert.match(JSON.stringify(requests[2].messages),/见所附区域截图/);
  assert.equal((await api.work(assistant.roomId)).jobs.length,3);
  session=await reopen();
  await session.receive({type:'ask',id:'member',bot:vision.bot.id,question:'成员专属问题'});
  await session.receive({type:'open'});
  assert.equal(opened.at(-1),vision.roomId);
  assert.equal((await answer(4)).text,'合成回复 4');
  assert.doesNotMatch(JSON.stringify(requests[3].messages),/周四评审会议|合成回复 1/);

  // An existing task can receive this question as additional input. Its
  // original draft must not be mistaken for the answer to the new question.
  session=await reopen();
  await api.send({roomId:assistant.roomId,text:'准备材料，稍后补充'});
  await until(async()=>requests.length===5&&(await api.work(assistant.roomId)).inputCapabilities.some((item:any)=>item.supported));
  await session.receive({type:'ask',id:'busy',bot:assistant.botId,question:'补充要求：注明资料来源'});
  await until(async()=>(await api.work(assistant.roomId)).inputReceipts.some((item:any)=>item.status==='waiting_boundary'));
  release();
  assert.equal((await answer(5)).text,'合成回复 6');
  assert.match(JSON.stringify(requests[5].messages),/注明资料来源/);
  assert.equal((await api.work(assistant.roomId)).jobs.length,4);

  // The native picker and the main composer share the assistant Room. Fail on the
  // second image, then verify that only the main composer's drafts survived.
  session=await reopen();
  const roomId=assistant.roomId;
  const drafts=['a','b','c'].map(letter=>'upload_'+letter.repeat(32));
  for(const id of drafts)await api.stageAttachment({roomId,id,name:id+'.txt',data:Buffer.from('主窗口草稿').toString('base64')});
  const blue=await sharp({create:{width:80,height:100,channels:3,background:'blue'}}).png().toBuffer();
  const compare={type:'ask',id:'compare',bot:assistant.botId,question:'对比这些材料',references:[
   {app:'文档',quote:'第一段'},
   {capture:'region',image:image.toString('base64')},
   {app:'表格',quote:'第二段'},
   {capture:'region',image:blue.toString('base64')},
  ]};
  await session.receive({...compare,id:'full'});
  assert.equal(events.at(-1).type,'error');
  assert.match(events.at(-1).text,/上限/);
  assert.equal(requests.length,6);
  const pending=async()=>(await api.composerAttachments(roomId)).uploads.map((item:any)=>item.id).sort();
  assert.deepEqual(await pending(),drafts);
  await api.cancelAttachment({roomId,id:drafts.pop()});
  const duplicate='upload_'+'d'.repeat(32);
  await api.stageAttachment({roomId,id:duplicate,name:'选取区域-2.png',data:blue.toString('base64')});
  await session.receive({...compare,id:'duplicate'});
  assert.match(events.at(-1).text,/草稿中已有/);
  assert.deepEqual(await pending(),[...drafts,duplicate]);
  await api.cancelAttachment({roomId,id:duplicate});
  await Promise.all([session.receive(compare),session.receive(compare)]);
  assert.equal((await answer(6)).text,'合成回复 7');
  assert.deepEqual(await pending(),drafts);
  assert.equal((await api.work(roomId)).jobs.length,5);
  const parts=requests[6].messages.at(-1).content;
  const text=parts.find((part:any)=>part.type==='text').text;
  assert.match(text,/第一段.*选取区域-1\.png.*第二段.*选取区域-2\.png/s);
  const images=parts.filter((part:any)=>part.type==='image_url');
  assert.equal(images.length,2);
  const colors=await Promise.all(images.map(async(part:any)=>{
   const {dominant}=await sharp(Buffer.from(part.image_url.url.split(',')[1],'base64')).stats();
   return dominant.g>dominant.b?'green':'blue';
  }));
  assert.deepEqual(colors,['green','blue']);
  await session.receive(compare);
  assert.equal(events.at(-1).type,'error');
  assert.equal((await api.work(roomId)).jobs.length,5);
  assert.equal(requests.filter(request=>request.messages.at(-1).content?.[0]?.type==='text'&&
   request.messages.at(-1).content[0].text.includes('对比这些材料')).length,1);
  assert.equal((await api.work(vision.roomId)).jobs.length,1);
  assert.equal((await api.work(other.roomId)).jobs.length,0);
  assert.equal((await api.work(extra.roomId)).jobs.length,0);
  assert.deepEqual(await roomIds(),before);
 }finally{
  release();
  session?.close();
  await host?.close();
  provider.closeAllConnections();
  await new Promise<void>(resolve=>provider.close(()=>resolve()));
  if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previous;
  await f.close();
 }
});
