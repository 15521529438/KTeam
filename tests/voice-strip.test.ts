import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {act,createElement} from 'react';
import {build} from 'esbuild';
import {withClickDom} from './helpers/react-act-dom.js';
import {privateTempDir} from './helpers/private-temp.js';

async function loadStrip(t:TestContext){
 const folder=privateTempDir(join(process.cwd(),'node_modules/.kteam-voice-strip-'));
 t.after(()=>rmSync(folder,{force:true,recursive:true}));
 const file=join(folder,'strip.mjs');
 const output=await build({
  stdin:{resolveDir:join(process.cwd(),'desktop/renderer/src'),contents:"export {VoiceStrip} from './voice-strip';"},
  bundle:true,platform:'node',format:'esm',packages:'external',write:false,jsx:'automatic',loader:{'.css':'empty'},
  plugins:[{name:'test-microphone',setup(builder){
   builder.onResolve({filter:/voice-capture$/},()=>({path:'microphone',namespace:'test'}));
   builder.onLoad({filter:/.*/,namespace:'test'},()=>({contents:'export const microphone=(...args)=>window.capture(...args)'}));
  }}]
 });
 writeFileSync(file,output.outputFiles[0]!.contents);
 const {VoiceStrip}=await import(pathToFileURL(file).href);
 return VoiceStrip;
}
test('顶部语音条只在点选起草后直接听写，开启中可取消，拒绝后可恢复，改口与关闭可撤销',async t=>{
 const VoiceStrip=await loadStrip(t);
 const actions:string[]=[];
 let toggle!:(()=>void),opening:((result:{id:string})=>void)|undefined;
 let signal:AbortSignal|undefined,receive:((pcm:Int16Array)=>void)|undefined,attempt=0;
 await withClickDom(async dom=>{
  Object.assign(window,{
   pointAssist:{
    onToggle:(callback:()=>void)=>{toggle=callback;return ()=>{};},
    finish:async()=>actions.push('close'),
    voiceBar:async(input:any)=>{
     actions.push(input.action);
     if(input.action==='inspect')return {stamp:'consent',provider:'https://model.test',model:'model',asr:'https://speech.test',streaming:false};
     if(input.action==='begin'){
      assert.equal(input.confirmed,true);
      assert.equal(input.stamp,'consent');
      if(++attempt===1)return new Promise(resolve=>{opening=resolve;});
      return {id:'active'};
     }
     if(input.action==='cancelBegin')assert.equal(input.stamp,'consent');
     if(input.action==='stop')assert.equal(input.id,attempt===1?'late':'active');
     return {ok:true};
    },
   },
   capture:async(s:AbortSignal,feed:typeof receive,_fail:unknown,mode:string)=>{
    assert.equal(mode,'conversation');
    if(attempt===2)throw new Error('NotAllowedError');
    signal=s;receive=feed;
   }
  });
  await dom.mount(createElement(VoiceStrip,{target:{roomId:'r',name:'助理',botId:'bot'},screen:()=>actions.push('screen')}));
  assert.equal(actions.length,0);
  assert.doesNotMatch(dom.markup(),/转写|录音|草稿|<select/);
  for(const action of ['开启语音协作','只起草，不操作窗口','固定窗口看屏并操作','选择窗口协作','关闭语音条']){
   assert.ok(dom.markup().includes('role="tooltip">'+action+'<'));
  }
  await dom.click('只起草');
  assert.deepEqual(actions,['inspect','begin']);
  assert.doesNotMatch(dom.markup(),/确认并开始/);
  await act(async()=>toggle());
  assert.deepEqual(actions,['inspect','begin','cancelBegin']);
  await act(async()=>opening?.({id:'late'}));
  assert.equal(signal,undefined);
  assert.equal(actions.at(-1),'stop');
  await dom.click('只起草');
  assert.match(dom.markup(),/无法使用麦克风/);
  await dom.click('只起草');
  assert.match(dom.markup(),/仅起草，不操作窗口/);
  assert.match(dom.markup(),/aria-pressed="true"/);
  assert.match(dom.markup(),/正在听/);
  assert.match(dom.markup(),/role="tooltip">停止语音/);
  await act(async()=>{for(let i=0;i<9;i++)receive!(new Int16Array(320).fill(1500));});
  await act(async()=>toggle());
  assert.match(dom.markup(),/已打断/);
  assert.equal((signal as AbortSignal|undefined)?.aborted,false);
  await act(async()=>toggle());
  assert.equal((signal as AbortSignal|undefined)?.aborted,true);
  assert.equal(actions.includes('audio'),false);
  assert.equal(actions.includes('screen'),false);
  await dom.click('选择窗口');
  assert.equal(actions.at(-1),'screen');
  await dom.click('关闭语音条');
  assert.equal(actions.at(-1),'close');
 });
});

// The tiny click fixture has one private Element prototype per document.
function supportSelect(){
 Object.defineProperty(Object.getPrototypeOf(document.createElement('select')),'options',{get(){return this.childNodes;}});
}

