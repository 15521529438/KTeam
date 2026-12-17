import {useEffect,useEffectEvent,useRef,useState} from 'react';
import {Monitor} from 'lucide-react';
import type {CuaControlAction,CuaDriverVersions,CuaStatus} from '../../../src/service/cua-driver.js';
import {api} from './api';
import {clientPlatform} from './platform';
import {AssistSettings} from './screen-assist-settings';
import {SettingsFeedback,SettingsLoading,useIntegrationSettings} from './settings-shared';

export function CUASettings(){
 const settings=useIntegrationSettings();
 const [operation,setOperation]=useState<CuaControlAction|'permission'>();
 const [versionRequest,setVersionRequest]=useState(0);
 const [versionResult,setVersionResult]=useState<{driver:string;request:number;versions:CuaDriverVersions|null}>();
 const pendingEnable=useRef(false);
 const data=settings.data;
 const enabled=data?.settings.cua.enabled===true;
 const supported=data?.cuaSupported===true;
 const driver:string=supported?data.cuaDriver:'';
 const versions=versionResult?.driver===driver?versionResult.versions:null;
 const checkingVersions=!!driver&&(versionResult?.driver!==driver||versionResult.request!==versionRequest);
 useEffect(()=>{
  if(!driver)return;
  let active=true;
  const publish=(versions:CuaDriverVersions|null)=>{if(active)setVersionResult({driver,request:versionRequest,versions});};
  void api.controlCua({action:'versions',refresh:versionRequest>0}).then(publish,()=>publish(null));
  return ()=>{active=false;};
 },[driver,versionRequest]);

 const status=data?.cuaStatus as CuaStatus|null|undefined;
 const readiness=status?.readiness;
 const missingPermission=status?.accessibility===false?'accessibility':status?.screenRecording===false?'screen-recording':undefined;
 const permissionText=status?.accessibility===false&&status.screenRecording===false?'辅助功能和屏幕录制未授权'
  :missingPermission==='accessibility'?'辅助功能未授权':'屏幕录制未授权';

 async function control(action:CuaControlAction){
  if(!data)return;
  setOperation(action);
  try{
   const result=await settings.run(()=>api.controlCua({action,expectedRevision:data.revision}));
   if(action==='install'&&result)setVersionRequest(value=>value+1);
   if(action==='enable'&&result)pendingEnable.current=!result.settings.cua.enabled&&result.cuaStatus?.readiness==='permissions-missing';
   if(action==='disable'&&result)pendingEnable.current=false;
  }finally{setOperation(undefined);}
 }
 async function openPermissions(){
  if(!missingPermission)return;
  setOperation('permission');
  try{await settings.run(()=>api.openComputerPermissionSettings({permission:missingPermission}));}
  finally{setOperation(undefined);}
 }
 const refresh=useEffectEvent(()=>{
  if(supported&&!settings.busy&&(enabled||pendingEnable.current))void control(enabled?'inspect':'enable');
 });
 useEffect(()=>{if(enabled&&status===undefined)refresh();},[data?.revision,enabled,status]);
 useEffect(()=>{
  const onFocus=()=>refresh();
  window.addEventListener('focus',onFocus);
  return ()=>window.removeEventListener('focus',onFocus);
 },[]);

 const checking=operation==='inspect'||operation==='enable'||enabled&&status===undefined&&!settings.error;
 const ready=enabled&&readiness==='ready'&&!settings.error;
 const label=!supported?'此设备暂不支持电脑操作'
  :operation==='install'?'正在更新驱动…'
  :checking?'正在检查权限…'
  :missingPermission?permissionText
  :ready?'已开启'
  :readiness==='driver-unavailable'?'驱动暂不可用'
  :readiness==='unverified'||enabled&&settings.error?'无法确认权限'
  :enabled&&readiness==='driver-missing'?'尚未安装驱动':'已关闭';
 const versionLabel=versions?.currentVersion?`驱动版本 ${versions.currentVersion}`
  :checkingVersions?'正在读取驱动版本…':'无法读取驱动版本';
 const versionNote=checkingVersions?''
  :versions?.updateVersion?`可更新至 ${versions.updateVersion}`
  :versions?.updateChecked?'已是最新':'暂无法确认更新版本';
 const upToDate=versions?.updateChecked&&!versions.updateVersion;
 const action=enabled?'关闭':missingPermission?'打开系统设置':'开启';

 return <section className="settings-block">
  {!data&&!settings.error&&<SettingsLoading/>}
  {data&&<div className="computer-control-row">
   <span className="computer-control-icon" aria-hidden="true"><Monitor size={20}/></span>
   <div className="computer-control-label">
    <h3>电脑操作</h3>
    <p role="status" data-ready={ready}>{label}</p>
    {supported&&<p className="computer-control-version" aria-live="polite">{driver
     ?<>{versionLabel}{versionNote&&<> · {versionNote}</>}</>
     :'驱动未安装'}</p>}
    {enabled&&missingPermission&&!checking&&<button type="button" className="text-link" disabled={settings.busy} onClick={()=>void openPermissions()}>打开系统设置</button>}
   </div>
   {supported&&<div className="computer-control-actions">
    {driver&&<button type="button" className="text-link" disabled={settings.busy||checkingVersions}
     onClick={()=>{if(upToDate)setVersionRequest(value=>value+1);else void control('install');}}>{upToDate?'检查更新':'更新驱动'}</button>}
    {enabled&&readiness==='driver-missing'&&<button type="button" className="text-link" disabled={settings.busy} onClick={()=>void control('install')}>安装驱动</button>}
    <button type="button" className={enabled?'secondary':'primary'} disabled={settings.busy} onClick={()=>void (enabled?control('disable'):missingPermission?openPermissions():control('enable'))}>{action}</button>
   </div>}
  </div>}
  <SettingsFeedback state={settings}/>
  {data&&clientPlatform()==='mac'&&<AssistSettings computerEnabled={enabled}/>}
 </section>;
}
