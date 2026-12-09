import {installCuaDriver} from './cua-installer.js';
import {findCuaDriver,inspectCuaDriver,readCuaDriverVersions,type CuaControlAction} from './cua-driver.js';
import {createHash,randomUUID} from 'node:crypto';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {sharedRuntime} from '../runtime/native.js';
import {KTeamError,fields,record,text} from '../errors.js';
import {defaultApprovalSettings} from '../protocol/approval-settings.js';
import {parseApprovalSettings} from './approval-settings.js';
import {verifyMail} from '../runtime/mail-connector.js';

export const integrationDefaults=()=>({web:{search:{provider:'duckduckgo'},fetch:{provider:'basic'}},memory:{enabled:true,autoCompact:true,retrievalLimit:10,embedding:{provider:'local',model:'all-MiniLM-L6-v2',apiUrl:'http://localhost:11434/v1',dimensions:384}},voice:{voice:'',rate:180,asrEnabled:false,baseUrl:'',model:'',language:'zh',profiles:{} as Record<string,any>,defaultProfileId:''},approval:defaultApprovalSettings(),tools:{disabled:[] as string[],descriptions:{} as Record<string,string>},mcp:{} as Record<string,any>,cua:{enabled:false,command:'',args:['mcp'] as string[]},mail:{} as Record<string,any>});
const digest=(file:string)=>existsSync(file)?createHash('sha256').update(readFileSync(file)).digest('hex'):'missing';
const fail=():never=>{throw new KTeamError('integration_input_invalid');};
const bool=(v:unknown)=>typeof v==='boolean'?v:fail();
const number=(v:unknown,min:number,max:number)=>Number.isInteger(v)&&Number(v)>=min&&Number(v)<=max?Number(v):fail();
const str=(v:unknown,max=2048)=>typeof v==='string'&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v)?v:fail();
const required=(v:unknown,max=2048)=>str(text(v,'integration_value',max),max);
const strings=(v:unknown)=>Array.isArray(v)&&v.length<=128?v.map(s=>str(s,8192)):fail();
const map=(v:unknown)=>{const input=record(v);if(Object.keys(input).length>64)fail();const out:Record<string,string>={};for(const [k,val]of Object.entries(input)){if(!/^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/.test(k)||['__proto__','constructor','prototype'].includes(k))fail();out[k]=str(val,16384);}return out;};
const url=(v:unknown,webSocket=false)=>{const value=required(v);let u:URL;try{u=new URL(value);}catch{return fail();}if(!(webSocket?['http:','https:','ws:','wss:']:['http:','https:']).includes(u.protocol)||u.username||u.password||u.hash||u.search)fail();return value.replace(/\/$/,'');};
const host=(v:unknown)=>{const s=required(v,253);if(!/^[A-Za-z0-9.:[\]-]+$/.test(s))fail();return s;};
function mcpValue(v:Record<string,unknown>,prior:any={}){
 fields(v,['name','type','enabled','command','args','url','env','headers']);const next:any={...prior,name:required(v.name,80),type:str(v.type,16),enabled:bool(v.enabled)};
 if(!/^[\w.-]{1,80}$/.test(next.name)||['__proto__','constructor','prototype'].includes(next.name))fail();
 if(next.type==='stdio'){next.command=required(v.command);next.args=strings(v.args);if(v.env!==undefined)next.env={...(prior.env??{}),...map(v.env)};delete next.url;delete next.headers;}
 else if(['http','sse','ws'].includes(next.type)){next.url=url(v.url,true);const protocol=new URL(next.url).protocol;if(next.type==='ws'?!['ws:','wss:'].includes(protocol):!['http:','https:'].includes(protocol))fail();if(v.headers!==undefined)next.headers={...(prior.headers??{}),...map(v.headers)};delete next.command;delete next.args;delete next.env;}
 else fail();return next;
}
const validToolName=(name:string)=>/^[A-Za-z][\w.-]{0,159}$/.test(name);
async function snapshot(){const core=await sharedRuntime(),file=join(core.getConfigDir(),'integrations.json'),snap=new core.ProtectedJsonFile(file).readPublic();return {...snap,config:(()=>{const defaults=integrationDefaults(),saved=snap.value??{};return {...defaults,...saved,approval:saved.approval===undefined?defaults.approval:parseApprovalSettings(saved.approval),voice:{...defaults.voice,...saved.voice}};})(),file};}
export async function readIntegrations(section?:string,includeDisabled=false){const snap=await snapshot(),config=snap.config;for(const path of snap.credentialPaths as string[][]){const [group,id]=path;const selected=group==='web'&&(!section||['search','fetch'].includes(section))&&path.at(-1)===(config.web as any)[id!]?.provider+'ApiKey'||group==='mail'&&(!section||section==='mail')&&(includeDisabled||config.mail[id!]?.enabled)||group==='mcp'&&(!section||section==='mcp')&&(includeDisabled||config.mcp[id!]?.enabled)||group==='voice'&&(!section||section==='voice')&&config.voice.asrEnabled&&(path[1]==='profiles'?config.voice.defaultProfileId===path[2]:!config.voice.defaultProfileId);if(!selected)continue;let node=config as any;for(const part of path.slice(0,-1))node=node[part]??={};node[path.at(-1)!]=snap.resolve(path);}return config;}
export async function integrationRevision(){const core=await sharedRuntime();return digest(join(core.getConfigDir(),'integrations.json'));}
/** Voice preferences do not revoke active model/tool execution. */
export async function runtimeIntegrationRevision(){const snap=await snapshot();const raw=snap.digest==='missing'?integrationDefaults():JSON.parse(readFileSync(snap.file,'utf8'));delete raw.voice;if(raw.approval?.mode==='auto-review'&&raw.approval.rules?.length===0)delete raw.approval;if(raw.$xiaokCredentials){raw.$xiaokCredentials.entries=raw.$xiaokCredentials.entries.filter((r:any)=>r.path[0]!=='voice');if(!raw.$xiaokCredentials.entries.length)delete raw.$xiaokCredentials;}return createHash('sha256').update(JSON.stringify(raw)).digest('hex');}
function safeView(value:any,paths:string[][]){const out=structuredClone(value),has=(path:string[])=>paths.some(p=>JSON.stringify(p)===JSON.stringify(path));for(const group of ['search','fetch'])for(const key of ['tavilyApiKey','braveApiKey','firecrawlApiKey','deepseekApiKey','jinaApiKey']){out.web[group]['has'+key[0]!.toUpperCase()+key.slice(1)]=has(['web',group,key]);delete out.web[group][key];}out.voice.hasApiKey=has(['voice','apiKey']);delete out.voice.apiKey;for(const [id,profile]of Object.entries(out.voice.profiles??{}) as [string,any][]){for(const key of ['apiKey','appKey','accessKey']){if(key==='apiKey'||profile.provider==='volcengine')profile['has'+key[0]!.toUpperCase()+key.slice(1)]=has(['voice','profiles',id,key]);delete profile[key];}}for(const [id,server]of Object.entries(out.mcp) as [string,any][]){server.envKeys=paths.filter(p=>p[0]==='mcp'&&p[1]===id&&p[2]==='env').map(p=>p[3]);server.headerKeys=paths.filter(p=>p[0]==='mcp'&&p[1]===id&&p[2]==='headers').map(p=>p[3]);delete server.env;delete server.headers;}for(const [id,account]of Object.entries(out.mail) as [string,any][]){account.hasPassword=has(['mail',id,'password']);delete account.password;}return out;}
export class IntegrationSettings{
 private busy=false;private disposed=false;private installer?:AbortController;private installation?:Promise<void>;
 private checks=new Map<string,any>();
 private mcpChecks=new Map<AbortController,Promise<any>>();
 async view(){const snap=await snapshot();return {ok:true,cuaSupported:process.platform==='darwin',cuaDriver:findCuaDriver(),platform:process.platform,checks:Object.fromEntries([...this.checks].filter(([,v])=>v.revision===snap.digest)),revision:snap.digest,settings:safeView(snap.config,snap.credentialPaths)};}
 async close(){
  this.disposed=true;
  this.installer?.abort();
  for(const controller of this.mcpChecks.keys())controller.abort();
  await Promise.allSettled([...(this.installation?[this.installation]:[]),...this.mcpChecks.values()]);
 }
 private async probeMcpTools(core:any,config:any,revision:unknown,owned:boolean){
  if(this.disposed)throw new KTeamError('integration_busy',409);
  const controller=new AbortController();
  const processes=new Map<string,string>();
  const probe=async()=>{
   const connection=await core.createMcpClientConnection('kteam-settings-test',config,{
    startupSignal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]),
   });
   try{return await connection.client.listTools(undefined,{signal:controller.signal,timeout:15000});}
   finally{await connection.close();}
  };
  const check=async()=>{
   try{
    if(!owned)return await probe();
    return await core.withHarnessProcessOwner({
     cwd:process.cwd(),signal:controller.signal,
     assertCurrent:async()=>{
      controller.signal.throwIfAborted();
      if(revision!==await integrationRevision())throw new KTeamError('integration_changed',409);
     },
     record:({invocationId,state}:{invocationId:string;state:string})=>{processes.set(invocationId,state);},
    },probe);
   }finally{
    controller.abort();
    const deadline=Date.now()+4000;
    // The SDK closes its immediate child. Require the supervisor's process-tree receipt as well.
    while([...processes.values()].some(state=>state!=='stopped')){
     if([...processes.values()].includes('unknown')||Date.now()>=deadline)throw new KTeamError('mcp_probe_stop_unconfirmed',503);
     await delay(25);
    }
   }
  };
  const pending=check();
  this.mcpChecks.set(controller,pending);
  try{return await pending;}
  finally{this.mcpChecks.delete(controller);}
 }
 async controlCua(value:unknown){
  const input=record(value),action=input.action;
  if(action==='versions'){
   fields(input,['action','refresh']);
   if(input.refresh!==undefined&&typeof input.refresh!=='boolean')return fail();
   return {ok:true,...await readCuaDriverVersions(findCuaDriver(),input.refresh===true)};
  }
  fields(input,['expectedRevision','action']);
  if(action!=='inspect'&&action!=='enable'&&action!=='disable'&&action!=='install')return fail();
  return this.applyCuaControl(action,input.expectedRevision);
 }

 private async applyCuaControl(action:CuaControlAction,expectedRevision:unknown){
  if(this.busy||this.disposed)throw new KTeamError('integration_busy',409);
  this.busy=true;
  try{
   const snap=await snapshot();
   if(snap.digest!==expectedRevision)throw new KTeamError('integration_changed',409);
   if(action!=='disable'&&process.platform!=='darwin')throw new KTeamError('cua_macos_required');
   let driver=findCuaDriver();
   const prior=snap.config.cua;
   const selected=prior.command?prior:{...prior,args:['mcp']};
   const install=action==='install'||(action==='enable'&&!driver&&!prior.command);
   if(install){
    if(this.disposed)throw new KTeamError('integration_busy',409);
    this.installer=new AbortController();
    this.installation=installCuaDriver(this.installer.signal,driver);
    await this.installation;
    driver=findCuaDriver();
    if(!driver)throw new KTeamError('cua_install_failed',502);
   }
   const cuaStatus=action==='disable'?null:await inspectCuaDriver(driver,selected);
   const next=action==='disable'&&prior.enabled?{...prior,enabled:false}
    :action==='enable'&&cuaStatus?.readiness==='ready'&&!prior.enabled?{...selected,enabled:true,command:selected.command||driver}:prior;
   if(this.disposed)throw new KTeamError('integration_busy',409);
   if(await integrationRevision()!==expectedRevision)throw new KTeamError('integration_changed',409);
   if(install||next!==prior){
    const core=await sharedRuntime();
    const config={...snap.config,cua:next,...(install?{cuaInstallation:{id:randomUUID(),installedAt:new Date().toISOString()}}:{})};
    new core.ProtectedJsonFile(snap.file).saveKTeamPublic(config,snap.digest);
   }
   return {...await this.view(),cuaStatus};
  }finally{this.installer=undefined;this.installation=undefined;this.busy=false;}
 }

 async save(value:unknown){if(this.busy)throw new KTeamError('integration_busy',409);this.busy=true;try{const input=record(value);fields(input,['expectedRevision','section','value','id','remove']);const core=await sharedRuntime(),file=join(core.getConfigDir(),'integrations.json');if(input.expectedRevision!==digest(file))throw new KTeamError('integration_changed',409);const snap=await snapshot(),config=snap.config,section=String(input.section);if(!['web','memory','voice','mcp','cua','mail','tools','approval'].includes(section))fail();
  if(input.remove!==undefined){if(input.remove!==true||!['mcp','mail'].includes(section))fail();const id=required(input.id,80);if(!Object.hasOwn((config as any)[section],id))throw new KTeamError('integration_not_found',404);delete (config as any)[section][id];}
  else{const v=record(input.value);
   if(section==='web'){fields(v,['search','fetch']);for(const kind of ['search','fetch']){const row=record(v[kind]),allowed=kind==='search'?['duckduckgo','tavily','brave','firecrawl','deepseek']:['basic','jina','firecrawl','deepseek'];fields(row,kind==='search'?['provider','tavilyApiKey','braveApiKey','firecrawlApiKey','deepseekApiKey']:['provider','jinaApiKey','firecrawlApiKey','deepseekApiKey','firecrawlBaseUrl']);if(!allowed.includes(String(row.provider)))fail();const next={...(config.web as any)[kind],provider:row.provider};for(const [k,val]of Object.entries(row))if(k!=='provider')next[k]=k.endsWith('Url')&&val?url(val):str(val,16384);(config.web as any)[kind]=next;}}
   if(section==='memory'){fields(v,['enabled','autoCompact','retrievalLimit','embedding']);config.memory={...config.memory,enabled:bool(v.enabled),autoCompact:bool(v.autoCompact),retrievalLimit:number(v.retrievalLimit,1,30)};if(v.embedding!==undefined){const e=record(v.embedding);fields(e,['provider','model','apiUrl','dimensions']);if(!['local','api'].includes(String(e.provider)))fail();const apiUrl=url(e.apiUrl);if(e.provider==='api'&&!['127.0.0.1','localhost','[::1]'].includes(new URL(apiUrl).hostname))throw new KTeamError('memory_embedding_loopback_required');config.memory.embedding={provider:e.provider as 'local'|'api',model:required(e.model,160),apiUrl,dimensions:number(e.dimensions,1,4096)};}}
   if(section==='approval')config.approval=parseApprovalSettings(v);
   if(section==='tools'){
    fields(v,['disabled','descriptions']);const disabled=strings(v.disabled);if(new Set(disabled).size!==disabled.length||disabled.some(n=>!validToolName(n)))fail();
    const descriptions=record(v.descriptions);if(Object.keys(descriptions).length>128)fail();const clean:Record<string,string>={};for(const [name,description]of Object.entries(descriptions)){if(!validToolName(name)||typeof description!=='string'||!description.trim()||description.length>16000||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(description))fail();clean[name]=description as string;}
    config.tools={disabled,descriptions:clean};
   }
   if(section==='voice'){
    fields(v,['voice','rate','asrEnabled','baseUrl','model','language','apiKey','profiles','defaultProfileId']);
    config.voice={...config.voice,voice:str(v.voice,120),rate:number(v.rate,80,400),asrEnabled:bool(v.asrEnabled),baseUrl:v.baseUrl?url(v.baseUrl):'',model:str(v.model,160),language:str(v.language,16),...(v.apiKey!==undefined?{apiKey:str(v.apiKey,16384)}:{})};
    if(v.profiles!==undefined){const profiles=record(v.profiles);if(Object.keys(profiles).length>16)fail();const next:Record<string,any>={};for(const [id,raw]of Object.entries(profiles)){if(!/^[\w.-]{1,80}$/.test(id)||['__proto__','constructor','prototype'].includes(id))fail();const row=record(raw);fields(row,['name','provider','baseUrl','model','apiKey','appKey','accessKey','authMode','resourceId']);
     const prior=config.voice.profiles?.[id],provider=row.provider??'whisper';if(!['whisper','qwen','volcengine'].includes(String(provider))||prior&&(prior.provider??'whisper')!==provider)fail();
     const profile:any={name:required(row.name,80),provider,baseUrl:url(row.baseUrl,provider==='volcengine'),model:required(row.model,160)};
     const secret=(key:string)=>{if(row[key]!==undefined&&row[key]!=='')profile[key]=required(row[key],16384).trim();};
     if(provider==='volcengine'){profile.authMode=row.authMode??'api-key';if(!['api-key','app-access-key'].includes(profile.authMode))fail();profile.resourceId=required(row.resourceId,160);if(profile.authMode==='app-access-key'){secret('appKey');secret('accessKey');}else secret('apiKey');}
     else secret('apiKey');
     const keys=provider==='volcengine'&&profile.authMode==='app-access-key'?['appKey','accessKey']:['apiKey'];
     if(provider!=='whisper'&&keys.some(key=>!profile[key]&&!snap.credentialPaths.some((p:string[])=>JSON.stringify(p)===JSON.stringify(['voice','profiles',id,key]))))throw new KTeamError('voice_credentials_required');
     next[id]=profile;}config.voice.profiles=next;}
    if(v.defaultProfileId!==undefined)config.voice.defaultProfileId=str(v.defaultProfileId,80);
    if(config.voice.defaultProfileId&&!Object.hasOwn(config.voice.profiles,config.voice.defaultProfileId))fail();
    if(config.voice.asrEnabled&&!config.voice.defaultProfileId&&(!config.voice.baseUrl||!config.voice.model))fail();
   }
   if(section==='cua'){fields(v,['enabled','command','args']);config.cua={enabled:bool(v.enabled),command:str(v.command),args:strings(v.args)};if(config.cua.enabled&&!config.cua.command.trim())fail();if(config.cua.enabled&&process.platform!=='darwin')throw new KTeamError('cua_macos_required');}
   if(section==='mcp'){const id=input.id===undefined?'mcp-'+randomUUID():required(input.id,80);if(input.id!==undefined&&!Object.hasOwn(config.mcp,id))throw new KTeamError('integration_not_found',404);if(Object.keys(config.mcp).length>=32&&!input.id)fail();config.mcp[id]=mcpValue(v,config.mcp[id]??{});if(Object.entries(config.mcp).some(([other,row])=>other!==id&&(row as any).name===config.mcp[id].name))fail();}
   if(section==='mail'){fields(v,['name','enabled','username','password','imapHost','imapPort','imapSecure','smtpHost','smtpPort','smtpSecure']);const id=input.id===undefined?'mail-'+randomUUID():required(input.id,80);if(input.id!==undefined&&!Object.hasOwn(config.mail,id))throw new KTeamError('integration_not_found',404);if(Object.keys(config.mail).length>=16&&!input.id)fail();const prior=config.mail[id]??{},next={...prior,name:required(v.name,80),enabled:bool(v.enabled),username:required(v.username,320),imapHost:host(v.imapHost),imapPort:number(v.imapPort,1,65535),imapSecure:bool(v.imapSecure),smtpHost:v.smtpHost?host(v.smtpHost):'',smtpPort:number(v.smtpPort,1,65535),smtpSecure:bool(v.smtpSecure),...(v.password!==undefined?{password:str(v.password,16384)}:{})};if(next.enabled&&!next.password&&!snap.credentialPaths.some((p:string[])=>JSON.stringify(p)===JSON.stringify(['mail',id,'password'])))throw new KTeamError('mail_password_required');config.mail[id]=next;}
  }
  new core.ProtectedJsonFile(file).saveKTeamPublic(config,input.expectedRevision);return await this.view();
 }finally{this.busy=false;}}
 async importMcp(value:unknown){
  if(this.busy)throw new KTeamError('integration_busy',409);this.busy=true;
  try{const input=record(value);fields(input,['expectedRevision','content']);const snap=await snapshot();if(input.expectedRevision!==snap.digest)throw new KTeamError('integration_changed',409);
   if(typeof input.content!=='string'||input.content.length>256*1024)throw new KTeamError('mcp_import_invalid');let parsed:any;try{parsed=record(JSON.parse(input.content));}catch{throw new KTeamError('mcp_import_invalid');}
   const servers=record(parsed.mcpServers??parsed);if(!Object.keys(servers).length||Object.keys(servers).length>32)throw new KTeamError('mcp_import_invalid');let added=0,duplicates=0;
   for(const [name,raw]of Object.entries(servers)){if(Object.values(snap.config.mcp).some((r:any)=>r.name===name)){duplicates++;continue;}const row=record(raw);fields(row,['type','command','args','url','env','headers','disabled','enabled']);if(row.disabled!==undefined&&typeof row.disabled!=='boolean'||row.enabled!==undefined&&typeof row.enabled!=='boolean')fail();const {disabled,enabled,...connection}=row;
    const next=mcpValue({...connection,name,type:row.type??(row.command?'stdio':'http'),enabled:false,args:row.args??[]});snap.config.mcp['mcp-'+randomUUID()]=next;added++;
   }
   if(Object.keys(snap.config.mcp).length>32)fail();const core=await sharedRuntime();if(added)new core.ProtectedJsonFile(snap.file).saveKTeamPublic(snap.config,input.expectedRevision);return {...await this.view(),importReport:{added,duplicates}};
  }finally{this.busy=false;}
 }
 async test(value:unknown):Promise<any>{const input=record(value);fields(input,['expectedRevision','kind','id']);if(input.expectedRevision!==await integrationRevision())throw new KTeamError('integration_changed',409);const core=await sharedRuntime(),config=await readIntegrations(String(input.kind),true);try{
  if(input.kind==='search'||input.kind==='fetch'){const registry=new core.ConnectorRegistry(config.web);const result=input.kind==='search'?await registry.runSearch({query:'KTeam',count:1,signal:AbortSignal.timeout(15000)}):await registry.runFetch({url:'https://example.com',maxChars:1000,signal:AbortSignal.timeout(15000)});if(result.fallback||result.effective!=='web_'+input.kind+'.'+(config.web as any)[input.kind].provider)throw new KTeamError('integration_provider_fallback',502);return {ok:true,provider:result.effective};}
  if(input.kind==='mail'){const account=config.mail[required(input.id,80)];if(!account)throw new KTeamError('integration_not_found',404);await verifyMail(account);return {ok:true};}
  if(input.kind==='mcp'||input.kind==='cua'){
   const row=input.kind==='cua'?config.cua:config.mcp[required(input.id,80)];
   if(!row)throw new KTeamError('integration_not_found',404);
   const target=input.kind==='cua'?{type:'stdio',command:row.command,args:row.args}:row;
   const list=await this.probeMcpTools(core,target,input.expectedRevision,input.kind==='mcp'&&target.type==='stdio');
   if(input.kind==='cua')core.selectMacosCuaAbiProfile(core.macosCuaCatalog(list.tools));
   const secrets:string[]=[];
   for(const values of [row.env,row.headers])for(const value of Object.values(values??{}))if(typeof value==='string'&&value)secrets.push(value);
   const clean=(value:unknown)=>{
    let result=core.redactSecrets(String(value??'')).text;
    for(const secret of secrets)result=result.replaceAll(secret,'[redacted]');
    return result.slice(0,4000);
   };
   const catalog=list.tools.slice(0,200).map((tool:any)=>({name:clean(tool.name),description:clean(tool.description)}));
   if(input.expectedRevision!==await integrationRevision())throw new KTeamError('integration_changed',409);
   if(this.disposed)throw new KTeamError('integration_busy',409);
   const report={ok:true,revision:input.expectedRevision,checkedAt:new Date().toISOString(),tools:catalog.map((tool:{name:string})=>tool.name),catalog};
   this.checks.set(String(input.kind)+':'+String(input.id??''),report);
   return report;
  }
  if(input.kind==='memory'){const embedding=config.memory.embedding;if(embedding.provider!=='api')return {ok:true,provider:'local'};const response=await fetch(embedding.apiUrl+'/embeddings',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({model:embedding.model,input:'KTeam memory connection test'}),redirect:'error',signal:AbortSignal.timeout(15000)});if(!response.ok)throw new KTeamError('integration_test_failed',502);const result:any=await response.json(),vector=result.data?.[0]?.embedding;if(!Array.isArray(vector)||vector.length!==embedding.dimensions||!vector.every((v:any)=>typeof v==='number'&&Number.isFinite(v)))throw new KTeamError('memory_embedding_dimensions');return {ok:true,dimensions:vector.length};}
  throw new KTeamError('integration_test_invalid');
 }catch(error){if(error instanceof KTeamError)throw error;throw new KTeamError('integration_test_failed',502);}}
}
