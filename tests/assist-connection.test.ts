import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chmod,mkdir,mkdtemp,rename,rm,symlink,utimes,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {bindAssistTools,connectDriver,driverVersion,guardTools} from '../desktop/assist-connection.js';

const live=()=>new AbortController().signal;

test('复用连接时核对整个签名包，替换同名文件、资源或签名后均失效',async()=>{
 const root=await mkdtemp(join(tmpdir(),'kteam-driver-version-'));
 try{
  const contents=join(root,'CuaDriver.app','Contents');
  const command=join(contents,'MacOS','cua-driver');
  const seal=join(contents,'_CodeSignature','CodeResources');
  await mkdir(join(contents,'MacOS'),{recursive:true});
  await mkdir(join(contents,'_CodeSignature'));
  await writeFile(command,'test');
  await writeFile(seal,'seal');
  const stamp=new Date('2026-01-01T00:00:00Z');
  await utimes(seal,stamp,stamp);
  const version=()=>driverVersion(command,live());
  let last=await version();
  assert.ok(last);
  assert.equal(await version(),last);
  for(const change of [
   async()=>{await writeFile(seal,'gone');await utimes(seal,stamp,stamp);},
   ()=>writeFile(join(contents,'Info.plist'),'info'),
   ()=>writeFile(command,'size'),
   async()=>{await writeFile(command+'.new','size');await rename(command+'.new',command);},
  ]){
   await change();
   const next=await version();
   assert.ok(next);assert.notEqual(next,last);
   last=next;
  }
  await assert.rejects(driverVersion(command,AbortSignal.abort()),/assist_cancelled/);
  if(process.platform==='darwin'){
   await chmod(command,0o755);
   await assert.rejects(connectDriver(command,live(),(await version())!),/assist_capture/);
   await symlink(seal,join(contents,'alias'));
   assert.equal(await version(),undefined);
  }
 }finally{await rm(root,{recursive:true,force:true});}
});

type Client=Parameters<typeof guardTools>[0];
function session(){
 const log:string[]=[];
 const source={bundle_id:'com.trycua.driver',disclaim_env:false};
 const permissions={source,accessibility:true,screen_recording:true};
 const controls={recording:false,error:false,changed:false};
 const prompt={type:'boolean'};
 const wait={type:'string',enum:['default','none']};
 const tool=(name:string,properties:Record<string,{type?:string;enum?:string[]}>={})=>({name,inputSchema:{type:'object' as const,properties}});
 const tools=[tool('check_permissions',{prompt,probe_direct_capture:{type:'boolean'}}),
  tool('get_window_state',{display_only:{},pid:{},window_id:{},include_accessibility_tree:{},include_screenshot:{},max_dimension:{}}),
  tool('run_steps'),tool('click',{post_action_wait:wait}),tool('get_recording_state')];
 const client:Client={
  async assertCurrent(){if(controls.changed)throw Error('assist_changed');},
  async listTools(_,options){
   assert.equal(options?.cacheMode,'refresh');
   log.push('list');
   return {tools};
  },
  async callTool({name,arguments:args}){
   log.push(name);
   if(name==='check_permissions'){
    assert.deepEqual(args,{prompt:false,probe_direct_capture:false});
    return {isError:controls.error,structuredContent:permissions,content:[]};
   }
   if(name==='get_recording_state')return {structuredContent:{enabled:controls.recording},content:[]};
   assert.equal(name,'get_window_state');
   return {structuredContent:{ok:true},content:[]};
  },
 };
 return {guard:(signal=live(),dispatch?:Promise<unknown>)=>guardTools(client,signal,dispatch),log,controls,permissions,tools,prompt,wait};
}

test('点击回包前只刷新工具，拒绝、取消或撤权均不能提前读取或重发',async()=>{
 for(const mode of ['success','failed','cancelled','revoked']){
  const s=session(),controller=new AbortController();
  await s.guard();
  s.log.length=0;
  let finish!:()=>void;
  const dispatch=new Promise<void>((resolve,reject)=>{
   finish=()=>mode==='failed'?reject(Error('assist_effect_unknown')):resolve();
  });
  const read=s.guard(controller.signal,dispatch).then(call=>call('get_window_state',{}));
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(s.log,['list']);
  if(mode==='cancelled')controller.abort();
  if(mode==='revoked')s.permissions.accessibility=false;
  finish();
  if(mode==='success'){
   await read;
   assert.deepEqual(s.log,['list','check_permissions','get_recording_state','get_window_state']);
  }else{
   await assert.rejects(read,mode==='failed'?/assist_effect_unknown/:mode==='revoked'?/assist_permission/:/assist_cancelled/);
   assert.deepEqual(s.log,mode==='revoked'?['list','check_permissions']:['list']);
  }
 }
});

