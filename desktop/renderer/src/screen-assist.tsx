import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {ArrowRight,Copy,Monitor,PhoneOff,RefreshCw,ScanText,ShieldCheck,Square} from 'lucide-react';
import {assistErrorMessage,type AssistBox,type AssistView} from '../../../src/protocol/screen-assist';
import {messagePreviewText} from '../../../src/protocol/message-attachments';
import {api,type Message} from './api';
import {isFollowupSource} from './business-followup-command';
import {Modal} from './components';
import {AssistPreview} from './screen-assist-preview';
import {AssistVoice} from './screen-assist-voice';
import {AssistNote} from './screen-assist-note';
import {AssistLive} from './screen-assist-live';
import {AssistVoiceOptions} from './assist-voice-options';
import './screen-assist.css';

type Props={
 roomId:string;botId:string;name:string;messages:Message[];fromCall:boolean;
 onClose:(hangup:boolean,notice?:string)=>void;
 choices?:{roomId:string;name:string}[];onChoose?:(roomId:string)=>void;choosing?:boolean;
 onToggle?:(callback:()=>void)=>()=>void;
 openVoiceSettings?:()=>void;openModelSettings?:()=>void;
 openComputerSettings:()=>void;onGoal?:(messageId:string,title:string)=>void;
};
type Action='list'|'start'|'mask'|'ocr'|'ask'|'followup'|'interrupt'|'extend'|'stop';
type Edit='crop'|'mask';
const fillLimit:Record<string,string>={
 no_driver:'尚未连接支持填写的驱动',
 no_conditional_write:'无法在填入时核对原值',
 unverified_target:'无法确认目标文稿的身份',
};
const unconfirmed='停止待确认，请检查目标应用。';
const remaining=(until:number,now:number)=>Math.max(0,Math.ceil((until-now)/1000));
const expired=(view:AssistView)=>Math.min(view.idleUntil??Infinity,view.hardUntil??Infinity);
const isLive=(view:AssistView,now:number)=>!!view.assistId&&now<expired(view);
async function release(input:{action:'stop';assistId:string}|{action:'cancelStart';windowId:string}){
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{
  return await Promise.race([
   api.screenAssist(input).then(()=>true,()=>false),
   new Promise<boolean>(resolve=>{timer=setTimeout(()=>resolve(false),2200);}),
  ]);
 }finally{clearTimeout(timer);}
}

