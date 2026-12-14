import type {ArtifactDownloadIdentity} from '../../../src/protocol/artifact-download';
import {messageHtmlArtifacts} from '../../../src/protocol/message-html';
import {useEffect,useMemo,useRef,useState} from 'react';
import {X,ExternalLink,Monitor,Maximize2,Minimize2,Download,FolderOpen} from 'lucide-react';
import {api,explain} from './api';
import {Markdown} from './Markdown';
import {ArtifactReviewPanel} from './artifact-review';
type GeneratedIdentity={roomId:string;toolCallId:string;review?:boolean};
type AttachmentIdentity={roomId:string;messageId:string;fileId:string;name:string;extension:string};
type MessageHtmlIdentity={roomId:string;messageId:string;htmlIndex:number};
type Identity=GeneratedIdentity|AttachmentIdentity|MessageHtmlIdentity;
type Preview=Awaited<ReturnType<typeof api.previewGeneratedFile>> & {truncated?:boolean};
const eventName='kteam:preview-generated-file';
/** Callers pass receipt identity only. Content is resolved and verified by the host. */
export async function showGeneratedFile(identity:GeneratedIdentity){window.dispatchEvent(new CustomEvent(eventName,{detail:identity}));}
export function showMessageHtml(identity:MessageHtmlIdentity){window.dispatchEvent(new CustomEvent(eventName,{detail:identity}));}
export function showMessageAttachment(identity:AttachmentIdentity){window.dispatchEvent(new CustomEvent(eventName,{detail:identity}));}
export function htmlPreview(content:string){
 const doc=new DOMParser().parseFromString(content,'text/html');
 doc.querySelectorAll('script,iframe,frame,object,embed,base,form,meta[http-equiv],link').forEach(node=>node.remove());
 doc.querySelectorAll('a').forEach(node=>node.removeAttribute('href'));
 const policy=doc.createElement('meta');policy.httpEquiv='Content-Security-Policy';policy.content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'";doc.head.prepend(policy);
 // Reports commonly hide content until an animation script runs. Keep it visible in a static preview.
 doc.body.classList.add('no-animations');const style=doc.createElement('style');style.textContent='.fade-in-up,.stagger-ready,.stagger-ready>*{opacity:1!important;transform:none!important;animation:none!important}';doc.head.append(style);
 return '<!doctype html>'+doc.documentElement.outerHTML;
}
async function readPreview(identity:Identity):Promise<Preview>{
 if('toolCallId' in identity)return api.previewGeneratedFile({roomId:identity.roomId,toolCallId:identity.toolCallId});
 if('htmlIndex' in identity){
  const {roomId,messageId,htmlIndex}=identity;
  const {message}=await api.conversationMessage({roomId,messageId});
  if(message?.roomId!==roomId||message.messageId!==messageId)throw Error('message_html_unavailable');
  const artifact=messageHtmlArtifacts(message)[htmlIndex];
  if(!artifact)throw Error('message_html_unavailable');
  return {ok:true,kind:'html',name:artifact.name,bytes:new TextEncoder().encode(artifact.content).length,content:artifact.content};
 }
 const {roomId,messageId,fileId}=identity;
 const value=await api.previewMessageAttachment({roomId,messageId,fileId,variant:'full'});
 const kind=value.image?'image':value.preview===null?'unsupported':identity.extension==='md'?'markdown':identity.extension==='html'?'html':'text';
 return {ok:true,kind,name:value.file.name,bytes:value.file.bytes,mediaType:value.image?.mediaType,content:value.image?.base64??value.preview??'',truncated:value.truncated};
}
function artifactSource(identity:Identity):ArtifactDownloadIdentity{
 const {roomId}=identity;
 if('toolCallId' in identity)return {roomId,toolCallId:identity.toolCallId};
 const {messageId}=identity;
 return 'htmlIndex' in identity?{roomId,messageId,htmlIndex:identity.htmlIndex}:{roomId,messageId,fileId:identity.fileId};
}

