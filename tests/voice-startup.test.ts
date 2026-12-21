import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';
import {scheduleVoiceStartup} from '../desktop/voice-startup.js';

const path='/v1/screen-assist';
const settings={enabled:true,continuous:true,localModel:{enabled:true},revision:7};
const rooms=[{kind:'direct',roomId:'room',botId:'agent'},{kind:'assistant',roomId:'private',botId:'assistant'}];
const bots=['agent','assistant'].map(id=>({id,name:'私有名称',isAssistant:id==='assistant',binding:{kind:'xiaok-hosted'}}));
const view=(route:string)=>route===path+'/preferences'?settings:route==='/v1/teams'?{rooms}:{bots};

test('启动延迟一次准备，沿用面板优先成员，不携带成员名，退出只取消本次请求',async()=>{
 const calls:any[]=[];
 let release!:()=>void;
 const held=new Promise<void>(done=>{release=done;});
 const stop=scheduleVoiceStartup(async(route,value)=>{
  if(route!==path)return view(route);
  calls.push(value);
  if(calls.length===1)await held;
 },()=>true,1);
 try{
  assert.equal(calls.length,0);
  await wait(20);
  assert.equal(calls.length,1);
  assert.match(calls[0].id,/^[\da-f-]{36}$/u);
  assert.deepEqual(calls[0],{action:'prepareLocal',id:calls[0].id,roomId:'private',botId:'assistant',expectedRevision:7});
  stop();stop();
  assert.deepEqual(calls.slice(1),[{action:'cancelLocalPreparation',id:calls[0].id}]);
 }finally{release();stop();}
});

test('启动取消、设备忙、关闭本地优先、未授权或无候选均不触发模型，失败不重试',async()=>{
 const requests:string[]=[];
 const spawn=(mode:string)=>{
  const stop=scheduleVoiceStartup(async(route,value)=>{
   if(mode!=='cancel'&&mode!=='busy'&&route!==path){
    if(mode==='off')return {...settings,localModel:{enabled:false}};
    if(mode==='disabled')return {...settings,enabled:false};
    if(mode==='empty'&&route==='/v1/teams')return {rooms:[]};
    if(mode==='stopDuringLookup')stop();
    return view(route);
   }
   requests.push(mode);
   if(value)throw Error('connection_failed');
  },()=>mode!=='busy',1);
  return stop;
 };
 spawn('cancel')();
 const stops=['busy','off','disabled','empty','stopDuringLookup','failed'].map(spawn);
 await wait(20);
 for(const stop of stops)stop();
 assert.deepEqual(requests,['failed']);
});
