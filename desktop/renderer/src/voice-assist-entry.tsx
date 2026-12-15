import {useEffect,useState} from 'react';
import {AudioLines} from 'lucide-react';
import {voiceShortcutLabel,type VoiceShortcut} from '../../voice-shortcut';
import {clientPlatform} from './platform';
import './voice-assist-entry.css';

type Props={roomId?:string;open?:()=>void;notice:(message:string)=>void};
export function VoiceAssistEntry({roomId,open,notice}:Props){
 const [shortcut,setShortcut]=useState<VoiceShortcut>('off');
 const desktop=window.kteam;
 const supported=clientPlatform()==='mac';
 useEffect(()=>{
  if(!supported||!desktop?.pointAskSettings)return;
  let generation=0;
  const refresh=async()=>{
   const request=++generation;
   try{
    const current=await desktop.pointAskSettings();
    if(request===generation)setShortcut(current.voice?.shortcut??'off');
   }catch{if(request===generation)setShortcut('off');}
  };
  const off=desktop.onPointAskSettingsChanged?.(refresh);
  void refresh();
  return ()=>{generation++;off?.();};
 },[supported,desktop]);
 if(!supported||(!open&&!desktop?.openVoiceAssist))return null;
 const label=voiceShortcutLabel(shortcut);
 const hotkey=shortcut==='OptionTap'?'Alt':shortcut==='Command+Shift+Alt+Space'?'Meta+Shift+Alt+Space':shortcut==='Control+Shift+Space'?'Control+Shift+Space':undefined;
 async function choose(){
  if(open){open();return;}
  try{
   const result=await (roomId?desktop?.openVoiceAssist?.(roomId):desktop?.openVoiceAssist?.());
   if(result?.code==='assist_unsupported'){notice('请选择可用的内置成员。');return;}
   if(result?.ok)return;
   if(result?.code==='voice_busy'){notice('请先结束正在进行的录音或通话。');return;}
   if(result?.code==='assist_busy'){notice('请先结束已有的窗口协作。');return;}
  }catch{/* The panel did not acknowledge this request. */}
  notice('暂时无法打开语音协作，请重试。');
 }
 const hint=open||roomId?'语音协作':'语音协作 · 选择内置成员，不带入此会话内容';
 return <button type="button" className="icon-button voice-assist-entry" aria-haspopup="dialog" aria-label="语音协作"
  aria-keyshortcuts={hotkey} title={hint+(label?' · 全局快捷键 '+label:'')} onClick={()=>void choose()}>
  <AudioLines size={18} aria-hidden="true"/>
 </button>;
}