test('授权始终取自当前驱动进程，权限撤销、来源变化、回报异常均阻止读取',async()=>{
 for(const revoke of [
  ({permissions:p}:State)=>{p.accessibility=false;},
  ({permissions:p}:State)=>{p.screen_recording=false;},
  ({permissions:p}:State)=>{p.source.bundle_id='other';},
  ({permissions:p}:State)=>{p.source.disclaim_env=true;},
  ({controls:c}:State)=>{c.error=true;},
 ]){
  const s=session();
  const call=await s.guard();
  assert.equal(call.fastClick,true);
  assert.equal((await call('get_window_state',{})).data.ok,true);
  revoke(s);
  await assert.rejects(s.guard(),/assist_permission/);
  assert.deepEqual(s.log,['list','check_permissions','get_recording_state','get_window_state','list','check_permissions']);
 }
});
type State=ReturnType<typeof session>;

test('工具每次刷新，描述变动中止旧连接，新连接按实际支持的等待方式恢复',async()=>{
 const first=session();
 await first.guard();
 first.tools.reverse();
 await first.guard();
 assert.deepEqual(first.log,['list','check_permissions','get_recording_state','list','check_permissions','get_recording_state']);
 first.wait.enum.pop();
 await assert.rejects(first.guard(),/assist_changed/);
 const fresh=session();
 fresh.wait.enum.pop();
 assert.equal((await fresh.guard()).fastClick,false);
 fresh.controls.recording=true;
 await assert.rejects(fresh.guard(),/assist_capture/);
 const duplicate=session();
 duplicate.tools.push(duplicate.tools[0]!);
 await assert.rejects(duplicate.guard(),/assist_capture/);
 assert.deepEqual(duplicate.log,['list']);
 const invalid=session();
 invalid.prompt.type='string';
 await assert.rejects(invalid.guard(),/assist_permission/);
 assert.deepEqual(invalid.log,['list']);
});

test('已取消的观察不能再通过旧连接发起工具请求',async()=>{
 const s=session(),controller=new AbortController();
 const call=await s.guard(controller.signal);
 controller.abort();
 await assert.rejects(call('get_window_state',{}),/assist_cancelled/);
 await assert.rejects(s.guard(controller.signal),/assist_cancelled/);
 assert.deepEqual(s.log,['list','check_permissions','get_recording_state']);
});

test('派发前再次核对授权、签名包和能力，读取期间发生变化时不再放行',async()=>{
 for(const change of ['permission','version','catalog'] as const){
  const s=session();
  const call=await s.guard();
  await call('get_window_state',{});
  if(change==='version')s.controls.changed=true;
  else if(change==='permission')s.permissions.screen_recording=false;
  else s.wait.enum.pop();
  await assert.rejects(call('get_recording_state',{}),change==='permission'?/assist_permission/:/assist_changed/);
  assert.equal(s.log.filter(name=>name==='get_recording_state').length,1);
 }
});

type OpenReader=NonNullable<Parameters<typeof bindAssistTools>[2]>;
function scopedClient(open?:OpenReader,assertCurrent:Client['assertCurrent']=async()=>{}){
 const {tools,permissions}=session();
 for(const name of ['start_session','end_session','set_agent_cursor_motion']){
  tools.push({name,inputSchema:{type:'object',properties:{}}});
 }
 for(const {inputSchema} of tools)inputSchema.properties.session={type:'string'};
 const motion=tools.find(t=>t.name==='set_agent_cursor_motion')!.inputSchema.properties;
 Object.assign(motion,{timing:{type:'string',enum:['fixed']},glide_duration_ms:{type:'number'},dwell_after_click_ms:{type:'number'}});
 const calls:{name:string;args:Record<string,unknown>}[]=[];
 const definitions=new Map<string,unknown>();
 let closed=0;
 const connection=bindAssistTools({
  async listTools(){return {tools};},
  async callTool({name,arguments:args},options){
   const definition=options?.toolDefinition;
   assert.equal(definition?.name,name);
   if(definitions.has(name))assert.equal(definition,definitions.get(name));
   definitions.set(name,definition);
   calls.push({name,args:args??{}});
   const data=name==='check_permissions'?permissions:name==='get_window_state'?{pid:5,window_id:7}:{enabled:false};
   return {content:[],structuredContent:data};
  },
  async close(){closed++;},
 },assertCurrent,open);
 return {...connection,calls,tools,permissions,get closed(){return closed;}};
}

