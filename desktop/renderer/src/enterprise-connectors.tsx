import React,{useCallback,useEffect,useRef,useState} from 'react';
import {api,explain} from './api';

type Connector={provider:string;revision:string;phase:string;installed:boolean;version?:string;bundled:boolean;defaultMessageChannel?:boolean;updateError?:boolean;connection?:{name?:string;organization?:string;department?:string}};
const names:Record<string,string>={yzj:'云之家',wecom:'企业微信',dingtalk:'钉钉',feishu:'飞书'};
const phases:Record<string,string>={idle:'待连接',notInstalled:'未安装',installing:'正在安装',ready:'待连接',checking:'正在检查',needsSetup:'需要配置应用',opening:'正在打开授权',waiting:'等待授权',connected:'已连接',authenticated:'已连接',signedOut:'未登录',failed:'连接失败',verificationFailed:'验证失败',timedOut:'授权超时',cancelling:'正在取消',stopPending:'正在停止',cancelled:'已取消',unsupported:'当前平台暂不支持',unavailable:'CLI 不可用',updating:'正在更新'};
const working=new Set(['installing','checking','opening','waiting','cancelling','stopPending','updating']);
export function EnterpriseConnectorSettings({children}:{children:React.ReactNode}){
 const [rows,setRows]=useState<Connector[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState('');
 const alive=useRef(false),pending=useRef(false),generation=useRef(0);
 const refresh=useCallback(async()=>{const request=++generation.current;try{const result=await api.enterpriseConnectors();if(alive.current&&request===generation.current){setRows(result.connectors);setError('');}}catch(e){if(alive.current&&request===generation.current)setError(explain(e));}},[]);
 useEffect(()=>{alive.current=true;void refresh();return()=>{alive.current=false;generation.current++;};},[refresh]);
 useEffect(()=>{if(!rows.some(row=>working.has(row.phase)))return;const timer=setTimeout(()=>{if(!pending.current)void refresh();},1200);return()=>clearTimeout(timer);},[rows,refresh,busy]);
 async function act(row:Connector,action:string){if(pending.current)return;pending.current=true;generation.current++;setBusy(row.provider);setError('');try{const result=await api.controlEnterpriseConnector({provider:row.provider,action,expectedRevision:row.revision});if(alive.current)setRows(result.connectors);}catch(e){await refresh();if(alive.current)setError(explain(e));}finally{pending.current=false;if(alive.current)setBusy('');}}
 return <section className="settings-block" aria-label="企业连接器">
  <h2>企业连接器</h2>
  <div className="settings-list">
   {children}
   {error&&<p className="settings-error" role="alert">{error}</p>}
   {rows.map(row=>{const active=working.has(row.phase),disabled=!!busy||row.phase==='unsupported';return <div className="settings-row" key={row.provider} style={{flexWrap:'wrap',gap:12}}><span style={{flex:1,minWidth:140}}><strong>{names[row.provider]}{row.defaultMessageChannel?' · 默认消息渠道':''}</strong><small style={{display:'block',marginTop:5}}>{phases[row.phase]??row.phase}{row.version?` · CLI ${row.version}`:''}{row.bundled?' · 内置':''}</small>{row.connection?.name&&<small style={{display:'block'}}>{row.connection.name}{row.connection.organization?` · ${row.connection.organization}`:''}</small>}{row.updateError&&<small role="alert" style={{display:'block'}}>更新失败，可重试；当前 CLI 仍可使用。</small>}</span><div style={{display:'flex',flexWrap:'wrap',gap:8}}>{active?<button className="secondary" disabled={!!busy||row.phase==='cancelling'||row.phase==='stopPending'} onClick={()=>void act(row,'cancel')}>取消</button>:<>{!row.installed?<button className="secondary" disabled={disabled||row.bundled} onClick={()=>void act(row,'install')}>安装 CLI</button>:<><button className="secondary" disabled={disabled} onClick={()=>void act(row,row.phase==='needsSetup'?'setup':'login')}>{row.phase==='needsSetup'?'配置应用':row.phase==='connected'||row.phase==='authenticated'?'重新连接':'连接'}</button><button className="secondary" disabled={disabled} onClick={()=>void act(row,'check')}>刷新</button>{row.bundled&&<button className="secondary" disabled={disabled} onClick={()=>void act(row,'update')}>更新 CLI</button>}</>}</>}</div></div>;})}
  </div>
  {!rows.length&&<button className="secondary" onClick={()=>void refresh()}>重新读取</button>}
 </section>;
}
