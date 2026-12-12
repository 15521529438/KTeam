import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PointSession} from '../desktop/point-session.js';

const turn={type:'ask',id:'one',bot:'a',question:'合成问题',quote:'仅供参考'};
function fixture(){
 let sends=0,revision=1,reads=0;
 const events:any[]=[];
 const api={
  bots:async()=>({bots:[{id:'a',name:'助理',binding:{revision},isAssistant:true},{id:'hidden',binding:{revision}}]}),
  ensureAssistant:async()=>({ok:true,state:'ready',roomId:'private',botId:'a'}),
  direct:async()=>({ok:true,roomId:'direct'}),
  send:async()=>{sends++;throw Error('unknown');},
  conversationUpdates:async()=>{reads++;throw Error('offline');},
  conversationMessage:async()=>({}),stageAttachment:async()=>({}),sendAttachments:async()=>({})
 };
 const session=new PointSession(api,event=>events.push(event),()=>{});
 return {session,api,events,stats:()=>({sends,reads}),change:()=>++revision};
}
test('随处问拒绝过期绑定、内部成员和不合规的选区数据',async()=>{
 const f=fixture();
 await f.session.receive({type:'list'});
 assert.deepEqual(f.events[0].members.map((m:any)=>m.id),['a']);
 assert.equal(f.events[0].defaultBot,'a');
 await f.session.receive({...turn,bot:'hidden'});
 await f.session.receive({...turn,room:'other'});
 await f.session.receive({...turn,roomId:'other'});
 await f.session.receive({...turn,image:'file:///tmp/invalid'});
 await f.session.receive({...turn,focus:'ring'});
 await f.session.receive({...turn,quote:undefined,image:'iVBORw0KGgoAAAAA',focus:'ring'});
 await f.session.receive({...turn,quote:undefined,image:'iVBORw0KGgoAAAAA'});
 await f.session.receive({...turn,capture:'region',image:'iVBORw0KGgoAAAAA'});
 await f.session.receive({...turn,capture:'region'});
 assert.equal(f.stats().sends,0);
 f.change();
 await f.session.receive({...turn,id:'two'});
 assert.equal(f.events.at(-1).type,'error');
 assert.equal(f.stats().sends,0);
});
test('未配置助理时不默认选择同名成员，仅允许显式指定',async()=>{
 const f=fixture();
 Object.assign(f.api,{bots:async()=>({bots:[{id:'b',name:'小K助理',binding:{revision:1},directoryMember:true}]})});
 await f.session.receive({type:'list'});
 assert.equal(f.events[0].defaultBot,'');
 await f.session.receive({...turn,bot:''});
 await f.session.receive({...turn,bot:'a'});
 assert.equal(f.stats().sends,0);
 await f.session.receive({...turn,bot:'b'});
 assert.equal(f.stats().sends,1);
});
test('随处问拒绝助理身份变更、无效主会话与错误归属，不回退或上传截图',async()=>{
 for(const result of [
  {state:'needs_selection',roomId:'private',botId:'a'},
  {state:'ready',roomId:'wrong',botId:'b'},
  {state:'ready',roomId:'wrong'},
  {state:'ready',roomId:' ',botId:'a'},
  null
 ]){
  const f=fixture();
  let uploads=0,redirects=0;
  Object.assign(f.api,{
   ensureAssistant:async()=>result,
   direct:async()=>{redirects++;return {roomId:'wrong'};},
   stageAttachment:async()=>{uploads++;return {};},
  });
  await f.session.receive({type:'list'});
  if(result===null)Object.assign(f.api,{bots:async()=>({bots:[{id:'a',name:'助理',binding:{revision:1},directoryMember:true}]})});
  await f.session.receive({...turn,quote:undefined,capture:'region',image:'iVBORw0KGgoAAAAA'});
  assert.equal(f.events.at(-1).type,'error');
  assert.deepEqual({uploads,redirects,sends:f.stats().sends},{uploads:0,redirects:0,sends:0});
 }
});
test('随处问拒绝个人会话归属不一致的回执，可在发送前恢复',async()=>{
 const f=fixture();
 Object.assign(f.api,{
  bots:async()=>({bots:[{id:'b',name:'成员',binding:{revision:1},directoryMember:true}]}),
  direct:async()=>({roomId:'wrong',botId:'a'})
 });
 await f.session.receive({type:'list'});
 await f.session.receive({...turn,bot:'b'});
 assert.equal(f.stats().sends,0);
 Object.assign(f.api,{direct:async()=>({roomId:'correct'})});
 await f.session.receive({...turn,id:'new',bot:'b'});
 assert.equal(f.stats().sends,1);
});
test('随处问不会重放结果未知的发送',async()=>{
 const f=fixture();
 await f.session.receive({type:'list'});
 await f.session.receive(turn);
 await f.session.receive({...turn,id:'two'});
 assert.equal(f.stats().sends,1);
 assert.equal(f.events.at(-1).type,'uncertain');
});
test('随处问恢复只读取原问题的交付，关闭后停止轮询',async()=>{
 const f=fixture();
 let reads=0;
 Object.assign(f.api,{
  send:async()=>({messageId:'origin'}),
  conversationUpdates:async()=>{
   if(!reads++)throw Error('offline');
   return {roomId:'private',work:{jobs:[{originId:'other',roomId:'private',state:'delivered',results:[{botId:'a',messageId:'wrong'}]},
    {originId:'origin',roomId:'private',state:'delivered',results:[{botId:'a',messageId:'right'}]}]}};
  },
  conversationMessage:async({messageId}:{messageId:string})=>({message:{messageId,sender:{kind:'agent',logicalAgentId:'a'},text:messageId}})
 });
 try{
  await f.session.receive({type:'list'});
  await f.session.receive(turn);
  const end=Date.now()+9000;
  while(Date.now()<end&&f.events.at(-1)?.type!=='answer')await new Promise(resolve=>setTimeout(resolve,50));
  assert.equal(f.events.at(-1).text,'right');
  f.session.close();
  await f.session.receive({...turn,id:'new'});
  assert.equal(reads,2);
 }finally{f.session.close();}
});

