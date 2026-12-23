import {useCallback,useEffect,useId,useLayoutEffect,useRef,useState,type ButtonHTMLAttributes,type Ref} from 'react';
import {flushSync} from 'react-dom';
import {ArrowLeft,Check,ChevronDown,ChevronUp,Copy,FilePenLine,Hand,LoaderCircle,Mic,Monitor,MousePointerClick,Settings2,Square,X} from 'lucide-react';
import type {AssistSettingsPage,PointAssistTarget} from '../../point-assist-access';
import {microphone} from './voice-capture';
import {voiceBarTurns,type VoiceBarState} from './voice-bar-turns';
import './voice-strip.css';

type Props={
 target:PointAssistTarget;choices?:PointAssistTarget[];choosing:boolean;choose:(roomId:string)=>void;
 settings:(page:AssistSettingsPage)=>void;screen:()=>void;autoStart?:boolean;
};
type Control={windows:{id:string;label:string}[];windowId:string;preview?:{png:string;width:number;height:number}};
type VoiceChoices={quickNavigation?:true;brief?:true;remember?:boolean;realtime?:true};
type Destination={windowOptions?:{quickNavigation:boolean;brief:boolean;realtime:boolean};resume?:boolean;followFront?:true;realtime?:string;sampled?:boolean;brief?:boolean;remember?:boolean;stamp:string;provider:string;asr:string;model:string;streaming:boolean;control?:Control};
export type Progress={sequence:number;step:number;message:string;approval?:{id:string;label:string};pulse?:true};
type Recording={
 controller:AbortController;stamp:string;id?:string;interrupt?:()=>void;
 sequence?:number;progress?:Progress;decided?:string;
};
type Stage='idle'|'checking'|'confirm'|'opening'|'live'|'stopping';
type ListenMode='current'|'draft';
type Caption={segment:string;text:string;final:boolean};
const labels={
 listening:'正在听',checking:'已暂停，正在听',speaking:'正在听',drafting:'起草中',acting:'正在查看窗口',preview:'临时草稿',ready:'继续说',unanswered:'继续说',interrupted:'已打断，请继续说',
};
function presentAction(message:string){
 const text=message.trim();
 if(!text||/^(正在|等待|已)/.test(text))return text;
 const click=/^点击「([^」]+)」$/.exec(text);
 if(click)return '正在点击 '+click[1];
 const scroll=/^向([上下])滚动/.exec(text);
 if(scroll)return '正在向'+scroll[1]+'滚动';
 const write=/^将「([^」]+)」填写为/.exec(text);
 if(write)return '正在写入'+write[1];
 const focus=/^聚焦「([^」]+)」$/.exec(text);
 if(focus)return '正在聚焦 '+focus[1];
 return text;
}
function progressLabel(progress:Progress){
 if(progress.approval)return '等待确认';
 const text=presentAction(progress.message);
 if(text)return text;
 return progress.step>6?'核对结果':'正在查看窗口';
}
function IconButton({hint,children,...props}:ButtonHTMLAttributes<HTMLButtonElement>&{hint:string}){
 return <span className="strip-icon">
  <button type="button" {...props} aria-label={hint}>{children}</button>
  <span className="strip-hint" role="tooltip">{hint}</span>
 </span>;
}
type Notice={message:string;page?:AssistSettingsPage};
function problem(error:unknown,control=false,acting=false):Notice{
 const code=String(error);
 if(/team_budget_exhausted/.test(code))return {message:'模型调用额度已用完。请切换成员或稍后重试。'};
 if(/team_paused/.test(code))return {message:'团队已暂停工作，请先恢复团队。'};
 if(/assist_unsupported/.test(code))return {message:'当前成员不支持语音协作，请换一位内置成员。'};
 if(/voice_quota_exceeded/.test(code))return {message:'语音识别服务暂时限制了请求，请稍后重试或检查服务额度。',page:'voice'};
 if(/assist_model_balance/.test(code))return {message:'模型服务商提示余额不足，请检查账户或换用其他模型。',page:'models'};
 if(/assist_model_quota/.test(code))return {message:'模型服务商提示可用额度不足，请检查账户或换用其他模型。',page:'models'};
 if(/rate_limit|too_many_requests|\b429\b/.test(code))return {message:'模型服务暂时限制了请求，请稍后再试。'};
 if(/assist_taken_over/.test(code))return {message:'你已接管窗口，后续操作已停止。'};
 if(/assist_recheck_failed/.test(code))return {message:'未能复核窗口，这一步未执行，已停止。'};
 if(/assist_effect_unknown/.test(code))return {message:'没能确认这一步是否生效，已停止，请先核对窗口。'};
 if(/assist_control_blocked/.test(code))return {message:'这一步无法安全操作，请在窗口中手动完成。'};
 if(/assist_permission/.test(code))return {message:'请检查屏幕录制和辅助功能权限。',page:'computer'};
 if(/assist_opt_in/.test(code))return {message:'要操作窗口，请在电脑操作设置中开启「窗口协作」和「语音操作当前窗口」。',page:'computer'};
 if(/assist_disabled/.test(code))return {message:'请检查电脑操作设置和成员权限。',page:'computer'};
 if(/assist_no_vision/.test(code))return {message:'请为这个成员选择支持图片的模型。',page:'models'};
 if(/assist_control_unavailable/.test(code))return {message:'看屏操作暂不可用，请检查电脑操作设置。',page:'computer'};
 if(/assist_capture_sensitive/.test(code))return {message:'窗口中检测到敏感内容，已停止看屏。请切到不含敏感信息的页面后重试。'};
 if(/assist_no_window/.test(code))return {message:'没能确定当前窗口，未执行操作。请关闭遮挡窗口的弹窗，或让要操作的窗口显示在最前面。'};
 if(/assist_capture/.test(code))return {message:'没有读到当前窗口。请检查屏幕录制权限，或切换窗口再试。',page:'computer'};
 if(/voice_asr_unconfigured|voice_call_key_required/.test(code))return {message:'请先配置语音识别。',page:'voice'};
 if(/voice_echo_unavailable/.test(code))return {message:'当前麦克风无法按所选方式处理电脑声音，请检查声音设置或更换麦克风。'};
 if(/NotAllowedError|NotReadableError|NotFoundError|voice_recorder/.test(code))return {message:'无法使用麦克风，请检查输入设备和系统麦克风权限。'};
 if(/assist_changed|assist_stale|integration_changed/.test(code))return {message:control?'窗口或设置已变化，已停止。请切到目标窗口后重新说。':'成员或设置已变化，请重新开启语音。'};
 if(/assist_preferences/.test(code))return {message:'语音选项保存失败，已停止聆听。请检查磁盘空间和写入权限。'};
 if(/assist_busy|voice_stream_busy/.test(code))return {message:'语音或窗口协作正在使用中，请稍后重试。'};
 if(/assist_expired/.test(code))return {message:'语音连接已断开，麦克风已关闭。点麦克风重新开始。'};
 if(/voice_audio_too_long|voice_transcript_too_long/.test(code))return {message:'这段话太长，请分段说，每段少于 30 秒。'};
 if(/voice_no_speech/.test(code))return {message:'没有听清，请重新说。'};
 if(/voice_/.test(code))return {message:'语音识别中断，请检查语音设置后重试。',page:'voice'};
 if(/model|assist_timeout|assist_control_protocol|assist_control_provider/.test(code))return {message:control?'模型没有返回有效结果，请检查成员的模型设置。':'未能生成草稿，请检查成员的模型设置。',page:'models'};
 return {message:control&&acting?'语音协作意外停止。如有已执行的步骤，请先检查结果。':'语音连接失败，请检查语音设置后重试。',page:'voice'};
}