function elementProps(tag:'img'|'select'|'input',label?:string){
 const queue=[document.body as HTMLElement];
 for(const item of queue){
  if(item.localName===tag&&(!label||item.parentNode?.textContent?.includes(label))){
   const props=Object.keys(item).find(key=>key.startsWith('__reactProps'));
   assert.ok(props);
   return (item as any)[props];
  }
  queue.push(...Array.from(item.childNodes) as HTMLElement[]);
 }
 assert.fail('missing '+tag);
}
async function previewEvent(event:'onLoad'|'onError'){
 await act(async()=>{elementProps('img')[event]();});
}

const target={roomId:'r',name:'同事',botId:'b'};
const destination={stamp:'stamp',model:'vision',provider:'https://image.test',asr:'https://speech.test',streaming:false,
 control:{windows:[{id:'window-1',label:'清单'}],windowId:'window-1',preview:{png:'abcd',width:400,height:320}}};

test('听取电脑声音仅影响本次麦克风，换窗、启动失败、停止和取消后均须重新开启',async t=>{
 const VoiceStrip=await loadStrip(t);
 const sessions:{mode:string;hearComputer:boolean;signal:AbortSignal}[]=[];
 const begins:unknown[]=[];
 await withClickDom(async dom=>{
  supportSelect();
  const windows=[...destination.control.windows,{id:'window-2',label:'日程'}];
  Object.assign(window,{
   pointAssist:{onToggle:()=>()=>{},voiceBar:async(input:any)=>{
    if(input.action==='inspect')return {...destination,control:input.control?
     {...destination.control,windows,windowId:input.windowId??'window-1'}:undefined};
    if(input.action==='begin'){begins.push(input);return {id:'live'};}
    return {ok:true};
   }},
   capture:async(signal:AbortSignal,_feed:unknown,_fail:unknown,mode:string,hearComputer:boolean)=>{
    sessions.push({mode,hearComputer,signal});
    if(sessions.length===1)throw Error('voice_echo_unavailable');
   }
  });
  await dom.mount(createElement(VoiceStrip,{target}));
  const off=()=>assert.match(dom.markup(),/role="switch"[^>]*aria-checked="false"/);
  const enable=async()=>{
   off();
   await dom.click('听取电脑声音');
   assert.match(dom.markup(),/role="switch"[^>]*aria-checked="true"/);
  };
  await dom.click('看屏并操作');
  assert.match(dom.markup(),/仅本次。只用麦克风，开启后外放可能触发操作/);
  await previewEvent('onLoad');await enable();
  await act(async()=>elementProps('select').onChange({target:{value:'window-2'}}));
  off();
  await dom.click('确认并开始看屏操作');
  assert.equal(begins.length,0);assert.equal(sessions.length,0);
  await previewEvent('onLoad');await enable();await dom.click('确认并开始看屏操作');
  assert.match(dom.markup(),/当前麦克风无法按所选方式处理电脑声音，请检查声音设置或更换麦克风/);
  await dom.click('看屏并操作');off();
  await previewEvent('onLoad');await dom.click('确认并开始看屏操作');
  await dom.click('停止语音');
  await dom.click('只起草');await dom.click('语音选项');await enable();
  assert.match(dom.markup(),/外放可能写入草稿/);
  assert.match(dom.markup(),/speech.test/);assert.match(dom.markup(),/image.test/);
  await dom.click('取消开启');await dom.click('只起草');await dom.click('语音选项');await enable();
  await dom.click('应用并继续聆听');await dom.click('停止语音');
  await dom.click('只起草');await dom.click('语音选项');off();
  assert.deepEqual(sessions.map(s=>[s.mode,s.hearComputer,s.signal.aborted]),[
   ['control',true,true],['control',false,true],['conversation',false,true],['conversation',false,true],
   ['conversation',true,true],['conversation',false,true],
  ]);
  const begin={action:'begin',confirmed:true,stamp:'stamp'};
  assert.deepEqual(begins,[{...begin,control:true,quickNavigation:true},{...begin,control:true,quickNavigation:true},begin,begin,begin,begin]);
 });
});