test('短动画只作用于本连接的可见光标，派发同步沿用同一会话，退出清理一次',async()=>{
 const ids=new Set();
 for(let i=0;i<2;i++){
  const s=scopedClient();
  const call=await guardTools(s.client,live());
  await call('get_window_state',{});
  await call('get_recording_state',{});
  const sent=s.client.callTool({name:'run_steps',arguments:{steps:[]}});
  assert.equal(s.calls.at(-1)?.name,'run_steps');
  await sent;
  await s.close();await s.close();
  const session=s.calls[0]!.args.session;
  assert.equal(typeof session,'string');
  ids.add(session);
  assert.deepEqual(s.calls.map(c=>c.name),['start_session','check_permissions','get_recording_state','set_agent_cursor_motion',
   'get_window_state','check_permissions','get_recording_state','run_steps','end_session']);
  assert.ok(s.calls.every(c=>c.args.session===session));
  assert.deepEqual(s.calls[3]!.args,{session,timing:'fixed',glide_duration_ms:1,dwell_after_click_ms:0});
  assert.equal(s.closed,1);
 }
 assert.equal(ids.size,2);
});

test('按驱动声明关闭重复点击动画，不影响其他会话或要求旧驱动支持新增字段',async()=>{
 for(const supported of [false,true]){
  const c=scopedClient();
  const properties=c.tools.find(t=>t.name==='set_agent_cursor_motion')!.inputSchema.properties;
  Object.assign(properties,{effects:{type:'object',properties:{
   ripple:{enum:['on','off']},squish:{enum:supported?['on','off']:['on']}
  }}});
  await guardTools(c.client,live());await guardTools(c.client,live());
  const motions=c.calls.filter(k=>k.name==='set_agent_cursor_motion');
  assert.equal(motions.length,1);
  assert.deepEqual(motions[0]!.args.effects,supported?{squish:'off',ripple:'off'}:undefined);
  await c.close();
 }
});

test('并行观察在同一连接内隔离令牌，只允许刚派发的一次点击读取同窗，关闭时回收两个会话',async()=>{
 const s=scopedClient();
 await guardTools(s.client,live());
 const read=s.client.receiptTree!;
 const click=()=>s.client.callTool({name:'run_steps',arguments:{pid:5,window_id:7,steps:[{tool:'click'}]}});
 await assert.rejects(read(5,7,live()),/assist_changed/);
 await click();
 await assert.rejects(read(5,8,live()),/assist_changed/);
 await assert.rejects(read(5,7,live()),/assist_changed/);
 const dispatched=click();
 assert.equal((await read(5,7,live()))?.window_id,7);
 await dispatched;
 await assert.rejects(read(5,7,live()),/assist_changed/);
 await s.close();
 const writes=s.calls.filter(c=>c.name==='run_steps');
 const reads=s.calls.filter(c=>c.name==='get_window_state');
 assert.equal(writes.length,2);
 assert.equal(reads.length,1);
 assert.equal(reads[0]!.args.include_screenshot,false);
 assert.notEqual(reads[0]!.args.session,writes[1]!.args.session);
 assert.deepEqual(s.calls.filter(c=>c.name==='end_session').map(c=>c.args.session),
  [reads[0]!.args.session,writes[1]!.args.session]);
});

test('动作能力不支持独立会话时保留默认光标，授权失败时只清理自己的会话',async()=>{
 const old=scopedClient();
 delete old.tools.find(t=>t.name==='run_steps')!.inputSchema.properties.session;
 await guardTools(old.client,live());
 assert.equal(old.client.receiptTree,undefined);
 await old.close();
 assert.deepEqual(old.calls.map(c=>c.name),['check_permissions','get_recording_state']);
 assert.ok(old.calls.every(c=>!('session' in c.args)));
 const denied=scopedClient();
 denied.permissions.accessibility=false;
 await assert.rejects(guardTools(denied.client,live()),/assist_permission/);
 await denied.close();
 assert.deepEqual(denied.calls.map(c=>c.name),['start_session','check_permissions','end_session']);
 assert.equal(denied.calls[0]!.args.session,denied.calls[2]!.args.session);
});

