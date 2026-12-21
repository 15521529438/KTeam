import {useEffect,useRef,useState} from 'react';
import {Plus,Check,RefreshCw,Trash2,Download,Star,ChevronRight,Monitor} from 'lucide-react';
import {api,explain} from './api';
import {ensureBuiltinAgent} from './local-agents';
import {SettingField as Field,SecretInput,SettingsSearch,ConfirmRemove,SettingsLoading} from './settings-shared';
import './model-manager.css';
const presets=[['custom','自定义服务','','openai_legacy',''],['local','本地模型','http://127.0.0.1:18080/v1','openai_legacy',''],['kimi','Kimi Code','https://api.kimi.com/coding/v1','openai_legacy','kimi-for-coding'],['moonshot','Kimi / Moonshot API','https://api.moonshot.cn/v1','openai_legacy',''],['zai','ZCode / Z.ai Coding','https://api.z.ai/api/coding/paas/v4','openai_legacy',''],['bigmodel','智谱 BigModel Coding','https://open.bigmodel.cn/api/coding/paas/v4','openai_legacy',''],['deepseek','DeepSeek','https://api.deepseek.com/v1','openai_legacy',''],['openai','OpenAI','https://api.openai.com/v1','openai_responses',''],['anthropic','Anthropic','https://api.anthropic.com','anthropic',''],['openrouter','OpenRouter','https://openrouter.ai/api/v1','openai_legacy',''],['ollama','Ollama · 本机','http://localhost:11434/v1','openai_legacy','']];
// Hints for an unsaved address only. A probe always needs the host's
// saved local flag and current revision, never the preset name.
function localAddress(draft:any){
 if(draft?.protocol!=='openai_legacy'||/[?#]/u.test(draft.baseUrl))return false;
 try{
  const url=new URL(draft.baseUrl);
  return ['http:','https:'].includes(url.protocol)&&!url.username&&!url.password&&!url.search&&!url.hash&&
   ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
 }catch{return false;}
}
function settingsError(e:unknown){
 const code=e instanceof Error?e.message:String(e);
 if(code==='model_credential_endpoint_changed')return '此服务商已保存凭证。请添加新的服务商，避免将原凭证发送到新地址。';
 if(code==='local_model_unavailable')return '本地模型暂时无法连接，请检查服务是否已启动、接口地址和模型 ID 是否正确。';
 if(code==='local_model_timeout')return '本地模型响应超时，请等模型加载完成后再测试。';
 if(code==='model_settings_changed')return '模型配置已更改，请重新读取后再试。';
 return explain(e);
}
function shortName(id:string,local:boolean){
 const name=local?id.split(/[\\/]/u).filter(Boolean).at(-1)?.trim()||id:id;
 if(name.length<=100)return name;
 const chars=Array.from(name);
 return chars.slice(0,28).join('')+'…'+chars.slice(-19).join('');
}
function discoveryLabel(id:string,local:boolean){
 const name=shortName(id,local);
 if(name===id)return id;
 const path=id.slice(0,64);
 return name+' · '+path+(path.length<id.length?'…':'');
}
const protocolName=(value:string)=>value==='anthropic'?'Anthropic':value==='openai_responses'?'OpenAI Responses':'OpenAI 兼容 Chat';
const providerName=(model:any)=>{if(model.providerLabel&&!/^(kteam-|import-)/.test(model.providerLabel))return model.providerLabel;try{return new URL(model.baseUrl).hostname;}catch{return model.providerLabel??'自定义服务';}};
const modelTitle=(model:any)=>model?.local&&model.label===model.model?shortName(model.model,true):model?.label;
export function currentDefaultModel(data?:{defaultModelId?:string;models?:any[]}){
 const id=data?.defaultModelId;
 if(!id)return undefined;
 return data?.models?.find((model:any)=>model.id===id);
}
export function DefaultModelSummary({data,onReveal}:{data?:{defaultModelId?:string;models?:any[]};onReveal?:(providerId:string)=>void}){
 const current=currentDefaultModel(data),stale=!!data?.defaultModelId&&!current,hasModels=!!data?.models?.length;
 return <div className={'model-default-summary'+(current?'':' empty')} role="status" aria-live="polite" aria-label="当前默认模型">
  <div>
   <small>当前默认模型</small>
   {current?<>
    <strong>{providerName(current)} · {modelTitle(current)}</strong>
    <span>{current.model}</span>
   </>:<>
    <strong>未设置默认模型</strong>
    <span>{!hasModels?'添加模型后，请选择一个作为默认模型。':stale?'原先的默认模型已不可用，请在下方列表中重新选择。':'请在下方模型列表中选择一个模型，并设为默认。'}</span>
   </>}
  </div>
  {current&&onReveal&&<button type="button" className="text-link" onClick={()=>onReveal(current.providerId)}>查看</button>}
 </div>;
}
export function ProviderModelSettings({onSaved,onFinished,renderImport,needsAssistant}:{needsAssistant?:boolean;renderImport:(data:any,busy:boolean,editing:any,run:(work:()=>Promise<any>)=>Promise<any>)=>import('react').ReactNode;onSaved?:(result?:any)=>void|Promise<void>;onFinished?:(roomId:string)=>void|Promise<void>}){
 const [data,setData]=useState<any>(),[selected,setSelected]=useState(''),[query,setQuery]=useState(''),[draft,setDraft]=useState<any>(),[apiKey,setKey]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState(''),[remove,setRemove]=useState<any>(),[discovered,setDiscovered]=useState<string[]>([]),[tests,setTests]=useState<Record<string,string>>({});
 const importFile=useRef<HTMLInputElement>(null),abort=useRef<AbortController|undefined>(undefined),lock=useRef(false);
 useEffect(()=>{void load();return()=>abort.current?.abort();},[]);
 async function load(){
  if(lock.current)return;
  lock.current=true;setBusy(true);setError('');setMessage('');
  try{setData(await api.modelSettings());setTests({});setDiscovered([]);}
  catch(e){setError(explain(e));}
  finally{lock.current=false;setBusy(false);}
 }
 async function run(work:()=>Promise<any>,success=''){
  if(lock.current)return null;lock.current=true;setBusy(true);setError('');setMessage('');
  try{const result=await work();if(result.models&&result.revision){setData(result);setTests({});await onSaved?.(result);if(result.assistantSetup?.state==='needs_attention')setError('模型已保存，小K助理尚未就绪：'+explain(Error(result.assistantSetup.code)));}setMessage(success);return result;}catch(e){setError(settingsError(e));return null;}finally{lock.current=false;setBusy(false);}
 }
 const current=currentDefaultModel(data);
 const groups=new Map<string,any[]>();for(const model of data?.models??[]){const key=model.providerId;groups.set(key,[...(groups.get(key)??[]),model]);}
 const visible=[...groups].filter(([,models])=>models.some(m=>(providerName(m)+' '+m.label+' '+m.model+' '+m.baseUrl+(m.local?' 本地模型':'')).toLowerCase().includes(query.toLowerCase()))),active=visible.find(([id])=>id===selected)??visible.find(([id])=>id===current?.providerId)??visible[0],models=active?.[1]??[];
 const local=localAddress(draft);
 function edit(model?:any,provider?:any){
  setDiscovered([]);setKey('');setError('');setMessage('');
  setDraft(model?{...model,labelEdited:true,makeDefault:model.id===data.defaultModelId}:
   {...(provider?{providerId:provider.providerId,providerLabel:providerName(provider),baseUrl:provider.baseUrl,protocol:provider.protocol,hasKey:provider.hasKey}:
    {providerLabel:'',baseUrl:'',protocol:'openai_legacy'}),label:'',model:'',makeDefault:!data.models.length});
 }
 function patch(value:any){setDraft((current:any)=>({...current,...value}));}
 function choose(id:string,fromList=false){
  patch({model:id,...(!draft.labelEdited&&(local||fromList)?{label:shortName(id,local)}:{})});
 }
 async function test(model:any){
  await run(async()=>{
   abort.current?.abort();
   const controller=abort.current=new AbortController();
   const status=(text:string)=>{if(!controller.signal.aborted)setTests(v=>({...v,[model.id]:text}));};
   status('检测中…');
   try{
    if(model.local===true){
     const result=await api.testLocalModel({modelId:model.id,expectedRevision:data.revision});
     if(result?.ok!==true||!Number.isFinite(result.elapsedMs)||result.elapsedMs<0)throw Error('local_model_unavailable');
     status('连接通过 · '+Math.round(result.elapsedMs)+' 毫秒');
    }else{
     await ensureBuiltinAgent(model.id,controller.signal);
     status('连接通过');
    }
   }catch(e){status('连接失败');throw e;}
   return {};
  },model.local===true?'本地模型连接通过':'模型真实调用已通过');
 }
 const modelValue=(m:any)=>({id:m.id,label:m.label,model:m.model,baseUrl:m.baseUrl,protocol:m.protocol,makeDefault:true});
 return <div className="model-settings-panel">
  {needsAssistant&&!!data?.models.length&&<button className="primary full" disabled={busy||!data.defaultModelId} onClick={()=>void run(async()=>{const result=await api.ensureAssistant();if(result.state!=='ready')throw Error('model_binding_not_found');await onSaved?.();await onFinished?.(result.roomId);return result;},'模型设置已完成，小K助理已就绪')}>使用默认模型并开始</button>}
  {error&&<div role="alert" className="settings-error"><p>{error}</p><button className="secondary" disabled={busy} onClick={()=>void load()}>重新读取</button></div>}{message&&<p role="status" className="settings-success"><Check size={15}/>{message}</p>}
  {!data?<SettingsLoading/>:<>
   <DefaultModelSummary data={data} onReveal={id=>{setQuery('');setSelected(id);}}/>
   <div className="settings-toolbar"><SettingsSearch label="搜索服务商或模型" value={query} onChange={setQuery}/><button className="secondary" disabled={busy||!!draft} onClick={()=>edit()}><Plus size={15}/>添加服务商 / 模型</button><button className="icon-button" aria-label="刷新模型配置" disabled={busy||!!draft} onClick={()=>void load()}><RefreshCw size={16}/></button></div>
   <p className="settings-description">{groups.size} 个服务商 · {data.models.length} 个模型。默认模型用于新成员；已有成员保留自己的绑定。</p>
   {!!visible.length&&<div className="settings-split"><div className="settings-provider-list" aria-label="模型服务商">{visible.map(([id,rows])=><button key={id} disabled={!!draft} aria-pressed={active?.[0]===id} onClick={()=>setSelected(id)}><span className="provider-monogram">{providerName(rows[0]).slice(0,1).toUpperCase()}</span><span><strong>{providerName(rows[0])}</strong><small>{rows.length} 个模型{rows[0].local===true?' · 本地':''}</small>{rows.some(model=>model.id===data.defaultModelId)&&<span className="settings-badge ready"><Star size={11}/>当前默认</span>}</span><ChevronRight size={14}/></button>)}</div><div className="settings-provider-detail"><header><div><h3>{providerName(models[0])}</h3><p>{models[0]?.baseUrl}</p></div><span className="settings-badge">{protocolName(models[0]?.protocol)}</span></header><div className="settings-list">{models.map(model=><div className={'settings-model'+(model.id===data.defaultModelId?' is-default':'')} key={model.id}>
     <div>
      <div className="model-title"><strong title={model.label}>{modelTitle(model)}</strong>
       {model.local===true&&<span className="settings-badge"><Monitor size={11}/>本地</span>}
      </div>
      <small className="model-wire-id" title={model.model}>{model.model}</small>
      <small aria-live="polite">{model.hasKey?'凭证已配置':model.local?'未配置密钥 · 本机服务可免密':'未配置密钥'}{tests[model.id]?' · '+tests[model.id]:''}</small>
     </div>
     {model.id===data.defaultModelId?<span className="settings-badge ready"><Star size={11}/>当前默认</span>:<button className="text-link" disabled={busy||!!draft} onClick={()=>void run(()=>api.saveModel({expectedRevision:data.revision,...modelValue(model)}),'默认模型已更新').then(result=>{if(result)setSelected(model.providerId);})}>设为默认</button>}<button className="text-link" disabled={busy||!!draft} onClick={()=>void test(model)}>测试连接</button><button className="text-link" disabled={busy||!!draft} onClick={()=>edit(model)}>编辑</button><button className="icon-button" aria-label={'移除模型 '+model.label} disabled={busy||!!draft} onClick={()=>setRemove(model)}><Trash2 size={14}/></button></div>)}</div><button className="secondary" disabled={busy||!!draft} onClick={()=>edit(undefined,models[0])}><Plus size={14}/>添加此服务商的模型</button></div></div>}
   {!visible.length&&<div className="settings-empty"><strong>{data.models.length?'未找到匹配的模型':'添加第一个模型服务商'}</strong><p>{data.models.length?'试试服务商名称或模型 ID。':'选择服务商后可获取模型列表，也可手动填写模型 ID。'}</p>{!data.models.length&&<button className="primary" disabled={busy||!!draft} onClick={()=>edit()}><Plus size={15}/>添加模型</button>}</div>}
   {remove&&<ConfirmRemove name={remove.label} busy={busy} onCancel={()=>setRemove(undefined)} onConfirm={()=>void run(()=>api.removeModel({expectedRevision:data.revision,id:remove.id}),'模型已移除；使用它的成员需重新选择模型').then(result=>{if(result)setRemove(undefined);})}/>}
   {draft&&<form className="settings-editor" onSubmit={e=>{e.preventDefault();void run(()=>api.saveModel({expectedRevision:data.revision,...(draft.id?{id:draft.id}:{}),...(draft.providerId?{providerId:draft.providerId}:{}),providerLabel:draft.providerLabel||draft.label,label:draft.label,model:draft.model,protocol:draft.protocol,baseUrl:draft.baseUrl,makeDefault:draft.makeDefault,...(apiKey?{apiKey}:{})}),'模型配置已保存').then(result=>{if(result){
     const saved=result.models.find((m:any)=>draft.id?m.id===draft.id:!data.models.some((old:any)=>old.id===m.id));
     if(saved)setSelected(saved.providerId);
     setQuery('');setDraft(undefined);setKey('');setDiscovered([]);
    }});}}>
    <fieldset className="model-editor-fields" disabled={busy}>
    <h3>{draft.id?'编辑模型':draft.providerId?'添加模型':'添加服务商'}</h3>
    {!draft.id&&!draft.providerId&&<Field label="服务商预设"><select aria-label="模型服务商" defaultValue="custom" onChange={e=>{const p=presets.find(v=>v[0]===e.target.value)!;patch({providerLabel:p[1],label:p[0]==='local'?'':p[1],labelEdited:false,baseUrl:p[2],protocol:p[3],model:p[4],makeDefault:!localAddress({protocol:p[3],baseUrl:p[2]})&&!data.models.length});setKey('');setDiscovered([]);}}>{presets.map(p=><option key={p[0]} value={p[0]}>{p[1]}</option>)}</select></Field>}
    <div className="settings-form-grid"><Field label="服务商名称"><input aria-label="服务商名称" required maxLength={100} value={draft.providerLabel} onChange={e=>patch({providerLabel:e.target.value})}/></Field><Field label="接口类型"><select value={draft.protocol} onChange={e=>{patch({protocol:e.target.value});setDiscovered([]);}}><option value="openai_legacy">OpenAI 兼容 Chat</option><option value="openai_responses">OpenAI Responses</option><option value="anthropic">Anthropic</option></select></Field></div>
    <Field label="接口地址"><input aria-label="模型接口地址" type="url" required value={draft.baseUrl} placeholder="https://…/v1" onChange={e=>{patch({baseUrl:e.target.value});setKey('');setDiscovered([]);}}/></Field>
    <Field label={local?'API Key（可选）':'API Key'} hint={local?'启动本机服务后即可获取模型列表。服务未启用认证时可留空。':'留空保留已有密钥。'}><SecretInput label="模型 API Key" value={apiKey} onChange={setKey} placeholder={draft.hasKey?'已配置，留空保留':local?'可留空':'服务商提供的 API Key'}/></Field>
    <div className="settings-form-grid"><Field label="模型显示名称"><input aria-label="模型名称" required maxLength={100} value={draft.label} onChange={e=>patch({label:e.target.value,labelEdited:!!e.target.value.trim()})}/></Field><Field label="模型 ID" hint={local?'保留服务返回的完整名称或路径。':undefined}>
     <input aria-label="模型 ID" required maxLength={local?4096:256} list={local?undefined:'kteam-discovered-models'} title={draft.model} value={draft.model} onChange={e=>choose(e.target.value)}/>
     {!local&&<datalist id="kteam-discovered-models">{discovered.map(id=><option value={id} key={id}/>)}</datalist>}
    </Field></div>
    <button type="button" className="secondary" disabled={busy||!draft.baseUrl} onClick={()=>void run(()=>api.discoverModels({expectedRevision:data.revision,...(draft.providerId?{providerId:draft.providerId}:{}),baseUrl:draft.baseUrl,protocol:draft.protocol,...(apiKey?{apiKey}:{})})).then(result=>{if(result){setDiscovered(result.models);setMessage(result.models.length?'已发现 '+result.models.length+' 个模型，请从列表中选择':'服务未提供模型列表，可手动填写模型 ID');}})}><RefreshCw size={14}/>{busy?'正在连接…':'获取模型列表'}</button>
    {!!discovered.length&&<Field label="选择已发现的模型"><select aria-label="已发现的模型" value={discovered.includes(draft.model)?draft.model:''} title={draft.model} onChange={e=>choose(e.target.value,true)}><option value="" disabled>选择模型…</option>{discovered.map(id=><option value={id} key={id} title={id}>{discoveryLabel(id,local)}</option>)}</select></Field>}
    {draft.providerId&&<p className="form-note">同一服务商的地址、接口类型与凭证由其模型共享，修改后会影响该服务商下的模型。</p>}
    <label className="model-default"><input type="checkbox" checked={draft.makeDefault} onChange={e=>patch({makeDefault:e.target.checked})}/>作为默认模型</label>
    <div className="settings-actions"><button type="button" className="secondary" disabled={busy} onClick={()=>{setDraft(undefined);setKey('');setDiscovered([]);}}>取消</button><button className="primary" disabled={busy||!draft.label.trim()||!draft.model.trim()||!draft.baseUrl.trim()}><Check size={15}/>{busy?'正在保存…':'保存模型'}</button></div>
    </fieldset>
   </form>}
   <details className="advanced settings-import"><summary><Download size={15}/>导入已有模型配置</summary><p className="settings-description">支持本机 Kimi、ZCode、DeepSeek 的 API 配置及 JSON / TOML 文件；OAuth 登录由原 CLI 管理。</p><div className="integration-buttons">{data.importSources?.map((source:any)=><button key={source.id} className="secondary" disabled={busy||!!draft||!source.available} onClick={()=>void run(()=>api.importProviderModels({expectedRevision:data.revision,source:source.id}),'导入完成')}>{source.id==='kimi'?'Kimi':source.id==='zcode'?'ZCode':'DeepSeek'}{!source.available?' · 未发现':''}</button>)}<button className="secondary" disabled={busy||!!draft} onClick={()=>importFile.current?.click()}>选择配置文件</button>{renderImport(data,busy,draft,run)}</div><input type="file" hidden ref={importFile} accept=".json,.toml" aria-label="导入模型配置文件" onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(!file)return;if(file.size>1024*1024){setError('模型配置文件不能超过 1 MB');return;}void run(async()=>api.importProviderModels({expectedRevision:data.revision,source:'file',content:await file.text()}),'配置文件已导入');}}/>{data.importReport&&<p className="settings-description">新增 {data.importReport.added} 个 · 保留重复 {data.importReport.duplicates} 个 · 跳过 OAuth {data.importReport.skippedOAuth} 个</p>}</details>
   <Field label="密钥存储" hint="模型与密钥独立保存在 KTeam。仅明确选择钥匙串后访问 KTeam 的系统钥匙串条目。"><select aria-label="密钥存储" value={data.credentialStore} disabled={busy||!!draft} onChange={e=>void run(()=>api.setCredentialStorage({expectedRevision:data.revision,kind:e.target.value}),'密钥存储已更新')}><option value="file">本地文件（默认）</option><option value="keychain">Mac 钥匙串</option></select></Field>
  </>}
 </div>;
}