test('看屏入口展示窗口预览和去向，确认后才开麦，单次确认绑定本轮，改口和停止撤销旧按钮',async t=>{
 const VoiceStrip=await loadStrip(t);
 t.mock.timers.enable({apis:['setInterval']});
 const actions:any[]=[];
 let capture:AbortSignal|undefined,receive!:(pcm:Int16Array)=>void;
 let progress:any;
 const replies=new Map<number,(response:unknown)=>void>();
 await withClickDom(async dom=>{
  supportSelect();
  const beat=()=>act(async()=>{t.mock.timers.tick(750);});
  const say=()=>act(async()=>{
   for(let i=0;i<45;i++)receive(new Int16Array(320).fill(i<12?1500:0));
  });
  Object.assign(window,{
   pointAssist:{
    onToggle:()=>()=>{},
    voiceBar:async(input:any)=>{
     actions.push(input);
     if(input.action==='inspect')return destination;
     if(input.action==='begin')return {id:'run'};
     if(input.action==='heartbeat')return {ok:true,progress};
     if(input.action==='audio')return {text:'切换到概览'};
     if(input.action==='draft')return new Promise(resolve=>replies.set(input.sequence,resolve));
     return {ok:true};
    }
   },
   capture:async(signal:AbortSignal,feed:typeof receive,_fail:unknown,mode:string)=>{assert.equal(mode,'control');capture=signal;receive=feed;}
  });
  await dom.mount(createElement(VoiceStrip,{target}));
  assert.equal(actions.length,0);
  await dom.click('看屏并操作');
  assert.deepEqual(actions,[{action:'inspect',control:true}]);
  assert.match(dom.markup(),/清单的窗口预览/);assert.match(dom.markup(),/data:image\/png;base64,abcd/);
  assert.match(dom.markup(),/speech.test/);assert.match(dom.markup(),/image.test/);
  assert.match(dom.markup(),/6 步/);
  assert.equal(capture,undefined);
  await dom.click('确认并开始看屏操作');
  assert.equal(actions.length,1);
  await previewEvent('onLoad');
  await dom.click('确认并开始看屏操作');
  assert.deepEqual(actions.at(-1),{action:'begin',stamp:'stamp',confirmed:true,control:true,quickNavigation:true});
  assert.doesNotMatch(dom.markup(),/data:image/);
  await say();
  assert.match(dom.markup(),/正在查看窗口/);
  assert.match(dom.markup(),/清单/);
  assert.match(dom.markup(),/停止当前操作/);
  progress={sequence:1,step:1,message:'正在检查',approval:{id:'one',label:'点击概览'}};
  await beat();
  assert.match(dom.markup(),/等待确认/);assert.match(dom.markup(),/点击概览/);
  await dom.click('允许本次');
  assert.deepEqual(actions.at(-1),{action:'decide',id:'run',sequence:1,approvalId:'one',allow:true});
  await beat();
  assert.doesNotMatch(dom.markup(),/允许本次/);
  await act(async()=>replies.get(1)!({answer:{suggestion:'已显示概览',draft:'',tradeoff:''}}));
  assert.match(dom.markup(),/已显示概览/);
  assert.match(dom.markup(),/已完成 · 已核对/);
  await say();await beat();
  assert.doesNotMatch(dom.markup(),/允许本次|已显示概览/);
  progress={sequence:2,step:2,message:'正在查看第二项'};
  await beat();assert.match(dom.markup(),/正在查看第二项/);
  progress={...progress,approval:{id:'two',label:'确认翻页'}};
  await beat();await dom.click('拒绝');
  assert.deepEqual(actions.at(-1),{action:'decide',id:'run',sequence:2,approvalId:'two',allow:false});
  await act(async()=>replies.get(2)!({answer:{suggestion:'已取消',draft:'',tradeoff:''}}));
  await say();
  progress={...progress,sequence:3,approval:{id:'three',label:'不可重复'}};
  await beat();
  assert.match(dom.markup(),/不可重复/);
  await dom.click('打断并改口');await beat();
  assert.match(dom.markup(),/已发出的操作可能仍在进行，无法撤回/);
  assert.doesNotMatch(dom.markup(),/允许本次|不可重复/);
  assert.equal(actions.filter(a=>a.action==='decide').length,2);
  await say();progress={...progress,sequence:4};await beat();
  await dom.click('停止语音');
  assert.equal((capture as AbortSignal|undefined)?.aborted,true);
  assert.deepEqual(actions.at(-1),{action:'stop',id:'run'});
  await act(async()=>replies.get(4)!({answer:{suggestion:'过时结果',draft:'',tradeoff:''}}));
  assert.doesNotMatch(dom.markup(),/允许本次|不可重复|过时结果/);
  assert.match(dom.markup(),/已停止，已发出的操作可能仍在进行，无法撤回/);
 });
});

