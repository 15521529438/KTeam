import {useEffect,useState} from 'react';
import {api,explain} from './api';

type View=Awaited<ReturnType<typeof api.codexModelSettings>>;
const labels:Record<string,string>={none:'关闭',minimal:'最低',low:'低',medium:'中',high:'高',xhigh:'很高',max:'最大',ultra:'超高'};
const follow=(value:string|null)=>value?'跟随本机（'+value+'）':'跟随本机';
const levelsFor=(view:View,model:string|null)=>view.models.find(item=>item.id===(model??view.defaults.model))?.efforts??view.efforts;

export function CodexModelSettings({botId}:{botId:string}){
 const [view,setView]=useState<View>(),[saving,setSaving]=useState(false),[error,setError]=useState('');
 const [probe,setProbe]=useState<'running'|'ready'>();
 const busy=saving||probe==='running';
 const [custom,setCustom]=useState<string>(),[saved,setSaved]=useState(false),[retry,setRetry]=useState(0);
 useEffect(()=>{
  let live=true;
  void api.codexModelSettings(botId).then(data=>{if(live)setView(data);}).catch(e=>{if(live)setError(explain(e));});
  return ()=>{live=false;};
 },[botId,retry]);
 async function save(model:string|null,effort:string|null){
  if(!view||busy)return;
  setSaving(true);setProbe(undefined);setSaved(false);setError('');
  try{
   setView(await api.saveCodexModelSettings({botId,model,effort,bindingRevision:view.bindingRevision,expectedRevision:view.settings.revision}));
   setCustom(undefined);setSaved(true);
  }catch(e){setError(explain(e));}finally{setSaving(false);}
 }
 async function testConnection(){
  if(!view||busy||custom!==undefined)return;
  setProbe('running');setSaved(false);setError('');
  try{
   const result=await api.probeLocalAgent({driver:'codex',botId,bindingRevision:view.bindingRevision,expectedRevision:view.settings.revision});
   if(result?.ok!==true||result.probe?.driver!=='codex'||result.probe.state!=='ready')throw Error('native_probe_failed');
   setProbe('ready');
  }catch(e){
   setProbe(undefined);
   const message=explain(e);
   setError(e instanceof Error&&message!==e.message?message:'连接测试失败，请检查本机 Codex 配置。');
  }
 }
 const {model,effort}=view?.settings??{model:null,effort:null};
 const levels=view?levelsFor(view,model):[];
 function changeModel(next:string|null){
  if(!view)return;
  void save(next,effort&&levelsFor(view,next).includes(effort)?effort:null);
 }
 return <section className="codex-model" aria-label="Codex 模型设置">
  {view&&<>
   <div className="codex-model-fields">
    <label>Codex 模型<select disabled={busy} value={custom!==undefined?'#custom':model??''} onChange={e=>{
     if(e.target.value==='#custom'){setProbe(undefined);setSaved(false);setCustom('');}
     else changeModel(e.target.value||null);
    }}>
     <option value="">{follow(view.defaults.model)}</option>
     {model&&!view.models.some(item=>item.id===model)&&<option value={model}>{model}</option>}
     {view.models.map(item=><option key={item.id} value={item.id}>{item.id}</option>)}
     <option value="#custom">自定义模型…</option>
    </select></label>
    <label>推理强度<select disabled={busy||custom!==undefined} value={effort??''} onChange={e=>void save(model,e.target.value||null)}>
     <option value="">{follow(view.defaults.effort)}</option>
     {effort&&!levels.includes(effort)&&<option disabled value={effort}>{effort}（不可用）</option>}
     {levels.map(level=><option key={level} value={level}>{Object.hasOwn(labels,level)?labels[level]+' · ':''}{level}</option>)}
    </select></label>
   </div>
   {custom!==undefined&&<form className="workspace-inline" onSubmit={e=>{e.preventDefault();changeModel(custom.trim());}}>
    <input aria-label="自定义模型 ID" placeholder="输入模型 ID" required maxLength={160} value={custom} disabled={busy} onChange={e=>setCustom(e.target.value)}/>
    <button type="submit" className="secondary" disabled={busy||!custom.trim()}>应用</button>
    <button type="button" className="text-button" disabled={busy} onClick={()=>{setCustom(undefined);setError('');}}>取消</button>
   </form>}
   {!effort&&view.defaults.effort&&!levels.includes(view.defaults.effort)&&<p className="flow-error" role="alert">本机强度不在该模型的可选范围内，请单独选择推理强度。</p>}
   <div className="codex-model-test">
    <span className="form-note" role="status">{saving?'正在保存…':probe==='running'?'正在测试该成员的模型…':probe==='ready'?'测试通过，Codex 已回复。':saved?'已保存，仅对该成员的新请求生效。':'选择后自动保存，仅对该成员生效。'}</span>
    <button type="button" className="secondary" disabled={busy||custom!==undefined} onClick={()=>void testConnection()}>测试连接</button>
   </div>
  </>}
  {!view&&!error&&<p role="status">正在读取 Codex 设置…</p>}
  {error&&<p className="flow-error" role="alert">{error}<button type="button" className="text-button" onClick={()=>{setError('');setView(undefined);setCustom(undefined);setRetry(n=>n+1);}}>重新读取</button></p>}
 </section>;
}
