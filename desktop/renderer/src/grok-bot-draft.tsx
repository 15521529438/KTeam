import React,{useRef,useState} from 'react';
import {api,explain} from './api';
import {Modal} from './components';

export function GrokBotDraft({initialText,onClose}:{initialText:string;onClose:()=>void}){
 const [target,setTarget]=useState(''),[text,setText]=useState(initialText),[error,setError]=useState('');
 const [opening,setOpening]=useState(false),openingRequest=useRef(false);
 const openDraft=async()=>{
  if(openingRequest.current)return;
  openingRequest.current=true;setOpening(true);setError('');
  try{await api.openGrokBotDraft({target,text});onClose();}
  catch(error){setError(explain(error));}
  finally{openingRequest.current=false;setOpening(false);}
 };
 return <Modal title="在 Grok Bot 打开草稿" onClose={onClose}>
  <form onSubmit={event=>{event.preventDefault();void openDraft();}}>
   <label>Bot ID 或分享链接<input value={target} onChange={event=>setTarget(event.target.value)} placeholder="留空使用主 Bot" maxLength={2048}/></label>
   <label>草稿<textarea value={text} onChange={event=>setText(event.target.value)} rows={5} required/></label>
   <p className="form-note">{text.length>1000?'草稿最多 1,000 字，请缩短后打开。':'草稿会在 Grok Bot 中打开，由你确认发送。'}</p>
   {error?<p role="alert" className="flow-error">{error}</p>:null}
   <button className="primary full" disabled={opening||!text.trim()||text.length>1000}>{opening?'正在打开…':'打开草稿'}</button>
  </form>
 </Modal>;
}