test('看屏执行时展示具体动作、完成后标明已核对，停止按钮走原有取消路径并留下停止原因',async t=>{
 const VoiceStrip=await loadStrip(t);
 t.mock.timers.enable({apis:['setInterval']});
 const actions:any[]=[];
 let receive!:(pcm:Int16Array)=>void,progress:any,capture:AbortSignal|undefined;
 const replies=new Map<number,(response:unknown)=>void>();
 await withClickDom(async dom=>{
  supportSelect();
  const beat=()=>act(async()=>{t.mock.timers.tick(750);});
  const say=()=>act(async()=>{
   for(let i=0;i<45;i++)receive(new Int16Array(320).fill(i<12?1500:0));
  });
  Object.assign(window,{
   pointAssist:{
    onToggle:()=>()=>{},
    voiceBar:async(input:any)=>{
     actions.push(input);
     if(input.action==='inspect')return destination;
     if(input.action==='begin')return {id:'run'};
     if(input.action==='heartbeat')return {ok:true,progress};
     if(input.action==='audio')return {text:'打开计算器'};
     if(input.action==='draft')return new Promise(resolve=>replies.set(input.sequence,resolve));
     return {ok:true};
    }
   },
   capture:async(signal:AbortSignal,feed:typeof receive)=>{capture=signal;receive=feed;}
  });
  await dom.mount(createElement(VoiceStrip,{target}));
  await dom.click('看屏并操作');await previewEvent('onLoad');await dom.click('确认并开始看屏操作');
  await say();
  assert.match(dom.markup(),/清单/);
  assert.match(dom.markup(),/停止当前操作/);
  assert.match(dom.markup(),/>停止</);
  progress={sequence:1,step:1,message:'正在启动应用'};
  await beat();
  assert.match(dom.markup(),/正在启动应用/);
  progress={sequence:1,step:1,message:'点击「计算器」'};
  await beat();
  assert.match(dom.markup(),/正在点击 计算器/);
  assert.match(dom.markup(),/清单/);
  progress={sequence:1,step:2,message:'向下滚动「内容」'};
  await beat();
  assert.match(dom.markup(),/正在向下滚动/);
  progress={sequence:1,step:3,message:'将「输入框」填写为「明天开会」'};
  await beat();
  assert.match(dom.markup(),/正在写入输入框/);
  await act(async()=>replies.get(1)!({answer:{suggestion:'已打开计算器',draft:'',tradeoff:''}}));
  assert.match(dom.markup(),/已完成 · 已核对/);
  assert.doesNotMatch(dom.markup(),/停止当前操作/);
  await say();
  progress={sequence:2,step:1,message:'正在查看窗口'};
  await beat();
  assert.match(dom.markup(),/正在查看窗口/);
  assert.match(dom.markup(),/停止当前操作/);
  await dom.click('停止当前操作');
  assert.equal((capture as AbortSignal|undefined)?.aborted,true);
  assert.deepEqual(actions.at(-1),{action:'stop',id:'run'});
  assert.match(dom.markup(),/已停止，已发出的操作可能仍在进行，无法撤回/);
  assert.doesNotMatch(dom.markup(),/停止当前操作|已完成 · 已核对/);
  await act(async()=>replies.get(2)!({answer:{suggestion:'过时结果',draft:'',tradeoff:''}}));
  assert.doesNotMatch(dom.markup(),/过时结果/);
 });
});

test('没有可确认的预览时不开始操作，检查中取消后丢弃迟到的窗口，权限错误可跳转',async t=>{
 const VoiceStrip=await loadStrip(t);
 let resolve!:(value:unknown)=>void,attempt=0;
 const actions:string[]=[];
 await withClickDom(async dom=>{
  supportSelect();
  Object.assign(window,{pointAssist:{onToggle:()=>()=>{},voiceBar:async({action}:{action:string})=>{
   actions.push(action);
   if(action!=='inspect')return {ok:true};
   if(++attempt===1)return new Promise(r=>{resolve=r;});
   if(attempt===2)return {...destination,control:{...destination.control,windowId:'',preview:undefined}};
   if(attempt===3)return destination;
   if(attempt===4)throw Error('assist_control_blocked');
   if(attempt===5)throw Error('assist_effect_unknown');
   throw Error('assist_permission');
  }}});
  await dom.mount(createElement(VoiceStrip,{target,settings:(page:string)=>actions.push(page)}));
  await dom.click('看屏并操作');await dom.click('取消开启');
  await act(async()=>resolve(destination));
  assert.deepEqual(actions,['inspect','cancelBegin']);
  assert.doesNotMatch(dom.markup(),/清单|允许本次|确认并开始/);
  await dom.click('看屏并操作');
  assert.match(dom.markup(),/选择要操作的窗口/);
  await dom.click('确认并开始看屏操作');
  assert.equal(actions.includes('begin'),false);
  await dom.click('取消开启');await dom.click('看屏并操作');
  await previewEvent('onError');
  assert.match(dom.markup(),/预览加载失败/);
  await dom.click('确认并开始看屏操作');assert.equal(actions.includes('begin'),false);
  await dom.click('取消开启');await dom.click('看屏并操作');
  assert.match(dom.markup(),/这一步无法安全操作/);
  await dom.click('看屏并操作');
  assert.match(dom.markup(),/没能确认这一步是否生效，已停止，请先核对窗口。/);
  await dom.click('看屏并操作');
  assert.match(dom.markup(),/屏幕录制和辅助功能/);
  await dom.click('打开设置');
  assert.equal(actions.at(-1),'computer');
 });
});

