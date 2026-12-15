import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Check,ChevronDown,ChevronUp,Copy,Hand,LoaderCircle,Mic,Monitor,Settings2,Square,X} from 'lucide-react';
import type {AssistSettingsPage,PointAssistTarget} from '../../point-assist-access';
import {microphone} from './voice-capture';
import {voiceBarTurns,type VoiceBarState} from './voice-bar-turns';
import './voice-strip.css';

type Props={
 target:PointAssistTarget;choices?:PointAssistTarget[];choosing:boolean;choose:(roomId:string)=>void;
 settings:(page:AssistSettingsPage)=>void;screen:()=>void;
};
type Destination={stamp:string;provider:string;asr:string;model:string;streaming:boolean};
type Recording={controller:AbortController;stamp:string;id?:string;interrupt?:()=>void};
type Stage='idle'|'checking'|'confirm'|'opening'|'live'|'stopping';
const labels={
 listening:'正在听',speaking:'正在听',drafting:'起草中',preview:'临时草稿',ready:'继续说',interrupted:'已打断，请继续说',
};
const caption=(label:string)=>({'aria-label':label,title:label});
function problem(error:unknown){
 const code=String(error);
 if(/voice_asr_unconfigured|voice_call_key_required/.test(code))return '请先在语音设置中配置语音识别。';
 if(/NotAllowedError|NotReadableError|NotFoundError|voice_recorder/.test(code))return '无法使用麦克风，请检查输入设备和系统麦克风权限。';
 if(/assist_changed|integration_changed/.test(code))return '成员、配置或确认状态有变化，请重新确认。';
 if(/assist_busy|voice_stream_busy/.test(code))return '语音或窗口协作正在使用中，请稍后重试。';
 if(/assist_expired/.test(code))return '语音已到时，请重新开启。';
 if(/voice_audio_too_long|voice_transcript_too_long/.test(code))return '这段话太长，请分段说，每段少于 30 秒。';
 if(/voice_no_speech/.test(code))return '没有听清，请重新说。';
 if(/voice_/.test(code))return '语音识别中断，请检查语音设置后重试。';
 if(/model|assist_timeout|assist_unsupported/.test(code))return '未能生成草稿，请检查成员的模型设置。';
 return '未能继续语音协作，请重试。';
}

const idleBars=[4,7,13,8,5,9,18,23,15,9,5,8,13,8,4];
function Wave({samples}:{samples?:number[]}){
 return <div className="strip-wave" aria-hidden="true">
  {(samples??idleBars).map((height,index)=><i key={index} style={{height}}/>)}
 </div>;
}