test('点击发送后立即收起仍完成已提交的问题，不启动后台轮询',async()=>{
 const f=fixture();
 await f.session.receive({type:'list'});
 const pending=f.session.receive(turn);
 f.session.close();
 await pending;
 assert.deepEqual(f.stats(),{sends:1,reads:0});
});

test('忙碌会话只接受本问题与原成员关联的完成回执，待核对时停止等待',async()=>{
 for(const input of [
  {status:'completed',botId:'a',resultMessageId:'right'},
  {status:'completed',botId:'b',resultMessageId:'wrong'},
  {status:'needs_review',botId:'a'}
 ]){
  const f=fixture(),reads:string[]=[];
  Object.assign(f.api,{
   send:async()=>({messageId:'origin'}),
   conversationUpdates:async()=>({roomId:'private',work:{
    jobs:[{originId:'other',roomId:'private',state:'delivered',results:[{botId:'a',messageId:'wrong'}]}],
    inputReceipts:[{messageId:'other',status:'completed',botId:'a',resultMessageId:'wrong'},{messageId:'origin',...input}]
   }}),
   conversationMessage:async({messageId}:{messageId:string})=>{
    reads.push(messageId);
    return {message:{messageId,sender:{kind:'agent',logicalAgentId:'a'},text:messageId}};
   }
  });
  try{
   await f.session.receive({type:'list'});
   await f.session.receive(turn);
   await new Promise(resolve=>setImmediate(resolve));
   const completed=input.resultMessageId==='right';
   assert.deepEqual(reads,completed?['right']:[]);
   assert.equal(f.events.at(-1).type,completed?'answer':'paused');
  }finally{f.session.close();}
 }
});
