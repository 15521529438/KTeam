import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {VoiceComputer} from '../desktop/voice-computer.js';
import {voiceSurface} from '../desktop/voice-controls.js';
import {VoiceControlSession} from '../src/service/voice-control.js';
import {pureNavigationStop} from '../src/service/spoken-navigation.js';

const stops=['请不要选择路线，保持当前界面。','别按下录制，保持现状。','先停！','请停止执行。','等一下，保持原样。','停，不要继续操作。','改一下，保持现在这样，不要再操作。','改口，请保持现状，别再执行。'];
const others=['不要点击播放，保持当前窗口吗？','请不要按下暂停，保持现状，然后继续。','转述不要关闭窗口，保持现状','停了吗？','请解释停止的意思','不要点击下一项','停，不要点下一项','请停，别继续点击。',
 '改口，保持现状，请换回上一页。','停，不要切换到下一页。请换回上一页。','“停”','点击暂停按钮'];

function fixture(){
 const id=randomUUID(),app='窗口应用';
 const counts={reads:0,checks:0};
 const computer=new VoiceComputer({
  async controlList(){return [{id,app,label:app,frontmost:true}];},
  async observe(){
   counts.reads++;
   const png=Buffer.from('frame');
   const surface=voiceSurface(app,'窗口',{x:0,y:0,width:300,height:200},[],png).surface;
   return {app,surface,frame:{png,width:300,height:200}};
  },
  async checkControl(window,signal,revision){
   counts.checks++;
   assert.equal(window,id);
   signal.throwIfAborted();
   assert.equal(revision,undefined);
   if(changed)throw Error('assist_changed');
   return false; // No prior pixel revision is requested.
  },
  async perform(){assert.fail('a stop must never dispatch');},close(){}
 });
 let changed=false;
 return {app,computer,counts,change(){changed=true;}};
}

test('纯叫停沿用主机绑定的转写和已选窗口，重绘不触发重拍，答复不可重放',async()=>{
 for(const question of stops){
  assert.ok(pureNavigationStop(question),question);
  const {computer,counts,app}=fixture();
  const host=new VoiceControlSession();
  const controlId=host.audio({action:'transcribe',id:randomUUID(),audioBase64:''},0,1).finish({text:question})!;
  const step={app,sequence:1,step:1,controlId,controls:[],results:[]};
  const events:string[]=[];
  try{
   await computer.preview();
   await computer.run({controlId,sequence:1,question,localNavigation:true,guard(){},async revalidate(){assert.fail();},
    metric(event){events.push(event);},
    async request(payload,_signal,claimImage){
     assert.deepEqual(payload,{...step,previous:undefined});
     assert.equal(claimImage,undefined);
     assert.throws(()=>host.claimNavigation({...step,controlId:randomUUID()},0),/assist_stale/);
     const claim=host.claimNavigation(step,0);
     assert.ok(claim?.local);
     return claim.finish();
    }});
   assert.throws(()=>host.claimNavigation(step,0),/assist_stale/);
   assert.deepEqual(events,['localPlan','plan']);
   assert.deepEqual(counts,{reads:1,checks:1});
  }finally{computer.close();}
 }
});

test('疑问、否定特定操作或改口换目标仍须观察，窗口改变或异常动作不能走停止捷径',async()=>{
 const {computer,counts,change}=fixture();
 const input={sequence:1,controlId:randomUUID(),localNavigation:true,guard(){},async revalidate(){assert.fail();}};
 try{
  await computer.preview();
  for(const question of others){
   assert.equal(pureNavigationStop(question),false,question);
   await computer.run({...input,question,async request(_payload,_signal,claimImage){
    assert.ok(claimImage);
    return {action:'answer',text:'需要检查当前窗口'};
   }});
  }
  assert.deepEqual(counts,{reads:1+others.length,checks:0});
  await assert.rejects(computer.run({...input,question:'停',async request(){return {action:'click',id:1};}}),/assist_invalid/);
  change();
  await assert.rejects(computer.run({...input,question:'停',async request(){assert.fail();}}),/assist_changed/);
  assert.deepEqual(counts,{reads:1+others.length,checks:2});
 }finally{computer.close();}
});
