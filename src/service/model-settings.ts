import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {sharedRuntime} from '../runtime/native.js';
import {KTeamError,fields,record,text} from '../errors.js';
import {readModelImport,modelImportSources} from './model-import.js';
import {isLocalVoiceModel} from './voice-local-model.js';
import {readXiaokModels,type XiaokKeychain} from './installed-app-import.js';
const digest=(path:string)=>existsSync(path)?createHash('sha256').update(readFileSync(path)).digest('hex'):'missing';
const endpoint=(value:unknown)=>{let url:URL;try{url=new URL(text(value,'model_endpoint',2048));}catch{throw new KTeamError('model_endpoint_invalid');}if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw new KTeamError('model_endpoint_invalid');return url.href.replace(/\/$/,'');};
const key=(value:unknown)=>{if(typeof value!=='string'||value.length>16384||/[\r\n\0]/.test(value))throw new KTeamError('model_key_invalid');return value;};
/** KTeam owns this configuration. Secrets never appear in a view or IPC response. */
export class ModelSettings{
 private busy=false;
 /** `xiaokKeychain` only replaces the OS keychain for tests; it is used by importXiaok and nothing else. */
 constructor(private readonly xiaokKeychain?:XiaokKeychain,private readonly afterSave?:()=>Promise<unknown>){}
 private async edit(value:unknown,action:(core:any,config:any,input:Record<string,unknown>)=>Promise<void>){
  if(this.busy)throw new KTeamError('model_settings_busy',409);this.busy=true;
  try{const input=record(value),core=await sharedRuntime(),path=join(core.getConfigDir(),'config.json');if(input.expectedRevision!==digest(path))throw new KTeamError('model_settings_changed',409);const snapshot=new core.ProtectedJsonFile(path).readPublic(),config=core.normalizeConfig(snapshot.value??{schemaVersion:2,providers:{},models:{},defaultProvider:'',defaultModelId:'',defaultMode:'interactive'});
   const hasProviderCredentials=(id:string)=>snapshot.credentialPaths.some((path:string[])=>path[0]==='providers'&&path[1]===id);
   await action({...core,hasProviderCredentials},config,input);
   const result=await this.view();if(!this.afterSave)return result;let assistantSetup:unknown;try{assistantSetup=await this.afterSave();}catch(error){assistantSetup={state:'needs_attention',code:error instanceof KTeamError?error.code:'assistant_setup_failed'};}return {...result,assistantSetup};}finally{this.busy=false;}
 }
 async view(){const core=await sharedRuntime(),path=join(core.getConfigDir(),'config.json'),snapshot=new core.ProtectedJsonFile(path).readPublic(),config=core.normalizeConfig(snapshot.value??{schemaVersion:2,providers:{},models:{},defaultProvider:'',defaultModelId:'',defaultMode:'interactive'}),hasKey=(parts:string[])=>snapshot.credentialPaths.some((p:string[])=>JSON.stringify(p)===JSON.stringify(parts));return {ok:true,revision:digest(path),credentialStore:core.getCredentialStore(),importSources:modelImportSources(),defaultModelId:config.defaultModelId,models:Object.entries(config.models).map(([id,m]:[string,any])=>{const provider=config.providers[m.provider]??{};return {id,providerId:m.provider,providerLabel:provider.label??m.provider,label:m.label??m.model,model:m.model,protocol:provider.protocol,baseUrl:provider.baseUrl??'',local:isLocalVoiceModel(provider),hasKey:hasKey(['providers',m.provider,'apiKey'])};}),systemOne:{model:config.systemOne?.model??'',baseUrl:config.systemOne?.baseUrl??'',hasKey:hasKey(['systemOne','apiKey'])},kim:{enabled:config.kimDecision?.enabled===true,baseUrl:config.kimDecision?.baseUrl??'http://127.0.0.1:8765'}};}
 save(value:unknown){return this.edit(value,async(core,config,input)=>{
  fields(input,['expectedRevision','id','label','model','protocol','baseUrl','apiKey','makeDefault','providerId','providerLabel']);
  if(!['openai_legacy','openai_responses','anthropic'].includes(String(input.protocol))||typeof input.makeDefault!=='boolean')throw new KTeamError('model_settings_input_invalid');
  const id=input.id===undefined?'model-'+randomUUID():text(input.id,'model_id',160);
  if(input.id!==undefined&&!Object.hasOwn(config.models,id))throw new KTeamError('model_not_found',404);
  const previous=config.models[id],providerId=previous?.provider??(input.providerId===undefined?'kteam-'+id:text(input.providerId,'provider_id',160));
  if(input.providerId!==undefined&&!Object.hasOwn(config.providers,providerId))throw new KTeamError('model_provider_not_found',404);
  const prior=config.providers[providerId];
  const provider={...prior,type:'custom',...(input.providerLabel!==undefined?{label:text(input.providerLabel,'provider_label',100)}:{}),
   protocol:input.protocol,baseUrl:endpoint(input.baseUrl)};
  // ProtectedJsonFile preserves existing keys and headers by provider ID. An
  // endpoint change must never silently rebind those credentials.
  if(prior&&core.hasProviderCredentials(providerId)&&(!prior.baseUrl||endpoint(prior.baseUrl)!==provider.baseUrl)){
   throw new KTeamError('model_credential_endpoint_changed',409);
  }
  if(input.apiKey!==undefined&&input.apiKey!=='')provider.apiKey=key(input.apiKey);
  const local=isLocalVoiceModel(provider);
  const model=text(input.model,'wire_model',local?4096:256);
  if(local&&/[\x00-\x1f\x7f]/u.test(model))throw new KTeamError('invalid_wire_model');
  config.providers[providerId]=provider;
  config.models[id]={...previous,provider:providerId,model,label:text(input.label,'model_label',100),
   capabilities:previous?.capabilities??['tools']};
  if(input.makeDefault||!local&&!config.defaultModelId){config.defaultModelId=id;config.defaultProvider=providerId;}
  new core.ProtectedJsonFile(join(core.getConfigDir(),'config.json')).saveKTeamPublic(config,input.expectedRevision);
 });}
 remove(value:unknown){return this.edit(value,async(core,config,input)=>{
  fields(input,['expectedRevision','id']);const id=text(input.id,'model_id',160),model=config.models[id];if(!model)throw new KTeamError('model_not_found',404);
  delete config.models[id];if(!Object.values(config.models).some((m:any)=>m.provider===model.provider))delete config.providers[model.provider];
  if(config.defaultModelId===id){config.defaultModelId=Object.keys(config.models)[0]??'';config.defaultProvider=config.models[config.defaultModelId]?.provider??'';}
  new core.ProtectedJsonFile(join(core.getConfigDir(),'config.json')).saveKTeamPublic(config,input.expectedRevision);
 });}
 async discover(value:unknown){
  const input=record(value);fields(input,['expectedRevision','providerId','baseUrl','protocol','apiKey']);const core=await sharedRuntime(),file=join(core.getConfigDir(),'config.json');
  if(input.expectedRevision!==digest(file))throw new KTeamError('model_settings_changed',409);
  const snapshot=new core.ProtectedJsonFile(file).readPublic(),config=core.normalizeConfig(snapshot.value??{schemaVersion:2,providers:{},models:{},defaultProvider:'',defaultModelId:''});
  const id=input.providerId===undefined?undefined:text(input.providerId,'provider_id',160),provider=id?config.providers[id]:undefined;if(id&&!provider)throw new KTeamError('model_provider_not_found',404);
  const baseUrl=endpoint(input.baseUrl??provider?.baseUrl),protocol=input.protocol??provider?.protocol;
  if(!['openai_legacy','openai_responses','anthropic'].includes(String(protocol)))throw new KTeamError('model_settings_input_invalid');
  const limit=isLocalVoiceModel({baseUrl,protocol})?4096:256;
  const unchanged=provider?.baseUrl&&endpoint(provider.baseUrl)===baseUrl&&provider.protocol===protocol;
  const secret=input.apiKey!==undefined?key(input.apiKey):id&&unchanged&&snapshot.credentialPaths.some((p:string[])=>JSON.stringify(p)===JSON.stringify(['providers',id,'apiKey']))?snapshot.resolve(['providers',id,'apiKey']):'';
  try{
   const headers:Record<string,string>={accept:'application/json'};if(secret){if(protocol==='anthropic'){headers['x-api-key']=secret;headers['anthropic-version']='2023-06-01';}else headers.authorization='Bearer '+secret;}
   const response=await fetch(baseUrl+(protocol==='anthropic'&&!baseUrl.endsWith('/v1')?'/v1/models':'/models'),{headers,redirect:'error',signal:AbortSignal.timeout(15000)});
   if(!response.ok)throw new KTeamError(response.status===401||response.status===403?'model_authentication_failed':'model_discovery_failed',502);
   const reader=response.body?.getReader();if(!reader)throw new KTeamError('model_discovery_failed',502);let body='',bytes=0;const decoder=new TextDecoder();try{for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>1024*1024)throw new KTeamError('model_discovery_failed',502);body+=decoder.decode(value,{stream:true});}}finally{await reader.cancel();}
   const result=JSON.parse(body),models=[...new Set<string>((Array.isArray(result.data)?result.data:[]).map((m:any)=>m?.id).filter((id:any)=>typeof id==='string'&&id.trim()&&id.length<=limit&&!/[\x00-\x1f\x7f]/.test(id)&&(!secret||!id.includes(secret))))].sort();
   if(input.expectedRevision!==digest(file))throw new KTeamError('model_settings_changed',409);return {ok:true,models};
  }catch(error){if(error instanceof KTeamError)throw error;throw new KTeamError('model_discovery_failed',502);}
 }
 storage(value:unknown){return this.edit(value,async(core,_config,input)=>{fields(input,['expectedRevision','kind']);if(!['file','keychain'].includes(String(input.kind)))throw new KTeamError('credential_storage_invalid');if(input.kind==='keychain'&&process.platform!=='darwin')throw new KTeamError('credential_storage_unavailable');core.setCredentialStore(input.kind);});}
 decision(value:unknown){return this.edit(value,async(core,config,input)=>{fields(input,['expectedRevision','systemOne','kim']);const system=record(input.systemOne),kim=record(input.kim);fields(system,['enabled','model','baseUrl','apiKey']);fields(kim,['enabled','baseUrl']);if(typeof system.enabled!=='boolean'||typeof kim.enabled!=='boolean')throw new KTeamError('decision_settings_invalid');if(system.enabled){config.systemOne={...config.systemOne,model:text(system.model,'decision_model',256),baseUrl:endpoint(system.baseUrl)};if(system.apiKey!==undefined)config.systemOne.apiKey=key(system.apiKey);}else delete config.systemOne;if(kim.enabled){const url=endpoint(kim.baseUrl);if(!['127.0.0.1','localhost','[::1]'].includes(new URL(url).hostname))throw new KTeamError('kim_loopback_required');config.kimDecision={...config.kimDecision,enabled:true,baseUrl:url};}else config.kimDecision={...config.kimDecision,enabled:false};new core.ProtectedJsonFile(join(core.getConfigDir(),'config.json')).saveKTeamPublic(config,input.expectedRevision);});}
 async importProvider(value:unknown){let report:any;const result=await this.edit(value,async(core,config,input)=>{fields(input,['expectedRevision','source','content']);const parsed=readModelImport(String(input.source),input.content);let added=0,duplicates=0;for(const m of parsed.models){const baseUrl=endpoint(m.baseUrl);if(Object.values(config.models).some((v:any)=>v.model===m.model&&config.providers[v.provider]?.baseUrl===baseUrl)){duplicates++;continue;}const id='import-'+randomUUID(),provider='kteam-'+id;config.providers[provider]={type:'custom',protocol:m.protocol,baseUrl,...(m.apiKey?{apiKey:key(m.apiKey)}:{})};config.models[id]={provider,model:text(m.model,'wire_model',256),label:text(m.label,'model_label',100),capabilities:['tools']};if(!config.defaultModelId){config.defaultModelId=id;config.defaultProvider=provider;}added++;}report={added,duplicates,skippedOAuth:parsed.skipped.length};if(added)new core.ProtectedJsonFile(join(core.getConfigDir(),'config.json')).saveKTeamPublic(config,input.expectedRevision);});return {...result,importReport:report};}
 /** 「从小K导入」: the only caller of readXiaokModels. All xiaok reads finish before KTeam's config and credentials
  * are written in one save, so a failed or denied read leaves KTeam unchanged. */
 importXiaok(value:unknown){return this.edit(value,async(core,config,input)=>{
  fields(input,['expectedRevision']);const imported=readXiaokModels(core,this.xiaokKeychain),hadDefault=!!config.defaultModelId;
  for(const [id,m] of Object.entries(imported.models) as [string,any][]){if(Object.hasOwn(config.models,id))continue;if(['__proto__','prototype','constructor'].includes(id)||id.length>160)throw new KTeamError('model_import_schema_unsupported');const provider=imported.providers[m.provider];if(!provider)continue;if(provider.baseUrl)provider.baseUrl=endpoint(provider.baseUrl);const pid=!Object.hasOwn(config.providers,m.provider)||JSON.stringify(config.providers[m.provider])===JSON.stringify(provider)?m.provider:'import-'+randomUUID();if(['__proto__','prototype','constructor'].includes(pid))throw new KTeamError('model_import_schema_unsupported');config.providers[pid]=provider;config.models[id]={...m,provider:pid};if(!config.defaultModelId||!hadDefault&&id===imported.defaultModelId){config.defaultModelId=id;config.defaultProvider=pid;}}
  if(!config.systemOne&&imported.systemOne)config.systemOne=imported.systemOne;if(!config.kimDecision&&imported.kimDecision)config.kimDecision=imported.kimDecision;new core.ProtectedJsonFile(join(core.getConfigDir(),'config.json')).saveKTeamPublic(config,input.expectedRevision);
 });}
}
