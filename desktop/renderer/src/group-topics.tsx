import {useEffect,useRef,useState} from 'react';
import {Plus,X} from 'lucide-react';

/** Group conversation topics: each topic is its own room in the same group, starting fresh. */
export function GroupTopicTabs({topics,currentRoomId,rootRoomId,groupTitle,busy,onSelect,onCreate,onDelete}:{topics:{roomId:string;title:string}[];currentRoomId:string;rootRoomId:string;groupTitle:string;busy:boolean;onSelect:(roomId:string)=>void;onCreate:()=>void;onDelete:(topic:{roomId:string;title:string})=>void}){
 const [open,setOpen]=useState(false),anchor=useRef<HTMLDivElement>(null);
 useEffect(()=>{if(!open)return;const close=(event:MouseEvent)=>{if(!anchor.current?.contains(event.target as Node))setOpen(false);};const key=(event:KeyboardEvent)=>{if(event.key==='Escape')setOpen(false);};document.addEventListener('mousedown',close);document.addEventListener('keydown',key);return()=>{document.removeEventListener('mousedown',close);document.removeEventListener('keydown',key);};},[open]);
 if(!topics.length)return null;
 return <nav className="group-topics" aria-label="群话题">
  <div className="group-topic-tabs" role="tablist">
   {topics.map(topic=>{
    const active=topic.roomId===currentRoomId,deletable=topic.roomId!==rootRoomId;
    return <div key={topic.roomId} className={'group-topic-item'+(active?' active':'')} role="presentation">
     <button type="button" role="tab" aria-selected={active} className={'group-topic-tab'+(deletable?'':' no-delete')} title={topic.title} onClick={()=>onSelect(topic.roomId)}>{topic.title}</button>
     {deletable&&<button type="button" className="group-topic-delete" aria-label={'删除话题「'+topic.title+'」'} title="删除话题" disabled={busy} onClick={()=>onDelete(topic)}><X size={12}/></button>}
    </div>;
   })}
  </div>
  <div className="group-topic-add" ref={anchor}>
   <button type="button" className="group-topic-add-button" aria-label="新建话题" aria-haspopup="menu" aria-expanded={open} title="新建话题" onClick={()=>setOpen(value=>!value)}><Plus size={16}/></button>
   {open&&<div className="group-topic-menu" role="menu">
    <button type="button" role="menuitem" className="group-topic-create" disabled={busy} onClick={()=>{setOpen(false);onCreate();}}>
     <span className="group-topic-create-copy"><strong>在 {groupTitle} 中新建话题</strong><small>全新开始</small></span>
    </button>
   </div>}
  </div>
 </nav>;
}