const idleBars=[4,7,13,8,5,9,18,23,15,9,5,8,13,8,4];
function Wave({samples,ref}:{samples?:number[];ref:Ref<HTMLDivElement>}){
 return <div ref={ref} className="strip-wave" aria-hidden="true">
  {(samples??idleBars).map((height,index)=><i key={index} style={{height}}/>)}
 </div>;
}

function Confirm({to,select,start}:{to:Destination;select:(id:string)=>void;start:(options:VoiceChoices,hearComputer:boolean)=>void}){
 const c=to.control,selected=c?.windows.find(w=>w.id===c.windowId);
 const [preview,setPreview]=useState<'loading'|'ready'|'failed'>('loading');
 const [quick,setQuick]=useState(to.windowOptions?.quickNavigation??true),[remember,setRemember]=useState(!!to.remember);
 const operate=!!(c||to.followFront);
 const [brief,setBrief]=useState(to.windowOptions?.brief??!!to.brief),[realtime,setRealtime]=useState(!!to.realtime&&!!to.windowOptions?.realtime);
 const [hearComputer,setHearComputer]=useState(false);
 const soundSwitch=useId(),soundHint=useId();
 const allowed=!c||!!(selected&&c.preview?.png&&preview==='ready');
 return <div className="strip-detail strip-confirm">
  {c&&<>
   <label className="strip-window">操作窗口
    <select aria-label="操作窗口" value={c.windowId} onChange={e=>select(e.target.value)}>
     {!selected&&<option value="" disabled>选择要操作的窗口</option>}
     {c.windows.map(w=><option key={w.id} value={w.id}>{w.label}</option>)}
    </select>
    <ChevronDown size={14}/>
   </label>
   {c.preview&&selected&&<img className="strip-preview" src={'data:image/png;base64,'+c.preview.png}
    alt={selected.label+'的窗口预览'} onLoad={()=>setPreview('ready')} onError={()=>setPreview('failed')}/>}
   {preview==='failed'&&<p role="alert">预览加载失败，请重新选择窗口。</p>}
  </>}
  <div><strong>语音识别</strong><span>{to.asr}</span></div>
  <div><strong>{operate?'理解画面':'起草'}</strong><span>{to.model} · {to.provider}</span></div>
  <div className="strip-sound">
   <div><label htmlFor={soundSwitch}>听取电脑声音</label>
    <p id={soundHint}>仅本次。只用麦克风，开启后外放可能{operate?'触发操作':'写入草稿'}。</p>
   </div>
   <button id={soundSwitch} type="button" role="switch" aria-label="听取电脑声音" aria-describedby={soundHint} aria-checked={hearComputer}
    className={'settings-switch'+(hearComputer?' on':'')} onClick={()=>setHearComputer(value=>!value)}><span/></button>
  </div>
  {operate&&<>
   <label className="strip-option"><input type="checkbox" checked={quick} onChange={e=>setQuick(e.currentTarget.checked)}/>展开侧边栏、隐藏工具栏时不再询问</label>
   {to.realtime&&<>
    <label className="strip-option"><input type="checkbox" checked={realtime} onChange={e=>setRealtime(e.currentTarget.checked)}/>说话时就把窗口画面发给模型</label>
    <p>默认等你说完再按需发图。开启后，{to.sampled?
     <>模型可以提前看到窗口画面和变化的区域，可能更快回应。每段最多发 4 次，可能产生图片费用。</>:
     <>说话时会把语音和窗口画面持续发给 {to.provider}，可能更快回应。</>}{to.followFront&&'本机会为此成员和模型记住这项选择。'}</p>
   </>}
   <details className="strip-prefs">
    <summary>回答和窗口偏好</summary>
    <label className="strip-option"><input type="checkbox" checked={brief} onChange={e=>setBrief(e.currentTarget.checked)}/>优先简短回答</label>
    {c&&<><label className="strip-option"><input type="checkbox" checked={remember} onChange={e=>setRemember(e.currentTarget.checked)}/>在本机记住常用应用和回答偏好</label>
    <p>仅调整该成员的窗口排序和回答风格，不记住操作授权。取消勾选并开始后清除。</p></>}
   </details>
  </>}
  <div><p>{operate?(c?'只操作这个窗口。':'切到目标窗口，说「输入明天上午开会」就能填写空白输入框。')+'按需向模型发送截图和控件。每轮最多 6 步。发送、删除请手动操作。':
    '文字只留在语音条里，不查看或操作窗口。'}</p>
   <IconButton className="strip-mic" hint={c?'确认并开始看屏操作':'应用并继续聆听'} disabled={!allowed} onClick={()=>{if(allowed)start(operate?{...(quick?{quickNavigation:true}:{}),...(brief?{brief:true}:{}),
     ...(realtime?{realtime:true}:{}),...(c&&(remember||to.remember)?{remember}:{})}:{},hearComputer);}}><Check size={18}/></IconButton></div>
 </div>;
}

