import type {DailyCardUpdates} from '../../../src/protocol/assistant-daily-card';
import {canFollowMessage,followupRequest} from './business-followup-command';
export {canFollowMessage} from './business-followup-command';
import {watchSidebar} from './sidebar-attention';
import {observeReading} from './message-visibility';
import {SidebarUpdate} from './sidebar-update';
import {approvalSystemNotice} from '../../../src/protocol/system-notice';
import {mentionQuery,rebaseMentions,selectedMentions,type MentionMember,type MentionToken} from '../../../src/protocol/mentions';
import {speechSupported} from './platform';
import {messageDisplayText,messagePreviewText,attachmentMessageView} from '../../../src/protocol/message-attachments';
import {MessageAttachments} from './message-attachments';
import {VoiceInput} from './voice-input';
import {createPortal} from 'react-dom';
import React,{memo,useCallback,useEffect,useId,useRef,useState} from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {FileText,Info,MessageCircle,Users,Plus,Paperclip,Settings,Send,Pause,Play,ChevronDown,X,Check,RefreshCw,Search,Inbox,ArrowUp,MoreHorizontal,Pin,Pencil,Trash2,Mail,Reply,Copy,Volume2,Code,RotateCcw,Smile,Quote,Radar,ListTree} from 'lucide-react';
import type {Bot,Room,Message} from './api';
import {api,explain} from './api';
import {Markdown} from './Markdown';
import {RuntimeMessageContent} from './harness-status';
import {AssistantDigestCard} from './assistant-digest-card';
const seenPending=new Map<string,Set<number>>();let seenTimer:ReturnType<typeof setTimeout>|undefined;
function seen(roomId:string,sequence:number){
 if(!roomId)return;const pending=seenPending.get(roomId)??new Set<number>();pending.add(sequence);seenPending.set(roomId,pending);
 if(!seenTimer)seenTimer=setTimeout(()=>{seenTimer=undefined;for(const [roomId,sequences] of seenPending){void api.seen({roomId,sequences:[...sequences],responseScope:'requested'}).catch(()=>{});}seenPending.clear();},80);
}

import {Avatar} from './avatar';
import {useUserProfile} from './user-profile';
export {Avatar} from './avatar';
export function GroupAvatar({room,bots,workingBotIds=[]}:{room:Room;bots:Bot[];workingBotIds?:string[]}){
 const ids=[...new Set(room.memberAgentIds??[])].slice(0,3);
 return <span className={'group-portrait size-'+(ids.length+1)} aria-label="群成员头像"><Avatar name="我" human/>{ids.map(id=>{const bot=bots.find(b=>b.id===id);return <Avatar key={id} {...bot} id={id} name={bot?.name??'成员'} working={workingBotIds.includes(id)}/>;})}</span>;
}
const SidebarRooms=memo(function SidebarRooms({rooms,bots,selected,onSelect,openMenu,attentionRoomIds,workingBotIds}:{
 rooms:Room[];bots:Bot[];selected?:string;onSelect:(id:string)=>void;openMenu:(event:React.MouseEvent,room:Room)=>void;
 attentionRoomIds:string[];workingBotIds:string[];
}){
 const botById=new Map(bots.map(bot=>[bot.id,bot])),needsReply=new Set(attentionRoomIds);
 const visible=rooms.filter(r=>r.kind!=='peer'),pinned=visible.filter(r=>r.pinnedAt).sort((a,b)=>a.pinnedAt!.localeCompare(b.pinnedAt!)),regular=visible.filter(r=>!r.pinnedAt);
 const portrait=(room:Room)=>room.kind==='group'?<GroupAvatar room={room} bots={bots} workingBotIds={workingBotIds}/>:<Avatar {...botById.get(room.botId??'')} name={room.title} id={room.botId} isAssistant={room.kind==='assistant'} working={!!room.botId&&workingBotIds.includes(room.botId)}/>;
 const preview=(room:Room)=>{const last=room.lastMessage;if(!last)return '暂无消息';const sender=last.sender.kind==='user'?'我':botById.get(last.sender.logicalAgentId??'')?.name??'成员';return (room.kind==='group'?sender+'：':'')+(last.text||'[消息]');};
 const more=(room:Room)=><button className="icon-button conversation-more" aria-label={room.title+'的会话操作'} aria-haspopup="menu" onClick={event=>openMenu(event,room)}><MoreHorizontal size={17}/></button>;
 return <>
 {pinned.length>0&&<div className="sidebar-pinned" aria-label="置顶会话">{pinned.map(room=><div className="pinned-entry" key={room.roomId} onContextMenu={event=>openMenu(event,room)}><button data-room-id={room.roomId} aria-current={room.roomId===selected?'page':undefined} aria-label={room.title} className={'group-tile '+(room.roomId===selected?'active':'')} title={room.title} onClick={()=>onSelect(room.roomId)}>{portrait(room)}<span className="group-tile-name">{room.title}</span>{room.unread&&<small className="conversation-unread pinned-unread" aria-label="未读"/>}{needsReply.has(room.roomId)&&<small className="group-attention" aria-label="需要你回复"/>}</button>{more(room)}</div>)}</div>}
 <div className="conversation-list" aria-label="会话">{regular.map(room=>{const text=preview(room);return <div className="room-entry" key={room.roomId} onContextMenu={event=>openMenu(event,room)}><button data-room-id={room.roomId} aria-current={room.roomId===selected?'page':undefined} aria-label={room.title} onClick={()=>onSelect(room.roomId)} className={'room-item '+(room.roomId===selected?'active':'')} title={room.title}>{portrait(room)}<span className="room-copy"><strong>{room.title}</strong><span className="room-preview" title={text}>{text}</span></span>{room.unread&&<small className="conversation-unread" aria-label="未读"/>}{needsReply.has(room.roomId)?<small className="attention-dot" aria-label="需要你回复">●</small>:room.kind==='assistant'&&<small>助理</small>}</button>{more(room)}</div>})}</div>
 </>;
});

