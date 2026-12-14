import {useEffect,useState} from 'react';
import {AlertCircle,ChevronDown,X} from 'lucide-react';
import {botMentionMembers,plainMentionTargets,mentionAgentAddress} from '../../../src/protocol/mentions';
import {isSessionAgentSource,sessionAgentLabel} from '../../../src/session-agent-sources';
import type {Bot,Message} from './api';

export type Pickup={originId:string;botId:string;state:'picked'|'pending'|'sent'|'rejected'};
type Props={message:Message;messages:Message[];bots:Bot[];pickups:Pickup[];paused:boolean;onConnect:(id:string)=>void};

export function pendingTargets({message,messages,bots,pickups}:Omit<Props,'paused'|'onConnect'>){
 if(message.sender.kind!=='user'||!message.createdAt||!Number.isFinite(Date.parse(message.createdAt)))return [];
 if(!message.mentions?.length&&!message.text?.includes('@'))return [];
 const targets=new Set(message.mentions?.length?message.mentions:plainMentionTargets(message.text??'',botMentionMembers(bots)));
 return bots.flatMap(bot=>{
  const link=bot.connection;
  if(!targets.has(mentionAgentAddress(bot.id))||!link||!isSessionAgentSource(link.driver))return [];
  const state=pickups.find(p=>p.originId===message.messageId&&p.botId===bot.id)?.state;
  if(state==='sent'||messages.some(row=>row.replyToMessageId===message.messageId&&row.sender.kind==='agent'&&row.sender.logicalAgentId===bot.id))return [];
  return [{bot,state}];
 });
}

export function GroupReplyStatus(props:Props){
 if(props.paused)return null;
 return <>{pendingTargets(props).map(({bot,state})=><Receipt key={props.message.messageId+bot.id} bot={bot} state={state} sent={Date.parse(props.message.createdAt!)} onConnect={props.onConnect}/>)}</>;
}

function Receipt({bot,state,sent,onConnect}:{bot:Bot;state?:Pickup['state'];sent:number;onConnect:Props['onConnect']}){
 const link=bot.connection;
 const disconnected=link.status!=='connected';
 const deadline=sent+(state?90000:20000);
 const [late,setLate]=useState(()=>Date.now()>=deadline);
 const [closed,setClosed]=useState(false);
 useEffect(()=>{
  const ms=deadline-Date.now();
  setLate(ms<=0);
  if(ms<=0)return;
  const timer=setTimeout(()=>setLate(true),ms);
  return ()=>clearTimeout(timer);
 },[deadline]);
 if(closed)return null;
 const problem=disconnected?'连接已断开':state==='rejected'?'回复提交失败':!late?'':state==='pending'?'回复尚未确认送达':state?'已取件，仍未回复':'尚未取件';
 if(!problem)return <div className="external-reply-status" role="status">{bot.name} · {state?'已取件，等待回复':'等待取件'}</div>;
 const app=sessionAgentLabel(link.driver);
 return <div className="model-failure-notice group-reply-notice">
  <details><summary><AlertCircle size={15}/><span role="status">{bot.name} · {problem}</span><ChevronDown size={14}/></summary>
   <div className="model-failure-body"><p>{state==='pending'?'正在核对送达结果，请勿重复发送。':
    '请打开 '+app+' 的原任务，检查收件监听、模型输出或授权提示。若出现乱码，可切换模型后继续处理原消息。'}</p>
    {!disconnected&&<div className="model-failure-actions"><button type="button" onClick={()=>onConnect(link.id)}>查看接收方式</button></div>}
   </div>
  </details>
  <button className="icon-button" aria-label={'关闭'+bot.name+'的回复提示'} onClick={()=>setClosed(true)}><X size={14}/></button>
 </div>;
}