function receiptFixture(){
 const {tools,permissions}=scopedClient();
 const calls:string[]=[];
 let opened=0,closed=0;
 const state={changed:false,recording:false,depth:0};
 const tree:Record<string,unknown>={pid:5,window_id:7,elements:[{role:'AXWindow'}],total_element_count:1,elements_complete:true,truncated:false};
 const open:OpenReader=async()=>{
  opened++;
  return {
   async listTools(){calls.push('list');return {tools};},
   async callTool({name,arguments:args},options){
    assert.equal(options?.toolDefinition?.name,name);
    assert.match(String(args?.session),/^kr-/u);
    calls.push(name);
    if(name==='get_window_state'){
     assert.deepEqual(args,{session:args?.session,pid:5,window_id:7,tree_format:'elements',
      include_screenshot:false,max_elements:2000,timeout_ms:6000,...(state.depth?{max_depth:state.depth}:{})});
    }
    const data=name==='check_permissions'?permissions:name==='get_recording_state'?{enabled:state.recording}:tree;
    return {content:[],structuredContent:data};
   },
   async close(){closed++;}
  };
 };
 return {calls,permissions,tools,tree,state,open,get opened(){return opened;},get closed(){return closed;}};
}
const treeArgs={pid:5,window_id:7,tree_format:'elements',include_screenshot:false,max_elements:2000,timeout_ms:6000};
const oneClick=(s:ReturnType<typeof scopedClient>,window_id=7)=>s.client.callTool({name:'run_steps',arguments:{
 pid:5,window_id,steps:[{tool:'click'}]}});

test('限定深度的只读快照一律标记为投影，旧驱动或越界深度保持完整回读',async()=>{
 for(const [supported,depth,expected] of [[true,2,2],[true,1,0],[true,0,0],[true,9,0],[true,2.5,0],[false,3,0]] as const){
  const r=receiptFixture(),s=scopedClient(r.open);
  if(supported)for(const tools of [r.tools,s.tools])
   tools.find(t=>t.name==='get_window_state')!.inputSchema.properties.max_depth={type:'integer'};
  r.state.depth=expected;
  Object.assign(r.tree,{tree_format:'elements',snapshot_id:'fresh',element_count:1,returned_element_count:1,
   elements:[{role:'AXWindow',element_index:0}]});
  const call=await guardTools(s.client,live());
  await call('get_window_state',treeArgs);
  await oneClick(s);
  const read=s.client.receiptReader!;
  assert.equal((await read(5,7,live(),depth))?.elements_complete,!expected);
  await assert.rejects(read(5,7,live(),depth),/assist_changed/);
  if(expected){
   Object.assign(r.tree,{truncated:true,truncation_reason:'max_depth'});
   await oneClick(s);
   assert.equal(await read(5,7,live(),depth),undefined);
   await oneClick(s);
   r.tree.pid=9;
   await assert.rejects(read(5,7,live(),depth),/assist_capture/);
  }
  await s.close();
 }
});

test('最浅的同窗回读尊重驱动声明的深度下限并在撤权后清除单次资格',async()=>{
 for(const minimum of [2,3]){
  const r=receiptFixture(),s=scopedClient(r.open);
  for(const tools of [r.tools,s.tools])
   tools.find(t=>t.name==='get_window_state')!.inputSchema.properties.max_depth=Object.assign({type:'integer'},{minimum});
  r.state.depth=minimum===2?2:0;
  Object.assign(r.tree,{tree_format:'elements',snapshot_id:'fresh',element_count:1,returned_element_count:1,
   elements:[{role:'AXWindow',element_index:0}]});
  const call=await guardTools(s.client,live());
  await call('get_window_state',treeArgs);
  const read=s.client.receiptReader!;
  await oneClick(s);
  r.permissions.accessibility=false;
  await assert.rejects(read(5,7,live(),2),/assist_permission/);
  r.permissions.accessibility=true;
  await assert.rejects(read(5,7,live(),2),/assist_changed/);
  assert.ok(!r.calls.includes('get_window_state'));
  await oneClick(s);
  assert.equal((await read(5,7,live(),2))?.elements_complete,minimum===3);
  await s.close();
 }
});