export function VoiceStrip({target,choices,choose,choosing,settings,screen,autoStart=false}:Props){
 const panel=window.pointAssist;
 const [stage,setStage]=useState<Stage>('idle'),[destination,setDestination]=useState<Destination>();
 const [state,setState]=useState<VoiceBarState>(),[notice,setNotice]=useState<Notice>(),[copied,setCopied]=useState('');
 const [progress,setProgress]=useState<Progress>(),[halt,setHalt]=useState('');
 const [captions,setCaptions]=useState<Caption[]>([]);
 const transcript=useRef<HTMLDivElement>(null),followEnd=useRef(true);
 const [expanded,setExpanded]=useState(true),[samples,setSamples]=useState<number[]>([]);
 const current=useRef<Recording|undefined>(undefined),ticket=useRef(0);
 const last=useRef<VoiceBarState|undefined>(undefined);
 const wave=useRef<HTMLDivElement>(null);
 const live=stage==='live',active=live||stage==='opening';
 const pending=!!state&&['drafting','acting','preview','speaking','checking'].includes(state.phase);
 const answer=state?.answer,ready=state?.phase==='ready';
 const hasOutput=!!answer||captions.length>0;
 useLayoutEffect(()=>{
  const view=transcript.current;
  const selection=window.getSelection?.();
  if(view&&followEnd.current&&(!selection||selection.isCollapsed||!view.contains(selection.anchorNode)))view.scrollTop=view.scrollHeight;
 },[captions,expanded]);
 const [frontName,setFrontName]=useState('');
 const next=useRef<{mode:ListenMode;options?:boolean;resume?:true}|undefined>(autoStart?{mode:'current'}:undefined);
 const draftOnly=!!destination&&!destination.control&&!destination.followFront;
 const windowName=destination?.followFront?(frontName||'当前窗口'):destination?.control?.windows.find(w=>w.id===destination.control?.windowId)?.label;
 const stop=useCallback((error?:Notice,restart?:typeof next.current)=>{
  next.current=restart&&{...restart,resume:true};
  const job=current.current;
  const epoch=++ticket.current;
  current.current=undefined;
  job?.controller.abort();
  const stopped=error??(job?.sequence?{message:'已停止，已发出的操作可能仍在进行，无法撤回。'}:undefined);
  setNotice(stopped);
  setHalt(stopped?.message??(job?'已停止':''));
  setDestination(undefined);setFrontName('');setProgress(undefined);setSamples([]);
  setState(last.current);
  if(!job){setStage('idle');return;}
  setStage('stopping');
  void panel.voiceBar(job.id?{action:'stop',id:job.id}:{action:'cancelBegin',stamp:job.stamp}).catch(()=>{
   if(epoch===ticket.current){
    next.current=undefined;
    const failed={message:'麦克风已关，未能确认服务已停止。'};
    setNotice(failed);setHalt(failed.message);
   }
  }).finally(()=>{if(epoch===ticket.current)setStage('idle');});
 },[panel]);
 function cancel(){
  if(stage==='confirm'&&destination)void panel.voiceBar({action:'cancelBegin',stamp:destination.stamp}).catch(()=>{});
  stop();
 }
 function dismiss(){
  next.current=undefined;
  ticket.current++;current.current?.controller.abort();current.current=undefined;
  void panel.finish(false);
 }
 useEffect(()=>{
  const leave=()=>stop();
  const hide=()=>{if(document.hidden)leave();};
  window.addEventListener('pagehide',leave);
  document.addEventListener('visibilitychange',hide);
  return ()=>{
   ticket.current++;
   const job=current.current;
   current.current=undefined;job?.controller.abort();
   if(job)void panel.voiceBar(job.id?{action:'stop',id:job.id}:{action:'cancelBegin',stamp:job.stamp}).catch(()=>{});
   window.removeEventListener('pagehide',leave);
   document.removeEventListener('visibilitychange',hide);
  };
 },[panel,stop]);
 useLayoutEffect(()=>panel.onToggle(()=>{
  if(current.current?.interrupt&&pending)current.current.interrupt();
  else if(current.current||stage==='confirm'||stage==='checking')cancel();
  else if(stage==='idle'&&!choosing)void inspect('current');
 }),[panel,stage,pending,answer,choosing,stop,destination]);
 useEffect(()=>{
  if(stage!=='idle'||choosing||!next.current)return;
  const {mode,options,resume}=next.current;
  next.current=undefined;
  void inspect(mode,undefined,options,resume);
 },[stage,choosing]);
 async function inspect(mode:ListenMode|'pinned',windowId?:string,options=false,resume=false){
  if(stage!==(windowId?'confirm':'idle')||choosing||current.current)return;
  const operate=mode!=='draft';
  const epoch=++ticket.current;
  setStage('checking');setNotice(undefined);setHalt('');setCopied('');setDestination(undefined);
  try{
   const result:Destination=await panel.voiceBar({action:'inspect',...(operate?{control:true}:{}),
    ...(windowId?{windowId}:{}),...(mode==='current'?{followFront:true}:{})});
   if(ticket.current!==epoch){
    void panel.voiceBar({action:'cancelBegin',stamp:result.stamp}).catch(()=>{});
    return;
   }
   if(!!result.followFront!==(mode==='current')||!!result.control!==(mode==='pinned')){
    void panel.voiceBar({action:'cancelBegin',stamp:result.stamp}).catch(()=>{});
    throw Error('assist_control_unavailable');
   }
   const target={...result,resume};
   setDestination(target);
   if(mode!=='pinned'&&!options){
    if(document.hidden){void panel.voiceBar({action:'cancelBegin',stamp:result.stamp}).catch(()=>{});stop();return;}
    const saved=result.windowOptions;
    await start(result.followFront?{...(saved?.quickNavigation!==false?{quickNavigation:true}:{}),
     ...((saved?.brief??result.brief)?{brief:true}:{}),...(result.realtime&&saved?.realtime?{realtime:true}:{})}:{},false,target);
   }else setStage('confirm');
  }catch(e){if(ticket.current===epoch)stop(problem(e,operate));}
 }
 async function start(options:VoiceChoices,hearComputer:boolean,destination:Destination){
  if(current.current)return;
  const control=!!(destination.control||destination.followFront);
  const job:Recording={controller:new AbortController(),stamp:destination.stamp};
  current.current=job;
  const {signal}=job.controller;
  setStage('opening');setNotice(undefined);setHalt('');
  const fail=(error:unknown)=>{if(!signal.aborted)stop(problem(error,control,job.sequence!==undefined));};
  try{
   const {id}=await panel.voiceBar({action:'begin',confirmed:true,stamp:destination.stamp,...(control?{control:true,...options}:{})});
   if(signal.aborted){await panel.voiceBar({action:'stop',id});return;}
   job.id=id;
   if(destination.control)setDestination({...destination,control:{...destination.control,preview:undefined}});
   if(document.hidden){stop();return;}
   let lastBeat=performance.now(),waiting=false,version=0;
   const show=(next?:Progress)=>{
    if(!control||signal.aborted||job.sequence===undefined)return;
    if(next&&(next.sequence!==job.sequence||next.approval&&next.approval.id===job.decided))return;
    job.progress=next;setProgress(next);
   };
   let lastPulse:{sequence:number;step:number}|undefined;
   const unsubscribe=panel.onVoiceProgress?.(event=>{
    if(event.id!==id||signal.aborted)return;
    if(event.progress.pulse){
     const {sequence,step}=event.progress;
     if(!control||sequence!==job.sequence||job.progress?.approval||(job.progress?.step??0)>step||
        lastPulse?.sequence===sequence&&lastPulse.step>=step)return;
     lastPulse={sequence,step};
     // Do not invalidate an outstanding heartbeat or replace an approval.
     if(!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
      wave.current?.animate?.([{opacity:1},{opacity:0.35},{opacity:1}],{duration:200,easing:'ease-out'});
     return;
    }
    version++;show(event.progress);
   });
   if(unsubscribe)signal.addEventListener('abort',unsubscribe,{once:true});
   const heartbeat=setInterval(()=>{
    if(performance.now()-lastBeat>=3000){fail(Error('assist_expired'));return;}
    if(waiting)return;
    waiting=true;const at=version;
    void panel.voiceBar({action:'heartbeat',id}).then(({progress:next,liveState,windowLabel}:{progress?:Progress;liveState?:string;windowLabel?:string})=>{
     if(signal.aborted)return;
     if(destination.followFront)setFrontName(windowLabel||'');
     waiting=false;lastBeat=performance.now();
     if(liveState==='fallback')setNotice({message:'已切换为说完后再按需查看窗口。'});
     if(at===version)show(next);
    },fail);
   },750);
   signal.addEventListener('abort',()=>clearInterval(heartbeat),{once:true});
   const mark=(action:string,quiet?:number,kind?:string)=>{
    if(control&&!signal.aborted&&(panel.onVoiceProgress||destination.followFront))
     void panel.voiceBar({action,id,...(quiet===undefined?{}:{quiet,kind})}).catch(error=>{if(destination.followFront&&action==='speechStart')fail(error);});
   };
   const turns=voiceBarTurns({signal,onSpeechStart:()=>mark('speechStart'),onSpeechQuiet:()=>mark('speechQuiet'),
    onSpeechEnd:(ms,kind)=>mark('speechEnd',ms,kind),streaming:destination.streaming,control:!!control,fail,
    onTranscript:(part,text,final)=>{
     if(signal.aborted)return;
     const segment=id+':'+part;
     // Local display only. Never pass prior captions into the execution lane.
     setCaptions(previous=>{
      const keep=previous.at(-1)?.segment===segment?previous.slice(0,-1):previous.slice(-49);
      return [...keep,{segment,text,final}];
     });
    },
    request:input=>panel.voiceBar({...input,id}),
    update:next=>{
     if(signal.aborted)return;
     if(control){
      if(job.sequence!==undefined&&(next.phase==='speaking'||next.phase==='interrupted')){
       setNotice({message:'已打断，已发出的操作可能仍在进行，无法撤回。'});
      }else if(next.phase==='ready'||next.phase==='acting')setNotice(undefined);
     }
     // Remove an obsolete approval in the same input event that sent the
     // hold. A heartbeat started before the pause cannot restore that UI.
     const pause=control&&job.sequence!==undefined&&(next.phase==='checking'||next.phase==='interrupted');
     job.sequence=next.sequence;job.progress=undefined;version++;
     if(next.phase==='ready')last.current=next;
     else if(control)last.current=undefined;
     const commit=()=>{setProgress(undefined);setState(next);setCopied('');};
     if(pause)flushSync(commit);else commit();
    },
   });
   job.interrupt=()=>{turns.interrupt();mark('speechCancel');};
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
   },()=>fail(Error('voice_recorder_unavailable')),control?'control':'conversation',hearComputer);
   if(signal.aborted)return;
   last.current=undefined;
   followEnd.current=true;
   if(!destination.resume)setCaptions([]);
   setSamples(idleBars.map(()=>3));setExpanded(true);setStage('live');
  }catch(e){fail(e);}
 }
 async function decide(allow:boolean){
  const job=current.current,approval=progress?.approval;
  if(!job?.id||!approval||job.progress!==progress||job.decided===approval.id)return;
  job.decided=approval.id;job.progress=undefined;setProgress(undefined);
  const sequence=job.sequence;
  try{await panel.voiceBar({action:'decide',id:job.id,sequence,approvalId:approval.id,allow});}
  catch{if(current.current===job&&job.sequence===sequence)stop({message:'未确认操作结果，请核对窗口。'});}
 }
 async function copy(){
  if(!ready||!answer)return;
  try{await panel.copyVoiceResult(answer.draft||answer.suggestion);if(state===last.current)setCopied('已复制');}
  catch{if(state===last.current)setCopied('复制失败，请选中文字后右键复制');}
 }
 const responseName=!answer?'转写':state?.control?'结果':'草稿';
 const action=active?'停止语音':stage==='checking'||stage==='confirm'?'取消开启':stage==='stopping'?'正在停止':'开启语音协作';
 const executing=live&&!draftOnly&&(!!progress||pending||state?.phase==='acting'||state?.phase==='checking');
 const status=live&&state?(progress?progressLabel(progress):state.phase==='ready'&&state.control?'已完成 · 已核对':labels[state.phase]):stage==='opening'?'正在接通':stage==='stopping'?'正在停止':stage==='checking'?'正在检查':stage==='idle'?halt:'';
 const title=draftOnly?'仅起草，不操作窗口':windowName??target.name;
 return <section className={'voice-strip'+(live?' is-live':'')} aria-label="语音协作">
  <div className="strip-head">
   <IconButton className={active?'strip-mic is-on':stage==='idle'?'strip-mic':''} hint={action} disabled={choosing||stage==='stopping'}
    onClick={()=>stage==='idle'?void inspect('current'):cancel()}>
    {active?<Square size={14} fill="currentColor"/>:stage==='checking'||stage==='stopping'?<LoaderCircle size={17}/>:stage==='confirm'?<ArrowLeft size={17}/>:<Mic size={18}/>}
   </IconButton>
   {choices&&choices.length>1&&stage==='idle'?<label className="strip-member">
    <span>{choices.find(c=>c.roomId===target.roomId)?.name??target.name}</span><ChevronDown size={14}/>
    <select disabled={choosing} aria-label="协作成员" value={target.roomId} onChange={e=>choose(e.target.value)}>
     {choices.map(c=><option key={c.roomId} value={c.roomId}>{c.name}</option>)}
    </select>
    <span className="strip-hint" role="tooltip">切换协作成员</span>
   </label>:<div className="strip-name"><strong>{!draftOnly&&windowName&&<Monitor className="strip-window-icon" size={14} aria-hidden="true"/>}<span>{title}</span></strong>{status&&<small role="status">{status}</small>}</div>}
   <Wave ref={wave} samples={live?samples:undefined}/>
   {executing&&<button type="button" className="strip-stop" aria-label="停止当前操作" onClick={()=>cancel()}>停止</button>}
   {(stage==='idle'||live&&!destination?.control)&&<IconButton className="strip-draft" aria-pressed={draftOnly}
    hint={draftOnly?'仅起草中，切回操作当前窗口':live?'当前可操作窗口，切为只起草':'只起草，不操作窗口'} disabled={choosing||live&&pending&&!draftOnly}
    onMouseDown={e=>e.preventDefault()} onClick={()=>live?stop(undefined,{mode:draftOnly?'current':'draft'}):void inspect('draft')}>{live&&!draftOnly?<MousePointerClick size={17}/>:<FilePenLine size={17}/>}</IconButton>}
   {live&&!destination?.control&&!pending&&<IconButton hint="语音选项" onMouseDown={e=>e.preventDefault()} onClick={()=>stop(undefined,{mode:draftOnly?'draft':'current',options:true})}><Settings2 size={16}/></IconButton>}
   {live&&pending&&<IconButton className="strip-interrupt" hint="打断并改口" onClick={()=>current.current?.interrupt?.()}><Hand size={17}/></IconButton>}
   {stage==='idle'&&<>
    <IconButton hint="固定窗口看屏并操作" disabled={choosing} onClick={()=>void inspect('pinned')}><MousePointerClick size={17}/></IconButton>
    <IconButton hint="选择窗口协作" disabled={choosing} onClick={screen}><Monitor size={17}/></IconButton>
   </>}
   {hasOutput&&stage!=='confirm'&&<IconButton hint={(expanded?'收起':'展开')+responseName} aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded?<ChevronUp size={16}/>:<ChevronDown size={16}/>}</IconButton>}
   <IconButton hint="关闭语音条" onClick={dismiss}><X size={17}/></IconButton>
  </div>
  {stage==='confirm'&&destination?<Confirm key={destination.control?.windowId} to={destination} select={id=>void inspect('pinned',id)} start={(o,h)=>void start(o,h,destination)}/>:<>
   {state?.phase==='unanswered'&&<div className="strip-detail strip-error" role="alert">
    {state.verifiedSteps&&`已核对 ${state.verifiedSteps} 步操作。`}
    {state.issue==='capture'?'未能读取更新后的窗口，后续操作未执行。请核对窗口后继续说。':
     state.issue==='protocol'&&!state.verifiedSteps?'没能解析模型的回复，这一步未执行。请说出窗口里显示的完整名称，或说明目标的位置。':<>
     {state.issue==='protocol'?'模型回复格式异常':'模型请求失败'}
     {state.verifiedSteps?'，本轮已停止，不会重复执行。可以继续说。':'，本轮未能取得结果。请先核对窗口，再继续说。'}
    </>}
   </div>}
   {notice&&<div className="strip-detail strip-error" role="alert">{notice.message}
    {notice.page&&<IconButton hint="打开设置" onClick={()=>notice.page&&settings(notice.page)}><Settings2 size={16}/></IconButton>}
   </div>}
   {progress&&<div className="strip-detail strip-progress" role="status">
    <p>{progress.approval?.label??progress.message}</p>
    {progress.approval&&<div>
     <IconButton hint="拒绝" onMouseDown={e=>e.preventDefault()} onClick={()=>void decide(false)}><X size={16}/></IconButton>
     <IconButton className="strip-mic" hint="允许本次" onMouseDown={e=>e.preventDefault()} onClick={()=>void decide(true)}><Check size={18}/></IconButton>
    </div>}
   </div>}
   {hasOutput&&expanded&&<div className="strip-detail strip-output">
    {!!captions.length&&<div ref={transcript} className="strip-transcript" aria-label="本次语音转写" tabIndex={0}
     onScroll={e=>{const v=e.currentTarget;followEnd.current=v.scrollHeight-v.scrollTop-v.clientHeight<4;}}>
     {captions.map(({segment,text,final},index)=><div key={segment}>
      {text}{!final&&(index<captions.length-1||!live||!pending)&&<small>未确认</small>}
     </div>)}
    </div>}
    {answer&&<div className="strip-result">
     <p>{answer.draft||answer.suggestion}</p>
     {(answer.tradeoff||answer.draft&&answer.suggestion)&&<details><summary>建议与取舍</summary>
      {answer.draft&&<p>{answer.suggestion}</p>}<p>{answer.tradeoff}</p></details>}
     <div className="strip-action"><small role="status">{copied||(state?.control?'本轮结果':ready?'已完成 · 未发送':'临时草稿 · 还在听')}</small>
      {ready&&<IconButton hint="复制结果" onMouseDown={e=>e.preventDefault()} onClick={()=>void copy()}><Copy size={15}/></IconButton>}
     </div>
    </div>}
   </div>}
  </>}
 </section>;
}