type Goal={messages:Message[];roomId:string;begin:(messageId:string,title:string)=>void;disabled:boolean};
export function AssistGoal({messages,roomId,begin,disabled}:Goal){
 const [selected,setSelected]=useState(''),[title,setTitle]=useState('');
 const eligible=messages.filter(m=>m.roomId===roomId&&isFollowupSource(m)).reverse();
 if(!eligible.length)return <small>没有可关联的原消息，请自行保留草稿。</small>;
 return <details className="assist-goal">
  <summary>关联原消息跟进</summary>
  <div className="assist-fields">
   <label>原消息<select aria-label="原消息" disabled={disabled} value={selected} onChange={e=>setSelected(e.target.value)}>
    <option value="">选择本会话中的一条消息</option>
    {eligible.map(m=><option key={m.messageId} value={m.messageId}>#{m.roomSequence} · {messagePreviewText(m).slice(0,64)}</option>)}
   </select></label>
   <label>另存的跟进目标<input placeholder="只填写可单独保留的结果和验收要求" maxLength={240} value={title} disabled={disabled} onChange={e=>setTitle(e.target.value)}/></label>
   <small>停止协作后在个人跟进中核对并保存。画面、问题和建议不会随目标保存。</small>
   <button className="secondary" disabled={disabled||!title.trim()||!eligible.some(m=>m.messageId===selected)} onClick={()=>begin(selected,title.trim())}>停止协作并查看目标<ArrowRight size={15}/></button>
  </div>
 </details>;
}

export function ScreenAssist(props:Props){
 const {roomId,botId,name,fromCall}=props;
 const [view,setView]=useState<AssistView>({ok:true});
 const [target,setTarget]=useState(''),[label,setLabel]=useState('');
 const [now,setNow]=useState(Date.now),[error,setError]=useState(''),[permission,setPermission]=useState(false);
 const [question,setQuestion]=useState(''),[context,setContext]=useState(''),[draft,setDraft]=useState('');
 const [priorDraft,setPriorDraft]=useState(''),[notice,setNotice]=useState('');
 const [edit,setEdit]=useState<Edit>(),[copyPublished,setCopyPublished]=useState('');
 const [pending,setPending]=useState<Action>(),[sent,setSent]=useState(false);
 const [voiceBusy,setVoiceBusy]=useState(false),[liveBusy,setLiveBusy]=useState(false),[noteBusy,setNoteBusy]=useState(false);
 const current=useRef(view),generation=useRef(0),lock=useRef<Action|undefined>(undefined),mounted=useRef(false);
 const callbacks=useRef(props);callbacks.current=props;
 const liveError=useRef<string>(undefined);
 const operation=useRef(0);
 const windowId=useRef('');windowId.current=target;
 const id=view.assistId;
 const busy=!!pending||voiceBusy||liveBusy||noteBusy||!!props.choosing;
 const preview=view.preview&&view.preview.expiresAt>now?view.preview:undefined;
 const textOnly=view.ocr!==undefined;
 const active=isLive(view,now),left=remaining(expired(view),now);
 function commit(next:AssistView){current.current=next;setView(next);}
 function merge(next:AssistView){
  const previous=current.current;
  if(!mounted.current||!previous.assistId||next.assistId&&next.assistId!==previous.assistId||
   (next.revision??0)<(previous.revision??0))return;
  const merged={...previous,...next};
  if(merged.preview&&merged.preview.expiresAt<=Date.now()){delete merged.preview;delete merged.ocr;}
  commit(merged);
 }
 function clear(){
  generation.current++;
  const prior=current.current.assistId;
  const windowAtStop=windowId.current;
  windowId.current='';
  commit({ok:true});setTarget('');setLabel('');setQuestion('');setContext('');setDraft('');
  setPriorDraft('');setNotice('');
  setVoiceBusy(false);setLiveBusy(false);setNoteBusy(false);setEdit(undefined);setSent(false);
  setPermission(false);setError('');setCopyPublished('');liveError.current=undefined;
  return prior?release({action:'stop',assistId:prior}):windowAtStop?release({action:'cancelStart',windowId:windowAtStop}):Promise.resolve(true);
 }
 const stop=useCallback(async(hangup=false,message?:string,afterClose?:()=>void)=>{
  if(!mounted.current||lock.current==='stop')return;
  lock.current='stop';setPending('stop');
  const acknowledged=await clear();
  if(!mounted.current)return;
  callbacks.current.onClose(hangup,acknowledged?message:unconfirmed);
  if(acknowledged)afterClose?.();
 },[]);
 // A repeated shortcut can only dismiss an untouched picker. Never discard
 // a selected window, a draft, an active recording or an in-flight operation.
 const emptyPicker=!id&&!busy&&!target&&!question&&!context&&!draft&&!priorDraft;
 useLayoutEffect(()=>{
  if(emptyPicker)return props.onToggle?.(()=>{
   if(!lock.current&&!windowId.current&&!current.current.assistId)void stop();
  });
 },[emptyPicker,props.onToggle,stop]);
 async function list(keepDraft=false){
  if(lock.current)return;
  const retained=keepDraft?draft:!current.current.assistId?priorDraft:'';
  lock.current='list';setPending('list');
  const released=clear(),epoch=generation.current;
  if(retained)setPriorDraft(retained);
  try{
   if(!await released)throw Error('assist_busy');
   if(generation.current!==epoch)return;
   const info=await api.screenAssist({action:'list',roomId,botId});
   if(generation.current===epoch)commit(info);
  }catch(e){
   if(generation.current===epoch){setError(assistErrorMessage(e));setPermission(String(e).includes('assist_permission'));}
  }finally{if(generation.current===epoch){lock.current=undefined;setPending(undefined);}}
 }
 useEffect(()=>{
  mounted.current=true;lock.current=undefined;
  window.kteam?.assistVisible?.(true);
  window.dispatchEvent(new Event('kteam:calling'));
  void list();
  const leave=()=>void stop();
  const hide=()=>{if(document.hidden)leave();};
  window.addEventListener('pagehide',leave);document.addEventListener('visibilitychange',hide);
  return ()=>{
   window.removeEventListener('pagehide',leave);document.removeEventListener('visibilitychange',hide);
   window.kteam?.assistVisible?.(false);
   mounted.current=false;generation.current++;
   if(current.current.assistId)void release({action:'stop',assistId:current.current.assistId});
   else if(windowId.current)void release({action:'cancelStart',windowId:windowId.current});
  };
 },[stop]);
 useEffect(()=>{
  if(!id)return;
  const epoch=generation.current;
  let waiting=false,last=Date.now();
  function tick(){
   if(generation.current!==epoch)return;
   const at=Date.now();
   if(!isLive(current.current,at)||at-last>=3000){void stop(false,'共享已停止，请重新选择窗口。');return;}
   if(current.current.preview&&at>=current.current.preview.expiresAt){
    commit({...current.current,preview:undefined,ocr:undefined});setEdit(undefined);setVoiceBusy(false);
   }
   setNow(at);
  }
  async function beat(){
   if(waiting||generation.current!==epoch)return;
   waiting=true;
   try{
    const response=await api.screenAssist({action:'heartbeat',assistId:id!});
    if(generation.current!==epoch)return;
    last=Date.now();
    const state=current.current;
    if(response.revision===state.revision)merge({ok:true,revision:response.revision,
     ...(response.liveAvailable===false&&response.liveReasons?{liveAvailable:false,liveReasons:response.liveReasons}:{}),idleUntil:response.idleUntil??state.idleUntil,hardUntil:response.hardUntil??state.hardUntil});
   }catch(e){if(generation.current===epoch)void stop(false,assistErrorMessage(e));}
   finally{waiting=false;}
  }
  tick();
  const monitor=setInterval(tick,250),heartbeat=setInterval(()=>void beat(),1000);
  return ()=>{clearInterval(monitor);clearInterval(heartbeat);};
 },[id,stop]);
 async function interrupt(){
  if(lock.current!=='ask'&&lock.current!=='followup')return;
  const {assistId,revision}=current.current,epoch=generation.current;
  if(!assistId||!revision)return;
  operation.current++;lock.current='interrupt';setPending('interrupt');
  try{
   const next=await api.screenAssist({action:'interrupt',assistId,expectedRevision:revision});
   if(generation.current!==epoch)return;
   if(next.assistId!==assistId||!next.revision||next.revision<=revision)throw Error('assist_stale');
   merge(next);setSent(!!next.imageSubmitted);
   setNotice(next.imageSubmitted?'已打断。已提交的内容无法撤回，原问题可继续修改。':'已打断，未提交画面。');
  }catch(e){if(generation.current===epoch)void stop(false,assistErrorMessage(e));}
  finally{if(generation.current===epoch){lock.current=undefined;setPending(undefined);}}
 }
 async function run(action:Exclude<Action,'stop'|'list'|'interrupt'>,box?:AssistBox){
  if(lock.current||voiceBusy||(liveBusy||noteBusy)&&action!=='extend')return;
  const state=current.current,epoch=generation.current;
  const assistId=state.assistId,expectedRevision=state.revision;
  if(action!=='start'&&(!isLive(state,Date.now())||expectedRevision===undefined)){void stop(false,'协作已过期，请重新选择窗口。');return;}
  if(action==='followup'&&!sent)return;
  if(!['start','extend','followup'].includes(action)&&(!state.preview||state.preview.expiresAt<=Date.now()||sent))return;
  const attempt=++operation.current;
  lock.current=action;setPending(action);setError('');setNotice('');
  try{
   if(action==='start'){
    const next=await api.screenAssist({action,roomId,botId,windowId:target});
    if(generation.current!==epoch){if(next.assistId)void release({action:'stop',assistId:next.assistId});return;}
    if(!next.assistId||next.revision===undefined||!next.preview){if(next.assistId)void release({action:'stop',assistId:next.assistId});throw Error('assist_capture');}
    setLabel(state.windows?.find(item=>item.id===target)?.label??'已选窗口');
    setNow(Date.now());commit({...state,...next,windows:undefined});
    return;
   }
   const session={assistId:assistId!,expectedRevision:expectedRevision!};
   if(action==='ask')setSent(true);
   const next=await api.screenAssist(
    action==='mask'?{action,...session,...(edit==='crop'?{crop:box}:{}),masks:edit==='mask'&&box?[box]:[]}:
    action==='ask'?{action,...session,question:question.trim(),context:context.trim()||undefined,confirmed:true}:
    action==='followup'?{action,...session,question:question.trim(),confirmed:true,
     previous:{suggestion:state.answer?.suggestion??'',tradeoff:state.answer?.tradeoff??'',draft}}:
    {action,...session});
   if(generation.current!==epoch||operation.current!==attempt)return;
   merge(next);
   if(next.turnError){setError(next.turnError==='assist_timeout'?'等待超时，未自动重发。可修改后再问文字。':'未获得有效回答，可修改后再问文字。');return;}
   if(action==='ask'||action==='followup'){
    const revised=next.answer?.draft;
    if(revised&&revised!==draft){if(draft)setPriorDraft(draft);setDraft(revised);setCopyPublished('');}
    setQuestion('');setContext('');
   }
   if(action==='mask')setEdit(undefined);
  }catch(e){
   if(generation.current!==epoch||operation.current!==attempt)return;
   const message=assistErrorMessage(e);
   if(action!=='start'&&/assist_(?:changed|expired|cancelled|permission|unsupported|disabled)/.test(String(e))){void stop(false,message);return;}
   setError(message);setPermission(String(e).includes('assist_permission'));
  }finally{if(generation.current===epoch&&operation.current===attempt){lock.current=undefined;setPending(undefined);}}
 }
 async function copy(){
  const epoch=generation.current;
  if(!isLive(current.current,Date.now()))return;
  try{await navigator.clipboard.writeText(draft);if(generation.current===epoch)setCopyPublished('已复制，未发送');}
  catch{if(generation.current===epoch)setCopyPublished('复制失败，请选中文字手动复制');}
 }
 const recipient=[view.provider,view.model].filter(Boolean).join(' · ');
 const waiting=pending==='ask'||pending==='followup';
 const canAsk=active&&!!preview&&(view.vision!==false||textOnly)&&!busy&&!edit&&!sent&&!!question.trim()&&question.length<=2000&&context.length<=4000&&(!textOnly||!!view.ocr?.trim());
 const showLive=!!id&&view.local===true&&!sent&&!textOnly&&!edit&&(!!preview||liveBusy)&&!question&&!context;
 return <Modal title="语音协作" className="screen-assist" onClose={()=>void stop()}>
  <div className="assist-bar">
   {!id&&props.choices?.length&&props.onChoose?<label className="assist-member">协作成员
    <select value={roomId} disabled={busy||!!question||!!context||!!priorDraft} onChange={e=>props.onChoose?.(e.target.value)}>
     {props.choices.map(choice=><option key={choice.roomId} value={choice.roomId}>{choice.name}</option>)}
    </select>
   </label>:<div><strong><Monitor size={15}/>{name}</strong> <span>· {id?label+' · 仅查看':'选择一个窗口'}</span></div>}
   {liveBusy&&<strong role="status">麦克风开启 · 仅本机</strong>}
   {voiceBusy&&<strong role="status">语音提问中</strong>}
   {active&&left<=15&&<div className="assist-countdown" role="status">{left} 秒后结束
    {remaining(view.hardUntil??0,now)>15&&<button className="text-button" disabled={!!pending||voiceBusy} onClick={()=>void run('extend')}>继续共享</button>}</div>}
   {fromCall&&<button className="secondary" onClick={()=>void stop(true)}><PhoneOff size={15}/>挂断</button>}
   {id&&<button className="secondary assist-stop" onClick={()=>void stop()}><Square size={13}/>停止</button>}
  </div>
  {!id&&props.choices&&<small>不带入原会话。只有点按录音或开启连续协作后才会使用麦克风。</small>}
  {fromCall&&<small>通话音频已暂停。结束协作后可手动继续语音。</small>}
  {pending==='stop'?<p role="status">正在停止协作…</p>:<>
  {error&&<p className="flow-error" role="alert">{error}</p>}
  {!id&&error&&!permission&&<button className="text-button" onClick={()=>void stop(true,undefined,props.openComputerSettings)}>检查电脑操作设置</button>}
  {permission&&<div className="assist-actions">
   <button className="secondary" onClick={()=>void api.openComputerPermissionSettings({permission:'screen-recording'}).catch(()=>setError('请在系统设置中检查屏幕录制权限。'))}>打开屏幕录制设置</button>
   <button className="secondary" onClick={()=>void api.openComputerPermissionSettings({permission:'accessibility'}).catch(()=>setError('请在系统设置中检查辅助功能权限。'))}>打开辅助功能设置</button>
  </div>}
  {!id&&<div className="assist-window-picker">
   {pending==='list'?<p role="status">正在读取可选窗口…</p>:<>
    {!!view.windows?.length&&<label>本机窗口<select aria-label="本机窗口" value={target} disabled={busy} onChange={e=>setTarget(e.target.value)}>
     <option value="">请选择窗口</option>
     {view.windows.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}
    </select></label>}
    {view.windows?.length===0&&<p>没有可用的窗口。打开要查看的应用后刷新。</p>}
    <div className="assist-actions">
     <button className="secondary" disabled={busy} onClick={()=>void list()}><RefreshCw size={14}/>刷新</button>
     {!!view.windows?.length&&<button className="primary" disabled={busy||!target} onClick={()=>void run('start')}>{pending==='start'?'正在取景…':'查看一次'}</button>}
    </div>
   </>}
  </div>}
  {id&&preview&&!edit&&!sent&&!liveBusy&&<AssistVoice assistId={id} revision={view.revision!} busy={setVoiceBusy} disabled={!!pending||noteBusy}
   onTranscribed={next=>{merge(next);setQuestion(previous=>[previous.trim(),next.transcript].filter(Boolean).join(' '));}}/>}
  {!!recipient&&<p className="assist-privacy"><ShieldCheck size={16}/><span>{view.local?'本机处理':'由已配置服务处理'} · {recipient}
   <small>{id?'只提供你确认的内容，不写入聊天记录。':'先在本机预览 30 秒，确认提问前不会发送画面。'}</small></span></p>}
  {view.canWrite===false&&<small>{fillLimit[view.writeReason??'']??'此窗口仅可查看'}，草稿请手动填入。</small>}
  {view.vision===false&&!textOnly&&<p className="assist-warning">当前模型无法读图，请先在本机识别文字。</p>}
  {(view.windows!==undefined||!!id)&&<div className={'assist-body'+(id?' has-preview':'')}>
   {id&&<div className="assist-evidence">
    {preview?<><div className="assist-preview-status"><strong>{textOnly?'仅提供以下识别文字':'当时画面'} · {new Date(preview.expiresAt-30000).toLocaleTimeString('zh-CN',{hour12:false})}</strong>
     <span>{remaining(preview.expiresAt,now)} 秒后清除</span></div>
     {textOnly?<pre className="assist-ocr">{view.ocr}</pre>:<AssistPreview frame={preview} edit={edit} setEdit={setEdit} highlight={view.answer?.box} canEdit={!sent&&!busy}
      apply={(_,box)=>void run('mask',box)}/>}</>:<p role="status">画面已清除。再次查看需要重新选窗。</p>}
    <div className="assist-actions">
     {preview&&!sent&&!edit&&!textOnly&&<button className="text-button" disabled={busy} onClick={()=>void run('ocr')}><ScanText size={15}/>{pending==='ocr'?'正在本机识别…':'仅发送识别文字'}</button>}
     <button className="text-button" disabled={busy} onClick={()=>void list(true)}><RefreshCw size={14}/>重新选窗</button>
    </div>
   </div>}
   <div className="assist-fields">
    {!liveBusy&&!sent&&!edit&&<AssistVoiceOptions view={view} busy={busy} hasInput={!!question||!!context}
     onSettings={page=>void stop(true,undefined,page==='voice'?props.openVoiceSettings:page==='models'?props.openModelSettings:props.openComputerSettings)}
     onReselect={()=>void list(true)}/>}
    {showLive&&<AssistLive view={view} disabled={!!pending&&pending!=='extend'||voiceBusy||noteBusy} onBusy={setLiveBusy} onChange={next=>merge(next.preview?{...next,answer:undefined}:next)} onError={(e:unknown)=>{liveError.current=String(e).includes('voice_recorder')?'麦克风不可用，请检查权限。':assistErrorMessage(e);}} onStop={()=>void stop(false,liveError.current)}/>}
    {!liveBusy&&!sent&&(!!id||!!view.windows?.length)&&<>
     {priorDraft&&<details><summary>上次草稿 · 未加入本次提问</summary>
      <p className="assist-prior">{priorDraft}</p>
      <button className="text-button" disabled={busy||context.length+priorDraft.length+1>4000}
       onClick={()=>{setContext([context,priorDraft].filter(Boolean).join('\n'));setPriorDraft('');}}>加入补充摘录</button>
     </details>}
     <label>要问什么<textarea rows={3} spellCheck={false} placeholder="例如，帮我找出这里还缺哪些资料" value={question} disabled={busy} maxLength={2000} onChange={e=>setQuestion(e.target.value)}/></label>
     {question.length>2000&&<small role="alert">问题超过 2000 字，请缩短后再发。</small>}
     <details className="assist-context"><summary>补充有权使用的摘录{context.trim()?'（已添加）':''}</summary>
      <label>来源和内容<textarea spellCheck={false} placeholder="每条另起一行，注明来源、时间和待核对点。缺少依据请标明未核实。" value={context} disabled={busy} maxLength={4000} onChange={e=>setContext(e.target.value)}/></label>
     </details>
     {id&&<div className="assist-submit">
      <small>{textOnly?'只提供识别文字':view.vision===false?'请先识别文字，再提供文字':'提供上面的窗口画面'}、问题{context.trim()?'和补充摘录':''}。{view.local?'':'已发送的内容不能撤回。'}</small>
      <button className="primary" disabled={!canAsk} onClick={()=>void run('ask')}>确认并提问<ArrowRight size={15}/></button>
     </div>}
    </>}
    {waiting&&<div className="assist-actions" role="status">
     <span>{pending==='ask'?'已提交，等待建议…':'正在处理文字追问…'}</span>
     <button className="secondary" onClick={()=>void interrupt()}>打断并修改</button>
    </div>}
    {pending==='interrupt'&&<p role="status">正在打断本轮…</p>}
    {notice&&<small role="status">{notice}</small>}
    {!liveBusy&&view.answer&&<>
     <div className="assist-suggestion"><strong>建议 · 请核实后采用</strong><p>{view.answer.suggestion}</p>
      {view.answer.tradeoff&&<p>{view.answer.tradeoff}</p>}</div>
     <label>可编辑草稿 · 未发送<textarea spellCheck={false} value={draft} disabled={busy} onChange={e=>{setDraft(e.target.value);setCopyPublished('');}}/></label>
     {priorDraft&&<details><summary>查看上一版草稿</summary><p className="assist-prior">{priorDraft}</p>
      <button className="text-button" disabled={busy} onClick={()=>{setDraft(priorDraft);setPriorDraft(draft);setCopyPublished('');}}>换回此版</button>
     </details>}
     <div className="assist-actions">
      <button className="secondary" disabled={busy||!draft.trim()} onClick={()=>void copy()}><Copy size={14}/>复制草稿</button>
      <small role="status">{copyPublished||'系统剪贴板可能同步到其他设备。'}</small>
     </div>
    </>}
    {sent&&!waiting&&pending!=='interrupt'&&<div className="assist-fields assist-follow">
     <label>继续问文字<textarea rows={2} placeholder="例如，周五只演示一期，先别提上线" value={question}
      onChange={e=>setQuestion(e.target.value)} maxLength={2000} disabled={busy}/></label>
     <div className="assist-submit">
      <small>{draft.length>2400?'草稿超过 2400 字，缩短后可继续追问。':
       view.answer?'仅提供上方建议、当前草稿和新问题。不重传画面或原摘录。':'仅提供本次问题，不重传画面或原摘录。'}</small>
      <button className="primary" disabled={!active||busy||!question.trim()||question.length>2000||draft.length>2400}
       onClick={()=>void run('followup')}>确认追问<ArrowRight size={15}/></button>
     </div>
    </div>}
    {!liveBusy&&view.answer&&<>
     {props.onGoal&&<AssistGoal roomId={roomId} messages={props.messages} disabled={busy} begin={(messageId,title)=>void stop(true,undefined,()=>callbacks.current.onGoal?.(messageId,title))}/>}
     {props.onGoal&&id&&view.notes===true&&<div className="assist-note"><AssistNote roomId={roomId} assistId={id} draft={draft} disabled={!!pending&&pending!=='extend'||!active} onBusy={setNoteBusy}/></div>}
    </>}
   </div>
  </div>}
  </>}
 </Modal>;
}
