import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {frontControlTarget} from '../desktop/assist-capture.js';
import {VoiceComputer} from '../desktop/voice-computer.js';
import {voiceSurface} from '../desktop/voice-controls.js';

const row={pid:23,window:16,app:'示例',bundle:'example.fixture',stamp:'process',title:'窗口',frontmost:true,
 x:0,y:0,width:640,height:480};

test('前台身份跨句可比较，应用重启、换文档和同名窗口均使上一句上下文失效',()=>{
 const {windowKey,identity}=frontControlTarget([row]);
 assert.equal(identity,voiceSurface(row.app,row.title,row,[],Buffer.from('example')).surface.identity);
 assert.equal(frontControlTarget([{...row,x:40}]).windowKey,windowKey);
 for(const patch of [{window:2},{stamp:'another'},{document:'file:///document'},{title:'新标题'}]){
  assert.notEqual(frontControlTarget([{...row,...patch}]).windowKey,windowKey);
 }
 for(const rows of [[],[row,row],[{...row,frontmost:false}],[{...row,title:undefined}],[{...row,bundle:'com.apple.Terminal'}]]){
  assert.throws(()=>frontControlTarget(rows),/assist_no_window/);
 }
 assert.throws(()=>frontControlTarget([{...row,title:'输入密码'}]),/assist_capture_sensitive/);
});

function binding(id:string){
 const {identity,windowKey}=frontControlTarget([row]);
 return {app:row.app,label:row.app,id,identity,windowKey};
}
const explicit=randomUUID();
const base={
 async controlList(){return [{id:explicit,label:row.app,app:row.app,frontmost:true}];},
 async observe(){
  const png=Buffer.from('example');
  return {app:row.app,surface:voiceSurface(row.app,row.title,row,[],png).surface,frame:{png,width:200,height:100}};
 },
 async perform(){throw Error('unexpected operation');},
 close(){}
};

test('每句重新绑定一次，完成后释放视频与控制权，绑定和空闲期间不预览或预取',async t=>{
 const log:string[]=[];
 let n=0;
 const computer=new VoiceComputer({...base,
  async controlList(){throw Error('unexpected list');},
  async observe(){throw Error('unexpected image');},
  async frontControl(){return binding(String(++n));},
  startControl:id=>log.push('start '+id),releaseControl:id=>log.push('release '+id),
  async checkControl(id){log.push('check '+id);return true;}
 });
 t.after(()=>computer.close());
 const first=await computer.followFront();
 assert.deepEqual(first,{label:row.app,identity:binding('').windowKey});
 await assert.rejects(computer.preview(),/assist_busy/);
 await computer.run({sequence:1,controlId:'control',question:'停止',localNavigation:true,
  guard(){},async revalidate(){},async request(){return {action:'answer',text:'已停止'};}});
 assert.equal(computer.ready,false);
 assert.deepEqual(await computer.followFront(),first);
 computer.interrupt();
 assert.equal(computer.ready,false);
 computer.releaseFront();
 assert.deepEqual(log,['start 1','check 1','release 1','start 2','release 2']);
});

test('旧的前台读取在打断、关闭或新一轮开始后迟到，不覆盖当前绑定',async()=>{
 for(const action of ['interrupt','close','replace'] as const){
  let resolve!:(value:ReturnType<typeof binding>)=>void,first:AbortSignal|undefined;
  const starts:string[]=[];
  const computer=new VoiceComputer({...base,
   async frontControl(signal){
    if(first)return binding('new');
    first=signal;
    return new Promise<ReturnType<typeof binding>>(done=>{resolve=done;});
   },
   startControl:id=>starts.push(id)
  });
  const late=computer.followFront();
  if(action==='replace')await computer.followFront();
  else computer[action]();
  assert.equal(first?.aborted,true);
  resolve(binding('stale'));
  await assert.rejects(late,/assist_cancelled/);
  assert.deepEqual(starts,action==='replace'?['new']:[]);
  assert.equal(computer.ready,action==='replace');
  computer.close();
 }
});

test('不从旧目标回退到后台窗口，显式选窗与自动释放互不影响',async t=>{
 let available=true;
 const released:string[]=[];
 const computer=new VoiceComputer({...base,
  async frontControl(){if(!available)throw Error('assist_no_window');return binding('one');},
  startControl(){},releaseControl:id=>released.push(id)
 });
 t.after(()=>computer.close());
 await computer.followFront();available=false;
 await assert.rejects(computer.followFront(),/assist_no_window/);
 assert.equal(computer.ready,false);
 assert.equal((await computer.preview()).windowId,explicit);
 computer.releaseFront();computer.interrupt();
 assert.equal(computer.ready,true);
 await assert.rejects(computer.followFront(),/assist_busy/);
 assert.deepEqual(released,['one']);
});