test('独立回读的控件投影必须逐行对应快照，缺行、重排或计数不符则回退',async()=>{
 const r=receiptFixture(),s=scopedClient(r.open);
 const call=await guardTools(s.client,live());
 await call('get_window_state',treeArgs);
 const data={tree_format:'elements',snapshot_id:'fresh',elements_complete:false,element_count:1,returned_element_count:1,
  elements:[{role:'AXWindow',element_index:0}]};
 for(const diff of [{},{snapshot_id:''},{elements:[{role:'AXWindow',element_index:1}]},{element_count:2},{tree_format:'both'}]){
  Object.assign(r.tree,data,diff);
  await oneClick(s);
  assert.equal(!!(await s.client.receiptReader!(5,7,live())),Object.keys(diff).length===0);
 }
 await s.close();
});

test('专属复核进程只预热一次，不能驱动光标或借用主连接令牌，点击仅供一个读取方消费',async()=>{
 const r=receiptFixture(),s=scopedClient(r.open);
 const call=await guardTools(s.client,live());
 await call('get_window_state',{...treeArgs,include_screenshot:true});
 assert.equal(r.opened,0);
 await call('get_window_state',treeArgs);
 await call('get_window_state',treeArgs);
 assert.equal(r.opened,1);
 assert.deepEqual(r.calls,[]);
 const read=s.client.receiptReader!;
 await assert.rejects(read(5,7,live()),/assist_changed/);
 await oneClick(s,8);
 await assert.rejects(read(5,8,live()),/assist_changed/);
 await oneClick(s);
 await assert.rejects(read(5,7,AbortSignal.abort()),/assist_cancelled/);
 await assert.rejects(s.client.receiptTree!(5,7,live()),/assist_changed/);
 await oneClick(s);
 assert.equal((await read(5,7,live()))?.window_id,7);
 await assert.rejects(s.client.receiptTree!(5,7,live()),/assist_changed/);
 assert.deepEqual(r.calls,['list','check_permissions','get_recording_state','get_window_state']);
 await oneClick(s);
 await s.client.receiptTree!(5,7,live());
 await assert.rejects(read(5,7,live()),/assist_changed/);
 await s.close();await s.close();
 assert.equal(r.closed,1);
});

test('只读进程独立复查身份、权限、录制与完整结果，拒绝后的下一次必须重新派发',async()=>{
 for(const mode of ['permission','recording','driver','catalog','truncated','partial','wrong-window','filtered']){
  const r=receiptFixture();
  const s=scopedClient(r.open,async()=>{if(r.state.changed)throw Error('assist_changed');});
  const call=await guardTools(s.client,live());
  await call('get_window_state',treeArgs);
  await oneClick(s);
  if(mode==='permission')r.permissions.accessibility=false;
  if(mode==='recording')r.state.recording=true;
  if(mode==='driver')r.state.changed=true;
  if(mode==='catalog')r.tools.pop();
  if(mode==='truncated')r.tree.truncated=true;
  if(mode==='partial')r.tree.total_element_count=2;
  if(mode==='wrong-window')r.tree.window_id=8;
  if(mode==='filtered')r.tree.query='显示';
  await assert.rejects(s.client.receiptReader!(5,7,live()),/assist_(permission|changed|capture)/);
  await assert.rejects(s.client.receiptReader!(5,7,live()),/assist_changed/);
  if(['permission','recording','driver','catalog'].includes(mode))assert.ok(!r.calls.includes('get_window_state'));
  await s.close();
  assert.equal(r.closed,1);
 }
});

test('只读预热失败保留原始守卫读取，关闭后迟到的独立连接只回收不读取',async()=>{
 const s=scopedClient(async()=>{throw Error('transport unavailable');});
 const call=await guardTools(s.client,live());
 await call('get_window_state',treeArgs);
 assert.equal(s.client.receiptReader,undefined);
 await oneClick(s);
 assert.equal((await s.client.receiptTree!(5,7,live()))?.window_id,7);
 await s.close();
 const r=receiptFixture();
 let release!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 const late=scopedClient(async active=>{await gate;assert.equal(active.aborted,true);return r.open(active);});
 const read=await guardTools(late.client,live());
 await read('get_window_state',treeArgs);
 const closing=late.close();
 release();
 await closing;
 assert.equal(late.client.receiptReader,undefined);
 assert.equal(r.closed,1);
 assert.deepEqual(r.calls,[]);
});