export function Sidebar({rooms,bots,selected,onSelect,onCreate,onSettings,onInbox,onStatusBoard,onJump,onPin,onConversationAction,inboxCount,attentionRoomIds=[],workingBotIds=[]}:{rooms:Room[];bots:Bot[];selected?:string;onSelect:(id:string)=>void;onCreate:()=>void;onSettings:()=>void;onInbox:()=>void;onStatusBoard:()=>void;onJump:()=>void;onPin:(id:string,pinned:boolean)=>void;onConversationAction:(room:Room,action:'rename'|'delete'|'unread',input?:{title?:string;requestId?:string})=>Promise<void>;inboxCount:number;attentionRoomIds?:string[];workingBotIds?:string[]}){
 const user=useUserProfile();
 const [dialog,setDialog]=useState<{room:Room;action:'rename'|'delete';requestId:string}>(),[title,setTitle]=useState(''),[actionBusy,setActionBusy]=useState(false),[actionError,setActionError]=useState('');const actionPending=useRef(false);
 const [menu,setMenu]=useState<{room:Room;x:number;y:number}>();const menuRef=useRef<HTMLDivElement>(null);
 useEffect(()=>{if(!menu)return;const close=(e:MouseEvent)=>{if(!menuRef.current?.contains(e.target as Node))setMenu(undefined);};const key=(e:KeyboardEvent)=>{if(e.key==='Escape')setMenu(undefined);};document.addEventListener('mousedown',close);document.addEventListener('keydown',key);return()=>{document.removeEventListener('mousedown',close);document.removeEventListener('keydown',key);};},[menu]);
 const openMenu=useCallback((event:React.MouseEvent,room:Room)=>{event.preventDefault();setMenu({room,x:Math.max(8,Math.min(event.clientX,window.innerWidth-180)),y:Math.max(8,Math.min(event.clientY,window.innerHeight-205))});},[]);
 const runAction=async(room:Room,action:'rename'|'delete'|'unread',input?:{title?:string;requestId?:string})=>{if(actionPending.current)return;actionPending.current=true;setActionBusy(true);setActionError('');try{await onConversationAction(room,action,input);setDialog(undefined);}catch(e){setActionError(explain(e));}finally{actionPending.current=false;setActionBusy(false);}};
 const edit=(action:'rename'|'delete')=>{if(!menu)return;setTitle(menu.room.title);setActionError('');setDialog({room:menu.room,action,requestId:crypto.randomUUID()});setMenu(undefined);};
 const searchShortcut=navigator.platform.startsWith('Mac')?'⌘ K':'Ctrl K';
 return <aside className="sidebar" ref={watchSidebar}>
 <div className="sidebar-top drag">
  <div className="sidebar-top-actions">
   <button type="button" className="icon-button" aria-label="团队指挥室" title="团队指挥室" onClick={onStatusBoard}><Radar size={18}/></button>
   <button type="button" className="icon-button inbox-icon" aria-label="收件箱" title={inboxCount?'收件箱 · '+inboxCount+' 条未读待办':'收件箱'} onClick={onInbox}><Inbox size={18}/>{inboxCount>0&&<b>{inboxCount>99?'99+':inboxCount}</b>}</button>
   <button type="button" className="icon-button" aria-label="搜索会话" aria-haspopup="dialog" aria-keyshortcuts="Meta+K Control+K" title={'搜索会话 · '+searchShortcut} onClick={onJump}><Search size={18}/></button>
   <button type="button" className="icon-button" aria-label="新建会话" title="新建会话" onClick={onCreate}><Plus size={21}/></button>
  </div>
 </div>
 <SidebarRooms rooms={rooms} bots={bots} selected={selected} onSelect={onSelect} openMenu={openMenu} attentionRoomIds={attentionRoomIds} workingBotIds={workingBotIds}/>
 {menu&&<div ref={menuRef} className="conversation-menu" role="menu" style={{left:menu.x,top:menu.y}}><button role="menuitem" autoFocus onClick={()=>{onPin(menu.room.roomId,!menu.room.pinnedAt);setMenu(undefined);}}><Pin size={17}/>{menu.room.pinnedAt?'取消置顶':'置顶'}</button><button role="menuitem" onClick={()=>edit('rename')}><Pencil size={17}/>{menu.room.kind==='direct'?'重命名 Bot':'重命名会话'}</button><button role="menuitem" onClick={()=>{const room=menu.room;setMenu(undefined);void runAction(room,'unread');}}><Mail size={17}/>标记未读</button><button role="menuitem" className="danger" onClick={()=>edit('delete')}><Trash2 size={17}/>删除</button></div>}
 {actionError&&!dialog&&<p className="sidebar-action-error" role="alert">{actionError}</p>}
 {dialog&&<Modal title={dialog.action==='rename'?(dialog.room.kind==='direct'?'重命名 Bot':'重命名会话'):'删除会话'} onClose={()=>{if(!actionBusy)setDialog(undefined);}}><form onSubmit={event=>{event.preventDefault();void runAction(dialog.room,dialog.action,{requestId:dialog.requestId,...(dialog.action==='rename'?{title:title.trim()}:{})});}}>{dialog.action==='rename'?<label>{dialog.room.kind==='direct'?'Bot 名称':'会话名称'}<input autoFocus aria-label={dialog.room.kind==='direct'?'Bot 名称':'会话名称'} maxLength={80} value={title} disabled={actionBusy} onChange={e=>setTitle(e.target.value)}/></label>:<p className="form-note">确定删除“{dialog.room.title}”？此会话将被删除，Bot 本身会保留。会话中正在进行的工作会停止。</p>}{dialog.action==='rename'&&dialog.room.kind==='direct'&&<p className="form-note">将同时更新 Bot 名称，聊天、操作确认和群聊都会使用新名称。</p>}{actionError&&<p className="flow-error" role="alert">{actionError}</p>}<div className="modal-actions"><button type="button" className="secondary" disabled={actionBusy} onClick={()=>setDialog(undefined)}>取消</button><button className={dialog.action==='delete'?'danger-button':'primary'} disabled={actionBusy||dialog.action==='rename'&&!title.trim()}>{actionBusy?'正在处理…':dialog.action==='rename'?'保存':'删除会话'}</button></div></form></Modal>}
 <SidebarUpdate/><button className="settings-button user-profile-entry" aria-label="设置" onClick={onSettings}><Avatar name={user.displayName} human/><span>{user.displayName}</span><small>设置</small><Settings size={16}/></button></aside>;
}
const clock=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
export const MessageRow=memo(function MessageRow({message,bots,onAction,onDailyUpdate,roomKind,externalRoom,state,speakingId,replyMessage,cards,files,sourceTitle,controlLabel,recordAction,readable=true}:{roomKind?:Room['kind'];externalRoom?:boolean;onDailyUpdate?:(room:string,update:DailyCardUpdates)=>void;controlLabel?:React.ReactNode;recordAction?:{label:string;panelId:string;expanded:boolean;toggle:()=>void};readable?:boolean;message:Message;bots:Bot[];onAction:(action:string,message:Message,emoji?:string)=>void;state?:any;speakingId?:string;replyMessage?:Message;cards?:any[];files?:any[];sourceTitle?:string}){
 const[menu,setMenu]=useState(false),[reactions,setReactions]=useState(false),[touchActions,setTouchActions]=useState(false),[below,setBelow]=useState(false);const menuRef=useRef<HTMLDivElement>(null);
 useEffect(()=>{if(!menu&&!reactions)return;const close=(e:MouseEvent)=>{if(!menuRef.current?.contains(e.target as Node)){setMenu(false);setReactions(false);}};const key=(e:KeyboardEvent)=>{if(e.key==='Escape'){setMenu(false);setReactions(false);}};document.addEventListener('mousedown',close);document.addEventListener('keydown',key);return()=>{document.removeEventListener('mousedown',close);document.removeEventListener('keydown',key);};},[menu,reactions]);
 const action=(name:string,emoji?:string)=>{setMenu(false);setReactions(false);onAction(name,message,emoji);};
 const ref=useRef<HTMLElement>(null);
 useEffect(()=>{if(!touchActions)return;const close=(event:PointerEvent)=>{if(!ref.current?.contains(event.target as Node))setTouchActions(false);};document.addEventListener('pointerdown',close);return()=>document.removeEventListener('pointerdown',close);},[touchActions]);
 const user=useUserProfile();
 const bot=bots.find(bot=>bot.id===message.sender.logicalAgentId),name=message.sender.kind==='user'?user.displayName:bot?.name?.replace(/ · KTeam .+$/,'')??'团队成员';
 useEffect(()=>{
  const target=ref.current;if(!target||!readable)return;
  return observeReading(target,()=>seen(message.roomId??'',message.roomSequence));
 },[message.roomId,message.messageId,message.roomSequence,readable]);
 const replyAuthor=replyMessage&&(replyMessage.sender.kind==='user'
  ?user.displayName
  :bots.find(bot=>bot.id===replyMessage.sender.logicalAgentId)?.name?.replace(/ · KTeam .+$/,'')??'团队成员');
 const time=message.createdAt&&Number.isFinite(Date.parse(message.createdAt))?clock.format(new Date(message.createdAt)):'时间未知';
 const attachments=attachmentMessageView(message);
 const text=attachments?.text??message.text??'';
 const attachmentsOnly=!!attachments&&!!message.roomId&&!text.trim()&&!cards?.length&&!message.assistantDailyCard;
 return approvalSystemNotice(message)?<aside id={'message-'+message.messageId} ref={ref} tabIndex={0} className="message-system-notice" role="note" aria-label="系统提示"><Info size={14} aria-hidden="true"/><span>群聊操作确认</span>{sourceTitle&&<button type="button" onClick={()=>action('source')} aria-label={'查看来源群 '+sourceTitle}>来自 {sourceTitle}</button>}<time>{time}</time></aside>:<article id={'message-'+message.messageId} ref={ref} tabIndex={0} onPointerDown={event=>{if(event.pointerType==='touch')setTouchActions(true);}} className={"message-row "+(message.sender.kind==='user'?'from-user':'from-bot')+(touchActions?' touch-actions':'')}><Avatar {...bot} name={name} id={message.sender.logicalAgentId} human={message.sender.kind==='user'}/><div className="message-content"><div className="message-byline"><strong>{name}</strong><time>{time}</time>{controlLabel&&<span role="status">{controlLabel}</span>}{state?.pinned&&<span className="pinned-label"><Pin size={11}/>已置顶</span>}</div>
 {message.replyToMessageId&&!(message.sender.kind==='agent'&&(roomKind==='direct'||roomKind==='assistant'))&&<button type="button" className="message-reply-preview" title="查看原消息" onClick={()=>action('quoted')}>
  <Reply size={13} aria-hidden="true"/>
  <span>{replyMessage?<><strong>{replyAuthor}</strong> · <ReactMarkdown remarkPlugins={[remarkGfm]} allowedElements={['img']} unwrapDisallowed skipHtml
   components={{img:({alt})=><>{alt||'[图片]'}</>}}>
   {messagePreviewText(replyMessage).trim()||'原消息'}
  </ReactMarkdown></>:'查看原消息'}</span>
 </button>}
 <div className={attachmentsOnly?'message-attachment-only':'message-text'} onContextMenu={e=>{e.preventDefault();setBelow((menuRef.current?.getBoundingClientRect().top??0)<390);setReactions(false);setMenu(true);}}>
  {message.assistantDailyCard?<AssistantDigestCard onUpdate={update=>{if(message.roomId)onDailyUpdate?.(message.roomId,update);}} messageId={message.messageId} card={message.assistantDailyCard} text={messageDisplayText(message)} onOpen={()=>action('assistant-daily')} onDraft={()=>action('assistant-calendar-check-draft')}/>:!attachmentsOnly&&<RuntimeMessageContent message={message} text={text} cards={cards} files={files}/>}
  {attachments&&<MessageAttachments message={message}/>}
  {canFollowMessage(roomKind,message,externalRoom)&&followupRequest(text)&&
   <button type="button" className="text-button bf-shortcut" onClick={()=>action('business-followup')}><Radar size={14}/>跟进这件事</button>}
 </div>
 <div className="message-footer">{sourceTitle&&<button className="message-origin" onClick={()=>action('source')} aria-label={'查看来源群 '+sourceTitle}><Users size={12}/>来自 {sourceTitle}</button>}{state?.reactions?.map((emoji:string)=><button className="reaction active" key={emoji} aria-label={'取消回应 '+emoji} onClick={()=>action('react',emoji)}>{emoji}</button>)}<div className={'message-actions message-action-anchor'+(menu||reactions||recordAction?.expanded?' is-open':'')} ref={menuRef}>{message.sender.kind!=='user'&&<button className="icon-button" aria-label={'添加表情 '+message.messageId} title="添加表情" aria-haspopup="dialog" aria-expanded={reactions} onClick={()=>{setBelow((menuRef.current?.getBoundingClientRect().top??0)<220);setMenu(false);setReactions(v=>!v);}}><Smile size={17}/></button>}<button className="icon-button" aria-label={'回复 '+message.messageId} title="回复" onClick={()=>action('reply')}><Reply size={17}/></button>{recordAction&&<button type="button" className="icon-button" aria-label={recordAction.label} aria-expanded={recordAction.expanded} aria-controls={recordAction.panelId} title={recordAction.label} onClick={()=>{setMenu(false);setReactions(false);recordAction.toggle();}}><ListTree size={17} aria-hidden="true"/></button>}<button className="icon-button message-more" aria-label={'消息操作 '+message.messageId} title="消息操作" aria-expanded={menu} onClick={()=>{setBelow((menuRef.current?.getBoundingClientRect().top??0)<390);setReactions(false);setMenu(v=>!v);}}><MoreHorizontal size={17}/></button>{menu&&<div className={'message-menu '+(below?'open-below':'')} role="menu"><button role="menuitem" onClick={()=>action('copy')}><Copy size={16}/>复制消息</button>
 {canFollowMessage(roomKind,message,externalRoom)&&<button role="menuitem" onClick={()=>action('business-followup')}><Radar size={16}/>跟进这件事</button>}
 {speechSupported()&&<button role="menuitem" onClick={()=>action(speakingId===message.messageId?'stopSpeech':'speak')}><Volume2 size={16}/>{speakingId===message.messageId?'停止朗读':'朗读这条'}</button>}<button role="menuitem" onClick={()=>action('raw')}><Code size={16}/>显示原始 Markdown</button>{message.sender.kind==='agent'&&<button role="menuitem" disabled={bot?.binding?.kind!=='xiaok-hosted'||!message.workRef} title={bot?.binding?.kind!=='xiaok-hosted'?'此 Agent 尚未支持保证不执行工具的重新生成':'另发一条回复，保留原消息；不会执行工具'} onClick={()=>action('regenerate')}><RotateCcw size={16}/>重新生成回复</button>}<button role="menuitem" onClick={()=>action('pin')}><Pin size={16}/>{state?.pinned?'取消置顶':'置顶消息'}</button>{message.sender.kind==='user'&&<button role="menuitem" onClick={()=>action('shared')}><FileText size={16}/>作为共享纪要来源</button>}<button role="menuitem" onClick={()=>action('copyId')}><Copy size={16}/>复制消息 ID</button></div>}{reactions&&<div className={'message-reaction-picker'+(below?' open-below':'')} role="dialog" aria-label={'选择表情 '+message.messageId}><div className="reaction-options">{['👍','❤️','✅','🎉','👀','🤔'].map((emoji,index)=><button key={emoji} autoFocus={index===0} aria-label={'回应 '+emoji} onClick={()=>action('react',emoji)}>{emoji}</button>)}</div></div>}</div></div></div></article>;

});
export function Composer({followup,mentionMembers=[],onPasteFiles,onAddFiles,onOpenVoiceSettings,onReference,attachmentCount=0,attachmentsBusy=false,attachDisabled=false,value,setValue,onSend,busy,placeholder='给小K发消息…',reply,onCancelReply,sendShortcut='enter',contextKey=''}:{followup?:{hint:string;open:()=>void};mentionMembers?:MentionMember[];onPasteFiles?:(allowFiles:boolean,selection:{start:number;end:number;text:string})=>void;onOpenVoiceSettings?:()=>void;onReference?:()=>void;onAddFiles?:(files:File[],contextKey?:string)=>void;attachmentCount?:number;attachmentsBusy?:boolean;attachDisabled?:boolean;contextKey?:string;value:string;setValue:(v:string)=>void;onSend:(mentions:string[])=>void;busy:boolean;placeholder?:string;reply?:Message;onCancelReply?:()=>void;sendShortcut?:'enter'|'modifier-enter'}){
 const textarea=useRef<HTMLTextAreaElement>(null),draftMentions=useRef(new Map<string,{text:string;tokens:MentionToken[]}>());
 const prior=draftMentions.current.get(contextKey),tokens=rebaseMentions(prior?.text??'',value,prior?.tokens??[]);draftMentions.current.set(contextKey,{text:value,tokens});
 const mentionsId=useId(),mentionsList=useRef<HTMLDivElement>(null);
 const [composing,setComposing]=useState(false);
 const [preview,setPreview]=useState<{room:string;before:string;after:string;original:string;text:string}>();
 const dictating=preview?.room===contextKey&&preview.original===value;
 const previewVoice=(text:string|null)=>{
  if(text===null){setPreview(undefined);return;}
  const field=textarea.current;
  const start=field?.selectionStart??value.length,end=field?.selectionEnd??value.length;
  setPreview(last=>last?.room===contextKey?{...last,text}:{room:contextKey,original:value,before:value.slice(0,start),after:value.slice(end),text});
 };
 const commitVoice=(text:string)=>{
  if(!dictating||!preview)return;
  setValue(preview.before+text+preview.after);
  const field=textarea.current,position=preview.before.length+text.length;
  requestAnimationFrame(()=>{if(field?.isConnected&&field===textarea.current){field.focus();field.setSelectionRange(position,position);}});
 };
 const [focused,setFocused]=useState(false),[cursor,setCursor]=useState(0),[active,setActive]=useState(0),[dismissed,setDismissed]=useState('');
 const query=!dictating&&focused&&!composing&&mentionMembers.length?mentionQuery(value,cursor):undefined,queryKey=contextKey+':'+value+':'+cursor;
 const choices=query&&dismissed!==queryKey?mentionMembers.filter(member=>member.name.toLocaleLowerCase().includes(query.query.toLocaleLowerCase())):[];
 useEffect(()=>{if(!choices.length)return;const dismiss=(event:PointerEvent)=>{if(!textarea.current?.closest('form')?.contains(event.target as Node))setDismissed(queryKey);};document.addEventListener('pointerdown',dismiss);return()=>document.removeEventListener('pointerdown',dismiss);},[choices.length,queryKey]);
 const activeChoice=Math.min(active,choices.length-1);
 const activeAddress=choices[activeChoice]?.address;
 useEffect(()=>{
  const list=mentionsList.current;
  const option=activeAddress?list?.querySelector<HTMLElement>('[aria-selected="true"]'):undefined;
  if(!list||!option)return;
  const bounds=list.getBoundingClientRect(),selected=option.getBoundingClientRect();
  if(selected.top<bounds.top)list.scrollTop+=selected.top-bounds.top;
  else if(selected.bottom>bounds.bottom)list.scrollTop+=selected.bottom-bounds.bottom;
 },[activeAddress,choices.length]);
 const choose=(member:MentionMember)=>{if(!query)return;const label='@'+member.name,next=value.slice(0,query.start)+label+' '+value.slice(query.end),position=query.start+label.length+1;const updated=rebaseMentions(value,next,tokens);draftMentions.current.set(contextKey,{text:next,tokens:[...updated,{...member,start:query.start,end:query.start+label.length}]});setValue(next);setCursor(position);setActive(0);requestAnimationFrame(()=>{textarea.current?.focus();textarea.current?.setSelectionRange(position,position);});};
 const mentions=selectedMentions(value,tokens,mentionMembers);
 const local=!dictating&&!composing&&!mentions.length?followup:undefined;
 const submit=()=>local?local.open():onSend(mentions);
 const picker=useRef<HTMLInputElement>(null),pickerContext=useRef<string|undefined>(undefined);const canSend=!dictating&&!composing&&!!(value.trim()||attachmentCount)&&!busy&&!attachmentsBusy;
 return <><div className="composer-reply" hidden={!reply}><Reply size={14}/><span>回复：{reply?messagePreviewText(reply).slice(0,120):''}</span><button className="icon-button" type="button" aria-label="取消回复" onClick={onCancelReply}><X size={15}/></button></div>
 {local&&<div className="composer-reply bf-command">
  <Radar size={14} aria-hidden="true"/><span role="status" title={local.hint}>{local.hint}</span>
  <button type="button" className="text-button" disabled={!canSend} onClick={()=>onSend(mentions)}>作为消息发送</button>
 </div>}
 <form className="composer" onDragOver={event=>{if(event.dataTransfer.types.includes('Files'))event.preventDefault();}} onDrop={event=>{if(event.dataTransfer.files.length){event.preventDefault();if(!busy&&!attachDisabled)onAddFiles?.([...event.dataTransfer.files],contextKey);}}} onSubmit={event=>{event.preventDefault();if(canSend)submit();}}>{choices.length>0&&<div ref={mentionsList} id={mentionsId} className="composer-mentions" role="listbox" aria-label="选择提及对象">{choices.map((member,index)=><button type="button" key={member.address} id={mentionsId+"-"+index} role="option" tabIndex={-1} aria-selected={index===activeChoice} onPointerMove={()=>setActive(index)} onPointerDown={event=>event.preventDefault()} onClick={()=>choose(member)}><Users size={15}/><span>{member.name}</span></button>)}</div>}{(onAddFiles||onReference)&&<div className="composer-leading">{onAddFiles&&<><input ref={picker} type="file" hidden multiple aria-label="选择待发送附件" accept=".md,.txt,.csv,.json,.log,.html,.pdf,.docx,.pptx,.xlsx,.png,.jpg,.jpeg,.gif,.webp" disabled={busy||attachDisabled} onChange={event=>{const files=[...(event.target.files??[])];event.target.value='';const target=pickerContext.current??contextKey;pickerContext.current=undefined;if(files.length)onAddFiles(files,target);}}/><button type="button" className="icon-button" aria-label="添加待发送附件" disabled={busy||attachDisabled} onClick={()=>{pickerContext.current=contextKey;picker.current?.click();}}><Paperclip size={18}/></button></>}{onReference&&<button type="button" className="icon-button" aria-label="引用其他会话" title="引用其他会话" onClick={onReference}><Quote size={18}/></button>}</div>}<textarea ref={textarea} onFocus={event=>{setFocused(true);setCursor(event.currentTarget.selectionStart);}} onBlur={()=>setFocused(false)} aria-autocomplete={mentionMembers.length?"list":undefined} aria-controls={choices.length?mentionsId:undefined} aria-activedescendant={choices.length?mentionsId+"-"+activeChoice:undefined} onCompositionStart={()=>setComposing(true)} onCompositionEnd={()=>setComposing(false)} onSelect={event=>setCursor(event.currentTarget.selectionStart)} onPaste={event=>{if(onPasteFiles&&(event.clipboardData.files.length||!event.clipboardData.getData('text/plain')||event.clipboardData.getData('text/uri-list').split(/\r?\n/).some(line=>line.startsWith('file:')))){event.preventDefault();if(!busy)onPasteFiles(!attachDisabled,{start:event.currentTarget.selectionStart,end:event.currentTarget.selectionEnd,text:value});return;}if(event.clipboardData.files.length){event.preventDefault();if(!busy&&!attachDisabled)onAddFiles?.([...event.clipboardData.files],contextKey);}}} aria-label="发送消息" placeholder={dictating?"请说话…":placeholder} readOnly={dictating} value={dictating&&preview.text?preview.before+preview.text+preview.after:value} rows={1} onChange={event=>{setValue(event.target.value);setCursor(event.target.selectionStart);setActive(0);setDismissed('');}} onKeyDown={event=>{if(composing||event.nativeEvent.isComposing||event.nativeEvent.keyCode===229)return;if(choices.length){if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();setActive(index=>(index+(event.key==='ArrowDown'?1:-1)+choices.length)%choices.length);return;}if(event.key==='Escape'){event.preventDefault();setDismissed(queryKey);return;}if(event.key==='Enter'&&!event.shiftKey&&!event.metaKey&&!event.ctrlKey){event.preventDefault();choose(choices[activeChoice]);return;}}if(event.key==='Enter'&&!event.shiftKey&&!event.nativeEvent.isComposing&&(sendShortcut==='enter'||event.metaKey||event.ctrlKey)){event.preventDefault();if(canSend)submit();}}}/><VoiceInput key={contextKey} disabled={busy} onConfigure={onOpenVoiceSettings} onPreview={previewVoice} onText={commitVoice}/><button className="send-button" disabled={!canSend} aria-label={local?'跟进这件事':'发送消息'}>{local?<Radar size={20}/>:<ArrowUp size={20}/>}</button></form></>;
}
export function ConversationMembers({room,bots,jobs,coordinatorBotId,onBot,onAddMember,onRemoveMember}:{room:Room;bots:Bot[];jobs:any[];coordinatorBotId?:string;onBot:(bot:Bot)=>void;onAddMember?:()=>void;onRemoveMember?:(bot:Bot)=>void}){
 const job=jobs.find(job=>['routing','running','stopping'].includes(job.state));
 return <section className="inspector workspace-section"><div className="member-section-heading"><h3>成员</h3>{room.kind==='group'&&onAddMember&&<button className="icon-button" aria-label="添加群成员" title="添加群成员" onClick={onAddMember}><Plus size={17}/></button>}</div>{bots.map(bot=><div className="group-member-row" key={bot.id}><button className="member-item member-edit" key={bot.id} onClick={()=>onBot(bot)}><Avatar {...bot}/><div><strong>{bot.name.replace(/ · KTeam .+$/,'')}{coordinatorBotId===bot.id&&<span className="member-role">负责人</span>}</strong><small><span className={'presence '+(job?.activeBotId===bot.id?'working':'')}/>{job?.activeBotId===bot.id?'正在处理消息':bot.connection?.status==='connected'?bot.connection.driver+' · 原会话':bot.binding?.model??'尚未绑定'}</small></div><ChevronDown size={14}/></button>{room.kind==='group'&&onRemoveMember&&<button className="icon-button group-member-remove" aria-label={'移除群成员 '+bot.name.replace(/ · KTeam .+$/,'')} title="移出当前群聊" onClick={()=>onRemoveMember(bot)}><Trash2 size={15}/></button>}</div>)}</section>;
}
export function Modal({title,children,onClose,className=''}:{title:string;children:React.ReactNode;onClose:()=>void;className?:string}){
 const dialog=useRef<HTMLElement>(null),close=useRef(onClose);close.current=onClose;
 useEffect(()=>{
  const previous=document.activeElement as HTMLElement|null,target=dialog.current;
  if(!target)return;
  document.querySelectorAll<HTMLDetailsElement>('details[data-dismiss-on-modal][open]').forEach(menu=>{menu.open=false;});
  const isTop=()=>[...document.querySelectorAll('.modal-backdrop > .modal')].at(-1)===target;
  const controls=()=>[...target.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),a[href],summary,[tabindex],[contenteditable="true"]')].filter(element=>{
   if(element.tabIndex<0||!element.getClientRects().length||getComputedStyle(element).visibility!=='visible'||element.closest('[inert]'))return false;
   const closed=element.closest('details:not([open])');
   return !closed||closed.querySelector(':scope > summary')===element;
  });
  const focusFirst=()=>{(controls()[0]??target).focus({preventScroll:true});};
  if(!target.contains(document.activeElement))focusFirst();
  const keepFocus=(event:FocusEvent)=>{
   if(isTop()&&event.target instanceof Node&&!target.contains(event.target))focusFirst();
  };
  const keyboard=(event:KeyboardEvent)=>{
   if((event.key!=='Tab'&&event.key!=='Escape')||event.defaultPrevented||event.isComposing||!isTop())return;
   if(event.key==='Escape'){event.preventDefault();close.current();return;}
   const focusable=controls(),first=focusable[0],last=focusable.at(-1);
   if(!first){event.preventDefault();target.focus();return;}
   if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
   else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
  };
  document.addEventListener('focusin',keepFocus);
  document.addEventListener('keydown',keyboard);
  return()=>{
   document.removeEventListener('focusin',keepFocus);
   document.removeEventListener('keydown',keyboard);
   if(previous?.isConnected)previous.focus({preventScroll:true});
  };
 },[]);
 const content=<div className="modal-backdrop" onMouseDown={event=>{if(event.target===event.currentTarget)onClose();}}><section ref={dialog} className={"modal "+className} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}><header><h2>{title}</h2><button className="icon-button" aria-label="关闭" onClick={onClose}><X size={20}/></button></header>{children}</section></div>;
 return typeof document==='undefined'?content:createPortal(content,document.body);
}

export {Pause,Play,Plus,Users,RefreshCw};