export function VoiceStrip({target,choices,choose,choosing,settings,screen}:Props){
 const panel=window.pointAssist;
 const [stage,setStage]=useState<Stage>('idle'),[destination,setDestination]=useState<Destination>();
 const [state,setState]=useState<VoiceBarState>(),[error,setError]=useState(''),[copied,setCopied]=useState('');
 const [expanded,setExpanded]=useState(true),[samples,setSamples]=useState<number[]>([]);
 const current=useRef<Recording|undefined>(undefined),ticket=useRef(0);
 const last=useRef<VoiceBarState|undefined>(undefined);
 const live=stage==='live',active=live||stage==='opening';
 const pending=!!state&&['drafting','preview','speaking'].includes(state.phase);
 const answer=state?.answer,ready=state?.phase==='ready';
 const stop=useCallback((message='')=>{
  const job=current.current;
  const epoch=++ticket.current;
  current.current=undefined;
  job?.controller.abort();
  setError(message);setDestination(undefined);setSamples([]);
  setState(last.current);
  if(!job){setStage('idle');return;}
  setStage('stopping');
  void panel.voiceBar(job.id?{action:'stop',id:job.id}:{action:'cancelBegin',stamp:job.stamp}).catch(()=>{
   if(epoch===ticket.current)setError('麦克风已关，未能确认服务已停止。');
  }).finally(()=>{if(epoch===ticket.current)setStage('idle');});
 },[panel]);
 function cancel(){
  if(stage==='confirm'&&destination)void panel.voiceBar({action:'cancelBegin',stamp:destination.stamp}).catch(()=>{});
  stop();
 }
 function dismiss(){
  ticket.current++;current.current?.controller.abort();current.current=undefined;
  void panel.finish(false);
 }
 useEffect(()=>{
  const leave=()=>{if(current.current)stop();};
  const hide=()=>{if(document.hidden)leave();};
  window.addEventListener('pagehide',leave);
  document.addEventListener('visibilitychange',hide);
  return ()=>{
   ticket.current++;
   const job=current.current;
   current.current=undefined;job?.controller.abort();
   if(job?.id)void panel.voiceBar({action:'stop',id:job.id}).catch(()=>{});
   window.removeEventListener('pagehide',leave);
   document.removeEventListener('visibilitychange',hide);
  };
 },[panel,stop]);
 useLayoutEffect(()=>panel.onToggle(()=>{
  if(current.current?.interrupt&&pending)current.current.interrupt();
  else if(current.current||stage==='confirm'||stage==='checking')cancel();
  else if(stage==='idle'&&!choosing){
   if(answer)setExpanded(value=>!value);
   else dismiss();
  }
 }),[panel,stage,pending,answer,choosing,stop,destination]);
 async function inspect(){
  if(stage!=='idle'||choosing||current.current)return;
  const epoch=++ticket.current;
  setStage('checking');setError('');setCopied('');
  try{
   const result=await panel.voiceBar({action:'inspect'});
   if(ticket.current!==epoch)return;
   setDestination(result);setStage('confirm');
  }catch(e){if(ticket.current===epoch)stop(problem(e));}
 }
 async function start(){
  if(stage!=='confirm'||!destination||current.current)return;
  const job:Recording={controller:new AbortController(),stamp:destination.stamp};
  current.current=job;
  const {signal}=job.controller;
  setStage('opening');setError('');
  const fail=(error:unknown)=>{if(!signal.aborted)stop(problem(error));};
  try{
   const {id}=await panel.voiceBar({action:'begin',confirmed:true,stamp:destination.stamp});
   if(signal.aborted){await panel.voiceBar({action:'stop',id});return;}
   job.id=id;
   if(document.hidden){stop();return;}
   let lastBeat=performance.now(),waiting=false;
   const heartbeat=setInterval(()=>{
    if(performance.now()-lastBeat>=3000){fail(Error('assist_expired'));return;}
    if(waiting)return;
    waiting=true;
    void panel.voiceBar({action:'heartbeat',id}).then(()=>{waiting=false;lastBeat=performance.now();},fail);
   },750);
   signal.addEventListener('abort',()=>clearInterval(heartbeat),{once:true});
   const turns=voiceBarTurns({signal,streaming:destination.streaming,fail,
    request:input=>panel.voiceBar({...input,id}),
    update:next=>{
     if(signal.aborted)return;
     if(next.phase==='ready')last.current=next;
     setState(next);setCopied('');
    },
   });
   job.interrupt=turns.interrupt;
   let at=0;
   await microphone(signal,pcm=>{
    if(performance.now()-at>=58){
     at=performance.now();
     let energy=0;
     for(const sample of pcm)energy+=sample*sample;
     const level=Math.min(24,3+Math.round(Math.sqrt(energy/pcm.length)/180));
     setSamples(prev=>[...prev.slice(1),level]);
    }
    turns.receive(pcm);
   },()=>fail(Error('voice_recorder_unavailable')));
   if(signal.aborted)return;
   last.current=undefined;
   setSamples(idleBars.map(()=>3));setExpanded(true);setStage('live');
  }catch(e){fail(e);}
 }
 async function copy(){
  if(!ready||!answer)return;
  try{await navigator.clipboard.writeText(answer.draft||answer.suggestion);if(state===last.current)setCopied('已复制');}
  catch{setCopied('请选中文字手动复制');}
 }
 const action=active?'停止语音':stage==='checking'||stage==='confirm'?'取消开启':stage==='stopping'?'正在停止':'开启语音协作';
 const status=live&&state?labels[state.phase]:stage==='opening'?'正在接通':stage==='stopping'?'正在停止':'';
 return <section className={'voice-strip'+(live?' is-live':'')} aria-label="语音协作">
  <div className="strip-head">
   <button className={'strip-mic'+(active?' is-on':'')} {...caption(action)} disabled={choosing||stage==='stopping'}
    onClick={()=>stage==='idle'?void inspect():cancel()}>
    {active?<Square size={14} fill="currentColor"/>:stage==='checking'||stage==='stopping'?<LoaderCircle size={17}/>:<Mic size={18}/>}
   </button>
   {choices&&choices.length>1&&stage==='idle'?<label className="strip-member">
    <span>{choices.find(c=>c.roomId===target.roomId)?.name??target.name}</span><ChevronDown size={14}/>
    <select disabled={choosing} aria-label="协作成员" value={target.roomId} onChange={e=>choose(e.target.value)}>
     {choices.map(c=><option key={c.roomId} value={c.roomId}>{c.name}</option>)}
    </select>
   </label>:<div className="strip-name"><strong>{target.name}</strong>{status&&<small role="status">{status}</small>}</div>}
   <Wave samples={live?samples:undefined}/>
   {live&&pending&&<button className="strip-interrupt" {...caption('打断并改口')} onClick={()=>current.current?.interrupt?.()}><Hand size={17}/></button>}
   {stage==='idle'&&<button {...caption('选择窗口协作')} disabled={choosing} onClick={screen}><Monitor size={17}/></button>}
   {answer&&stage!=='confirm'&&<button {...caption(expanded?'收起草稿':'展开草稿')} aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded?<ChevronUp size={16}/>:<ChevronDown size={16}/>}</button>}
   <button {...caption('关闭语音条')} onClick={dismiss}><X size={17}/></button>
  </div>
  {stage==='confirm'&&destination?<div className="strip-detail strip-confirm">
   <div><strong>语音识别</strong><span>{destination.asr}</span></div>
   <div><strong>起草</strong><span>{destination.model} · {destination.provider}</span></div>
   <div><p>{destination.streaming?'说话时就会提交转写片段起草，改口可能再次调用模型。':'停顿后提交本段录音，识别完再起草。'}起草可参考上一轮文字。询问当前应用时，只在本机识别应用名。不读屏、不发消息。</p>
    <button className="strip-mic" {...caption('确认并开始聆听')} onClick={()=>void start()}><Check size={18}/></button></div>
  </div>:<>
   {error&&<div className="strip-detail strip-error" role="alert">{error}
    {(/语音设置|模型设置/.test(error))&&<button {...caption('打开设置')} onClick={()=>settings(error.includes('模型')?'models':'voice')}><Settings2 size={16}/></button>}
   </div>}
   {(state?.text||answer)&&(!answer||expanded)&&<div className="strip-detail strip-output">
    {state?.text&&<div className="strip-transcript" title={state.text}>{state.text.slice(-120)}</div>}
    {answer&&<div className="strip-result">
     <p>{answer.draft||answer.suggestion}</p>
     {(answer.tradeoff||answer.draft&&answer.suggestion)&&<details><summary>建议与取舍</summary>
      {answer.draft&&<p>{answer.suggestion}</p>}<p>{answer.tradeoff}</p></details>}
     <div className="strip-action"><small role="status">{copied||(ready?'已完成 · 未发送':'临时草稿 · 还在听')}</small>
      {ready&&<button {...caption('复制结果')} onClick={()=>void copy()}><Copy size={15}/></button>}
     </div>
    </div>}
   </div>}
  </>}
 </section>;
}
