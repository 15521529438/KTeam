import {useEffect,useRef,useState} from 'react';
import {AudioLines} from 'lucide-react';
import {api} from './api';
import {microphone} from './voice-capture';
import {liveTurns} from './screen-assist-barge';
import type {AssistView} from '../../../src/protocol/screen-assist';

type Props={view:AssistView;disabled:boolean;onBusy:(busy:boolean)=>void;onChange:(next:AssistView)=>void;
 onError:(error:unknown)=>void;onStop:()=>void};

/** Local only. A short spoken turn may request a suggestion, never an approval. */
export function AssistLive(props:Props){
 const {view,disabled}=props;
 const callbacks=useRef(props);callbacks.current=props;
 const active=useRef<AbortController|undefined>(undefined);
 const interrupt=useRef<(()=>void)|undefined>(undefined);
 const [status,setStatus]=useState(''),[waiting,setWaiting]=useState(false);
 const [result,setResult]=useState<AssistView>();
 const [changed,setChanged]=useState(false);
 useEffect(()=>()=>{active.current?.abort();active.current=undefined;},[]);
 useEffect(()=>{if(disabled&&active.current){active.current.abort();callbacks.current.onStop();}},[disabled]);
 if(!view.liveAvailable&&!status)return null;
 async function start(){
  const assistId=view.assistId;
  if(active.current||!assistId||!view.revision||disabled||!view.liveAvailable)return;
  const controller=active.current=new AbortController(),{signal}=controller;
  const stop=(error?:unknown)=>{
   if(signal.aborted)return;
   controller.abort();active.current=undefined;
   if(error)callbacks.current.onError(error);
   callbacks.current.onStop();
  };
  props.onBusy(true);setStatus('正在启用本机协作…');
  try{
   const begin=await api.screenAssist({action:'liveStart',assistId,expectedRevision:view.revision,confirmed:true});
   signal.throwIfAborted();
   if(!begin.revision||begin.revision<=view.revision||begin.assistId!==assistId)throw Error('assist_changed');
   callbacks.current.onChange(begin);
   const turns=liveTurns({assistId,revision:begin.revision,signal,request:input=>api.screenAssist(input),fail:stop,
    apply(next){
     if(next.preview)setChanged(true);
     if(next.answer){setChanged(false);setResult(next);}
     callbacks.current.onChange(next);
    },
    status(text,pending){setStatus(text);setWaiting(pending);}
   });
   interrupt.current=turns.interrupt;
   await microphone(signal,turns.receive,()=>stop(Error('voice_recorder_unavailable')));
   if(!signal.aborted)setStatus('正在听，请说短句…');
  }catch(error){stop(error);}
 }
 return <div className="assist-fields">
  {!status?<><small>仅本机处理语音、当前文稿和上一轮文字。说话时更新画面，每段最长 5 秒。只给建议，不会填写或发送。</small>
   <button className="secondary" disabled={disabled} onClick={()=>void start()}><AudioLines size={16}/>开启本机连续协作</button></>:
   <><strong role="status">{status}</strong>
    <div className="assist-actions">
     <button className="secondary" onClick={()=>{active.current?.abort();props.onStop();}}>停止连续协作</button>
     {waiting&&<button className="secondary" onClick={()=>interrupt.current?.()}>打断并改口</button>}
    </div>
    {result&&changed&&<small>上一轮建议 · 画面已更新</small>}
    {result?.transcript&&<p>{result.transcript}</p>}
    {result?.answer&&<><p>{result.answer.suggestion}</p><small>{result.answer.tradeoff}</small><p>{result.answer.draft}</p></>}
   </>}
 </div>;
}
