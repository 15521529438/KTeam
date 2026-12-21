import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import sharp from 'sharp';
import {AssistDriver} from '../desktop/assist-driver.js';
import {VoiceComputer} from '../desktop/voice-computer.js';
import {voiceSurface,type VoiceSurface} from '../desktop/voice-controls.js';
import {recordControlRegions} from '../desktop/voice-region.js';

const app='窗口应用',bounds={x:0,y:0,width:320,height:200};
const choice={role:'AXRadioButton',label:'日程',enabled:true,value:'0',actions:['AXPress'],
 element_token:'test',frame:{x:20,y:20,w:50,h:24}};
const click={action:'click',id:1} as const;
const answer={action:'answer',text:'检查完成'};
async function scene(signal:AbortSignal,previous?:VoiceSurface,selected=false,region=true){
 const {width,height}=bounds;
 const png=await sharp({create:{width,height,channels:3,background:'white'}}).png().toBuffer();
 const frame={width,height,png};
 const node={...choice,value:selected?'1':'0'};
 const {surface}=voiceSurface(app,'窗口',bounds,[node],png);
 if(region)await recordControlRegions(surface,frame,bounds,signal,previous);
 return {app,surface,frame};
}

test('视觉单选须绑定候选区域并逐次批准，明确末步才可用本机回执，未知结果只复读',async()=>{
 for(const mode of ['inline','probe','missing','denied','permission','unbound','open','cancel','held'] as const){
  const id=randomUUID(),frames:Buffer[]=[],events:string[]=[];
  let approvals=0,actions=0,checks=0,probes=0,compared=0;
  const computer=new VoiceComputer({
   async controlList(){return [{id,app,label:app,frontmost:true}];},
   async observe(_id,signal,_settle,_prefetch,previous){
    if(previous)compared++;
    const result=await scene(signal,previous,!!actions,mode!=='unbound');
    frames.push(result.frame.png);
    return result;
   },
   async perform(_id,_surface,_action,_signal,dispatch,_old,_watch,receipt){
    assert.equal(approvals,1);
    assert.equal(checks,1);
    dispatch!();
    actions++;
    if(mode==='unbound'||mode==='open'){assert.equal(receipt,undefined);return;}
    assert.ok(receipt);
    if(mode!=='probe'&&mode!=='missing')receipt(44);
    if(mode==='cancel')computer.interrupt();
    if(mode==='held')computer.hold(1)();
   },
   async localReceipt(){probes++;return mode==='probe';},close(){}
  });
  try{
   await computer.preview();
   const run=computer.run({sequence:1,controlId:randomUUID(),guard(){},localNavigation:true,quickNavigation:true,
    async revalidate(){checks++;if(mode==='permission')throw Error('assist_permission');},
    metric(event){events.push(event);},
    notify({approval}){
     if(!approval)return;
     approvals++;
     computer.decide(1,approval.id,mode!=='denied');
     assert.throws(()=>computer.decide(1,approval.id,true),/assist_stale/);
    },
    async request(payload,local,claim){
     if(payload.step===1){
      await claim!({ids:[click.id]});
      local!(mode!=='open',true);
      return click;
     }
     assert.deepEqual(payload.controls,[]);
     assert.equal(payload.png,undefined);
     return answer;
    }});
   if(mode==='cancel')await assert.rejects(run,/assist_cancelled/);
   else if(mode==='permission')await assert.rejects(run,/assist_permission/);
   else await run;
   const known=mode==='inline'||mode==='probe';
   assert.equal(approvals,1);
   assert.equal(actions,mode==='denied'||mode==='permission'?0:1);
   assert.equal(compared,mode==='unbound'?0:2);
   assert.equal(probes,mode==='probe'||mode==='missing'||mode==='held'?1:0);
   assert.equal(events.filter(e=>e==='localReceipt').length,known?1:0);
   assert.equal(events.filter(e=>e==='verified').length,mode==='cancel'?0:actions);
   assert.equal(frames.length,2+compared+Number(actions&&!known&&mode!=='cancel'));
   assert.ok(frames.every(frame=>frame.every(b=>!b)));
  }finally{computer.close();}
 }
});

test('打断只复用已完成复读的空闲连接，在途读撤销并擦除，下一句重新核验，关闭时清理',async()=>{
 for(const mode of ['idle','inflight','revoked'] as const){
  let opened=0,closed=0,permissions=0,reviews=0,decisions=0,stops=0;
  const id=randomUUID(),owner={},frames:Buffer[]=[];
  const driver=new AssistDriver(async()=>{
   opened++;
   return {async close(){closed++;}};
  });
  const authorize=async()=>{
   permissions++;
   if(stops&&mode==='revoked')throw Error('assist_permission');
   return {command:'read',version:'1'};
  };
  let ended:Promise<void>|undefined;
  const computer=new VoiceComputer({
   async controlList(){return [{id,app,label:app,frontmost:true}];},
   async observe(_id,signal,_settle,_prefetch,previous){
    return driver.run(owner,signal,authorize,async(_,active)=>{
     const result=await scene(active,previous);
     frames.push(result.frame.png);
     if(previous&&++reviews===2&&mode==='inflight'){
      computer.interrupt();
      assert.equal(active.aborted,true);
     }
     return result;
    });
   },
   async checkControl(_id,signal){
    stops++;
    await driver.run(owner,signal,authorize,async()=>({frame:undefined}));
    return false;
   },
   async perform(){assert.fail('不可派发');},
   close(){ended=driver.reset();}
  });
  const input={localNavigation:true,guard(){},async revalidate(){assert.fail();}};
  try{
   await computer.preview();
   await assert.rejects(computer.run({...input,sequence:1,controlId:randomUUID(),
    notify({approval}){
     if(!approval)return;
     decisions++;
     computer.interrupt();
     assert.throws(()=>computer.decide(1,approval.id,true),/assist_stale/);
    },
    async request(_payload,local){local!(true,true);return click;}}),/assist_cancelled/);
   assert.equal(decisions,mode==='inflight'?0:1);
   assert.equal(reviews,2);
   assert.ok(frames.every(frame=>frame.every(b=>!b)));
   const stop=computer.run({...input,sequence:2,controlId:randomUUID(),question:'停',
    async request(payload){assert.deepEqual(payload.controls,[]);return answer;}});
   if(mode==='revoked')await assert.rejects(stop,/assist_permission/);
   else await stop;
   assert.equal(permissions,5);
   assert.equal(stops,1);
   assert.equal(opened,mode==='inflight'?2:1);
  }finally{computer.close();await ended;}
  assert.equal(closed,opened);
 }
});

