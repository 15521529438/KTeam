import {useRef,useState} from 'react';
import {Download,ExternalLink,FileCode2} from 'lucide-react';
import type {MessageHtmlArtifact} from '../../../src/protocol/message-html';
import {api,explain} from './api';
import {showMessageHtml} from './artifact-viewer';
import './message-artifact.css';

type Action='open'|'download'|'preview';
const failures:Record<Action,string>={
 open:'未能确认网页已打开，请先用静态预览查看。',
 download:'未能确认下载结果，请检查保存位置。',
 preview:'无法打开静态预览，请稍后重试。'
};

function Source({page}:{page:MessageHtmlArtifact}){
 const [expanded,setExpanded]=useState(false);
 return <details className="message-artifact-source" onToggle={event=>setExpanded(event.currentTarget.open)}>
  <summary>查看源代码</summary>
  {expanded&&<pre tabIndex={0} aria-label={page.name+' 源代码'}><code>{page.content}</code></pre>}
 </details>;
}

type Props={roomId:string;messageId:string;page:MessageHtmlArtifact;hasFile:boolean};
export function MessageArtifact({roomId,messageId,page,hasFile}:Props){
 const [pending,setPending]=useState<Action>();
 const [error,setError]=useState(''),[saved,setSaved]=useState(false);
 const running=useRef(false);
 // Existing files already have an attachment or generated-file button next to this reply.
 if(hasFile)return <Source page={page}/>;
 async function run(action:Action){
  if(running.current)return;
  running.current=true;
  setPending(action);setError('');setSaved(false);
  const identity={roomId,messageId,htmlIndex:page.index};
  try{
   if(action==='preview')showMessageHtml(identity);
   else if(action==='open'){
    const result=await api.openMessageHtml(identity);
    if(result?.ok!==true)setError(failures.open);
   }else{
    const result=await api.downloadArtifact(identity);
    if(result?.ok!==true||typeof result.cancelled!=='boolean')setError(failures.download);
    else setSaved(!result.cancelled);
   }
  }catch(e){
   const reason=explain(e);
   setError(reason===(e instanceof Error?e.message:String(e))?failures[action]:reason);
  }finally{running.current=false;setPending(undefined);}
 }
 return <section className="message-artifact" aria-label={'网页产物 '+page.name}>
  <div className="message-artifact-title"><FileCode2 size={18} aria-hidden="true"/><strong>{page.name}</strong></div>
  <div className="message-artifact-actions" aria-busy={!!pending}>
   <button type="button" className="primary" disabled={!!pending} onClick={()=>void run('open')}>
    <ExternalLink size={14} aria-hidden="true"/>{pending==='open'?'正在打开…':'打开网页'}
   </button>
   <button type="button" className="secondary" disabled={!!pending} onClick={()=>void run('download')}>
    <Download size={14} aria-hidden="true"/>{pending==='download'?'正在下载…':'下载'}
   </button>
   <button type="button" className="text-button" disabled={!!pending} onClick={()=>void run('preview')}>静态预览</button>
  </div>
  {error&&<span className="flow-error" role="alert">{error}</span>}
  {saved&&<span role="status">已保存</span>}
  <Source page={page}/>
 </section>;
}
