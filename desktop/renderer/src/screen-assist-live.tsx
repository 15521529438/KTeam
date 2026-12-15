import {useEffect,useRef,useState} from 'react';
import {AudioLines} from 'lucide-react';
import {api} from './api';
import {microphone} from './voice-capture';
import {PauseDetector} from './voice-audio';
import {VoiceSegment} from './screen-assist-voice';
import type {AssistView} from '../../../src/protocol/screen-assist';

type Props={view:AssistView;disabled:boolean;onBusy:(busy:boolean)=>void;onChange:(next:AssistView)=>void;
 onError:(error:unknown)=>void;onStop:()=>void};

/** Local only. A short spoken turn may request a suggestion, never an approval. */
export function AssistLive(props:Props){
 const {view,disabled}=props;
 const callbacks=useRef(props);callbacks.current=props;
 const active=useRef<AbortController|undefined>(undefined);
 const [status,setStatus]=useState('');
 const [result,setResult]=useState<AssistView>();
 const [changed,setChanged]=useState(false);
 useEffect(()=>()=>{active.current?.abort();active.current=undefined;},[]);
 useEffect(()=>{if(disabled&&active.current){active.current.abort();callbacks.current.onStop();}},[disabled]);
 if(!view.liveAvailable&&!status)return null;
 async function start(){
  const assistId=view.assistId;
  if(active.current||!assistId||!view.revision||disabled||!view.liveAvailable)return;
  const controller=active.current=new AbortController(),{signal}=controller;
  let revision=view.revision;
  const stop=(error?:unknown)=>{
   if(signal.aborted)return;
   controller.abort();active.current=undefined;
   if(error)callbacks.current.onError(error);
   callbacks.current.onStop();
  };
  props.onBusy(true);setStatus('正在启用本机协作…');
  let segment=new VoiceSegment(),detector=new PauseDetector(750);
  let responding=false,latest=0,frame:Promise<void>|undefined;
  const reset=()=>{segment.clear();segment=new VoiceSegment();detector=new PauseDetector(750);};
  signal.addEventListener('abort',()=>segment.clear(),{once:true});
  const apply=(next:AssistView)=>{
   signal.throwIfAborted();
   if(!next.revision||next.assistId!==assistId)throw Error('assist_changed');
   revision=next.revision;
   if(next.preview)setChanged(true);
   callbacks.current.onChange(next);
  };
  const refresh=()=>{
   if(frame||performance.now()-latest<1000)return;
   latest=performance.now();
   frame=api.screenAssist({action:'liveFrame',assistId,expectedRevision:revision}).then(apply).catch(stop)
    .finally(()=>{frame=undefined;});
  };
  const finish=async()=>{
   responding=true;
   const audioBase64=segment.consume();
   setStatus('正在核对当前画面…');
   await frame;
   signal.throwIfAborted();
   const next=await api.screenAssist({action:'liveAsk',assistId,expectedRevision:revision,audioBase64});
   apply(next);setChanged(false);setResult(next);
   reset();responding=false;setStatus('请继续说…');
  };
  try{
   apply(await api.screenAssist({action:'liveStart',assistId,expectedRevision:revision,confirmed:true}));
   await microphone(signal,pcm=>{
    if(responding||signal.aborted){pcm.fill(0);return;}
    const done=detector.push(pcm);
    segment.feed(pcm);
    if(detector.started){
     setStatus('正在听，请说短句…');refresh();
     if(done||segment.duration>=5)void finish().catch(stop);
    }else if(segment.duration>=0.5)reset();
   },()=>stop(Error('voice_recorder_unavailable')));
   if(!signal.aborted)setStatus('正在听，请说短句…');
  }catch(error){stop(error);}
 }
 return <div className="assist-fields">
  {!status?<><small>仅本机处理语音和当前文稿。说话时更新画面，每段最长 5 秒。只给建议，不会填写或发送。</small>
   <button className="secondary" disabled={disabled} onClick={()=>void start()}><AudioLines size={16}/>开启本机连续协作</button></>:
   <><strong role="status">{status}</strong>
    {result&&changed&&<small>上一轮建议 · 画面已更新</small>}
    {result?.transcript&&<p>{result.transcript}</p>}
    {result?.answer&&<><p>{result.answer.suggestion}</p><small>{result.answer.tradeoff}</small><p>{result.answer.draft}</p></>}
    <button className="secondary" onClick={()=>{active.current?.abort();props.onStop();}}>停止连续协作</button></>}
 </div>;
}