test('快速反向操作给延迟的辅助功能树保留检查后的等待，仍需第三张独立画面',async t=>{
 let now=100,actions=0,reviews=0;
 t.mock.method(performance,'now',()=>now);
 const id=randomUUID(),samples:VoiceSurface[]=[];
 const computer=new VoiceComputer({
  async controlList(){return [{id,app,label:app,frontmost:false}];},
  async observe(_id,_signal,_settle,_prefetch,previous){
   const node={...choice,role:'AXButton',label:actions?'隐藏工具栏':'显示工具栏'};
   const png=Buffer.from(node.label);
   const {surface}=voiceSurface(app,'窗口',bounds,[node],png);
   const frameReadyAt=now;
   if(actions){
    if(reviews++)assert.equal(previous,samples.at(-1));
    samples.push(surface);
    now+=63;
   }
   return {app,frame:{png,...bounds},surface,native:true,revision:node.label,frameReadyAt};
  },
  async perform(_id,_before,_action,_signal,dispatch,_old,_watch,receipt){
   dispatch!();
   if(actions)assert.equal(reviews,3);
   actions++;
   receipt!(13);
  },
  async localReceipt(){assert.fail();},close(){}
 });
 try{
  await computer.preview(id);
  const run=computer.run({sequence:1,controlId:randomUUID(),guard(){},async revalidate(){},
   localNavigation:true,quickNavigation:true,
   async request(payload,local){
    if(payload.step===3)return answer;
    local!(payload.step===2);
    return click;
   }});
  // Even when reading the image took a full interval, do not immediately
  // dispatch the inverse while the accessibility tree can still update.
  await new Promise<void>(resolve=>setImmediate(resolve));
  assert.equal(actions,1);
  assert.equal(reviews,1);
  await run;
  assert.equal(actions,2);
  assert.equal(new Set(samples).size,3);
 }finally{computer.close();}
});

test('反向读屏只提前准备驱动，等待结束后重新核查，取消或撤权不能继续',async t=>{
 let now=100;
 t.mock.method(performance,'now',()=>now);
 for(const mode of ['ok','late','cancel','denied','changed','lateDenied']){
  const id=randomUUID(),frames:Buffer[]=[],events:string[]=[];
  const late=mode==='late'||mode==='lateDenied';
  let actions=0,approvals=0,last:VoiceSurface|undefined;
  const computer=new VoiceComputer({
   async controlList(){return [{id,app,label:app,frontmost:false}];},
   async observe(_id,_signal,_settle,_prefetch,previous){
    if(actions){
     assert.equal(previous,last);
     events.push('read');
    }
    const node={...choice,role:'AXButton',label:actions&&(!late||last)?'展开工具栏':'收起工具栏'};
    const png=Buffer.from(node.label);
    frames.push(png);
    const {surface}=voiceSurface(app,mode==='changed'&&previous?'另一窗口':'窗口',bounds,[node],png);
    if(actions)last=surface;
    return {app,frame:{png,...bounds},surface,native:true,revision:node.label,frameReadyAt:now};
   },
   async reviewAfter(windowId,signal,previous,ready){
    events.push('setup');
    now+=65;
    if(mode==='cancel')computer.interrupt();
    const gate=ready();
    // A receipt can arrive before the inverse. Driver setup takes 65 ms
    // here, longer than the short gate but less than the missing-view gate.
    if(late&&events.length===3){
     let released=false;
     void gate.then(()=>{released=true;});
     await Promise.resolve();
     assert.equal(released,false);
    }
    await gate;
    events.push('permissions');
    if(mode==='denied'||mode==='lateDenied')throw Error('assist_permission');
    return this.observe(windowId,signal,false,false,previous);
   },
   async perform(_id,_before,_action,_signal,dispatch,_old,_watch,receipt){
    dispatch!();
    actions++;
    events.push('click');
    receipt!(18);
   },
   async localReceipt(){assert.fail();},close(){}
  });
  try{
   await computer.preview(id);
   const run=computer.run({sequence:1,controlId:randomUUID(),guard(){},async revalidate(){},
    localNavigation:true,quickNavigation:!late,
    notify({approval}){if(approval){approvals++;computer.decide(1,approval.id,true);}},
    async request(payload,local){
     if(payload.step===3)return answer;
     local!(payload.step===2);
     return click;
    }});
   if(mode==='ok'||mode==='late')await run;
   else await assert.rejects(run,mode==='cancel'?/assist_cancelled/:mode==='changed'?/assist_changed/:/assist_permission/);
   const order=['click','read','setup','permissions','read','setup','permissions','read','click'];
   assert.deepEqual(events,order.slice(0,mode==='cancel'?3:mode==='denied'||mode==='lateDenied'?4:mode==='changed'?5:9));
   assert.equal(approvals,late?actions:0);
   assert.ok(frames.every(buf=>buf.every(v=>!v)));
  }finally{computer.close();}
 }
});