test('看屏模型异常时清空旧答案与审批，继续收音到下一句成功，其他错误仍关闭麦克风',async t=>{
 const VoiceStrip=await loadStrip(t);
 let signal!:AbortSignal,receive!:(pcm:Int16Array)=>void;
 const calls:string[]=[];
 await withClickDom(async dom=>{
  supportSelect();
  const say=()=>act(async()=>{
   for(let i=0;i<45;i++)receive(new Int16Array(320).fill(i<12?1500:0));
  });
  Object.assign(window,{
   pointAssist:{onToggle:()=>()=>{},copyVoiceResult:async(value:string)=>{
    if(value==='原来的回答')throw Error('desktop_sender_forbidden');
    calls.push('copy '+value);
   },voiceBar:async({action,sequence}:{action:string;sequence:number})=>{
    calls.push(action);
    if(action==='inspect')return destination;
    if(action==='begin')return {id:'current'};
    if(action==='audio')return {text:'窗口里有什么'};
    if(action==='draft'){
     if(sequence===2)throw Error('assist_control_protocol');
     if(sequence===3)throw Error('assist_control_provider');
     if(sequence===4||sequence===5)return {ok:true,partial:{verifiedSteps:sequence-3,issue:sequence===4?'protocol':'provider'}};
     if(sequence===6)return {ok:true,partial:{verifiedSteps:1,issue:'capture'}};
     if(sequence===8)throw Error('assist_effect_unknown');
     return {answer:{suggestion:sequence===1?'原来的回答':'新的回答',tradeoff:'',draft:''}};
    }
    return {ok:true};
   }},
   capture:async(s:AbortSignal,feed:typeof receive)=>{signal=s;receive=feed;}
  });
  await dom.mount(createElement(VoiceStrip,{target}));
  await dom.click('看屏并操作');await previewEvent('onLoad');await dom.click('确认并开始看屏操作');
  await say();assert.match(dom.markup(),/原来的回答/);
  await dom.click('复制结果');assert.match(dom.markup(),/复制失败/);
  for(const message of [/没能解析模型的回复，这一步未执行。请说出窗口里显示的完整名称/,/模型请求失败，本轮未能取得结果。请先核对窗口，再继续说/]){
   await say();
   assert.match(dom.markup(),message);
   assert.doesNotMatch(dom.markup(),/原来的回答|复制结果|本轮结果|已完成|允许本次/);
   assert.equal(signal.aborted,false);
  }
  for(const [index,message] of [/模型回复格式异常/,/模型请求失败/].entries()){
   await say();
   assert.ok(dom.markup().includes(`已核对 ${index+1} 步操作。`));
   assert.match(dom.markup(),message);
   assert.match(dom.markup(),/本轮已停止，不会重复执行。可以继续说/);
   assert.doesNotMatch(dom.markup(),/本轮未能取得结果|复制结果|本轮结果|已完成|允许本次/);
   assert.equal(signal.aborted,false);
  }
  await say();
  assert.match(dom.markup(),/已核对 1 步操作。/);
  assert.match(dom.markup(),/未能读取更新后的窗口，后续操作未执行/);
  assert.doesNotMatch(dom.markup(),/模型请求失败|模型回复格式异常|复制结果|已完成|允许本次/);
  assert.equal(signal.aborted,false);
  await say();
  assert.match(dom.markup(),/新的回答/);assert.match(dom.markup(),/复制结果/);
  await dom.click('复制结果');assert.equal(calls.at(-1),'copy 新的回答');
  assert.match(dom.markup(),/已复制/);
  assert.match(dom.markup(),/已完成 · 已核对/);
  assert.doesNotMatch(dom.markup(),/本轮未能取得结果|已核对 \d+ 步/);
  assert.equal(calls.filter(action=>action==='draft').length,7);
  assert.equal(calls.filter(action=>action==='accept').length,2);
  assert.equal(calls.filter(action=>action==='begin').length,1);
  await say();
  assert.equal(signal.aborted,true);assert.equal(calls.at(-1),'stop');
  assert.match(dom.markup(),/没能确认这一步是否生效/);
 });
});

test('转写按段保留全文，空终稿和新起音不抹去旧字，修订替换原行且不重放',async t=>{
 const VoiceStrip=await loadStrip(t);
 const first='保留开头'+('很长的内容'.repeat(30))+'末尾';
 const questions:string[]=[];
 let receive!:(pcm:Int16Array)=>void,segment=0,partial='';
 await withClickDom(async dom=>{
  supportSelect();
  const feed=async(count:number,volume:number)=>act(async()=>{
   for(let i=0;i<count;i++)receive(new Int16Array(320).fill(volume));
  });
  Object.assign(window,{
   pointAssist:{onToggle:()=>()=>{},voiceBar:async(input:any)=>{
    if(input.action==='inspect')return {...destination,streaming:true};
    if(input.action==='begin')return {id:'live'};
    if(input.action==='audio'){
     if(input.packet.action==='start')return {id:String(++segment)};
     if(input.packet.action==='finish')return {text:segment===1?'':'新的终稿'};
     return {text:partial};
    }
    if(input.action==='draft'){
     questions.push(input.question);
     return {answer:{draft:'',suggestion:'新的回答',tradeoff:''}};
    }
    return {ok:true};
   }},
   capture:async(_signal:AbortSignal,feed:typeof receive)=>{receive=feed;}
  });
  const open=async()=>{
   await dom.click('看屏并操作');await previewEvent('onLoad');await dom.click('确认并开始看屏操作');
  };
  await dom.mount(createElement(VoiceStrip,{target}));await open();
  partial=first;
  await feed(16,1200);await feed(74,0);
  assert.ok(dom.markup().includes(first));assert.match(dom.markup(),/未确认/);
  assert.deepEqual(questions,[]);
  partial='';await feed(10,1200);assert.ok(dom.markup().includes(first));
  partial='临时片段';await feed(10,1200);assert.match(dom.markup(),/临时片段/);
  await feed(80,0);assert.doesNotMatch(dom.markup(),/临时片段/);
  assert.equal(dom.markup().split(first).length,2);assert.match(dom.markup(),/新的终稿/);
  assert.deepEqual(questions,['新的终稿']);
  await dom.click('收起结果');assert.doesNotMatch(dom.markup(),/保留开头/);
  await dom.click('展开结果');await dom.click('停止语音');assert.ok(dom.markup().includes(first));
  await open();assert.doesNotMatch(dom.markup(),/保留开头|新的终稿|新的回答/);
  await dom.click('停止语音');
 });
});

