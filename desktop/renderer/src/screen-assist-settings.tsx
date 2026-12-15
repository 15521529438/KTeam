import {useEffect,useRef,useState} from 'react';
import {api} from './api';
import {SettingsFeedback,SettingsLoading,SettingToggle} from './settings-shared';

import type {AssistPreferences as Preferences} from '../../../src/protocol/screen-assist';
const features=[
 ['enabled','窗口协作','在随处问或单聊中选择一个窗口。先在本机预览，确认后再提问。'],
 ['continuous','连续协作','仅支持本机识别语音和画面。每次须手动开启，停止后不会自动恢复。'],
 ['notes','允许追加个人跟进','核对草稿和原目标后，逐条确认保存。不会发消息或更新业务系统。'],
] as const;
type Feature=typeof features[number][0];

export function assistPreferenceChange(data:Preferences,key:Feature,value:boolean){
 const {revision,enabled,continuous,notes}=data;
 return {expectedRevision:revision,enabled,continuous,notes,[key]:value};
}

type Props={data:Preferences;busy:boolean;change:(key:Feature,value:boolean)=>void};
export function AssistToggles({data,busy,change}:Props){
 return <div className="settings-connection-card">
  {features.map(([key,label,description])=><SettingToggle key={key} label={label} description={description}
   checked={data[key]} disabled={busy} onChange={value=>change(key,value)}/>)}
 </div>;
}

export function AssistSettings({computerEnabled}:{computerEnabled:boolean}){
 const [data,setData]=useState<Preferences>(),[error,setError]=useState(''),[pending,setPending]=useState('');
 const epoch=useRef(0),lock=useRef(false);
 async function request(key?:Feature,value?:boolean){
  if(lock.current)return;
  const update=key&&data&&typeof value==='boolean'?assistPreferenceChange(data,key,value):undefined;
  if(key&&!update)return;
  lock.current=true;
  const token=++epoch.current;
  setError('');setPending(update?(value?'正在开启…':'正在关闭…'):'正在读取配置…');
  try{
   const result=update?await api.assistPreferences(update):await api.assistPreferences();
   if(!result?.ok||!Number.isInteger(result.revision)||features.some(([name])=>typeof result[name]!=='boolean'))throw Error('invalid');
   if(epoch.current===token)setData(result);
  }catch{
   if(epoch.current===token){
    setData(undefined);
    setError(update?'无法确认开关是否已更新。请重新读取当前状态。':'无法读取窗口协作设置，请重试。');
   }
  }finally{if(epoch.current===token){lock.current=false;setPending('');}}
 }
 useEffect(()=>{
  void request();
  const refresh=()=>void request();
  window.addEventListener('focus',refresh);
  return ()=>{window.removeEventListener('focus',refresh);epoch.current++;lock.current=false;};
 },[]);
 return <>
  {!data&&!error&&<SettingsLoading/>}
  {data&&<>
   <AssistToggles data={data} busy={!!pending} change={(key,value)=>void request(key,value)}/>
   {pending?<p className="settings-loading" role="status">{pending}</p>:
    !computerEnabled?<p className="settings-description">使用窗口协作前，请先开启上方的电脑操作。</p>:
    !data.enabled&&(data.continuous||data.notes)?<p className="settings-description">开启窗口协作后，所选功能才会生效。</p>:null}
  </>}
  <SettingsFeedback state={{error,busy:!!pending,message:'',reload:()=>request()}}/>
 </>;
}