export function ArtifactViewer({roomId}:{roomId?:string}){
 const [selection,setSelection]=useState<{identity:Identity;id:number;trigger:HTMLElement|null}>();
 const sequence=useRef(0);
 useEffect(()=>{
  const open=(event:Event)=>{
   const identity=(event as CustomEvent<Identity>).detail;
   if(typeof identity?.roomId!=='string'||!identity.roomId||!('toolCallId' in identity||'fileId' in identity||'htmlIndex' in identity))return;
   setSelection({identity,id:++sequence.current,trigger:document.activeElement as HTMLElement|null});
  };
  window.addEventListener(eventName,open);
  return()=>window.removeEventListener(eventName,open);
 },[]);
 // Quick jump selects the room and dispatches its artifact in the same event.
 // Only mount the panel after that room becomes current.
 useEffect(()=>{setSelection(previous=>previous?.identity.roomId===roomId?previous:undefined);},[roomId]);
 if(!selection||selection.identity.roomId!==roomId)return null;
 const close=()=>{
  const previous=selection.trigger;
  setSelection(undefined);
  window.requestAnimationFrame(()=>{if(previous?.isConnected&&previous.getClientRects().length)previous.focus({preventScroll:true});});
 };
 // A new selection owns its loading, error and iframe state, even for a second click on the same file.
 return <ArtifactPanel key={selection.id} identity={selection.identity} close={close}/>;
}