test('插话在当前音频帧暂停派发并移除旧批准，不等心跳、暂停回执或转写',async t=>{
 const VoiceStrip=await loadStrip(t);
 t.mock.timers.enable({apis:['setInterval']});
 let receive!:(pcm:Int16Array)=>void,stale!:(result:unknown)=>void;
 const calls:string[]=[];
 const pending={sequence:1,step:1,message:'待审',approval:{id:'one',label:'点击旧目标'}};
 await withClickDom(async dom=>{
  supportSelect();
  let beat=0;
  Object.assign(window,{
   pointAssist:{
    onToggle:()=>()=>{},
    voiceBar:async(input:any)=>{
     calls.push(input.action);
     if(input.action==='inspect')return destination;
     if(input.action==='begin')return {id:'run'};
     if(input.action==='heartbeat')return ++beat===1?{ok:true,progress:pending}:new Promise(resolve=>{stale=resolve;});
     if(input.action==='audio')return {text:'切换到概览'};
     if(input.action==='draft'||input.action==='hold')return new Promise(()=>{});
     return {ok:true};
    }
   },
   capture:async(_signal:AbortSignal,feed:typeof receive)=>{receive=feed;}
  });
  await dom.mount(createElement(VoiceStrip,{target}));
  await dom.click('看屏并操作');await previewEvent('onLoad');await dom.click('确认并开始看屏操作');
  await act(async()=>{for(let i=0;i<45;i++)receive(new Int16Array(320).fill(i<12?1400:0));});
  await act(async()=>{t.mock.timers.tick(750);});
  assert.match(dom.markup(),/允许本次/);
  await act(async()=>{t.mock.timers.tick(750);});
  await act(async()=>{
   for(let j=0;j<14;j++){
    receive(Int16Array.from({length:320},(_,i)=>{
     const sec=(320*j+i)/16000,phase=2*Math.PI*(165*sec+280*sec*sec);
     return 1600*(Math.sin(phase)+.3*Math.sin(2*phase));
    }));
    if(calls.at(-1)==='hold'){
     assert.match(dom.markup(),/已暂停/);
     assert.doesNotMatch(dom.markup(),/允许本次|旧目标/);
     break;
    }
   }
   assert.equal(calls.at(-1),'hold');
   stale({ok:true,progress:pending});
  });
  assert.doesNotMatch(dom.markup(),/允许本次|旧目标/);
  assert.equal(calls.filter(a=>a==='hold').length,1);assert.ok(!calls.includes('decide'));
  await dom.click('停止语音');
 });
});

test('唤起即听并跟随前台，未说话不选窗，默认简单导航，查看选项先停麦，外放与边说边看须主动开启',async t=>{
 const VoiceStrip=await loadStrip(t);
 await withClickDom(async dom=>{
  const actions:any[]=[],recordings:AbortSignal[]=[];
  let toggle!:()=>void;
  Object.assign(window,{
   pointAssist:{
    onToggle:(listener:()=>void)=>{toggle=listener;return ()=>{};},
    voiceBar:async(input:any)=>{
     actions.push(input);
     if(input.action==='inspect')return {...destination,control:undefined,followFront:true,sampled:true,realtime:'vision'};
     if(input.action==='begin')return {id:'bar'};
     return {ok:true};
    },
   },
   capture:async(signal:AbortSignal,_feed:unknown,_fail:unknown,mode:string,hear:boolean)=>{
    assert.equal(mode,'control');assert.equal(hear,false);recordings.push(signal);
   }
  });
  await dom.mount(createElement(VoiceStrip,{target,autoStart:true}));
  assert.deepEqual(actions,[{action:'inspect',control:true,followFront:true},
   {action:'begin',confirmed:true,control:true,stamp:'stamp',quickNavigation:true}]);
  assert.equal(recordings.length,1);
  assert.match(dom.markup(),/当前窗口.*正在听/);
  assert.doesNotMatch(dom.markup(),/选择窗口|aria-label="操作窗口"|确认并开始|<select|<img|可逆导航|实时看屏/);
  await dom.click('语音选项');
  assert.ok(recordings[0]!.aborted);
  assert.match(dom.markup(),/说话时就把窗口画面发给模型.*等你说完再按需发图/);
  assert.doesNotMatch(dom.markup(),/操作窗口|<select|可逆导航|实时看屏/);
  await dom.click('应用并继续聆听');
  assert.equal(recordings.length,2);
  assert.deepEqual(actions.at(-1),{action:'begin',confirmed:true,control:true,stamp:'stamp',quickNavigation:true});
  await act(async()=>toggle());
  assert.ok(recordings[1]!.aborted);
  await act(async()=>toggle());
  assert.equal(recordings.length,3);
  await dom.click('停止语音');
  assert.ok(recordings.every(r=>r.aborted));
 });
});

