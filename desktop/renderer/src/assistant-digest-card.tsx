import {useRef,useState} from 'react';
import {ArrowRight,CalendarClock,CalendarSearch,CalendarDays,Check,ChevronDown,RotateCcw} from 'lucide-react';
import type {AssistantDailyCard,DailyAttentionState,DailyCardAttentionItem} from '../../../src/protocol/assistant-daily-card';
import {A2uiArtifactRenderer} from '../../core-ui/renderer/src/components/a2ui/A2uiArtifactRenderer';
import {api} from './api';
import {Markdown} from './Markdown';

type Props={messageId:string;card:AssistantDailyCard;text:string;onOpen:()=>void;onDraft:()=>void};

export function AssistantDigestCard({messageId,card,text,onOpen,onDraft}:Props){
 const [states,setStates]=useState<Record<string,DailyAttentionState>>({});
 const [pending,setPending]=useState<string>();
 const pendingRef=useRef(false);
 const [error,setError]=useState('');
 const invitation=card.kind==='meeting-invitation';
 const label=invitation?'会议邀请':card.kind==='schedule-change'?'日程变更':undefined;
 const Icon=invitation?CalendarDays:CalendarClock;
 const brief=card.brief;
 const attention=brief?.attention??[];
 const stateFor=(row:DailyCardAttentionItem)=>(states[row.id]?.revision??-1)>row.state.revision?states[row.id]!:row.state;
 const remaining=attention.filter(row=>!stateFor(row).handled).length;
 const act=async(row:DailyCardAttentionItem)=>{
  if(pendingRef.current)return;
  pendingRef.current=true;
  setPending(row.id);
  setError('');
  const state=stateFor(row);
  try{
   const receipt=await api.setDailyAttention({messageId,itemId:row.id,handled:!state.handled,expectedRevision:state.revision});
   setStates(current=>({...current,[row.id]:receipt.state}));
   if(receipt.conflict)setError('这项状态已更新，请核对后再操作。');
  }catch{
   setError('处理状态暂未确认。可以重试或重新打开会话核对。');
  }finally{
   pendingRef.current=false;
   setPending(undefined);
  }
 };
 const reviewButton=(row:DailyCardAttentionItem)=>{
  const {handled}=stateFor(row);
  return <button type="button" className={'brief-review'+(handled?' brief-review--done':'')}
   disabled={pending!==undefined} onClick={()=>void act(row)}
   aria-label={(handled?'撤销处理 ':'标为已处理 ')+row.title+' '+row.label}>
   {handled?<RotateCcw size={14} aria-hidden="true"/>:<Check size={14} aria-hidden="true"/>}
   {pending===row.id?'保存中…':handled?'撤销':'标为已处理'}
  </button>;
 };
 const rich=brief&&!label;
 return <section className={'assistant-digest-card'+(label?' assistant-digest-card--schedule':'')+(invitation?' assistant-digest-card--invitation':'')+(rich?' assistant-digest-card--brief':'')} aria-label={label??'小 K 简报'}>
  {label&&<header><Icon size={16} aria-hidden="true"/>{label}{invitation&&<span className="assistant-invitation-status">参会待确认</span>}</header>}
  {rich?<div className="brief-body">
   <h3>{brief.title}</h3>
   {(brief.agenda.length>0||attention.length>0)&&<div className="brief-counts">
    {brief.agenda.length>0&&<div><span><CalendarDays size={14} aria-hidden="true"/>日程</span><strong>{brief.agenda.length}</strong></div>}
    {attention.length>0&&<div className={remaining?'brief-counts-attention':''}>
     <span><CalendarClock size={14} aria-hidden="true"/>待处理</span><strong aria-live="polite">{remaining}</strong>
    </div>}
   </div>}
   {brief.agenda.length>0&&<section className="brief-section">
    <h4>日程安排</h4>
    <ol className="brief-agenda">
     {brief.agenda.map(row=><li key={row.id}><details>
      <summary><span className="brief-time">{row.start}</span><strong>{row.title}</strong>
       {row.conflict&&<span className="brief-warning">有冲突</span>}<ChevronDown size={15} className="brief-chevron" aria-hidden="true"/>
      </summary>
      <div className="brief-agenda-detail">{row.end&&<p>{row.start} 至 {row.end}</p>}{row.detail&&<p>{row.detail}</p>}
       {!row.end&&!row.detail&&<p>开始时间 {row.start}</p>}
      </div>
     </details></li>)}
    </ol>
   </section>}
   {attention.length>0&&<section className="brief-section">
    <h4>需要关注</h4>
    <ul className="brief-attention">
     {attention.map(row=>{
      const handled=stateFor(row).handled;
      return <li key={row.id} className={handled?'brief-attention--done':''}>
       <details>
        <summary><span className={row.urgent&&!handled?'brief-warning':'brief-status'}>{handled?'已处理':row.label}</span>
         <strong>{row.title}</strong><ChevronDown size={15} className="brief-chevron" aria-hidden="true"/>
        </summary>
        <div className="brief-item-detail"><p>{row.detail}</p>{row.next.map((value,index)=><p key={index}>{value}</p>)}</div>
       </details>
       {reviewButton(row)}
      </li>;
     })}
    </ul>
   </section>}
   {brief.notes.length>0&&<section className="brief-section">
    <h4>其他更新</h4>
    <ul className="brief-notes">{brief.notes.map(({label:titleLabel,title},index)=><li key={index}><span>{titleLabel}</span>{title}</li>)}</ul>
   </section>}
   {brief.coverage.length>0&&<p className="brief-coverage">{brief.coverage.join(' · ')}</p>}
  </div>:<A2uiArtifactRenderer artifactContent={card.content} artifactRef={{key:card.artifactId,artifactId:card.artifactId}}
   fallback={<Markdown text={text}/>}/>}
  <footer>
   {card.calendarCheckDraft
    ? <button type="button" className="secondary assistant-card-action" onClick={onDraft}><CalendarSearch size={15} aria-hidden="true"/>{card.confirmMeetingDate?'确认会议日期':invitation?'核对我的日程':'准备日历核对'}<ArrowRight size={14} aria-hidden="true"/></button>
    : <button type="button" className="secondary assistant-card-action" onClick={onOpen}>查看简报<ArrowRight size={14} aria-hidden="true"/></button>}
   {!rich&&attention.map(row=><span key={row.id} className="brief-review-inline">
    {stateFor(row).handled&&<span role="status">已处理</span>}{reviewButton(row)}
   </span>)}  </footer>
  {error&&<p className="flow-error" role="alert">{error}</p>}
  {(invitation||card.showOriginal||rich)&&<details className="assistant-invitation-original">
   <summary>{rich?'查看文字简报':'查看通知详情'}</summary><div><Markdown text={text}/></div>
  </details>}
 </section>;
}
