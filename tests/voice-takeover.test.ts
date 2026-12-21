import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setImmediate as tick} from 'node:timers/promises';
import {voicePanelInput,watchVoiceInput} from '../desktop/voice-takeover.js';
import {VoiceComputer} from '../desktop/voice-computer.js';
import {voiceSurface} from '../desktop/voice-controls.js';

test('接管管道只接受明确放行，保留窗口负坐标，接管、掉线、异常帧只能终止一次',{skip:process.platform==='win32'},async t=>{
 const root=mkdtempSync(join(tmpdir(),'kteam-voice-input-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 for(const event of ['takeover','unexpected','disconnect','close']){
  const path=join(root,'monitor-'+event);
  writeFileSync(path,[
   '#!/usr/bin/env node',
   'const readline=require("node:readline");',
   'if (JSON.stringify(process.argv.slice(2))!==JSON.stringify(["--assist","takeover"])) process.exit(1);',
   'let count=0;',
   'console.log("ready");',
   'readline.createInterface({input:process.stdin}).on("line",line=>{',
   ' if(!count++ && line==="-40 12 320 36") console.log("ok");',
   event==='disconnect'?' else process.exit(1);':' else console.log("'+event+'");',
   '});'
  ].join('\n'),{mode:0o700});
  // Confirm the fresh fixture starts and exits on EOF before testing the
  // real one-second handshake and shutdown on a separate process.
  assert.equal(execFileSync(path,['--assist','takeover'],{input:'',timeout:10000,encoding:'utf8'}),'ready\n');
  let count=0;
  const watch=watchVoiceInput(path,()=>({x:-40,y:12,width:320,height:36}),()=>count++);
  try{
   await watch.check();
   assert.equal(count,0);
   if(event==='close')watch.close();
   await assert.rejects(watch.check(),/assist_taken_over/);
   await assert.rejects(watch.check(),/assist_taken_over/);
   assert.equal(count,event==='close'?0:1);
  }finally{watch.close();}
 }
});

test('只接受本轮审批浮窗的独立左键点击，收起后不回查位置，撤销、隐藏、拖动和离窗均失效',()=>{
 for(const mode of ['click','stale','hidden','outside','drag','leave','other','late']){
  const webContents=new EventEmitter();
  const window={webContents,isDestroyed:()=>false,isVisible:()=>visible,getBounds:()=>({x:-50,y:10,width:140,height})};
  let id:string|undefined=randomUUID(),visible=true,height=100;
  const input=voicePanelInput(window as unknown as Parameters<typeof voicePanelInput>[0],()=>id);
  const sent:string[]=[];
  const stop=input.panelBounds.monitor!(message=>sent.push(message));
  const mouse=(type:string,x=56,button='left')=>webContents.emit('before-mouse-event',{}, {type,button,x,y:80});
  input.approval(randomUUID());
  mouse('mouseDown');mouse('mouseUp');
  assert.deepEqual(sent,[]);
  input.approval(id);
  input.approval(id);
  mouse('mouseLeave');
  mouse('mouseDown',mode==='outside'?-1:56,mode==='other'?'right':'left');
  if(mode==='hidden')visible=false;
  if(mode==='stale')id=undefined;
  if(mode==='late')id=randomUUID();
  if(mode==='drag')mouse('mouseMove',66);
  if(mode==='leave')mouse('mouseLeave');
  mouse('mouseUp',57);
  height=42;
  mouse('mouseUp');
  stop();
  assert.equal(webContents.listenerCount('before-mouse-event'),0);
  input.approval(randomUUID());
  const expected=['approval'];
  if(mode!=='other'&&mode!=='outside')expected.push('down');
  if(mode==='click')expected.push('up');
  assert.deepEqual(sent,expected,mode);
 }
});

test('确认点击匹配信号先于派发检查，隐藏后的尺寸不能抹去点击，结束时移除监听',{skip:process.platform==='win32'},async t=>{
 const root=mkdtempSync(join(tmpdir(),'kteam-approval-input-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const path=join(root,'monitor');
 writeFileSync(path,[
  '#!/usr/bin/env node',
  'const expected=["approval","down","up","0 20 120 42"];',
  'console.log("ready");',
  'require("node:readline").createInterface({input:process.stdin}).on("line",line=>{',
  ' if(line!==expected.shift())console.log("takeover");else if(!expected.length)console.log("ok");',
  '});'
 ].join('\n'),{mode:0o700});
 const webContents=new EventEmitter();
 let height=90;
 const window={webContents,isDestroyed:()=>false,isVisible:()=>true,getBounds:()=>({x:0,y:20,width:120,height})};
 let approval:string|undefined=randomUUID();
 const input=voicePanelInput(window as unknown as Parameters<typeof voicePanelInput>[0],()=>approval);
 let taken=0;
 const watch=watchVoiceInput(path,input.panelBounds,()=>taken++);
 try{
  input.approval(approval);
  for(const type of ['mouseDown','mouseUp'])webContents.emit('before-mouse-event',{}, {type,button:'left',x:20,y:74});
  height=42;approval=undefined;
  await watch.check();
  assert.equal(taken,0);
 }finally{watch.close();}
 assert.equal(webContents.listenerCount('before-mouse-event'),0);
});

test('用户接管立即中断规划、审批和派发，已派发未核验按未知处理，后续新指令仍可工作',async()=>{
 for(const mode of ['planning','approval','dispatch','sent','verify'] as const){
  const id=randomUUID();
  let stop!:()=>void,finish!:(value:unknown)=>void;
  let sends=0,interrupts=0,closed=0;
  const panel=()=>({x:10,y:20,width:300,height:36});
  const computer=new VoiceComputer({
   async controlList(){return [{id,label:'应用',app:'应用',frontmost:true}];},
   watchInput(bounds,onTakeover){
    assert.equal(bounds,panel);
    stop=onTakeover;
    let alive=true;
    return {async check(){if(mode==='dispatch')onTakeover();},close(){if(alive){closed++;alive=false;}}};
   },
   async observe(){
    const png=Buffer.from('image');
    const bounds={x:0,y:0,width:400,height:260};
    const surface=voiceSurface('应用','窗口',bounds,[{role:'AXButton',frame:{x:5,y:3,w:90,h:30},
     enabled:true,actions:['AXPress'],label:'显示侧边栏',element_token:'single-use'}],png).surface;
    return {app:'应用',surface,frame:{png,width:64,height:40}};
   },
   async perform(_id,_s,_a,_signal,guard,_old,watch){
    await watch!.check();
    guard!();
    sends++;
    if(mode==='sent')stop();
   },
   async localReceipt(){if(mode==='verify')stop();return true;},
   close(){}
  });
  try{
   await computer.preview();
   const args={sequence:1,controlId:randomUUID(),guard(){},panelBounds:panel,localNavigation:true,
    async revalidate(){},onTakeover(){interrupts++;}};
   const result=computer.run({...args,
    notify(p){
     if(!p.approval)return;
     if(mode==='approval')stop();
     else computer.decide(1,p.approval.id,true);
    },
    async request(payload,local){
     assert.equal(payload.step,1);
     if(mode==='planning'){
      queueMicrotask(()=>stop());
      return new Promise<unknown>(resolve=>{finish=resolve;});
     }
     local!(true);
     return {action:'click',id:1};
    }});
   const sent=mode==='sent'||mode==='verify';
   await assert.rejects(result,sent?/assist_effect_unknown/:/assist_taken_over/);
   const delayed=stop;
   if(mode==='planning')finish({action:'click',id:1});
   await tick();
   assert.equal(closed,1);
   const next=await computer.run({...args,sequence:2,controlId:randomUUID(),async request(){
    delayed();
    return {action:'answer',text:'新一轮'};
   }});
   assert.deepEqual(next,{suggestion:'新一轮',tradeoff:'',draft:''});
   assert.equal(interrupts,1);
   assert.equal(sends,sent?1:0);
   assert.equal(closed,2);
  }finally{computer.close();}
 }
});