test('当前窗口选项重新打开时还原，切回操作和重建沿用，取消的改动及听电脑声音不沿用',async t=>{
 const VoiceStrip=await loadStrip(t);
 await withClickDom(async dom=>{
  const starts:any[]=[],heard:boolean[]=[];
  const saved={quickNavigation:false,realtime:true,brief:true};
  let restored=false,available=true;
  Object.assign(window,{
   pointAssist:{onToggle:()=>()=>{},voiceBar:async(input:any)=>{
    if(input.action==='inspect')return {...destination,control:undefined,followFront:input.followFront,
     realtime:available?'vision':undefined,windowOptions:input.followFront&&restored?saved:undefined};
    if(input.action==='begin'){starts.push(input);return {id:'run-'+starts.length};}
    return {ok:true};
   }},
   capture:async(_signal:AbortSignal,_feed:unknown,_fail:unknown,_mode:string,hear:boolean)=>{heard.push(hear);}
  });
  const option=(label:string)=>elementProps('input',label);
  const change=async(label:string,checked:boolean)=>act(async()=>option(label).onChange({currentTarget:{checked}}));
  const quick='展开侧边栏',realtime='说话时就把窗口画面发给模型',brief='优先简短回答';
  const expected={action:'begin',confirmed:true,control:true,stamp:'stamp',brief:true,realtime:true};
  const start=()=>dom.mount(createElement(VoiceStrip,{target,autoStart:true}));
  await start();
  await dom.click('语音选项');
  assert.deepEqual([quick,realtime,brief].map(key=>option(key).checked),[true,false,false]);
  await change(quick,false);await change(realtime,true);await change(brief,true);
  await dom.click('听取电脑声音');
  await dom.click('应用并继续聆听');
  assert.deepEqual(starts.at(-1),expected);
  assert.deepEqual(heard,[false,true]);
  restored=true;
  await dom.click('语音选项');
  assert.deepEqual([quick,realtime,brief].map(key=>option(key).checked),[false,true,true]);
  assert.match(dom.markup(),/role="switch"[^>]*aria-checked="false"/);
  await change(realtime,false);await change(brief,false);
  await dom.click('取消开启');
  assert.equal(starts.length,2);
  await dom.click('开启语音协作');
  assert.deepEqual(starts.at(-1),expected);
  await dom.click('只起草');
  assert.deepEqual(starts.at(-1),{action:'begin',confirmed:true,stamp:'stamp'});
  await dom.click('切回操作当前窗口');
  assert.deepEqual(starts.at(-1),expected);
  await dom.click('停止语音');await start();
  assert.deepEqual(starts.at(-1),expected);
  assert.deepEqual(heard,[false,true,false,false,false,false]);
  await dom.click('停止语音');
  available=false;
  await start();
  assert.deepEqual(starts.at(-1),{action:'begin',confirmed:true,control:true,stamp:'stamp',brief:true});
  await dom.click('语音选项');
  assert.doesNotMatch(dom.markup(),/说话时就把窗口画面发给模型/);
 });
});

test('起草默认关闭，点一次切换并等待旧会话停止；失败、隐藏和重新唤起均不沿用起草',async t=>{
 const VoiceStrip=await loadStrip(t);
 await withClickDom(async dom=>{
  let release!:()=>void,fail=false;
  const events=new EventTarget();
  const sessions:{mode:string;signal:AbortSignal}[]=[],calls:any[]=[];
  Object.assign(window,{
   addEventListener:events.addEventListener.bind(events),removeEventListener:events.removeEventListener.bind(events),
   pointAssist:{onToggle:()=>()=>{},voiceBar:async(input:any)=>{
    calls.push(input);
    if(input.action==='inspect')return {...destination,control:undefined,followFront:input.followFront};
    if(input.action==='begin')return {id:'live'};
    if(input.action==='stop'){
     if(fail)throw Error('assist_busy');
     await new Promise<void>(r=>{release=r;});
    }
    return {ok:true};
   }},
   capture:async(signal:AbortSignal,_feed:unknown,_fail:unknown,mode:string,hear:boolean)=>{
    assert.equal(hear,false);
    assert.ok(sessions.every(s=>s.signal.aborted));
    sessions.push({signal,mode});
   }
  });
  await dom.mount(createElement(VoiceStrip,{target,autoStart:true}));
  assert.match(dom.markup(),/aria-pressed="false"/);
  await dom.click('只起草');
  assert.ok(sessions[0]!.signal.aborted);
  assert.equal(calls.at(-1).action,'stop');
  await act(async()=>release());
  assert.match(dom.markup(),/aria-pressed="true"/);
  assert.deepEqual(calls.slice(-2),[{action:'inspect'},{action:'begin',confirmed:true,stamp:'stamp'}]);
  assert.doesNotMatch(dom.markup(),/确认并开始|转写片段|再次调用模型/);
  await dom.click('切回操作当前窗口');
  await act(async()=>release());
  assert.match(dom.markup(),/当前窗口.*正在听.*aria-pressed="false"/);
  assert.deepEqual(calls.slice(-2),[{action:'inspect',control:true,followFront:true},
   {action:'begin',confirmed:true,control:true,stamp:'stamp',quickNavigation:true}]);
  fail=true;
  await dom.click('只起草');
  assert.match(dom.markup(),/未能确认服务已停止/);
  assert.equal(calls.at(-1).action,'stop');
  fail=false;
  await dom.click('只起草');
  await dom.click('切回操作当前窗口');
  await act(async()=>{events.dispatchEvent(new Event('pagehide'));release();});
  assert.equal(calls.at(-1).action,'stop');
  assert.equal(sessions.length,4);
  await dom.click('开启语音协作');
  assert.deepEqual(sessions.map(s=>s.mode),['control','conversation','control','conversation','control']);
  await dom.click('停止语音');
  await act(async()=>release());
 });
});

