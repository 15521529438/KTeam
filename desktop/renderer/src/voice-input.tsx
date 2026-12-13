import {useEffect,useRef,useState,useSyncExternalStore} from 'react';
import {Mic,Square,LoaderCircle,Check} from 'lucide-react';
import {api,explain} from './api';
import {clientPlatform} from './platform';
import {microphone,utterance} from './voice-capture';
import {PauseDetector} from './voice-audio';
import {createVoiceAvailability} from './voice-availability';

const availability=createVoiceAvailability(window,async()=>(await api.integrationSettings()).settings.voice.asrEnabled===true);
const mac=clientPlatform()==='mac';
export const voiceShortcut=mac?'⌘ ⇧ M':'Ctrl + Shift + M';
type Handlers={onText:(text:string)=>void;onPreview?:(text:string|null)=>void;disabled:boolean;onConfigure?:()=>void};
type Phase='idle'|'starting'|'listening'|'finishing'|'done';

export function VoiceInput(props:Handlers){
 const enabled=useSyncExternalStore(availability.subscribe,availability.getSnapshot,availability.getSnapshot);
 const [phase,setPhase]=useState<Phase>('idle'),[error,setError]=useState('');
 const callbacks=useRef(props);callbacks.current=props;
 const button=useRef<HTMLButtonElement>(null);
 const active=useRef<{cancel:()=>void;finish:()=>void}|null>(null);
 const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const toggle=useRef<()=>void>(()=>{});
 const composer=!!props.onPreview;
 useEffect(()=>{
  if(!composer||!['starting','listening','finishing'].includes(phase))return;
  const field=button.current?.closest('form')?.querySelector('textarea');
  if(field)field.scrollTop=field.scrollHeight;
 });
 useEffect(()=>{
  const stop=()=>active.current?.cancel();
  window.addEventListener('kteam:calling',stop);
  const key=(event:KeyboardEvent)=>{
   if(event.isComposing||event.defaultPrevented)return;
   if(event.key==='Escape'&&active.current){event.preventDefault();event.stopPropagation();active.current.cancel();return;}
   if(!composer||event.altKey||!event.shiftKey||!(mac?event.metaKey:event.ctrlKey)||event.code!=='KeyM')return;
   if(!button.current?.getClientRects().length||document.querySelector('[aria-modal="true"]'))return;
   const target=event.target;
   if(target instanceof Element&&target.closest('input,textarea,[contenteditable=true]')&&!target.closest('.composer'))return;
   event.preventDefault();if(!event.repeat)toggle.current();
  };
  window.addEventListener('keydown',key,true);
  return ()=>{
   window.removeEventListener('keydown',key,true);window.removeEventListener('kteam:calling',stop);
   active.current?.cancel();clearTimeout(timer.current);
  };
 },[composer]);
 async function start(){
  if(active.current){active.current.finish();return;}
  if(callbacks.current.disabled)return;
  if(!enabled){callbacks.current.onConfigure?.();return;}
  clearTimeout(timer.current);setError('');setPhase('starting');
  const controller=new AbortController();
  let turn:ReturnType<typeof utterance>|undefined,finishing=false;
  const reset=(done=false)=>{
   if(active.current!==capture)return;
   active.current=null;controller.abort();clearTimeout(timer.current);
   if(!done)turn?.cancel();
   callbacks.current.onPreview?.(null);setPhase(done?'done':'idle');
   if(done)timer.current=setTimeout(()=>setPhase('idle'),2200);
  };
  const fail=(e:unknown)=>{
   if(active.current!==capture)return;
   reset();setError((e as Error)?.name==='NotAllowedError'?'请在系统设置中允许 KTeam 使用麦克风':explain(e));
  };
  const capture={cancel:()=>reset(),finish:()=>{
   if(finishing)return;
   if(!turn){reset();return;}
   finishing=true;clearTimeout(timer.current);controller.abort();setPhase('finishing');
   void turn.finish().then(text=>{
    if(active.current!==capture)return;
    callbacks.current.onText(text);reset(true);
   }).catch(fail);
  }};
  active.current=capture;callbacks.current.onPreview?.('');
  try{
   const config=await api.integrationSettings();
   if(controller.signal.aborted)return;
   if(!config.settings.voice.asrEnabled)throw Error('voice_asr_unconfigured');
   const detector=new PauseDetector();
   turn=utterance(config,text=>callbacks.current.onPreview?.(text),fail);
   let count=0;
   await microphone(controller.signal,frame=>{
    turn!.feed(frame);
    if(detector.push(frame)||++count>=3000)capture.finish();
   },()=>fail(Error('voice_recorder_unavailable')));
   if(controller.signal.aborted)return;
   setPhase('listening');
   timer.current=setTimeout(capture.finish,60000);
  }catch(e){fail(e);}
 }
 toggle.current=()=>void start();
 const recording=phase==='listening',pending=phase==='starting'||phase==='finishing';
 const hint=recording?'正在聆听 · 停顿后结束':phase==='starting'?'正在连接…':phase==='finishing'?'正在整理…':phase==='done'?'输入完成':'';
 const title=!enabled?'点击前往语音设置':(recording?'结束听写 · Esc 取消':'语音输入')+(composer?' · '+voiceShortcut:'');
 return <span className="voice-input">
  <button ref={button} type="button" className={'icon-button '+(recording?'recording':enabled?'':'voice-config')} disabled={phase==='finishing'||props.disabled&&!active.current}
   aria-label={recording?'停止录音':!enabled?'语音输入（未启用）':'语音输入'} aria-keyshortcuts={composer?(mac?'Meta+Shift+M':'Control+Shift+M'):undefined}
   title={title} onClick={()=>void start()}>{pending?<LoaderCircle size={17} className="spinner"/>:recording?<Square size={17}/>:<Mic size={18}/>}</button>
  {hint&&<span role="status" className="dictation-status">{phase==='done'&&<Check size={13}/>}{hint}</span>}
  {error&&<span role="alert" className="voice-error">{error}<button type="button" className="text-button" onClick={()=>setError('')}>关闭</button></span>}
 </span>;
}
