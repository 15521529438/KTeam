import {useEffect,useRef,useState} from 'react';
import {api} from './api';
import {SettingsFeedback,SettingsLoading,SettingToggle} from './settings-shared';
import type {AssistPreferences as Preferences} from '../../../src/protocol/screen-assist';
import './screen-assist-settings.css';

const features=[
 ['enabled','窗口协作','允许成员按需查看窗口画面。也可以手动固定一个窗口。'],
 ['continuous','语音操作当前窗口','唤起语音协作就开始听。切到想操作的窗口，说「点击输入框」或「输入明天上午开会」。目标明确时可直接聚焦、填写空白输入框或切换侧边栏。发送和删除仍由你操作。录音发给语音服务，截图和控件按需发给模型。'],
 ['notes','允许追加个人跟进','核对草稿和原目标后，逐条确认保存。不会发消息或更新业务系统。'],
] as const;
type Feature=typeof features[number][0];
type LocalPreference=NonNullable<Preferences['localModel']>;
type Update=Omit<Preferences,'ok'|'revision'>&{expectedRevision:number};
type Model={id:string;label:string;providerLabel:string;local?:boolean};
type Catalog={revision:string;options:{id:string;label:string}[]};
type Pending='read'|'save'|'test';
type Test={modelId:string;expectedRevision:string};

export function assistPreferenceChange(data:Preferences,...[key,value]:[Feature,boolean]|['localModel',LocalPreference]){
 const {revision,enabled,continuous,notes,localModel}=data;
 const update:Update={expectedRevision:revision,enabled,continuous,notes,...(localModel?{localModel}:{})};
 if(key==='localModel')update.localModel=value;
 else update[key]=value;
 return update;
}

export function assistLocalCatalog(data:{revision:string;models:Model[]}):Catalog{
 if(typeof data?.revision!=='string'||!data.revision||!Array.isArray(data.models))throw Error('invalid-models');
 const local=data.models.filter(m=>m.local===true);
 const options=local.map(({id,label,providerLabel})=>{
  if(!id||!label)throw Error('invalid-model');
  const duplicate=local.some(m=>m.id!==id&&m.label===label);
  return {id,label:duplicate&&providerLabel?label+' · '+providerLabel:label};
 });
 if(new Set(options.map(m=>m.id)).size!==options.length)throw Error('ambiguous-model');
 return {revision:data.revision,options};
}

type Props={data:Preferences;busy:boolean;change:(key:Feature,value:boolean)=>void};
export function AssistToggles({data,busy,change}:Props){
 return <div className="settings-connection-card">
  {features.map(([key,label,description])=><SettingToggle key={key} label={label} description={description}
   checked={data[key]} disabled={busy} onChange={value=>change(key,value)}/>)}
 </div>;
}

type LocalProps={
 preference?:LocalPreference;catalog?:Catalog;pending?:Pending;openModels?:()=>void;
 change:(value:LocalPreference)=>void;test:(input:Test)=>void;
};
export function AssistLocalModel({preference,catalog,pending,change,test,openModels}:LocalProps){
 const options=catalog?.options??[];
 const enabled=preference?.enabled===true;
 const saved=preference?.modelId;
 const selected=saved?options.find(m=>m.id===saved):options.length===1?options[0]:undefined;
 const missing=!!catalog&&!!saved&&!selected;
 return <section aria-label="语音协作" className="assist-model-settings">
  <h3>语音协作</h3>
  <div className="settings-connection-card">
   <SettingToggle label="优先使用本地模型" checked={enabled} disabled={!!pending||!enabled&&!selected}
    description="本地处理控件选择和简单的只读问题。复杂任务或本地不可用时使用成员原模型。需要看窗口时，画面仍可能发给原模型。"
    onChange={next=>{const modelId=selected?.id||saved;if(modelId)change({enabled:next,modelId});}}/>
   {enabled&&selected&&<SettingToggle label="本地看屏摘要" checked={preference?.vision===true} disabled={!!pending}
    description="开启「说话时就把窗口画面发给模型」后，先由本地视觉模型查看窗口缩略图。局部变化、复杂问题或本地失败时仍会使用成员原模型。"
    onChange={vision=>change({enabled,modelId:selected.id,vision})}/>}
   {missing&&<p className="settings-description" role="status">之前选择的本地模型已不可用，当前使用成员原模型。{options.length>0?'请重新选择。':''}</p>}
   {catalog&&options.length===0&&<p className="settings-description">请先在「模型设置」中添加本地模型。{openModels&&<button type="button" className="text-link" onClick={openModels}>打开模型设置</button>}</p>}
   {catalog&&options.length>0&&<>
    <div className="assist-model-picker">
     <label>本地模型
      <select aria-label="本地模型" value={selected?.id??''} disabled={!!pending} onChange={e=>{
       const modelId=e.currentTarget.value;
       if(options.some(m=>m.id===modelId))change({enabled,modelId});
      }}>
       {!selected&&<option value="" disabled>请先选择本地模型</option>}
       {options.map(m=><option key={m.id} value={m.id}>{m.label}</option>)}
      </select>
     </label>
     <button type="button" className="secondary" disabled={!!pending||!selected}
      onClick={()=>{if(selected)test({modelId:selected.id,expectedRevision:catalog.revision});}}>
      {pending==='test'?'正在测试…':'测试连接'}
     </button>
    </div>
    <p className="settings-description">测试只发送一段固定文字。</p>
   </>}
  </div>
 </section>;
}