test('切换起草和调整选项保留本次转写，新的收音不复用之前的片段或操作',async t=>{
 const VoiceStrip=await loadStrip(t);
 await withClickDom(async dom=>{
  let receive!:(pcm:Int16Array)=>void,opened=0;
  const questions:string[]=[];
  Object.assign(window,{
   pointAssist:{onToggle:()=>()=>{},voiceBar:async(input:any)=>{
    if(input.action==='inspect')return {...destination,control:undefined,followFront:input.followFront};
    if(input.action==='begin')return {id:'run-'+(++opened)};
    if(input.action==='audio')return {text:questions.length?'第二句':'第一句'};
    if(input.action==='draft'){
     questions.push(input.question);
     return {answer:{draft:'',suggestion:'本轮完成',tradeoff:''}};
    }
    return {ok:true};
   }},
   capture:async(_signal:AbortSignal,feed:typeof receive)=>{receive=feed;}
  });
  const say=async()=>act(async()=>{
   for(let i=0;i<100;i++)receive(new Int16Array(320).fill(i<15?1400:0));
  });
  await dom.mount(createElement(VoiceStrip,{target,autoStart:true}));
  await say();
  assert.match(dom.markup(),/第一句/);
  await dom.click('只起草');await dom.click('切回操作当前窗口');
  await dom.click('语音选项');await dom.click('应用并继续聆听');
  assert.match(dom.markup(),/第一句/);
  await say();
  assert.match(dom.markup(),/第一句.*第二句/);
  assert.deepEqual(questions,['第一句','第二句']);
  await dom.click('停止语音');await dom.click('开启语音');
  assert.doesNotMatch(dom.markup(),/第一句|第二句/);
  await dom.click('停止语音');
 });
});

test('唤起后的授权检查可取消，窗口权限不足时提示设置而不偷换为起草，启动错误不声称已执行',async t=>{
 const VoiceStrip=await loadStrip(t);
 await withClickDom(async dom=>{
  const calls:string[]=[];
  let resolve!:(v:unknown)=>void,step=0;
  Object.assign(window,{
   pointAssist:{onToggle:()=>()=>{},voiceBar:async(input:any)=>{
    calls.push(input.action);
    if(input.action==='inspect'){
     if(++step===1)return new Promise(r=>{resolve=r;});
     if(step===2)throw Error('assist_opt_in');
     if(step===3)return {...destination,control:undefined};
     if(step===4)throw Error('team_budget_exhausted');
     if(step===5)throw Error('voice_quota_exceeded');
     if(step===6)throw Error('assist_model_rate_limit');
     if(step===7)throw Error('assist_model_balance');
     throw Error('assist_unavailable');
    }
    if(input.action==='begin'){
     assert.equal(input.control,undefined);
     assert.equal(input.quickNavigation,undefined);
     return {id:'voice'};
    }
    return {ok:true};
   }},
   capture:async(_signal:AbortSignal,_feed:unknown,_fail:unknown,mode:string)=>{calls.push(mode);}
  });
  await dom.mount(createElement(VoiceStrip,{target,autoStart:true}));
  await dom.click('取消开启');
  await act(async()=>resolve({...destination,control:undefined,followFront:true}));
  assert.deepEqual(calls,['inspect','cancelBegin']);
  await dom.click('开启语音');
  assert.match(dom.markup(),/语音操作当前窗口.*打开设置/);
  assert.deepEqual(calls,['inspect','cancelBegin','inspect']);
  assert.match(dom.markup(),/aria-pressed="false"/);
  await dom.click('只起草');
  assert.equal(calls.at(-1),'conversation');
  await dom.click('停止语音');
  await dom.click('开启语音');
  assert.match(dom.markup(),/额度已用完/);
  await dom.click('开启语音');
  assert.match(dom.markup(),/语音识别服务暂时限制/);
  await dom.click('开启语音');
  assert.match(dom.markup(),/模型服务暂时限制/);
  assert.doesNotMatch(dom.markup(),/余额不足/);
  await dom.click('开启语音');
  assert.match(dom.markup(),/模型服务商提示余额不足/);
  await dom.click('开启语音');
  assert.match(dom.markup(),/语音连接失败/);
  assert.doesNotMatch(dom.markup(),/操作中断|核对窗口中的操作结果/);
  assert.equal(calls.filter(c=>c==='begin').length,1);
 });
});
