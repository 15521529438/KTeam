import {randomUUID} from 'node:crypto';
import {setTimeout as pause} from 'node:timers/promises';
import {KTeamError} from '../src/errors.js';
import {controlPlan,controlStepLimit,verifiedControlResult,type PartialControlResult} from '../src/protocol/voice-control.js';
import type {AssistText} from '../src/protocol/screen-assist.js';
import {createAssistCapture} from './assist-capture.js';
import {describeAction,verifyAction,type VoiceAction,type VoiceSurface} from './voice-controls.js';

type Capture=Pick<ReturnType<typeof createAssistCapture>,'controlList'|'observe'|'perform'|'close'>;
type Progress={sequence:number;step:number;message:string;approval?:{id:string;label:string}};
type Turn={controller:AbortController;progress:Progress;decide?:(allow:boolean)=>void};
type Input={
 sequence:number;controlId:string;previous?:AssistText&{question:string};
 guard:()=>void;revalidate:()=>Promise<void>;request:(value:Record<string,unknown>)=>Promise<unknown>;
};
const failure=(code:string)=>new KTeamError(code,409);
// IDs and image bytes change as the UI redraws. A spoken turn may act on a
// verified semantic target only once, even after navigation renumbers it.
function controlKey(control:VoiceSurface['controls'][number]){
 return JSON.stringify([control.role,control.label,control.actions]);
}
const answer=(suggestion:string):AssistText=>({suggestion,tradeoff:'',draft:''});

// A single use owner for the window picker, local tokens and pending decision.
// The renderer never receives a driver token, a process ID or an executable plan.
export class VoiceComputer{
 private choices?:Awaited<ReturnType<Capture['controlList']>>;
 private selected?:{windowId:string;identity:string};
 private turn?:Turn;
 private lifetime=new AbortController();
 constructor(private capture:Capture=createAssistCapture()){}
 get ready(){return !!this.selected&&!this.lifetime.signal.aborted;}
 get progress(){return this.turn?.progress;}
 interrupt(){
  const turn=this.turn;
  this.turn=undefined;
  turn?.controller.abort();
 }
 close(){
  this.interrupt();this.lifetime.abort();this.capture.close();
  this.choices=undefined;this.selected=undefined;
 }
 async preview(requested?:string){
  const signal=this.lifetime.signal;
  this.selected=undefined;
  if(!this.choices)this.choices=await this.capture.controlList(signal);
  const rows=this.choices;
  if(!rows.length)throw failure('assist_no_window');
  const windows=rows.map(({id,label})=>({id,label}));
  const row=rows.find(r=>requested?r.id===requested:r.frontmost);
  if(!row){
   if(requested)throw failure('assist_changed');
   return {windows,windowId:''};
  }
  const {surface,frame}=await this.capture.observe(row.id,signal);
  try{
   signal.throwIfAborted();
   this.selected={windowId:row.id,identity:surface.identity};
   return {windows,windowId:row.id,preview:{png:frame.png.toString('base64'),width:frame.width,height:frame.height}};
  }finally{frame.png.fill(0);}
 }
 decide(sequence:number,approvalId:string,allow:boolean){
  const turn=this.turn;
  if(!turn?.decide||turn.progress.sequence!==sequence||turn.progress.approval?.id!==approvalId)throw failure('assist_stale');
  turn.decide(allow);
 }
 private confirm(turn:Turn,label:string){
  const {signal}=turn.controller;
  return new Promise<boolean>(resolve=>{
   const finish=(allow:boolean)=>{
    clearTimeout(timer);signal.removeEventListener('abort',cancel);
    turn.decide=undefined;delete turn.progress.approval;
    resolve(allow);
   };
   const cancel=()=>finish(false);
   const timer=setTimeout(cancel,25000).unref();
   turn.progress.approval={id:randomUUID(),label};
   turn.decide=finish;
   signal.addEventListener('abort',cancel,{once:true});
  });
 }
 async run(input:Input):Promise<AssistText|{partial:PartialControlResult}>{
  if(!this.selected||this.turn||!this.ready)throw failure('assist_stale');
  const {windowId,identity}=this.selected;
  const {sequence,controlId,previous}=input;
  const turn:Turn={controller:new AbortController(),progress:{sequence,step:1,message:'正在查看窗口'}};
  this.turn=turn;
  const {signal}=turn.controller;
  const guard=()=>{
   if(signal.aborted||turn!==this.turn)throw failure('assist_cancelled');
   input.guard();
  };
  const results:string[]=[],used=new Set<string>();
  let pending:{before:VoiceSurface;action:VoiceAction;label:string}|undefined;
  try{
   for(let step=1;step<=controlStepLimit;step++){
    guard();
    turn.progress={sequence,step,message:pending?'正在核对操作结果':'正在查看窗口'};
    const {surface,frame,app}=await this.capture.observe(windowId,signal);
    let png:string;
    try{
     guard();
     if(surface.identity!==identity)throw failure('assist_changed');
     if(pending){
      if(!verifyAction(pending.before,pending.action,surface))throw failure('assist_effect_unknown');
      results.push(verifiedControlResult(pending.label));
      pending=undefined;
     }
     png=frame.png.toString('base64');
    }finally{frame.png.fill(0);}
    turn.progress.message=step===1?'正在理解画面':'正在核对下一步';
    const controls=surface.controls.filter(c=>!used.has(controlKey(c)));
    let response:unknown;
    try{
     response=await input.request({sequence,step,controlId,app,png,controls,results:[...results],previous});
    }catch(error){
     guard();
     // Only locally verified effects count. A failed plan never authorizes another action.
     if(results.length&&error instanceof Error&&(error.message==='assist_control_protocol'||error.message==='assist_control_provider')){
      return {partial:{verifiedSteps:results.length,issue:error.message==='assist_control_protocol'?'protocol':'provider'}};
     }
     throw error;
    }
    guard();
    const action=controlPlan.parse(response);
    if(action.action==='answer')return answer(action.text);
    const {label,confirm}=describeAction(surface,action);
    const target=surface.controls.find(c=>c.id===action.id)!;
    if(step===controlStepLimit||used.has(controlKey(target)))return answer('已停止重复操作，请核对当前窗口。');
    used.add(controlKey(target));
    if(confirm){
     turn.progress.message='等待确认';
     const allowed=await this.confirm(turn,label);
     guard();
     if(!allowed)return answer('未执行这一步，后续操作已取消。');
    }
    turn.progress.message=label;
    await input.revalidate();guard();
    pending={before:surface,action,label};
    await this.capture.perform(windowId,surface,action,signal);
    guard();
    await pause(200,undefined,{signal});
   }
   return answer('已到本轮操作上限，请查看当前窗口。');
  }catch(error){
   guard();
   if(error instanceof Error&&error.message==='assist_changed')throw failure('assist_changed');
   if(pending)throw failure('assist_effect_unknown');
   if(error instanceof Error&&error.message==='assist_control_blocked')return answer('无法唯一、安全地定位这个控件，请手动选择。');
   throw error;
  }finally{if(this.turn===turn)this.turn=undefined;}
 }
}
