import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {VoiceComputer} from '../desktop/voice-computer.js';
import {VoiceControlSession} from '../src/service/voice-control.js';

const opener='打开青期。',correction='亲区是棋盘的棋。',repeat='其实棋盘的棋。';
function say(host:VoiceControlSession,question:string,sequence:number,committed=sequence-1,tentative=false){
 return host.audio({action:'transcribe',id:randomUUID(),audioBase64:''},committed,sequence,tentative).finish({text:question})!;
}
const forbidden=():never=>assert.fail('unexpected access to model, screen or window action');

test('唯一同音应用按本轮原名领取和派发，不能改写用户明确指定的字',async()=>{
 for(const question of ['打开青河','打开星河青河','打开青合，河流的河']){
  const spelling=question.includes('，'),name=question.includes('星河')?'星河青河':'青河';
  const session=new VoiceControlSession(),controlId=say(session,question,1);
  const source={pid:2,window:3,stamp:'window'},binding='c'.repeat(64);
  const issued:string[]=[];
  const computer=new VoiceComputer({
   async frontControl(){return {id:randomUUID(),app:'示例',label:'示例',identity:'a',windowKey:'a'};},
   startControl(){},watchInput(){return {async check(){},close(){}};},async applicationSource(){return source;},
   close(){},controlList:forbidden,observe:forbidden,perform:forbidden
  },{
   async check(heard){
    assert.equal(heard,name);
    return {status:'running',fullName:'星河青禾',binding};
   },
   async perform(heard,actual,key){
    assert.equal(key,binding);assert.equal(actual,source);issued.push(heard);
    return 'activated';
   }
  });
  try{
   await computer.followFront();
   const result=await computer.run({question,sequence:1,controlId,localNavigation:true,guard(){},async revalidate(){},
    async claimApplication(clarify){
     assert.equal(clarify,false);
     return session.claimApplication(controlId,1,0,clarify);
    },
    async claimSpelling(){return session.claimSpelling(controlId,1,0).name;},request:forbidden});
   assert.match(JSON.stringify(result),spelling?/未切换/:/已切换到星河青禾/);
   assert.deepEqual(issued,spelling?[]:[name]);
   assert.throws(()=>session.claimApplication(controlId,1,0),/assist_stale/);
  }finally{computer.close();}
 }
});

test('同音建议不启动，口述纠字只切换一次，重复解释不会再次执行或发给视觉模型',async()=>{
 for(const mode of ['separate','merged','mismatch','takeover','unknown'] as const){
  const session=new VoiceControlSession();
  const names:string[]=[],issued:string[]=[];
  const binding='b'.repeat(64),source={pid:2,window:3,stamp:'window'};
  const computer=new VoiceComputer({
   async frontControl(){const app=issued.length?'星河青棋':'示例';return {id:randomUUID(),app,label:app,identity:app,windowKey:app};},
   startControl(){},watchInput(){return {async check(){if(mode==='takeover')throw Error('assist_taken_over');},close(){}};},
   async applicationSource(){return source;},
   close(){},controlList:forbidden,observe:forbidden,perform:forbidden
  },{
   async check(name){
    names.push(name);
    if(name==='青期')return {status:'suggestion',fullName:'星河青棋'};
    assert.equal(name,'青棋');
    return {status:'running',binding,fullName:'星河青棋'};
   },
   async perform(name,window,key){
    assert.equal(key,binding);assert.equal(window,source);
    issued.push(name);
    return mode==='unknown'?'unknown':'activated';
   }
  });
  async function speak(question:string,sequence:number){
   await computer.followFront();
   const controlId=say(session,question,sequence);
   const spellingPrior=session.spellingPrior(controlId);
   const result=await computer.run({question,spellingPrior,sequence,controlId,localNavigation:true,guard(){},async revalidate(){},
    async claimApplication(clarify){
     assert.equal(clarify,true);
     return session.claimApplication(controlId,sequence,sequence-1,clarify);
    },
    async claimSpelling(){
     const result=session.claimSpelling(controlId,sequence,sequence-1);
     return mode==='mismatch'&&sequence===2?'其他':result.name;
    },request:forbidden});
   assert.throws(()=>session.claimSpelling(controlId,sequence,sequence-1),/assist_stale/);
   return JSON.stringify(result);
  }
  try{
   if(mode==='merged'){
    assert.match(await speak(opener+'\n'+correction+'\n'+repeat,1),/已切换到星河青棋/);
    assert.deepEqual(names,['青棋']);assert.deepEqual(issued,['青棋']);continue;
   }
   assert.match(await speak(opener,1),/你说的是「星河青棋」/);
   assert.equal(issued.length,0);
   if(mode==='separate')assert.match(await speak(correction,2),/已切换到星河青棋/);
   else await assert.rejects(speak(correction,2),{message:{unknown:'assist_effect_unknown',takeover:'assist_taken_over',mismatch:'assist_invalid'}[mode]});
   await speak(repeat,3);
   assert.deepEqual(names,['青期','青棋']);
   assert.deepEqual(issued,mode==='mismatch'||mode==='takeover'?[]:['青棋']);
  }finally{computer.close();}
 }
});

test('已领取执行、打断、过期和换话题均不保留可用的纠字上下文',()=>{
 for(const mode of ['granted','interrupted','expire','late','topic'] as const){
  let now=0;
  const host=new VoiceControlSession(()=>now);
  const first=say(host,opener,1);
  assert.equal(host.claimApplication(first,1,0,mode!=='granted'),'青期');
  assert.throws(()=>host.claimApplication(first,1,0),/assist_stale/);
  if(mode==='interrupted')host.interrupt(1);
  if(mode==='expire')now=31000;
  if(mode==='topic'){
   const id=say(host,'打开便笺',2);
   host.claimApplication(id,2,1);
  }
  const sequence=mode==='topic'?3:2;
  const id=say(host,correction,sequence);
  if(mode==='late')now=31000;
  assert.deepEqual(host.claimSpelling(id,sequence,sequence-1),{});
  assert.throws(()=>host.claimSpelling(id,sequence,sequence-1),/assist_stale/);
 }
});

test('打断未完成的查找可接续同一纠字，已领取的应用不会因新的最终转写重发',()=>{
 for(const granted of [true,false]){
  const host=new VoiceControlSession();
  const first=say(host,opener,1);
  if(granted)host.claimApplication(first,1,0);
  const id=say(host,correction,2,granted?1:0,true);
  host.interrupt(1);
  assert.equal(host.spellingPrior(id),granted?undefined:'青期');
  const last=say(host,repeat,3,1,true);
  host.interrupt(2);
  assert.deepEqual(host.claimSpelling(last,3,2),granted?{}:{name:'青棋'});
  assert.throws(()=>host.claimApplication(first,1,0),/assist_stale/);
 }
 const pinned=new VoiceControlSession(),controlId=say(pinned,correction,1);
 const turn=pinned.claimNavigation({controlId,sequence:1,step:1,controls:[],app:'示例',results:[]},0);
 assert.ok(turn?.local);assert.equal(turn.finish().action,'answer');
 assert.throws(()=>pinned.claimSpelling(controlId,1,0),/assist_stale/);
});