test('真实协议连接每次重新发现能力，只使用对应工具定义，SDK 仍拒绝错误响应',async()=>{
 const [{Client,InMemoryTransport},{Server}]=await Promise.all([import('@modelcontextprotocol/client'),import('@modelcontextprotocol/server')]);
 const [local,remote]=InMemoryTransport.createLinkedPair();
 const client=new Client({name:'assist-test',version:'1.0.0'},{capabilities:{}});
 const server=new Server({name:'assist-local',version:'1.0.0'},{capabilities:{tools:{}}});
 const {tools,permissions}=session();
 let reads=0,checks=0,wrong=false,schema='boolean';
 server.setRequestHandler('tools/list',async()=>{
  reads++;
  return {tools:tools.map(t=>t.name!=='get_window_state'?t:{...t,
   outputSchema:{type:'object' as const,required:['ok'],properties:{ok:{type:schema}}}})};
 });
 server.setRequestHandler('tools/call',async req=>{
  const {name}=req.params;
  if(name==='check_permissions')checks++;
  const data=name==='check_permissions'?permissions:name==='get_recording_state'?{enabled:false}:{ok:wrong?1:true};
  return {content:[],structuredContent:data};
 });
 const bound=bindAssistTools(client,async()=>{});
 try{
  await Promise.all([client.connect(local),server.connect(remote)]);
  const first=await guardTools(bound.client,live());
  assert.equal((await first('get_window_state',{})).data.ok,true);
  wrong=true;
  const next=await guardTools(bound.client,live());
  await assert.rejects(next('get_window_state',{}),/output schema/);
  schema='number';
  await assert.rejects(guardTools(bound.client,live()),/assist_changed/);
  assert.equal(reads,3);
  assert.equal(checks,2);
 }finally{await Promise.all([bound.close(),server.close()]);}
});

test('文本写入的等待能力与点击独立，撤权、能力变更或不支持时不能借用快速点击',async()=>{
 const old=session();
 const call=await old.guard();
 assert.equal(call.fastClick,true);
 assert.equal(call.fastEntry,false);
 for(const mode of ['ready','revoked','changed','duplicate']){
  const s=session();
  const wait={type:'string',enum:['default','none']};
  const entry={name:'set_value',inputSchema:{type:'object' as const,properties:{post_action_wait:wait}}};
  s.tools.push(entry);
  s.wait.enum.pop();
  const allowed=await s.guard();
  assert.equal(allowed.fastClick,false);
  assert.equal(allowed.fastEntry,true);
  if(mode==='ready')assert.equal((await s.guard()).fastEntry,true);
  else{
   if(mode==='changed')wait.enum.pop();
   if(mode==='duplicate')s.tools.push(entry);
   if(mode==='revoked')s.permissions.accessibility=false;
   await assert.rejects(allowed('get_recording_state',{}),
    mode==='changed'?/assist_changed/:mode==='duplicate'?/assist_capture/:/assist_permission/);
  }
 }
});

test('仅对本次具名连接关闭重复光标，能力缺失时保留短动画，能力变化后停止',async()=>{
 for(const scoped of [true,false]){
  const s=scopedClient();
  const properties={session:{type:scoped?'string':'number'},enabled:{type:'boolean'}};
  s.tools.push({name:'set_agent_cursor_enabled',inputSchema:{type:'object',properties}});
  await guardTools(s.client,live());await guardTools(s.client,live());
  const visibility=s.calls.filter(call=>call.name==='set_agent_cursor_enabled');
  assert.equal(visibility.length,scoped?1:0);
  assert.equal(s.calls.filter(call=>call.name==='set_agent_cursor_motion').length,1);
  const session=s.calls[0]!.args.session;
  assert.equal(typeof session,'string');
  if(scoped)assert.deepEqual(visibility[0]!.args,{session,enabled:false});
  properties.enabled.type='string';
  await assert.rejects(guardTools(s.client,live()),/assist_changed/);
  await s.close();
  assert.deepEqual(s.calls.at(-1),{name:'end_session',args:{session}});
 }
});