function ArtifactPanel({identity,close}:{identity:Identity;close:()=>void}){
 const generated='toolCallId' in identity?identity:undefined;
 const source=useMemo(()=>artifactSource(identity),[identity]);
 const [preview,setPreview]=useState<{data:Preview;url?:string}>(),[error,setError]=useState('');
 const [busy,setBusy]=useState(false),[expanded,setExpanded]=useState(false),[review,setReview]=useState(generated?.review===true);
 const [request,setRequest]=useState({interactive:true});
 const [save,setSave]=useState<{source:Identity;pending?:boolean;error?:string}>();
 const closeButton=useRef<HTMLButtonElement>(null);
 const reload=(interactive:boolean)=>{
  setPreview(undefined);setError('');setRequest({interactive});
 };
 useEffect(()=>{
  let live=true;
  async function load(){
   const data=await readPreview(identity);
   if(!live)return;
   const html=data.kind==='html'||/\.html$/i.test(data.name);
   if(!html||!request.interactive||review){setPreview({data});return;}
   try{
    const value=await api.prepareHtmlPreview(source);
    if(!live)return;
    if(value?.ok!==true||typeof value.url!=='string'||!/^kteam-preview:\/\/page\/[0-9a-f]{64}$/.test(value.url)||
       typeof value.name!=='string'||!value.name||!Number.isSafeInteger(value.bytes)||value.bytes<0)throw Error('invalid_preview');
    setPreview({data:{ok:true,kind:'html',content:'',name:value.name,bytes:value.bytes},url:value.url});
   }catch{
    if(live){setPreview({data});setError('交互预览不可用，请重试或切换到静态版。');}
   }
  }
  void load().catch(e=>{if(live)setError(explain(e));});
  return()=>{live=false;};
 },[identity,source,request,review]);
 useEffect(()=>{closeButton.current?.focus();},[]);
 const data=preview?.data;
 const html=data&&(data.kind==='html'||/\.html$/i.test(data.name))&&!review;
 const staticDocument=useMemo(()=>!request.interactive&&data?.kind==='html'?htmlPreview(data.content):'', [data,request]);
 const download=async()=>{
  setSave({source:identity,pending:true});
  try{
   const result=await api.downloadArtifact(source);
   setSave(result.cancelled?undefined:{source:identity});
  }catch(e){setSave({source:identity,error:explain(e)});}
 };
 const external=async(target:'browser'|'system'|'folder')=>{
  setBusy(true);setError('');
  try{
   if('htmlIndex' in identity)await api.openMessageHtml(identity);
   else if(target==='folder')await api.openArtifactFolder(source);
   else if('toolCallId' in identity)await api.openGeneratedFile({roomId:identity.roomId,toolCallId:identity.toolCallId,target});
   else await api.openLibrary({roomId:identity.roomId,fileId:identity.fileId});
  }catch(e){setError(explain(e));}finally{setBusy(false);}
 };
 return <aside className={'artifact-viewer'+(expanded?' is-expanded':'')} aria-label="产物预览"
  onKeyDown={event=>{if(event.key==='Escape'){event.stopPropagation();close();}}}>
  <header>
   <strong>{data?.name??('name' in identity?identity.name:'产物预览')}</strong>
   <div>
    <button className="icon-button" aria-label="下载" title="下载" aria-busy={save?.source===identity&&save.pending} disabled={busy||save?.pending||!data} onClick={()=>void download()}><Download size={16} aria-hidden="true"/></button>
    {generated&&data&&['markdown','text'].includes(data.kind)&&<button className="secondary" aria-pressed={review} onClick={()=>setReview(value=>!value)}>{review?'返回预览':'审阅产物'}</button>}
    {generated&&<button className="icon-button" aria-label="浏览器打开" title="浏览器打开" disabled={busy||!data} onClick={()=>void external('browser')}><ExternalLink size={16}/></button>}
    {'htmlIndex' in identity?<button className="secondary" disabled={busy||!data} onClick={()=>void external('browser')}>打开网页</button>:<>
    <button className="icon-button" aria-label="系统默认打开" title="系统默认打开" disabled={busy||!data} onClick={()=>void external('system')}><Monitor size={16}/></button>
    <button className="icon-button" aria-label="打开所在文件夹" title="打开所在文件夹" disabled={busy||!data} onClick={()=>void external('folder')}><FolderOpen size={16} aria-hidden="true"/></button>
    </>}
    <button className="icon-button artifact-expand" aria-label={expanded?'缩小预览':'展开预览'} title={expanded?'缩小预览':'展开预览'} aria-pressed={expanded} onClick={()=>setExpanded(value=>!value)}>{expanded?<Minimize2 size={17}/>:<Maximize2 size={17}/>}</button>
    <button ref={closeButton} className="icon-button" aria-label="关闭产物预览" onClick={close}><X size={19}/></button>
   </div>
  </header>
  {error&&(!review||data)&&<p role="alert" className="flow-error">{error}
   {(!data||html&&request.interactive&&!preview?.url)&&<button className="text-button" onClick={()=>reload(request.interactive)}>重新读取</button>}
  </p>}
  {save?.source===identity&&save.error&&<p role="alert" className="flow-error">{save.error}</p>}
  <div className="artifact-viewer-content">
   {review&&generated?<ArtifactReviewPanel key={generated.roomId+':'+generated.toolCallId} roomId={generated.roomId} toolCallId={generated.toolCallId}/>:<>
    {!data&&!error&&<p className="artifact-document" role="status">正在读取产物…</p>}
    {preview?.url&&<iframe key={preview.url} title={preview.data.name} sandbox="allow-scripts" referrerPolicy="no-referrer"
     src={preview.url} onError={()=>{setPreview({data:preview.data});setError('交互预览加载失败，请重试或切换到静态版。');}}/>}
    {staticDocument&&<iframe key="static" title={data?.name} sandbox="" referrerPolicy="no-referrer" srcDoc={staticDocument}/>}
    {data?.kind==='markdown'&&<div className="artifact-document"><Markdown text={data.content}/></div>}
    {data?.kind==='text'&&<pre className="artifact-document">{data.content}</pre>}
    {data?.kind==='image'&&<img className="artifact-image" alt={data.name} src={'data:'+data.mediaType+';base64,'+data.content}/>}
    {data?.kind==='unsupported'&&(!html||!request.interactive)&&<p className="artifact-document">{data.reason==='preview_too_large'?'文件较大，请使用系统默认程序查看。':'此格式可使用系统默认程序打开。'}</p>}
   </>}
  </div>
  {data&&<footer>{(data.bytes/1024).toFixed(1)} KiB{data.truncated?' · 预览已截断':''}
   {html&&<>
    {preview?.url?' · 交互预览 · 离线':staticDocument?' · 静态预览':''}
    <button type="button" className="text-button" onClick={()=>reload(!request.interactive)}>{request.interactive?'切换静态版':'切换交互版'}</button>
   </>}{save?.source===identity&&!save.pending&&!save.error&&<span role="status"> · 已下载</span>}</footer>}
 </aside>;
}