export function AssistSettings({computerEnabled,openModels}:{computerEnabled?:boolean;openModels?:()=>void}){
 const [data,setData]=useState<Preferences>(),[catalog,setCatalog]=useState<Catalog>();
 const [error,setError]=useState(''),[message,setMessage]=useState(''),[pending,setPending]=useState<Pending>();
 const epoch=useRef(0),lock=useRef(false),refreshQueued=useRef(false);
 async function request(input?:Update|Test){
  if(lock.current){
   if(!input)refreshQueued.current=true;
   return;
  }
  lock.current=true;
  const token=++epoch.current;
  const testing=input&&'modelId' in input;
  setError('');setMessage('');setPending(testing?'test':input?'save':'read');
  try{
   if(testing){
    const result=await api.testLocalModel(input);
    if(!result?.ok||!Number.isFinite(result.elapsedMs)||result.elapsedMs<0)throw Error('invalid');
    if(epoch.current===token)setMessage('连接成功，耗时 '+Math.round(result.elapsedMs)+' 毫秒。');
    return;
   }
   const [result,models]=await Promise.all([
    input?api.assistPreferences(input):api.assistPreferences(),
    api.modelSettings().then(assistLocalCatalog).catch(()=>undefined),
   ]);
   if(!result?.ok||!Number.isInteger(result.revision)||features.some(([name])=>typeof result[name]!=='boolean'))throw Error('invalid');
   if(epoch.current===token){
    setData(result);setCatalog(models);
    if(!models)setError('无法读取本地模型列表，请重新读取。');
   }
  }catch(reason){
   if(epoch.current===token){
    if(testing){
     const code=reason&&typeof reason==='object'&&'code' in reason?reason.code:reason instanceof Error?reason.message:reason;
     if(code==='model_settings_changed'){
      setCatalog(undefined);
      setError('模型设置已变化，请重新读取后再测试。');
     }else if(code==='local_model_timeout')setError('连接测试超时。请确认本地模型已加载，再试一次。');
     else if(code==='local_model_unavailable')setError('本地模型暂不可用。请确认服务已启动，并检查「模型设置」中的配置。');
     else setError('连接测试未通过。请检查本地模型服务，或重新读取模型设置。');
    }else{
     setData(undefined);setCatalog(undefined);
     setError(input?'无法确认设置是否已更新。请重新读取当前状态。':'无法读取窗口协作设置，请重试。');
    }
   }
  }finally{
   if(epoch.current===token){
    lock.current=false;
    if(refreshQueued.current){refreshQueued.current=false;void request();}
    else setPending(undefined);
   }
  }
 }
 useEffect(()=>{
  void request();
  const refresh=()=>void request();
  window.addEventListener('focus',refresh);
  return ()=>{window.removeEventListener('focus',refresh);epoch.current++;lock.current=false;refreshQueued.current=false;};
 },[]);
 return <>
  {!data&&!error&&<SettingsLoading/>}
  {data&&<>
   {computerEnabled!==undefined&&<>
   <AssistToggles data={data} busy={!!pending} change={(key,value)=>void request(assistPreferenceChange(data,key,value))}/>
   {!computerEnabled?<p className="settings-description">使用窗口协作前，请先开启上方的电脑操作。</p>:
    !data.enabled&&(data.continuous||data.notes)?<p className="settings-description">开启窗口协作后，所选功能才会生效。</p>:null}
   </>}
   <AssistLocalModel openModels={openModels} preference={data.localModel} catalog={catalog} pending={pending}
    change={value=>void request(assistPreferenceChange(data,'localModel',value))} test={input=>void request(input)}/>
   {pending&&pending!=='test'&&<p className="settings-loading" role="status">{pending==='save'?'正在保存设置…':'正在读取配置…'}</p>}
  </>}
  <SettingsFeedback state={{error,busy:!!pending,message,reload:()=>request()}}/>
 </>;
}
