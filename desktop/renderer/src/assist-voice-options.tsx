import {AudioLines,Mic} from 'lucide-react';
import type {AssistView} from '../../../src/protocol/screen-assist';
import './assist-voice-options.css';

type SettingsTarget='voice'|'computer'|'models';
type Props={
 view:AssistView;busy:boolean;hasInput:boolean;
 onSettings:(target:SettingsTarget)=>void;onReselect:()=>void;
};

export function AssistVoiceOptions({view,busy,hasInput,onSettings,onReselect}:Props){
 const reasons=view.liveReasons??[];
 const selected=!!view.assistId;
 const expired=selected&&(!view.preview||view.preview.expiresAt<=Date.now());
 const needsVoice=reasons.includes('asr_missing');
 const remoteVoice=reasons.includes('asr_remote');
 const needsVision=reasons.includes('vision_missing');
 const remoteModel=reasons.includes('model_remote');
 const disabled=reasons.includes('continuous_disabled');
 const unavailable=!!reasons.length||selected&&!view.liveAvailable||expired;
 const canRecord=!needsVoice&&!expired;
 if(selected&&!unavailable&&!hasInput)return null;

 function settings(target:SettingsTarget,label:string){
  return <button type="button" className="text-button" disabled={busy}
   onClick={()=>{if(!busy)onSettings(target);}}>{label}</button>;
 }
 const modelHint=needsVision&&remoteModel?'当前模型在远端运行且不支持读图，请为该成员选择本机视觉模型。':
  needsVision?'当前模型不支持读图，请为该成员选择本机视觉模型。':
  remoteModel?'当前模型在远端运行，请为该成员选择本机视觉模型。':'';
 const windowHint=expired?'预览已过期，请重新选窗。':
  reasons.includes('frame_edited')?'本轮已切换为单次提问。要连续协作，请重新选窗。':
  reasons.includes('document_unverified')?'无法确认当前文稿，请重新选择只打开一份文稿的窗口。':'';
 return <div className="assist-voice-options">
  {!selected&&canRecord&&<p className="assist-voice-tip">
   <Mic size={15} aria-hidden="true"/>选窗并点击「查看一次」后，可录音提问。
  </p>}
  <div className="assist-voice-heading">
   <AudioLines size={16} aria-hidden="true"/><strong>连续协作</strong>
   {unavailable&&<small>暂不可用</small>}
   {selected&&canRecord&&unavailable&&<small>仍可录音提问</small>}
  </div>
  {disabled&&<div><span>请先开启「语音操作当前窗口」。</span>{settings('computer','电脑操作')}</div>}
  {needsVoice?<div><span>录音提问需启用语音输入。连续协作还需本机识别。</span>{settings('voice','语音设置')}</div>:
   remoteVoice&&<div><span>当前使用远程语音识别，连续协作需本机识别。</span>{settings('voice','语音设置')}</div>}
  {modelHint&&<div><span>{modelHint}</span>{settings('models','模型设置')}</div>}
  {windowHint&&<div><span>{windowHint}</span></div>}
  {!unavailable&&<div><span>{hasInput?'清空问题和补充摘录后可使用连续协作。':'选择单份文稿窗口，确认后在本机连续对话。'}</span></div>}
  {selected&&!reasons.length&&!view.liveAvailable&&!expired&&<div>
   <span>无法确认当前窗口支持连续协作。</span>
   <button type="button" className="text-button" disabled={busy} onClick={()=>{if(!busy)onReselect();}}>换个窗口</button>
  </div>}
 </div>;
}
