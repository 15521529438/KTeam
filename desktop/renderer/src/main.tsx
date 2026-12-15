import {startDesktopSync} from './desktop-sync';
import {VoiceCall} from './voice-call';
import {VoiceAssistEntry} from './voice-assist-entry';
import {voiceShortcut} from './voice-input';
import {botMentionMembers} from '../../../src/protocol/mentions';
import {LINGEE_SESSION_AGENT,isSessionAgentSource,sessionAgentLabel} from '../../../src/session-agent-sources';
import {ConversationWorkControls,ReferencePicker} from './conversation-work-controls';
import {messageAnchors,type MessageAnchor} from '../../../src/protocol/message-reference';
import {applyDailyCardUpdates,type DailyCardUpdates} from '../../../src/protocol/assistant-daily-card';
import {AssistantDailyPlan,AssistantDailyToday} from './assistant-daily';
import {toolApprovalSummary} from '../../../src/protocol/tool-approval-summary';
import {isPluginCommand} from '../../../src/protocol/plugins';
import {QuickJump,type JumpTarget} from './quick-jump';
import {MemberPresetFields} from './member-preset-fields';
import {memberPresets,processReviewPreset,type MemberPresetId,type MemberPresetSetup} from '../../../src/protocol/member-presets';
import {CodexDispatchDialog,CodexWorkBlocked,CodexWorkspaceApproval,CodexWorkspaceCard,type CodexContinuation} from './codex-task';
import {GroupReplyStatus,type Pickup} from './group-reply-status';
import {ModelFailureNotice,useModelFailureNotice} from './execution-failure';
import {ConversationScroll} from './conversation-scroll';
import {applySidebarRead,canResumeRoom,enterConversation,mergeRoomProjection,needsSidebarRead,sameRoomView,type RefreshOutcome,type RefreshRequest,type RoomProjection} from './conversation-resume';
import {StagedWork} from './staged-work';
import {stagedControlLabel} from './work-control-symbol';
import {ArtifactViewer,showGeneratedFile} from './artifact-viewer';
import {StatusBoardPage} from './status-board';
import {InboxEntry,InboxToolbar,type ChangeInbox} from './inbox';
import {confirmedManualWorkStop,currentRecoveryJob} from '../../../src/protocol/work-recovery-view';
import {spaceCommand,runSpaceCommand} from './space-command';
import {SkillCommands} from './skill-commands';
import {parseSkillCommand,skillCommandNeedsList} from '../../../src/protocol/skill-command';
import {ConversationMessage} from './work-record-preview';
import {conversationWindow,mergeConversationWindow,acceptsConversationUpdate,type ConversationWindow} from '../../../src/protocol/conversation-window';
import {MemberProfile,type MemberSettingsTab,type MemberProfileTab} from './member-profile';
import {GrokBotDraft} from './grok-bot-draft';
import {ComposerAttachmentList,useComposerAttachments} from './composer-attachments';
import {attachmentMessageView,messageDisplayText} from '../../../src/protocol/message-attachments';
import {TeamRecipeDialog} from './team-recipes';
import {executionFailure} from '../../../src/protocol/execution-failure';
import React,{useCallback,useEffect,useLayoutEffect,useRef,useState,useMemo} from 'react';
import {createRoot} from 'react-dom/client';
import {api,explain,isCodexMember,type Bot,type Room,type Message} from './api';
import {Sidebar,Avatar,GroupAvatar,MessageRow,Composer,Modal,Pause,Play,Plus,Users,RefreshCw} from './components';
import {ChevronDown,MessageCircle,ArrowRight,Link,Check,Inbox,Info,LoaderCircle} from 'lucide-react';
import {PeerExchangeNotice,PeerExchangeDialog} from './peer-exchanges';
import {LegacySharedNotice,legacyNoticeActions} from './legacy-notice';
import type {PeerExchange} from '../../../src/service/peer-exchanges';
import './styles.css';
import {LocalAgentSelect,BUILTIN,localDriver,ensureLocalAgent,ensureBuiltinAgent} from './local-agents';
import {recoveredConnectionError,preserveActionError,rejectedConversationRead,conversationScopeNotice,clearAfterConversationRead,isConnectionError,upstreamRejectionMessage} from './connection-state';
import {createSendRecheck,isUnknownSendReceipt} from './send-recheck';
import {ConversationWorkspace,type WorkspaceTab} from './conversation-workspace';
import {TeamCoordinatorPicker} from './team-roles';
import type {TeamRolesState} from '../../../src/service/team-roles';
import {Markdown,type MessageFile} from './Markdown';
import {BotQuestionCard,ToolApprovalCard,ToolTrace,ApprovalReceiptNotice} from './harness-status';
import {WelcomeFlow,AgentConnect,BotEditor,GroupEditor} from './flows';
import {DueFollowups,useFollowupDue} from './business-followup-due';
import {AttentionInbox,AttentionWorkbench} from './attention-workbench';
import {WorkWaitingNotice} from './work-waiting';
import {WorkRecoveryNotice} from './work-recovery';
import {SettingsWorkspace} from './settings';
import {UserProfileProvider} from './user-profile';
import {useGroupActivity} from './use-group-activity';
import {GroupActivityStage} from './group-activity-stage';
import type {AppPreferences} from '../../../src/service/app-preferences';
import './interaction.css';
import {BusinessFollowupDialog,type FollowupDraft} from './business-followup';
import {resolveFollowupCommand} from './business-followup-command';
import {messagePreviewText} from '../../../src/protocol/message-attachments';
import './business-followup.css';

const noAttention:string[]=[];
const rememberedRoom=()=>{try{return localStorage.getItem('kteam.ui.activeRoom.v1');}catch{return null;}};

function App(){
 const [reconnecting,setReconnecting]=useState(true),[workRecovery,setWorkRecovery]=useState<any>();
 const [roomConnection,setRoomConnection]=useState<{roomId:string;connection:any;pickups?:Pickup[]}>();
 const connectionCheck=useRef<Promise<any>|undefined>(undefined);
 const [preferences,setPreferences]=useState<AppPreferences>();
 useEffect(()=>{void api.appPreferences().then(r=>setPreferences(previous=>!previous||r.preferences.revision>=previous.revision?r.preferences:previous)).catch(()=>{});},[]);
 useEffect(()=>{const media=window.matchMedia('(prefers-color-scheme: dark)');const apply=()=>{document.documentElement.dataset.appTheme=preferences?.theme==='system'||!preferences?media.matches?'dark':'light':preferences.theme;document.documentElement.dataset.density=preferences?.density??'comfortable';document.documentElement.style.setProperty('--message-font-size',(preferences?.fontSize??14)+'px');};apply();media.addEventListener('change',apply);return()=>media.removeEventListener('change',apply);},[preferences]);
 const[needsModel,setNeedsModel]=useState(false);const[settingsTab,setSettingsTab]=useState<'general'|'mobile'|'models'|'decision'|'voice'|'connectors'|'tools'>('general');const[connectorTarget,setConnectorTarget]=useState<'enterprise'|'mail'>();const[legacyNotice,setLegacyNotice]=useState(false);
 const [toolApprovals,setToolApprovals]=useState<any[]>([]);
 const [recentApprovals,setRecentApprovals]=useState<any[]>([]);
 const [sharedSource,setSharedSource]=useState<Message>();
 const [codexDraft,setCodexDraft]=useState<{roomId:string;text:string;botId?:string;continuation?:CodexContinuation}>();
 const [panel,setPanel]=useState<WorkspaceTab>(),[conversationData,setConversationData]=useState<any>(),[reply,setReply]=useState<Message>(),[raw,setRaw]=useState<Message>(),[notice,setNotice]=useState(''),[speakingId,setSpeakingId]=useState<string>(),[editingTab,setEditingTab]=useState<MemberSettingsTab>('profile');
 const sendingRoomsRef=useRef(new Set<string>());const [sendingRooms,setSendingRooms]=useState<Record<string,boolean>>({});
 const regenerateIntents=useRef(new Map<string,string>());
 const dataRef=useRef<any>(undefined),replyRef=useRef<Message|undefined>(undefined),newChatIntent=useRef<{botId:string;id:string}|undefined>(undefined);dataRef.current=conversationData;replyRef.current=reply;
 const [memberProfile,setMemberProfile]=useState<{botId:string;roomId:string;tab?:MemberProfileTab}>();
 const [onboarding,setOnboarding]=useState<any>(),[editingBot,setEditingBot]=useState<Bot>(),[inviteId,setInviteId]=useState<string>();
 const[answerReceipts,setAnswerReceipts]=useState<{answerMessageId:string;sourceRoomId:string;jobId:string;status:string}[]>([]);
 const[botQuestions,setBotQuestions]=useState<any[]>([]);
 type RoomCache=ConversationWindow<Message>&{settings?:any;members:string[];projection?:RoomProjection};
 const roomCache=useRef(new Map<string,RoomCache>());
 const [hasNewer,setHasNewer]=useState(false),[newerCount,setNewerCount]=useState(0),[viewErrors,setViewErrors]=useState<any[]>([]);const latestAfterSend=useRef(false);
 const [commandRevision,setCommandRevision]=useState(0);
 const [peerExchanges,setPeerExchanges]=useState<PeerExchange[]>([]),[peerView,setPeerView]=useState<{exchange:PeerExchange;botId:string;roomId:string;title:string;focusMessageId?:string}>(),[workingBotIds,setWorkingBotIds]=useState<string[]>([]);
 const {frame:activityFrame,epoch:activityEpoch,update:updateActivity,fail:failActivity,peers:observeActivityPeers,suspend:suspendActivity}=useGroupActivity();
 const peerCache=useRef(new Map<string,Map<string,PeerExchange>>());
 const peerRequests=useRef({sequence:0,latest:new Map<string,number>()});
 const loadPeers=useCallback(async(target:string,originIds:string[],activity?:{live:boolean;epoch:number;at:number})=>{
  const queried=new Set([...new Set(originIds)].slice(-100));if(!queried.size)return;
  const generation=navigation.current,sequence=++peerRequests.current.sequence,key=(origin:string)=>target+'\0'+origin;
  for(const origin of queried)peerRequests.current.latest.set(key(origin),sequence);const retained=new Set([...(roomCache.current.get(target)?.messages??[]).map(message=>message.messageId),...queried]);for(const id of peerRequests.current.latest.keys())if(id.startsWith(target+'\0')&&!retained.has(id.slice(target.length+1)))peerRequests.current.latest.delete(id);
  const merge=(exchanges:PeerExchange[])=>{if(navigation.current!==generation||activeRoom.current!==target)return;const current=new Set([...queried].filter(origin=>peerRequests.current.latest.get(key(origin))===sequence));if(!current.size)return;const previous=peerCache.current.get(target)??new Map<string,PeerExchange>(),map=new Map(previous);for(const [id,exchange] of map)if(!retained.has(exchange.originId)||current.has(exchange.originId))map.delete(id);for(const exchange of exchanges)if(current.has(exchange.originId))map.set(exchange.id,exchange);peerCache.current.set(target,map);observeActivityPeers(target,generation,activity?.epoch??0,activity?.at??0,activity?.live===true,current,map);setPeerExchanges(previous=>{const next=[...map.values()];return JSON.stringify(previous)===JSON.stringify(next)?previous:next;});};
  try{const result=await api.peerExchanges({roomId:target,originIds:[...queried]});merge(result.exchanges);}catch(error){merge([]);throw error;}
 },[observeActivityPeers]);
 const [bots,setBots]=useState<Bot[]>([]),[rooms,setRooms]=useState<Room[]>([]),[roomId,setRoomId]=useState<string>();
 const [messages,setMessages]=useState<Message[]>([]),[settings,setSettings]=useState<any>(),[jobs,setJobs]=useState<any[]>([]),[tasks,setTasks]=useState<any[]>([]),[proposals,setProposals]=useState<any[]>([]),[inbox,setInbox]=useState<any>({proposals:[],jobs:[],creations:[]});
 const [inboxLoaded,setInboxLoaded]=useState(false),[inboxError,setInboxError]=useState('');const inboxGeneration=useRef(0);
 const loadInbox=useCallback(async()=>{const generation=++inboxGeneration.current;try{const value=await api.inbox();if(generation===inboxGeneration.current){setInbox(value);setInboxLoaded(true);setInboxError('');}}catch(error){if(generation===inboxGeneration.current)setInboxError(explain(error));return false;}return true;},[]);
 const changeInbox:ChangeInbox=async(action,items,collection='needs')=>{inboxGeneration.current++;try{await api.changeInbox({action,items,collection});}finally{await loadInbox();}};
 const readInbox=async(item:any)=>{if(item.inbox&&!item.inbox.read)await changeInbox('read',[item.inbox]);};
 const [stagedInputReceipts,setStagedInputReceipts]=useState<{messageId:string;roomId:string;status:string}[]>([]);
 const [inputReceipts,setInputReceipts]=useState<any[]>([]),[inputCapabilities,setInputCapabilities]=useState<any[]>([]);
 const [appendJob,setAppendJob]=useState<{roomId:string;jobId:string;independent?:boolean}>(),[appendText,setAppendText]=useState('');
 const appendIdentity=useRef<{jobId:string;text:string;id:string;mode:string;token?:string}|undefined>(undefined);
 const [memberIds,setMemberIds]=useState<string[]>([]),[hasOlder,setHasOlder]=useState(false),[pending,setPending]=useState(0),[starting,setStarting]=useState(true);
 const cursor=useRef(0),sendIdentity=useRef(new Map<string,{roomId:string;text:string;id:string;replyToMessageId?:string;uploadIds?:string[];mentions?:string[]}>()),requestId=useRef<string|undefined>(undefined);
 const [settingsRequest,setSettingsRequest]=useState(0);
 const [assistRequest,setAssistRequest]=useState<{roomId:string;requestId:string}>();
 const [businessTarget,setBusinessTarget]=useState<FollowupDraft&{roomId:string;messageId?:string;allowCreate:boolean}>();
 const openBusinessFollowup=useCallback((roomId:string,messageId?:string,origin?:'message'|'reminder',command?:FollowupDraft)=>{
  setBusinessTarget({roomId,messageId,allowCreate:origin==='message',...command});setModal('business-followup');
 },[]);
 const [drafts,setDrafts]=useState<Record<string,string>>({}),[error,setError]=useState(''),[busy,setBusy]=useState(false),[modal,setModal]=useState<string>(),[models,setModels]=useState<any[]>([]),[modelId,setModelId]=useState('');
 const followupDue=useFollowupDue(rooms,modal==='inbox');
 const attachments=useComposerAttachments(roomId,(target,id)=>{const identity=sendIdentity.current.get(target);if(identity?.id!==id)return;setDrafts(value=>value[target]===identity.text?{...value,[target]:''}:value);sendIdentity.current.delete(target);});
 const [sendOutcome,setSendOutcome]=useState<''|'delivered'|'not_delivered'|'undetermined'>(''),[sendRechecking,setSendRechecking]=useState(false);
 const [memberSetup,setMemberSetup]=useState<MemberPresetSetup>();
 const [presetSubmitted,setPresetSubmitted]=useState(false);
 const suggestedPresetName=useRef<string>(undefined);
 const [agent,setAgent]=useState(BUILTIN);const botCreation=useRef(new AbortController());
 const [name,setName]=useState(''),[goal,setGoal]=useState(''),[selectedBots,setSelectedBots]=useState<string[]>([]),[status,setStatus]=useState<any>(),[fleetBusy,setFleetBusy]=useState(false);
 const peerReturn=useRef<{top:number;height:number;follow:boolean;roomId:string}|undefined>(undefined);
 const detailReturn=useRef<{roomId:string;trigger:HTMLElement|null}|undefined>(undefined);
 const scroll=useRef<HTMLDivElement>(null),follow=useRef(true),lastSnapshot=useRef('');
 const readingRecords=useRef(new Set<string>());const readRecord=useCallback((id:string,open:boolean)=>{if(open){readingRecords.current.add(id);follow.current=false;}else readingRecords.current.delete(id);},[]);
 const initialized=useRef(false),mounted=useRef(true),recheckEpoch=useRef(0);
 const navigation=useRef(0),activeRoom=useRef(roomId),refreshing=useRef<{roomId:string;generation:number;forceQueued:boolean}|undefined>(undefined);activeRoom.current=roomId;
 const rememberDailyUpdate=useCallback((room:string,update:DailyCardUpdates)=>{
  const cache=roomCache.current.get(room);
  if(!cache)return;
  cache.messages=applyDailyCardUpdates(cache.messages,update);
  if(activeRoom.current===room)setMessages(cache.messages);
 },[]);
 const sending=!!roomId&&!!sendingRooms[roomId];
 const room=rooms.find(room=>room.roomId===roomId),draft=roomId?drafts[roomId]??'':'';
 const setDraft=(text:string)=>{if(roomId)setDrafts(d=>({...d,[roomId]:text}));};
 const listGeneration=useRef(0),roomsRef=useRef<Room[]>([]);roomsRef.current=rooms;
 const load=useCallback(async()=>{
  const generation=++listGeneration.current;
  const [b,r]=await Promise.all([api.bots(),api.teams()]);if(generation!==listGeneration.current)return r.rooms;setError(previous=>recoveredConnectionError(previous,{broker:{available:true},kswarm:{available:true}},explain)?'':previous);setBots(previous=>JSON.stringify(previous)===JSON.stringify(b.bots)?previous:b.bots);const sorted=[...r.rooms].sort((a,b)=>Number(b.kind==='assistant')-Number(a.kind==='assistant'));setRooms(previous=>JSON.stringify(previous)===JSON.stringify(sorted)?previous:sorted);return sorted;
 },[]);
 const checkConnection=useCallback(()=>{if(connectionCheck.current)return connectionCheck.current;const request=(async()=>{try{const result=await api.status();setStatus(result);setReconnecting(!result.upstream.ready);setError(previous=>recoveredConnectionError(previous,result.upstream,explain)?'':previous);return result;}catch(error){setReconnecting(true);throw error;}})().finally(()=>{connectionCheck.current=undefined;});connectionCheck.current=request;return request;},[]);
 const initializing=useRef<Promise<void>|undefined>(undefined);
 const initialize=useCallback(()=>{
  if(initializing.current)return initializing.current;
  const request=(async()=>{
   setStarting(true);setError('');
   try{
    const connection=await checkConnection();
    if(!connection.upstream.ready)throw Error('managed_services_start_timeout');
    const [onboardingResult,configured]=await Promise.all([api.onboarding(),api.models()]);
    let initial=onboardingResult;
    setModels(configured.models);
    if(initial.onboarding.assistantConfigured||configured.models.length){
     try{initial=await api.ensureAssistant();}catch(error){setError(explain(error));}
    }
    setOnboarding(initial.onboarding);
    const listed=await load();
    setNeedsModel(configured.models.length===0);
    setRoomId(current=>listed.some(r=>r.roomId===current)?current:
     listed.find(r=>r.roomId===rememberedRoom())?.roomId??listed.find(r=>r.roomId===initial.onboarding.roomId)?.roomId??listed[0]?.roomId);
    if(!initial.onboarding.assistantConfigured&&initial.onboarding.status!=='done'&&(configured.models.length===0||initial.state==='needs_selection')){
     let resumeConnection=initial.onboarding.step==='connect'&&!!initial.onboarding.inviteId;
     if(resumeConnection&&initial.onboarding.inviteId){
      const previous=await api.agentInvitation(initial.onboarding.inviteId).catch(()=>undefined);
      resumeConnection=isSessionAgentSource(previous?.connection?.driver);
     }
     setInviteId(resumeConnection?initial.onboarding.inviteId:undefined);
     setModal(resumeConnection?'connect':'welcome');
    }
    void loadInbox();initialized.current=true;
   }catch(error){setError(explain(error));}finally{setStarting(false);}
  })().finally(()=>{initializing.current=undefined;});
  initializing.current=request;return request;
 },[load,checkConnection,loadInbox]);
 useEffect(()=>{void initialize();},[initialize]);
 useEffect(()=>{void api.legacySharedNotice().then(view=>setLegacyNotice(view?.show===true)).catch(()=>{});},[]);
 useEffect(()=>{const key=(e:KeyboardEvent)=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'&&!e.isComposing&&!e.repeat&&!modal&&!(e.target instanceof Element&&e.target.closest('[role=dialog]'))){e.preventDefault();setModal('quick-jump');void loadInbox();}};window.addEventListener('keydown',key);return()=>{window.removeEventListener('keydown',key);};},[modal,loadInbox]);
 const [groupRoleSnapshot,setGroupRoleSnapshot]=useState<{roomId:string;roles:TeamRolesState|null}>();
 const groupRoles=groupRoleSnapshot?.roomId===roomId?groupRoleSnapshot?.roles:undefined;
 const applyGroupRoles=useCallback((target:string,roles:TeamRolesState|null)=>{
  if(activeRoom.current!==target)return;
  const view=roomCache.current.get(target)?.projection;
  if(view&&(!view.roles||!roles||view.roles.revision<=roles.revision))view.roles=roles;
  setGroupRoleSnapshot(previous=>previous?.roomId===target&&previous.roles&&previous.roles.revision>(roles?.revision??0)?previous:{roomId:target,roles});
 },[]);
 const session=useRef<string|undefined>(undefined);
 session.current=!reconnecting&&status?.upstream?.ready?status.instanceId:undefined;
 const applyWork=useCallback((target:string,w?:Record<string,any>,restored=false)=>{
  setRoomConnection(w?{roomId:target,connection:w.connection,pickups:w.groupPickups}:undefined);
  if(w&&!restored)setWorkingBotIds(previous=>JSON.stringify(previous)===JSON.stringify(w.workingBotIds??[])?previous:w.workingBotIds??[]);
  setPending(w?.pendingSubmissions?.length??0);setWorkRecovery(w?.recovery);
  setStagedInputReceipts(w?.stagedInputReceipts??[]);setInputReceipts(w?.inputReceipts??[]);setInputCapabilities(w?.inputCapabilities??[]);
  setJobs(w?.jobs??[]);setTasks(w?.tasks??[]);setToolApprovals(w?.approvals??[]);setRecentApprovals(w?.recentApprovals??[]);
  setBotQuestions(w?.questions??[]);setAnswerReceipts(w?.answerReceipts??[]);
 },[]);
 const refresh=useCallback(async function readRoom(options?:RefreshRequest):Promise<void>{
  if(!roomId||activeRoom.current!==roomId)return;const generation=navigation.current;
  if(refreshing.current?.roomId===roomId&&refreshing.current.generation===generation){
   if(options?.latest)latestAfterSend.current=true;
   // The sync scheduler retries busy reads itself. Keep one manual refresh too.
   if(options?.force&&!options.onResult)refreshing.current.forceQueued=true;
   options?.onResult?.('busy');return;
  }
  const request={roomId,generation,forceQueued:false};refreshing.current=request;
  const current=()=>activeRoom.current===roomId&&navigation.current===generation;
  const cache:RoomCache=roomCache.current.get(roomId)??{...conversationWindow<Message>(roomId),members:[]};
  roomCache.current.delete(roomId);roomCache.current.set(roomId,cache);
  while(roomCache.current.size>6){const oldest=roomCache.current.keys().next().value!;roomCache.current.delete(oldest);peerCache.current.delete(oldest);for(const key of peerRequests.current.latest.keys())if(key.startsWith(oldest+'\0'))peerRequests.current.latest.delete(key);}
  const latest=options?.latest||latestAfterSend.current;latestAfterSend.current=false;
  if(latest){readingRecords.current.clear();cache.feedCursor=undefined;cache.generation++;follow.current=true;}
  const windowGeneration=cache.generation,requestedCursor=cache.feedCursor,after=cache.cursor;
  const startedAt=Date.now(),focusEpoch=activityEpoch.current;
  const target=roomsRef.current.find(candidate=>candidate.roomId===roomId),instance=session.current;
  const same=sameRoomView(cache.projection,target,instance);
  const warm=!!options?.enter&&!!requestedCursor&&same;
  const force=options?.force||!!requestedCursor&&!same;
  try{
   const dailyCardIds=cache.messages.filter(message=>message.assistantDailyCard).map(message=>message.messageId);
   const result=await api.conversationUpdates({roomId,cursor:requestedCursor,resumeAfter:cache.cursor,...(dailyCardIds.length?{dailyCardIds}:{}),tail:latest===true,messageIds:cache.messages.map(message=>message.messageId),sequences:cache.messages.map(message=>message.roomSequence),force});
   if(!current()||cache.generation!==windowGeneration)return;
   if(!acceptsConversationUpdate(cache,result)){
    cache.feedCursor=undefined;cache.projection=undefined;
    options?.onResult?.('error');return;
   }
   if(result.globalChanged)setCommandRevision(value=>value+1);
   const merged=mergeConversationWindow(cache,result.messages,latest?'latest':'updates',follow.current);
   const projected=applyDailyCardUpdates(merged.messages,result);
   Object.assign(cache,merged,{messages:projected,feedCursor:result.cursor});
   cursor.current=cache.cursor;setHasOlder(cache.hasOlder);setHasNewer(cache.hasNewer);setNewerCount(cache.newerCount);setViewErrors(result.errors??[]);
   if(result.messages.messages.length||projected!==merged.messages||!cache.messages.length)setMessages(cache.messages);
   if(result.settings){cache.settings=result.settings.settings;cache.members=(result.settings.members??[]).filter((member:any)=>member.status==='active'&&member.subject.kind==='agent').map((member:any)=>member.subject.logicalAgentId);setSettings(cache.settings);setMemberIds(cache.members);}
   const projection=mergeRoomProjection(cache.projection,result,target,instance);
   const failed=!!result.errors?.length;
   cache.projection=failed?undefined:projection;
   // Only restore a previously omitted section after the scoped delta was accepted.
   const restore=warm&&!failed&&!result.reset&&instance===session.current;
   const work=result.work??(restore?projection.work:undefined);
   if(work)applyWork(roomId,work,!result.work);
   if(projection.roles!==undefined&&(result.roles!==undefined||restore))applyGroupRoles(roomId,projection.roles);
   if(projection.proposals&&(result.proposals!==undefined||restore))setProposals(projection.proposals);
   if(result.shared||restore)setConversationData(projection.shared);
   setError(previous=>clearAfterConversationRead(previous,explain));
   const group=roomsRef.current.find(candidate=>candidate.roomId===roomId)?.kind==='group';
   const live=group&&updateActivity({roomId,generation,members:cache.members,after,work,
    messages:result.messages.messages,reset:result.reset||!requestedCursor,history:!!latest||result.messages.hasMoreAfter===true,
    workFailed:result.errors?.some((error:{section:string})=>error.section==='work')===true,startedAt,focusEpoch});
   if(result.messages.messages.length||result.work){
    const origins=cache.messages.filter(message=>message.sender.kind==='user').slice(-100).map(message=>message.messageId);
    void loadPeers(roomId,origins,{live,epoch:focusEpoch,at:startedAt}).catch(()=>{});
   }
   if(follow.current&&!readingRecords.current.size&&!cache.hasNewer&&!peerReturn.current)requestAnimationFrame(()=>{if(current()&&follow.current&&!peerReturn.current)scroll.current?.scrollTo({top:scroll.current.scrollHeight});});
   options?.onResult?.(failed?'error':'read',restore&&canResumeRoom(projection,group));
  }catch(error){
   if(!current())return;const code=error instanceof Error?error.message:String(error);
   cache.projection=undefined;
   const revoked=['team_scope_changed','conversation_not_managed','room_not_found','room_actor_forbidden','conversation_identity_changed','conversation_cursor_scope'].includes(code);
   failActivity(roomId,generation,revoked);
   if(revoked){navigation.current++;peerCache.current.delete(roomId);setPeerView(undefined);setPeerExchanges([]);roomCache.current.delete(roomId);setMessages([]);applyWork(roomId);setProposals([]);setMemberIds([]);setSettings(undefined);setGroupRoleSnapshot(undefined);setConversationData(undefined);setPanel(undefined);setModal(current=>current==='team-coordinator'||current==='business-followup'?undefined:current);setBusinessTarget(undefined);setRaw(undefined);setMemberProfile(undefined);}
   setError(previous=>preserveActionError(previous,revoked?conversationScopeNotice:upstreamRejectionMessage(error,'read')??explain(error),explain));
   options?.onResult?.(revoked?'revoked':isConnectionError(explain(error),explain)?'offline':'error');
  }finally{
   if(refreshing.current===request){
    refreshing.current=undefined;
    if(request.forceQueued&&current())void readRoom({force:true});
   }
  }
 },[roomId,loadPeers,applyGroupRoles,updateActivity,failActivity,activityEpoch,applyWork]);
 useEffect(()=>{if(reconnecting)suspendActivity();},[reconnecting,suspendActivity]);
 useEffect(()=>{setSharedSource(undefined);},[roomId]);
 useLayoutEffect(()=>{
  const cache=roomId?roomCache.current.get(roomId):undefined;
  setPeerView(undefined);setPeerExchanges(roomId?[...(peerCache.current.get(roomId)?.values()??[])]:[]);
  follow.current=true;latestAfterSend.current=false;
  setHasNewer(cache?.hasNewer??false);setNewerCount(cache?.newerCount??0);setHasOlder(cache?.hasOlder??false);
  setViewErrors([]);setConversationData(undefined);cursor.current=cache?.cursor??0;
  setMessages(cache?.messages??[]);setMemberIds(cache?.members??[]);setSettings(cache?.settings);
  applyWork(roomId??'');setProposals([]);setGroupRoleSnapshot(undefined);
 },[roomId,applyWork]);
 useEffect(()=>{cancelRecheck();peerReturn.current=undefined;detailReturn.current=undefined;readingRecords.current.clear();},[roomId]);
 useEffect(()=>{
  if(!roomId)return;
  try{localStorage.setItem('kteam.ui.activeRoom.v1',roomId);}catch{}
  let live=true;
  const generation=navigation.current,current=()=>live&&navigation.current===generation&&activeRoom.current===roomId;
  void enterConversation({
   current,ready:!!session.current,group:room?.kind==='group',refresh,
   connect:async()=>{setReconnecting(true);await api.reconnectServices();return current()&&(await checkConnection()).upstream.ready;},
   reconcile:()=>api.reconcile(roomId),
   ensureRoles:()=>api.ensureTeamRoles({roomId}),
  }).catch(e=>{if(current())setError(previous=>preserveActionError(previous,explain(e),explain));});
  return()=>{live=false;};
 },[roomId,room?.kind,checkConnection,refresh]);
 const syncView=useRef({refresh,active:false});
 syncView.current={refresh,active:sending||!!pending||workingBotIds.length>0||jobs.some(job=>['queued','routing','running','stopping'].includes(job.state))};
 useEffect(()=>{
  const visible=()=>document.visibilityState==='visible';
  const sync=startDesktopSync({
   visible,watch:cursor=>api.watchDesktopChanges({cursor}),
   ready:()=>initialized.current&&!!session.current,
   active:()=>syncView.current.active,
   connection:async()=>{
    if(initialized.current)return (await checkConnection()).upstream.ready;
    await initialize();return initialized.current;
   },
   directory:async()=>{
    if(!initialized.current)return;
    const listed=await load();
    if(!activeRoom.current)setRoomId(id=>id??listed[0]?.roomId);
   },
   inbox:loadInbox,
   room:async force=>{
    let outcome:RefreshOutcome|undefined;
    if(initialized.current)await syncView.current.refresh({force,onResult:value=>{outcome=value;}});
    return outcome;
   },
  });
  const visibility=()=>visible()?sync.resume():sync.pause();
  document.addEventListener('visibilitychange',visibility);
  window.addEventListener('focus',sync.resume);
  return()=>{sync.stop();window.removeEventListener('focus',sync.resume);document.removeEventListener('visibilitychange',visibility);};
 },[checkConnection,initialize,load,loadInbox]);
 const loadConversation=useCallback(async()=>{await refresh({force:true});},[refresh]);
 const speechGeneration=useRef(0);
 useEffect(()=>{
  setReply(undefined);
  if(!speechGeneration.current||speakingId)void api.stopSpeech().catch(()=>{});
  speechGeneration.current++;setSpeakingId(undefined);
 },[roomId]);
 useEffect(()=>{if(!notice)return;const timer=setTimeout(()=>setNotice(''),4000);return()=>clearTimeout(timer);},[notice]);
 useEffect(()=>{if(!speakingId)return;let live=true;const timer=setInterval(()=>void api.speechStatus().then(v=>{if(live)setSpeakingId(v.speakingId??undefined);}).catch(e=>{if(live){setSpeakingId(undefined);setError(explain(e));}}),800);return()=>{live=false;clearInterval(timer);};},[speakingId]);
 useEffect(()=>{const key=(e:KeyboardEvent)=>{if((e.metaKey||e.ctrlKey)&&e.key==='f'){e.preventDefault();setPanel('search');}};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);},[]);
 const readingSidebar=useRef(new Map<string,number>());
 const markRead=useCallback((id:string,throughSequence?:number)=>{
  const target=roomsRef.current.find(r=>r.roomId===id);if(!target)return;
  const through=throughSequence??target.lastMessage?.roomSequence??0;
  if(!needsSidebarRead(target,through)||(readingSidebar.current.get(id)??-1)>=through)return;
  readingSidebar.current.set(id,through);
  void api.conversationAction({roomId:id,action:'read',expectedRevision:target.sidebarRevision??0,throughSequence:through})
   .then(receipt=>setRooms(rows=>applySidebarRead(rows,id,receipt))).catch(()=>{}).finally(()=>{
    if(readingSidebar.current.get(id)===through)readingSidebar.current.delete(id);
   });
 },[]);
 const tail=messages.at(-1),readSequence=tail?.roomId===roomId?tail?.roomSequence:undefined;
 useEffect(()=>{if(roomId&&readSequence!==undefined&&document.visibilityState==='visible'&&document.hasFocus())markRead(roomId,readSequence);},[roomId,readSequence,markRead]);
 const [grokBotDraft,setGrokBotDraft]=useState<{roomId:string;text:string}>();
 const [notificationJob,setNotificationJob]=useState<string>(),[notificationFocus,setNotificationFocus]=useState<{roomId:string;id:string}>();
 const select=useCallback((id:string)=>{setAssistRequest(undefined);markRead(id);setGrokBotDraft(undefined);setNotificationJob(undefined);setNotificationFocus(undefined);if(id!==activeRoom.current){navigation.current++;activeRoom.current=id;}setRoomId(id);setMemberProfile(undefined);setModal(undefined);setPanel(undefined);setRaw(undefined);setEditingTab('profile');},[markRead]);
 useEffect(()=>{let alive=true,running=false,again=false;const consume=async()=>{if(running){again=true;return;}running=true;try{do{again=false;const generation=navigation.current,result=await api.takeNotificationNavigation(),target=result.navigation;if(!target||!alive||navigation.current!==generation)continue;if(target.error){setError(explain(new Error(target.error)));continue;}if(target.voiceAssistError){setNotice(target.voiceAssistError==='voice_busy'?'请先结束正在进行的录音或通话。':'暂时无法打开语音协作，请重试。');continue;}if(target.settings==='computer'||target.settings==='voice'||target.settings==='models'){setSettingsRequest(sequence=>sequence+1);setSettingsTab(target.settings==='computer'?'tools':target.settings);setModal('settings');continue;}if(target.settings==='notifications'){setSettingsTab('general');setModal('settings');continue;}if(!target.roomId)throw new Error('notification_source_changed');await load();if(!alive||navigation.current!==generation)continue;select(target.roomId);if(target.screenAssist===true){setAssistRequest({roomId:target.roomId,requestId:crypto.randomUUID()});}else if(target.questionId||target.approvalId){setNotificationFocus({roomId:target.roomId,id:target.questionId??target.approvalId});setNotice('已打开对应的确认事项');}else if(target.messageId){const selectedGeneration=navigation.current,value=await api.conversationMessage({roomId:target.roomId,messageId:target.messageId});if(alive&&activeRoom.current===target.roomId&&navigation.current===selectedGeneration)setRaw(value.message);}else if(target.jobId){setNotificationJob(target.jobId);setPanel('inspector');}}while(alive&&again);}catch(error){if(alive)setError(explain(error));}finally{running=false;}};const off=window.kteam?.onNotificationOpen?.(()=>void consume());void consume();return()=>{alive=false;off?.();};},[load,select]);
 useEffect(()=>{if(!notificationFocus||modal||activeRoom.current!==notificationFocus.roomId)return;const card=toolApprovals.find(item=>item.relatedApprovalIds?.includes(notificationFocus.id));
 const target=document.querySelector<HTMLElement>('[data-notification-target="'+CSS.escape(card?.id??notificationFocus.id)+'"]');if(target){target.scrollIntoView({block:'center'});target.focus({preventScroll:true});setNotificationFocus(undefined);}},[notificationFocus,botQuestions,toolApprovals,recentApprovals,modal]);
 useEffect(()=>{if(panel!=='inspector')setNotificationJob(undefined);},[panel]);
 const showWorkOrigin=useCallback(async(id:string)=>{
  const target=activeRoom.current,generation=navigation.current;
  if(!target)return;
  const isCurrent=()=>activeRoom.current===target&&navigation.current===generation;
  const source=document.getElementById('message-'+id);
  if(source&&scroll.current?.contains(source)){
   follow.current=false;
   source.scrollIntoView({block:'center'});
   source.focus({preventScroll:true});
   return;
  }
  try{
   const value=await api.conversationMessage({roomId:target,messageId:id});
   if(isCurrent())setRaw(value.message);
  }catch(error){if(isCurrent())setError(explain(error));}
 },[]);
 const messageAction=useCallback((action:string,message:Message,emoji?:string)=>{const target=activeRoom.current;if(!target)return;setError('');
 if(action==='business-followup'){if(message.roomId===target)openBusinessFollowup(target,message.messageId,'message');return;}
 void (async()=>{if(action==='assistant-calendar-check-draft'){
  const text=message.assistantDailyCard?.calendarCheckDraft;
  if(!text||message.roomId!==target||roomsRef.current.find(room=>room.roomId===target)?.kind!=='assistant')return;
  setDrafts(previous=>{
   const existing=previous[target];
   if(existing?.split('\n\n').includes(text))return previous;
   return {...previous,[target]:existing?.trim()?existing+'\n\n'+text:text};
  });
  requestAnimationFrame(()=>{if(activeRoom.current===target)document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus();});
  return;
 }if(action==='assistant-daily'){setModal('assistant-today');return;}if(action==='source'){const id=(message.sourceRef?.kind==='bot_private_message'||message.sourceRef?.kind==='assistant_relay')?message.sourceRef.originRoomId:undefined;if(typeof id==='string')select(id);return;}if(action==='shared'){setSharedSource(message);setPanel('shared');return;}if(action==='reply'){setReply(message);document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus();return;}if(action==='raw'){setRaw(message);return;}if(action==='quoted'){if(message.replyToMessageId)await showWorkOrigin(message.replyToMessageId);return;}if(action==='copy'||action==='copyId'){await navigator.clipboard.writeText(action==='copy'?messageDisplayText(message):message.messageId);setNotice(action==='copy'?'消息已复制':'消息 ID 已复制');return;}if(action==='speak'){const generation=speechGeneration.current;const v=await api.readAloud({roomId:target,messageId:message.messageId});if(activeRoom.current===target&&speechGeneration.current===generation)setSpeakingId(v.speakingId);else await api.stopSpeech();return;}if(action==='stopSpeech'){await api.stopSpeech();setSpeakingId(undefined);return;}if(action==='pin'||action==='react'){const state=dataRef.current?.messageState?.find((v:any)=>v.messageId===message.messageId);await api.messageState({roomId:target,messageId:message.messageId,action:action==='pin'?'pin':'react',value:action==='pin'?!state?.pinned:!state?.reactions?.includes(emoji),...(emoji?{emoji}:{}),requestId:crypto.randomUUID()});await loadConversation();return;}if(action==='regenerate'){const key=target+':'+message.messageId,requestId=regenerateIntents.current.get(key)??crypto.randomUUID();regenerateIntents.current.set(key,requestId);await api.regenerate({roomId:target,messageId:message.messageId,requestId});regenerateIntents.current.delete(key);setNotice('正在重新生成，将保留原回复');await refresh();}})().catch(e=>setError(explain(e)));},[loadConversation,refresh,select,showWorkOrigin,openBusinessFollowup]);
 const conversationAction=async(target:Room,action:'rename'|'delete'|'unread',input?:{title?:string;requestId?:string})=>{
  try{await api.conversationAction({roomId:target.roomId,action,expectedRevision:target.sidebarRevision??0,...(action==='rename'||action==='delete'?{expectedRoomRevision:target.revision,requestId:input?.requestId,...(input?.title!==undefined?{title:input.title}:{})}:{})});}catch(e){await load().catch(()=>{});throw e;}
  if(action==='delete'){roomCache.current.delete(target.roomId);if(activeRoom.current===target.roomId){navigation.current++;const next=roomsRef.current.find(r=>r.roomId!==target.roomId&&r.kind!=='peer')?.roomId;activeRoom.current=next;setRoomId(next);setPanel(undefined);setModal(undefined);setRaw(undefined);}setDrafts(previous=>{const next={...previous};delete next[target.roomId];return next;});}
  await load();
 };
 const attentionRoomIds=useMemo(()=>inbox.questions?.length||inbox.approvals?.length
  ?[...(inbox.questions??[]),...(inbox.approvals??[])].map((item:any)=>item.roomId)
  :noAttention,[inbox.questions,inbox.approvals]);
 const messageItems=useMemo(()=>messages.map(message=>({
  message,
  anchors:message.sender.kind==='user'?messageAnchors(messageDisplayText(message)):[],
  controlLabel:message.sender.kind==='user'?stagedControlLabel(stagedInputReceipts.find(r=>r.roomId===message.roomId&&r.messageId===message.messageId)?.status):undefined,
  job:jobs.find(job=>job.results?.some((result:any)=>result.messageId===message.messageId) || (message.sender.kind==='user'&&job.groupPlanAvailable&&job.originId===message.messageId)),
  cards:jobs.find(j=>j.results?.some((r:any)=>r.messageId===message.messageId))?.cards?.filter((card:any)=>card.botId===message.sender.logicalAgentId),
  staged:message.sender.kind==='user'?jobs.filter(job=>job.stagedDelivery&&job.roomId===message.roomId&&job.originId===message.messageId):[],
 })),[messages,jobs,stagedInputReceipts]);
 const messageMap=useMemo(()=>new Map(messages.map(m=>[m.messageId,m])),[messages]);
 const attachedFiles=useMemo(()=>{
  const byReply=new Map<string,MessageFile[]>();
  for(const message of messages){
   const source=message.artifactReplyMessageId??(message.sender.kind==='user'?message.replyToMessageId:undefined);
   if(!source||!message.roomId)continue;
   const roomId=message.roomId;
   const files=byReply.get(source)??[];
   for(const file of attachmentMessageView(message)?.attachments??[]){
    if(files.some(entry=>entry.id===file.fileId))continue;
    files.push({id:file.fileId,file:{name:file.name,roomId},
     attachment:{roomId,messageId:message.messageId,fileId:file.fileId,name:file.name,extension:file.extension}});
   }
   if(files.length)byReply.set(source,files);
  }
  return byReply;
 },[messages]);
 const messageStates=useMemo(()=>new Map<string,any>((conversationData?.messageState??[]).map((m:any)=>[m.messageId,m])),[conversationData]);
 const act=async(action:()=>Promise<unknown>)=>{setBusy(true);setError('');try{await action();await load();await refresh();}catch(error){setError(explain(error));}finally{setBusy(false);}};
 const refreshRef=useRef(refresh);refreshRef.current=refresh;
 const sendRecheck=useRef<ReturnType<typeof createSendRecheck>|null>(null);
 if(!sendRecheck.current)sendRecheck.current=createSendRecheck({
  reconcile:target=>api.reconcile(target),
  isCurrent:context=>activeRoom.current===context.roomId&&sendIdentity.current.get(context.roomId)?.id===context.id,
  onChecking:()=>{setSendRechecking(true);setSendOutcome('');},
  onSettled:(verdict,context)=>{
   setSendRechecking(false);
   // Every verdict replaces the unknown banner with a send-specific conclusion line; drop only that
   // banner so a concurrent unrelated error is never clobbered (undetermined keeps its own retry entry).
   setError(previous=>previous===explain('upstream_operation_unknown')?'':previous);
   if(verdict==='delivered'){
    if(replyRef.current?.messageId===context.replyToMessageId)setReply(undefined);
    setDrafts(d=>d[context.roomId]===context.text?{...d,[context.roomId]:''}:d);
    if(sendIdentity.current.get(context.roomId)?.id===context.id)sendIdentity.current.delete(context.roomId);
    setSendOutcome('delivered');
    void refreshRef.current();
   }else if(verdict==='not_delivered'){
    setSendOutcome('not_delivered');
   }else{
    setSendOutcome('undetermined');
   }
  },
 });
 const open=async(type:string)=>{botCreation.current.abort();botCreation.current=new AbortController();setMemberSetup(undefined);setPresetSubmitted(false);suggestedPresetName.current=undefined;setAgent(BUILTIN);setModal(type);setName('');setGoal('');setSelectedBots([]);requestId.current=crypto.randomUUID();if(type==='bot'){try{const catalog=await api.models();setModels(catalog.models);setModelId(catalog.defaultModelId);}catch(error){setError(explain(error));}}};
 const customizeDailyPlan=()=>{
  setModal(undefined);
  if(!draft.trim())setDraft('我想自定义每日工作。');
  requestAnimationFrame(()=>document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus());
 };
 const chooseMemberPreset=(id?:MemberPresetId)=>{
  const preset=memberPresets.find(preset=>preset.id===id);
  if(!preset){
   if(name===suggestedPresetName.current)setName('');
   setMemberSetup(undefined);
   return;
  }
  const names=new Set(bots.map(bot=>bot.name));
  let suggestion:string=preset.name;
  for(let suffix=2;names.has(suggestion);suffix++)suggestion=preset.name+' '+suffix;
  if(!name.trim()||name===suggestedPresetName.current)setName(suggestion);
  suggestedPresetName.current=suggestion;
  if(preset.id===processReviewPreset.id||agent===LINGEE_SESSION_AGENT)setAgent(BUILTIN);
  setMemberSetup({presetId:preset.id,description:preset.description,instructions:preset.instructions});
 };
 const selectCreatedMember=(result:{roomId:string;presetId?:string})=>{
  const preset=memberPresets.find(preset=>preset.id===result.presetId);
  if(preset){
   setDrafts(previous=>previous[result.roomId]===undefined?{...previous,[result.roomId]:preset.firstTask}:previous);
  }
  select(result.roomId);
 };
 const cancelRecheck=()=>{recheckEpoch.current++;sendRecheck.current?.cancel();setSendOutcome('');setSendRechecking(false);};
 const reconcileNow=()=>{const target=activeRoom.current;if(!target)return;cancelRecheck();void act(()=>api.reconcile(target));};
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;recheckEpoch.current++;sendRecheck.current?.cancel();};},[]);
 const newMemberConversation=async(bot:Bot)=>{const generation=navigation.current;if(newChatIntent.current?.botId!==bot.id)newChatIntent.current={botId:bot.id,id:crypto.randomUUID()};const result=await api.newConversation({botId:bot.id,requestId:newChatIntent.current.id});newChatIntent.current=undefined;await load();if(navigation.current===generation)select(result.roomId);};
 const sendAttachmentMessage=async(input:any)=>{let result;try{result=await api.sendAttachments(input);}catch(error){const view=await attachments.refresh(input.roomId),known=view?.sends?.find((item:any)=>item.id===input.id&&item.status==='complete');if(!known)throw error;result={ok:true,messageId:known.messageId};}attachments.consume(input.roomId,input.uploadIds);void attachments.refresh(input.roomId).catch(()=>{});return result;};
 const splashOpening=useRef(false);
 const followup=(()=>{
  if(!room)return;
  const target=room.roomId,previous=sendIdentity.current.get(target);
  // A retry of an explicit plain send must keep its original identity and receipt handling.
  if(previous?.text===draft&&previous.replyToMessageId===reply?.messageId)return;
  const command=resolveFollowupCommand({text:draft,room,messages,reply,hasNewer,
   attachmentCount:attachments.rows.length,external:settings?.delivery==='external-agent'});
  if(!command)return;
  if('error' in command)return {hint:command.error,open:()=>setNotice(command.error)};
  const source=reply??messages.find(row=>row.messageId===command.messageId&&row.roomId===target);
  const hint='仅自己可见 · 跟进'+(reply?'引用消息':'最近消息')+' · '+messagePreviewText(source).slice(0,80);
  return {hint,open:()=>{
   if(activeRoom.current!==target||sendingRoomsRef.current.has(target)||busy)return;
   openBusinessFollowup(target,command.messageId,'message',{initialTitle:command.goal,onConsumed:()=>{
    setDrafts(current=>current[target]===draft?{...current,[target]:''}:current);
    if(reply&&activeRoom.current===target)setReply(current=>current===reply?undefined:current);
   }});
  }};
 })();
 const send=(mentions:string[]=[])=>{if(isPluginCommand(draft)){setNotice('请从斜杠菜单选择插件命令，确认草稿后再发送。');return;}if(spaceCommand(draft)){if(splashOpening.current)return;splashOpening.current=true;const text=draft,target=roomId;void runSpaceCommand(text,attachments.rows.length,input=>api.openSplash(input)).then(result=>{setNotice(result&&result.space?'已打开本机空间「'+result.space.title+'」。':'已打开本机空间工作台。此模式的链接仅本机可访问。');if(target)setDrafts(d=>d[target]===text?{...d,[target]:''}:d);}).catch(error=>setError(explain(error))).finally(()=>{splashOpening.current=false;});return;}if(skillCommandNeedsList(draft)){setError(room?.kind==='group'?'Skill 命令仅限单聊，请打开某位 Bot 的私聊。':'请在上方选择 Skill，再输入要处理的要求。');return;}if(parseSkillCommand(draft)&&!['assistant','direct'].includes(room?.kind??'')){setError('Skill 命令仅限单聊，请打开某位 Bot 的私聊。');return;}const uploadIds=attachments.rows.map(row=>row.id);if(!roomId||(!draft.trim()&&!uploadIds.length)||busy||sendingRoomsRef.current.has(roomId)||uploadIds.length&&!attachments.ready)return;const text=draft,target=roomId,replyToMessageId=reply?.messageId,previous=sendIdentity.current.get(roomId),id=JSON.stringify(previous?.mentions??[])===JSON.stringify(mentions)&&previous?.text===text&&previous.replyToMessageId===replyToMessageId&&JSON.stringify(previous.uploadIds??[])===JSON.stringify(uploadIds)?previous.id:'msg_'+crypto.randomUUID().replaceAll('-','');sendIdentity.current.set(roomId,{roomId,text,id,replyToMessageId,uploadIds,mentions});follow.current=true;latestAfterSend.current=true;cancelRecheck();const generation=navigation.current,epoch=recheckEpoch.current;const stillCurrent=()=>mounted.current&&recheckEpoch.current===epoch&&navigation.current===generation&&activeRoom.current===target&&sendIdentity.current.get(target)?.id===id;const scheduleIfManaged=(managed:boolean)=>{if(managed&&stillCurrent())sendRecheck.current!.schedule({roomId:target,id,text,replyToMessageId});};sendingRoomsRef.current.add(target);setSendingRooms(rows=>({...rows,[target]:true}));setError('');void (async()=>{try{if(uploadIds.length)await sendAttachmentMessage({roomId:target,text,id,replyToMessageId,uploadIds,mentions});else await api.send({roomId:target,text,id,replyToMessageId,mentions});}catch(error){if(!uploadIds.length&&isUnknownSendReceipt(error)&&stillCurrent()){if(settings)scheduleIfManaged(true);else void api.settings(target).then(s=>scheduleIfManaged(!!s?.settings)).catch(()=>{});}if(stillCurrent())throw error;return;}if(replyRef.current?.messageId===replyToMessageId)setReply(undefined);setDrafts(d=>d[target]===text?{...d,[target]:''}:d);if(sendIdentity.current.get(target)?.id===id)sendIdentity.current.delete(target);})().catch(error=>{if(activeRoom.current===target)setError(upstreamRejectionMessage(error,'send')??explain(error));}).finally(()=>{sendingRoomsRef.current.delete(target);setSendingRooms(rows=>({...rows,[target]:false}));void load().catch(()=>{});if(activeRoom.current===target)void refresh();});};
 const [loadingOlder,setLoadingOlder]=useState(false);
 const olderRequest=useRef(false);
 // Only an appended message in the foreground gets an entrance. Keep a
 // restored window, older pages and an interrupted reading position still.
 const latestMessage=messages.at(-1),previousTail=useRef<Message|undefined>(undefined);
 useLayoutEffect(()=>{
  const previous=previousTail.current;
  previousTail.current=latestMessage;
  const box=scroll.current;
  if(!box||!latestMessage||latestMessage.roomId!==roomId||!follow.current||hasNewer||loadingOlder||
    readingRecords.current.size||peerReturn.current)return;
  // A frame scheduled during the fetch may run before React commits a long list.
  box.scrollTop=box.scrollHeight;
  if(!previous||previous.roomId!==roomId||latestMessage.roomSequence<=previous.roomSequence||
    document.hidden||!document.hasFocus()||window.matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  const row=document.getElementById('message-'+latestMessage.messageId);
  if(!row||!box.contains(row))return;
  const entrance=row.animate([{opacity:.5,transform:'translateY(5px)'},{opacity:1,transform:'none'}],
   {duration:190,easing:'cubic-bezier(.2,.75,.25,1)'});
  return ()=>entrance.cancel();
 },[roomId,latestMessage,hasNewer,loadingOlder]);
 const historyAnchor=useRef<{roomId:string;navigation:number;windowGeneration:number;id:string;offset:number}|undefined>(undefined);
 useLayoutEffect(()=>{
  const pending=historyAnchor.current;
  if(!pending)return;
  historyAnchor.current=undefined;
  const box=scroll.current,cache=roomCache.current.get(pending.roomId);
  if(!box||activeRoom.current!==pending.roomId||navigation.current!==pending.navigation||cache?.generation!==pending.windowGeneration)return;
  const anchor=box.querySelector<HTMLElement>('#'+CSS.escape('message-'+pending.id));
  if(anchor)box.scrollTop+=anchor.getBoundingClientRect().top-box.getBoundingClientRect().top-pending.offset;
 },[messages]);
 const older=async()=>{
  if(!roomId||olderRequest.current)return;
  const target=roomId,generation=navigation.current,cache=roomCache.current.get(target),first=cache?.olderBefore;
  if(!cache||!first)return;
  const windowGeneration=cache.generation;
  olderRequest.current=true;setLoadingOlder(true);follow.current=false;
  try{
   const page=await api.conversationHistory({roomId:target,before:first,tail:true});
   if(activeRoom.current!==target||navigation.current!==generation||cache.generation!==windowGeneration)return;
   const box=scroll.current,bounds=box?.getBoundingClientRect();
   const rows=box&&bounds?Array.from(box.querySelectorAll<HTMLElement>('.message-row[id]')).filter(row=>{
    const rect=row.getBoundingClientRect();return rect.bottom>bounds.top&&rect.top<bounds.bottom;
   }):[];
   const firstRow=rows[0],lastRow=rows.at(-1),firstId=firstRow?.id.slice('message-'.length);
   if(firstRow&&firstId&&bounds)historyAnchor.current={roomId:target,navigation:generation,windowGeneration,id:firstId,offset:firstRow.getBoundingClientRect().top-bounds.top};
   const anchor=firstId&&lastRow?{first:firstId,last:lastRow.id.slice('message-'.length)}:undefined;
   follow.current=false;
   Object.assign(cache,mergeConversationWindow(cache,page,'older',false,anchor));
   setMessages(cache.messages);setHasOlder(cache.hasOlder);setHasNewer(cache.hasNewer);setNewerCount(cache.newerCount);
   void loadPeers(target,page.messages.filter((message:Message)=>message.sender.kind==='user').map((message:Message)=>message.messageId)).catch(()=>{});
  }catch(error){if(activeRoom.current===target)setError(explain(error));}
  finally{olderRequest.current=false;setLoadingOlder(false);}
 };
 const recoveryIntent=useRef(new Map<string,string>());
 const continueWork=()=>{if(!roomId||!workRecovery?.canContinue)return;const target=roomId,jobId=workRecovery.jobId,key=target+':'+jobId,id=recoveryIntent.current.get(key)??crypto.randomUUID();recoveryIntent.current.set(key,id);void act(async()=>{await api.recoverWork({roomId:target,jobId,requestId:id});recoveryIntent.current.delete(key);});};
 const jumpTargets=useMemo<JumpTarget[]>(()=>{
  const roomById=new Map(rooms.map(value=>[value.roomId,value]));
  const botById=new Map(bots.map(value=>[value.id,value.name]));
  const attention=(items:any[],kind:'approval'|'question')=>items.flatMap(item=>{
   const target=roomById.get(item.roomId);
   const source=roomById.get(item.sourceRoomId)??target;
   if(!target||target.kind==='peer')return [];
   const actor=botById.get(item.botId);
   const expiresAt=item.expiresAt==null?NaN:new Date(item.expiresAt).getTime();
   const deadline=Number.isFinite(expiresAt)?new Date(expiresAt).toLocaleString():undefined;
   return [{
    key:kind+':'+item.id,roomId:target.roomId,
    title:kind==='approval'?toolApprovalSummary(item.toolName??'',item.display??'').summary:item.question??'成员提问',
    subtitle:[source?.title,actor,deadline&&'有效期至 '+deadline].filter(Boolean).join(' · '),
    attention:{id:item.id,expiresAt:item.expiresAt,inbox:item.inbox},
   }];
  });
  return [...attention(inbox.approvals??[],'approval'),...attention(inbox.questions??[],'question'),
   ...(inbox.jobs??[]).flatMap((job:any)=>{
    const target=roomById.get(job.roomId);
    return target&&target.kind!=='peer'?[{key:'work:'+job.id,jobId:job.id,roomId:target.roomId,
     title:job.state==='blocked'?'工作受阻':'工作结果待核对',subtitle:target.title,
     searchable:[job.id,job.reason].filter(Boolean).join(' ')}]:[];
   }),
   ...rooms.filter(value=>value.kind!=='peer').map(value=>({key:'room:'+value.roomId,roomId:value.roomId,title:value.title,
    subtitle:value.kind==='group'?'群聊':value.kind==='assistant'?'助理':'私聊',
    searchable:[value.botId,...(value.memberAgentIds??[])].map(id=>id&&botById.get(id)).join(' ')}))];
 },[bots,rooms,inbox.approvals,inbox.questions,inbox.jobs]);
 const startSuggestions = !hasOlder&&!hasNewer&&messages.length===1 ? messages[0]?.introductionSuggestions
  : !messages.length&&!hasOlder&&room?.kind==='assistant' ? ['帮我创建一个资料核对 Bot','帮我创建一个群聊'] : undefined;
 const opening=!room&&!initialized.current;
 const running=jobs.find(job=>['routing','running','stopping'].includes(job.state));
 const roomBots=useMemo(()=>bots.filter(bot=>memberIds.includes(bot.id)),[bots,memberIds]);
 const groupCoordinator=roomBots.find(bot=>bot.id===groupRoles?.coordinatorBotId);
 const recoveryJob=currentRecoveryJob(roomId,jobs,workRecovery);
 const modelFailure=useModelFailureNotice(roomId,jobs);
 const routingJob=room?.kind==='group'?jobs.find(job=>job.roomId===roomId&&job.state==='routing'&&job.originId===jobs[0]?.originId):undefined;
 const routerName=bots.find(bot=>bot.id===routingJob?.execution?.botId)?.name.replace(/ · KTeam .+$/,'');
 const routingLabel=routerName?routerName+' 正在分派成员':'正在分派成员';
 const routingWait=routingJob&&Date.now()-Date.parse(routingJob.claimedAt??routingJob.createdAt)>15_000;

 const privateWaits=[...(inbox.questions??[]),...(inbox.approvals??[])].filter((item:any)=>(item.sourceRoomId===roomId||item.rootSourceRoomId===roomId)&&item.roomId!==roomId);
 const workAttention=[...toolApprovals,...botQuestions,...privateWaits];
 const waitingJob=jobs.find(job=>job.roomId===roomId&&job.state==='waiting'&&job.handoffWait?.operationId&&job.handoffWait.operationId===job.currentHandoffId);
 const waitingExchanges=waitingJob?peerExchanges.filter(exchange=>exchange.rootJobId===waitingJob.id):[];
 const waitingResultIds=new Set(waitingExchanges.map(exchange=>exchange.id));
 const directMentions=room?.kind==='direct'||room?.kind==='assistant';
 const directoryBots=bots.filter(bot=>bot.directoryMember);
 const chatCandidates=directoryBots.filter(bot=>!bot.isAssistant);
 const mentionBots=directMentions?directoryBots.filter(bot=>bot.binding&&!memberIds.includes(bot.id)):room?.kind==='group'?bots.filter(bot=>memberIds.includes(bot.id)):[];
 const mentionMembers=botMentionMembers(mentionBots);
 if(room?.kind==='group')mentionMembers.unshift({address:'human://kteam.local/user.local',name:'我'});
 const openPeerExchange=(exchange:PeerExchange,botId:string,focusMessageId?:string)=>{
  if(!room)return;
  const box=scroll.current;
  if(box)peerReturn.current={top:box.scrollTop,height:box.scrollHeight,follow:follow.current,roomId:room.roomId};
  follow.current=false;
  setPeerView({exchange,botId,roomId:room.roomId,title:room.title,focusMessageId});
 };
 const openWorkDetails=(id:string)=>{
  if(!room)return;
  detailReturn.current={roomId:room.roomId,trigger:document.activeElement instanceof HTMLElement?document.activeElement:null};
  setNotificationJob(id);setPanel('inspector');
 };
 const closeWorkDetails=()=>{
  const previous=detailReturn.current;
  detailReturn.current=undefined;setPanel(undefined);
  if(previous?.roomId!==activeRoom.current)return;
  requestAnimationFrame(()=>{
   if(previous?.roomId!==activeRoom.current)return;
   const target=previous?.trigger;
   if(target?.isConnected&&target.getClientRects().length)target.focus({preventScroll:true});
   else document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus({preventScroll:true});
  });
 };
 const openReference=(anchor:MessageAnchor)=>{
  if(!room)return;
  const target=room.roomId;
  void api.messageReference({roomId:target,sourceRoomId:anchor.roomId,messageId:anchor.messageId}).then(async()=>{
   const original=await api.conversationMessage(anchor);
   if(activeRoom.current!==target)return;
   select(anchor.roomId);setRaw(original.message);
  }).catch(error=>{if(activeRoom.current===target)setError(explain(error));});
 };
 const submitAppend=async()=>{
  if(!appendJob||!appendText.trim())return;
  const {roomId:target,jobId}=appendJob,cap=inputCapabilities.find(value=>value?.jobId===jobId);
  if(appendIdentity.current?.jobId!==jobId||appendIdentity.current.text!==appendText)
   appendIdentity.current={jobId,text:appendText,id:'msg_'+crypto.randomUUID().replaceAll('-',''),mode:appendJob.independent?'independent':cap?.supported?'append':'queue',...(!appendJob.independent&&cap?.supported?{token:cap.token}:{})};
  const result=await api.appendWorkInput({roomId:target,...appendIdentity.current});
  setAppendJob(undefined);appendIdentity.current=undefined;
  setNotice(appendJob.independent?'已提交独立问题':result.receipt?.status==='queued'?'已排在原工作之后':'已提交补充要求');await refresh({force:true});
 };
 const openConfirmation=(target:string,id:string)=>{
  if(target!==activeRoom.current)select(target);
  setNotificationFocus({roomId:target,id});
 };
 const pasteFiles=(allowFiles:boolean,selection:{start:number;end:number;text:string})=>{
  const target=roomId;
  if(!target)return;
  void attachments.paste(allowFiles).then(result=>{
   if(!result?.directories?.length)return;
   const paths=result.directories.join('\n');
   setDrafts(previous=>{
    const current=previous[target]??'';
    const start=current===selection.text?selection.start:current.length;
    const end=current===selection.text?selection.end:start;
    const before=current.slice(0,start),after=current.slice(end);
    return {...previous,[target]:before+(before&&!/\s$/.test(before)?'\n':'')+paths+(after&&!/^\s/.test(after)?'\n':'')+after};
   });
  });
 };
 const toggleAllWork=async()=>{
  setFleetBusy(true);
  try{await (status.workPaused?api.resumeAll():api.pauseAll());}
  finally{await Promise.allSettled([checkConnection(),refresh({force:true})]);setFleetBusy(false);}
 };
 const directBot=room?.kind!=='group'?roomBots[0]:undefined;
 const directConnection=roomConnection?.roomId===room?.roomId?roomConnection?.connection:undefined;
 const agentSettingsLabel=directBot?.binding?.model
  ??(directBot?.connection?.status==='connected'?sessionAgentLabel(directBot.connection.driver):'Agent 与模型');
 const codexMembers=room?.kind==='group'?roomBots.filter(isCodexMember):[];
 const codexWorkspaceJobs=jobs.filter(job=>job.codexDispatch?.workspaceId);
 const workspaceApproval=(job:any)=><CodexWorkspaceApproval key={job.id} job={job}
  approved={codexWorkspaceJobs.some(work=>work.codexDispatch.approvedJobId===job.id)}
  onApproved={async()=>{await refresh({force:true});}}
  onSettings={()=>{const bot=bots.find(item=>item.id===job.codexWorkspaceRequest.botId);if(bot){setEditingBot(bot);setEditingTab('agent');setModal('bot-settings');}}}/>;

 const codexWorkspaceCard=(job:any)=><CodexWorkspaceCard key={job.id} job={job}
  continued={codexWorkspaceJobs.some(next=>next.codexDispatch.previousJobId===job.id)}
  onDetails={()=>openWorkDetails(job.id)}
  onStop={async()=>{await api.stopWork({roomId:job.roomId,jobId:job.id});await refresh({force:true});}}
  onContinue={continuation=>setCodexDraft({roomId:job.roomId,text:'',botId:job.codexDispatch.botId,continuation})}/>;
 const accept=(proposal:any)=>{const generation=navigation.current;void act(async()=>{const result=await api.acceptProposal({roomId:proposal.roomId,proposalId:proposal.id,expectedHash:proposal.hash});if(navigation.current===generation)select(result.roomId);});};
 const proposalCard=(p:any)=><section className="proposal-card" key={p.id}><span className="eyebrow">{p.kind==='bot'?'Bot 创建方案':'群聊方案'}{p.operation?' · 已创建':''}</span><h3>{p.title}</h3><p className="proposal-goal">{p.goal.length>150?p.goal.slice(0,150)+'…':p.goal}</p><div className="proposal-members">{p.members.map((m:any,i:number)=><span key={m.botId}><Avatar {...bots.find(bot=>bot.id===m.botId)} name={m.name} id={m.botId}/><span>{m.name}<small>{m.existing?'现有成员':'新成员'}</small></span></span>)}</div><details className="proposal-details"><summary>{p.kind==='bot'?'使用的模型':'讨论起点与模型'}<ChevronDown size={13}/></summary><p>{p.goal}</p>{p.members.map((m:any)=><div key={m.botId}>{m.name}<span>{m.model}</span></div>)}</details><p className="proposal-effect">{p.kind==='bot'?'创建后直接与这位 Bot 私聊。':'建群后直接交流，共识会随讨论更新到共享。'}</p>{p.operation?<button className="secondary" onClick={()=>select(p.operation.roomId)}><Check size={15}/>进入会话<ArrowRight size={15}/></button>:<button className="primary" disabled={busy||p.expiresAt<=Date.now()} onClick={()=>accept(p)}>{p.expiresAt<=Date.now()?'方案已过期':p.partial?'核对并继续创建':p.kind==='bot'?'创建 Bot':'创建群聊'}<ArrowRight size={15}/></button>}</section>;
 return <UserProfileProvider profile={preferences}><div className="app-shell"><Sidebar onConversationAction={conversationAction} onPin={(id,pinned)=>void act(async()=>{await api.pinConversation({roomId:id,pinned});await load();})} rooms={rooms} bots={bots} selected={roomId} onSelect={select} onCreate={()=>void open('create')} onSettings={()=>{setSettingsTab('general');void open('settings');}} onInbox={()=>setModal('inbox')} onStatusBoard={()=>setModal('status-board')} onJump={()=>{setModal('quick-jump');void loadInbox();}} workingBotIds={workingBotIds} attentionRoomIds={attentionRoomIds} inboxCount={(inbox.unreadCount??0)+followupDue.items.length}/>
 <main className="main-area">
 {reconnecting&&!opening&&<div className="pending-note" role="status"><LoaderCircle size={14} className="spinner"/>正在自动连接团队服务，聊天记录和工作草稿已保留</div>}{legacyNotice&&(()=>{const actions=legacyNoticeActions({dismiss:()=>api.dismissLegacySharedNotice(),openServices:()=>{setSettingsTab('general');void open('settings');},hide:()=>setLegacyNotice(false)});return <LegacySharedNotice onSettings={()=>void actions.goToSettings().catch(()=>{})} onDismiss={()=>void actions.dismiss().catch(()=>{})}/>;})()}{!opening&&error&&!(sendRechecking&&error===explain('upstream_operation_unknown'))&&<div className="error-banner" role="alert"><span>{error}</span>{error===rejectedConversationRead
  ?<button onClick={()=>void refresh({force:true})}>刷新会话</button>
  :isConnectionError(error,explain)
   ?<button onClick={()=>void (async()=>{try{await api.reconnectServices();}catch{}await initialize();})()}><RefreshCw size={14}/>重新连接</button>
   :<button onClick={()=>setError('')}>关闭</button>}</div>}
{directConnection?.status==='connected'&&isSessionAgentSource(directConnection.driver)&&!directConnection.receiving&&
  <div className="pending-note" role="status">
   <span>{sessionAgentLabel(directConnection.driver)} {directConnection.driver===LINGEE_SESSION_AGENT?'原开发任务':'原会话'}未在接收，消息会保留。</span>
   <button onClick={()=>{setEditingBot(undefined);setInviteId(directConnection.id);setModal('connect');}}>继续接收指令</button>
  </div>}
  {modal!=='settings'&&modal!=='welcome'&&needsModel&&bots.some(bot=>bot.binding?.kind==='xiaok-hosted')&&<div className="pending-note model-setup-note"><span>历史消息已保留。请配置 KTeam 的独立模型后继续交流。</span><button onClick={()=>{setSettingsTab('models');void open('settings');}}>配置模型</button></div>}
 {modal==='status-board'?<StatusBoardPage revision={commandRevision} rooms={rooms} bots={bots} initialRoom={roomId} onOpenRoom={select} onInbox={()=>{setModal('inbox');void loadInbox();}} onClose={()=>setModal(undefined)}/>:modal==='settings'?<SettingsWorkspace request={settingsRequest} initialConnector={settingsTab==='connectors'?connectorTarget:undefined} initialPage={settingsTab} initialTool={settingsTab==='tools'?'computer':undefined} needsAssistant={onboarding?.assistantConfigured===false} bots={bots} preferences={preferences} onModelsSaved={async()=>{const catalog=await api.models();setModels(catalog.models);setModelId(catalog.defaultModelId);setNeedsModel(catalog.models.length===0);const initial=await api.onboarding();setOnboarding(initial.onboarding);await load();setRoomId(current=>current??initial.onboarding.roomId);}} onPreferences={value=>setPreferences(previous=>!previous||value.revision>=previous.revision?value:previous)} onClose={()=>setModal(undefined)} onCreate={()=>void open('create')} onOpenConversation={async id=>{await load();select(id);}} onBot={bot=>{setEditingBot(bot);setEditingTab('agent');setModal('bot-settings');}}/>:<>
 {!room?<div className="empty-state" role="status"><img src="./icon.svg" alt="KTeam"/><h1>{opening?(error?'KTeam 还没准备好':'正在准备 KTeam…'):'让小K助理帮你开始'}</h1><p>{opening?(error||'正在启动本机协作服务，准备好后将带你接入模型。'):'先接入模型，小K助理会自动就位，帮你创建 Bot 和群聊。'}</p>{opening&&<button className="primary" disabled={starting} onClick={()=>void (async()=>{setStarting(true);try{await api.reconnectServices();}catch{}await initialize();})()}>{starting?'正在准备…':'重新启动服务'}</button>}{!opening&&!starting&&<button className="primary" onClick={()=>{setOnboarding({step:'welcome'});setModal('welcome');}}>接入模型</button>}</div>:
 <><header className={'conversation-header'+(room.kind==='group'?' group-conversation-header':'')}><button className="conversation-title" title={room.kind==='group'?'会话详情':undefined} aria-expanded={room.kind==='group'?!!panel:undefined} onClick={()=>room.kind==='group'?(panel?closeWorkDetails():setPanel('details')):roomBots[0]&&['assistant','direct'].includes(room.kind??'')?setMemberProfile({botId:roomBots[0].id,roomId:room.roomId}):setPanel('details')}>{['assistant','direct'].includes(room.kind??'')?<Avatar {...bots.find(bot=>bot.id===room.botId)} name={room.title} id={room.botId} isAssistant={room.kind==='assistant'} expressive working={!!room.botId&&workingBotIds.includes(room.botId)}/>:<GroupAvatar room={room} bots={bots} workingBotIds={workingBotIds}/>}<h1>{room.title}</h1><ChevronDown size={16}/></button>{room.kind==='group'&&activityFrame.roomId===room.roomId&&activityFrame.generation===navigation.current&&<GroupActivityStage key={room.roomId} frame={activityFrame} bots={bots} configuredModels={models} connected={!reconnecting}/>}<div className="conversation-controls">{room.kind==='group'&&<VoiceAssistEntry notice={setNotice}/>}{directBot&&directMentions&&<VoiceCall key={room.roomId+directBot.id} roomId={room.roomId} botId={directBot.id} name={room.title} messages={messages}
 external={directBot.binding?.kind!=='xiaok-hosted'||settings?.delivery==='external-agent'}
 openVoiceSettings={()=>{setSettingsTab('voice');setModal('settings');}} openModelSettings={()=>{setSettingsTab('models');setModal('settings');}}
 requestAssist={assistRequest?.roomId===room.roomId?assistRequest.requestId:undefined} consumeRequest={()=>setAssistRequest(undefined)} notice={setNotice} openComputerSettings={()=>{setSettingsTab('tools');setModal('settings');}}
 onGoal={room.kind==='direct'&&settings?.delivery!=='external-agent'?(messageId,title)=>openBusinessFollowup(room.roomId,messageId,'message',{initialTitle:title}):undefined}
 refresh={async()=>{await load();await refresh({latest:true});}}/>}{room.kind==='assistant'&&<button className="agent-pill" onClick={()=>setModal('assistant-today')}>简报</button>}{room.kind==='group'&&<button className="agent-pill" aria-haspopup="dialog" onClick={()=>setModal('team-coordinator')}><span>{groupCoordinator?groupCoordinator.name+' · 负责人':'选择负责人'}</span><ChevronDown size={12}/></button>}{directBot&&<button className="model-pill" aria-label="Agent 与模型设置" title={agentSettingsLabel} onClick={()=>{setEditingTab('agent');setEditingBot(directBot);setModal('bot-settings');}}><span>{agentSettingsLabel}</span><ChevronDown size={12}/></button>}{room.kind!=='group'&&<button className="icon-button" aria-label="会话详情" title="会话详情" aria-expanded={!!panel} onClick={()=>panel?closeWorkDetails():setPanel('details')}><Info size={19}/></button>}</div></header>
 <ConversationWorkControls key={room.roomId} roomId={room.roomId} jobs={jobs} attention={workAttention} routingStatus={routingJob?{jobId:routingJob.id,label:routingLabel+(routingWait?' · 尚未派发':'')}:undefined} bots={bots} disabled={busy||reconnecting} recoveryJob={recoveryJob} onContinue={workRecovery?.canContinue?continueWork:undefined} onFiles={workRecovery?.hasGeneratedFiles?()=>setPanel('library'):undefined} onOpen={openWorkDetails} onAttention={openConfirmation} onAppend={(jobId,independent)=>{setAppendText('');appendIdentity.current=undefined;setAppendJob({roomId:room.roomId,jobId,independent});}} onStop={jobId=>void act(()=>api.stopWork({roomId:room.roomId,jobId}))}/>
 <div className="conversation-work-statuses">{status?.workPaused===true&&<span className="conversation-work-status" role="status">全部工作已暂停</span>}{waitingJob&&<WorkWaitingNotice key={waitingJob.id} job={waitingJob} resultIds={waitingResultIds} onResult={(id,botId,messageId)=>{const exchange=waitingExchanges.find(exchange=>exchange.id===id);if(exchange)openPeerExchange(exchange,botId,messageId);}} bots={bots} busy={busy} onOpenConfirmation={openConfirmation} onSource={()=>showWorkOrigin(waitingJob.originId)} onMember={botId=>setMemberProfile({botId,roomId:room.roomId})} onDetails={()=>openWorkDetails(waitingJob.id)} onPause={()=>void act(()=>api.pause(room.roomId))}/>}
 </div>
 <div className="conversation-center"><ConversationScroll key={room.roomId} scrollRef={scroll} hasOlder={hasOlder} hasNewer={hasNewer} newerCount={newerCount} loadingOlder={loadingOlder} historyKey={roomId&&roomId+'\0'+roomCache.current.get(roomId)?.olderBefore} onOlder={older} onPosition={atBottom=>{if(!peerReturn.current&&!readingRecords.current.size)follow.current=atBottom;}} onLatest={async()=>{follow.current=true;readingRecords.current.clear();if(hasNewer)await refresh({latest:true});requestAnimationFrame(()=>scroll.current?.scrollTo({top:scroll.current.scrollHeight}));}}> {!messages.length&&!hasOlder&&room.kind!=='assistant'&&<div className="conversation-intro"><p>{room.kind==='group'?'发一条消息，说说这个群想推进什么。':'发一条消息，开始和成员交流。'}</p></div>}
 {messageItems.map(({message,controlLabel,job,anchors,cards,staged})=><React.Fragment key={message.messageId}>{message.sender.kind==='user'&&anchors.map((anchor,index)=><button key={index} className="text-button reference-source" onClick={()=>openReference(anchor)}>打开引用原消息</button>)}<ConversationMessage externalRoom={settings?.delivery==='external-agent'} onDailyUpdate={rememberDailyUpdate} roomKind={room.kind} controlLabel={controlLabel} onReading={readRecord} attachedFiles={attachedFiles.get(message.messageId)} job={job} readable={!modal&&!raw&&!peerView} sourceTitle={(message.sourceRef?.kind==='bot_private_message'||message.sourceRef?.kind==='assistant_relay')?rooms.find(r=>r.roomId===message.sourceRef.originRoomId)?.title:undefined} message={message} bots={bots} onAction={messageAction} state={messageStates.get(message.messageId)} cards={cards} speakingId={speakingId===message.messageId?speakingId:undefined} replyMessage={message.replyToMessageId?messageMap.get(message.replyToMessageId):undefined}/>
 {message.sender.kind==='user'&&answerReceipts.filter(receipt=>receipt.answerMessageId===message.messageId).map(receipt=><div key={receipt.jobId} className="external-reply-status" role="status">回答已收到 · {receipt.status}<button className="text-button" onClick={()=>{select(receipt.sourceRoomId);setNotificationJob(receipt.jobId);setPanel('inspector');}}>查看原工作</button></div>)}
 {room.kind==='group'&&message.sender.kind==='user'&&roomConnection?.roomId===room.roomId&&roomConnection.pickups&&
  <GroupReplyStatus message={message} messages={messages} bots={roomBots} pickups={roomConnection.pickups} paused={!!settings?.paused||!!status?.workPaused}
   onConnect={id=>{setEditingBot(undefined);setInviteId(id);setModal('connect');}}/>}
 {room.kind==='direct'&&message.sender.kind==='user'&&message.messageId===directConnection?.pendingOriginId&&
  isSessionAgentSource(directConnection.driver)&&message.createdAt&&Date.parse(message.createdAt)>=directConnection.connectedAt&&
  <div className="external-reply-status" role="status">{directConnection.pendingPickedUp?'收件端已取件，等待回复':'消息已发送，等待取件'}{!directConnection.pendingPickedUp&&!directConnection.receiving&&<button className="text-button" onClick={()=>{setEditingBot(undefined);setInviteId(directConnection.id);setModal('connect');}}>查看接收方式</button>}</div>}
 {staged.length>0&&<StagedWork jobs={staged} message={message} library={conversationData?.library??[]} onReply={()=>messageAction('reply',message)} onSource={id=>openReference({roomId:room.roomId,messageId:id})}/>}{proposals.filter(p=>p.replyId===message.messageId).map(proposalCard)}{peerExchanges.filter(exchange=>exchange.originId===message.messageId).map(exchange=><PeerExchangeNotice key={exchange.id} exchange={exchange} bots={bots} workingBotIds={workingBotIds} onOpen={openPeerExchange}/>)}{jobs.filter(job=>job.originId===message.messageId&&job.codexWorkspaceRequest&&job.state==='blocked').map(workspaceApproval)}{codexWorkspaceJobs.filter(job=>job.originId===message.messageId).map(codexWorkspaceCard)}</React.Fragment>)}
 {codexWorkspaceJobs.filter(job=>!messageMap.has(job.originId)).slice(0,5).reverse().map(codexWorkspaceCard)}
 {jobs.filter(job=>job.codexDispatch).slice(0,5).reverse().map(job=><CodexWorkBlocked key={job.id} job={job} bots={bots} onSettings={bot=>{setEditingBot(bot);setEditingTab('agent');setModal('bot-settings');}} onDispatch={()=>void act(async()=>{const target=room.roomId;const source=await api.conversationMessage({roomId:target,messageId:job.originId});if(activeRoom.current===target)setCodexDraft({roomId:target,text:source.message.text??'',botId:job.codexDispatch.botId});})}/>)}
 {proposals.filter(p=>!p.replyId).map(proposalCard)}
 {!!startSuggestions?.length&&!draft&&<div className="starter-list" role="group" aria-label="开始对话">{startSuggestions.map(text=><button key={text} onClick={()=>{setDraft(text);document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus();}}>{text}<ArrowRight size={15}/></button>)}</div>}
 {room.kind==='assistant'&&<AssistantDailyPlan key={room.roomId} onOpenSetup={()=>setModal('assistant-today')} conversation onConnect={target=>{setConnectorTarget(target);setSettingsTab('connectors');void open('settings');}} onPlan={customizeDailyPlan}/>}

 {botQuestions.map(question=><BotQuestionCard key={question.id} question={question} onSource={()=>{select(question.sourceRoomId);setNotificationJob(question.jobId);setPanel('inspector');}} onAnswer={async answer=>{await api.answerBotQuestion({id:question.id,answer});await refresh();}}/>)}{toolApprovals.map(a=><ToolApprovalCard key={a.id} approval={a} bot={bots.find(b=>b.id===a.botId)} onDecide={async (decision,applyToGroup)=>{try{await api.decideToolApproval({id:a.id,expectedHash:a.hash,decision,...(applyToGroup===undefined?{}:{applyToGroup})});}
 catch(error){void refresh({force:true});throw error;}void refresh({force:true});}}/>)}{recentApprovals.map(a=><ApprovalReceiptNotice key={a.id} approval={a} bot={bots.find(b=>b.id===a.botId)} onWork={a.workJobId?()=>openWorkDetails(a.workJobId):undefined}/>)}
 {privateWaits.map((item:any)=><div className="private-wait-note" role="status" key={item.id}><span>{bots.find(bot=>bot.id===item.botId)?.name.replace(/ · KTeam .+$/,'')??'成员'} 需要你在私聊中确认，确认后继续。</span><button className="secondary" onClick={()=>select(item.roomId)}>去私聊确认<ArrowRight size={14}/></button></div>)}
 {running&&<div className="run-progress">{running.activeBotId&&<Avatar {...bots.find(b=>b.id===running.activeBotId)} name={bots.find(b=>b.id===running.activeBotId)?.name??'成员'} id={running.activeBotId} working/>}<LoaderCircle size={14} className="spinner"/>{privateWaits.length?'等待你在私聊中确认…':running.state==='routing'?(routingJob?.id===running.id?routingLabel+(routingWait?' · 已等待一会儿，尚未派发':'…'):'正在选择相关成员…'):running.state==='stopping'?'正在停止…':`${room.kind==='assistant'?'小K':bots.find(bot=>bot.id===running.activeBotId)?.name??'成员'} 正在回复…`}{!running.stagedDelivery&&!running.stagedDraftPrivate&&running.partialText&&<p>{running.partialText}</p>}</div>}
 </ConversationScroll><div className="composer-area"><div className="composer-column">{modelFailure&&<ModelFailureNotice key={modelFailure.id} onDismiss={modelFailure.dismiss} notice={modelFailure} bots={bots} onSettings={affected=>{if(affected){setEditingBot(affected);setEditingTab('agent');setModal('bot-settings');return;}setSettingsTab('models');void open('settings');}} onDetails={()=>{setNotificationJob(modelFailure.job.id);setPanel('inspector');}}/>}{viewErrors.length>0&&<div className="pending-note" role="status"><span>部分工作或资料暂时无法读取，已保留上次内容。</span><button onClick={()=>void refresh({force:true})}>重新读取</button></div>}{!running&&recoveryJob?.reason&&!confirmedManualWorkStop(recoveryJob)&&['blocked','unknown','stopped'].includes(recoveryJob.state)&&<div className="conversation-note">{workRecovery?.hasGeneratedFiles&&<button onClick={()=>setPanel('library')}>查看已生成的文件</button>}<WorkRecoveryNotice recovery={workRecovery} job={recoveryJob} bots={bots} reconnecting={reconnecting} busy={busy} onContinue={continueWork}/><button onClick={()=>{setPanel('details');requestAnimationFrame(()=>document.querySelector('.execution-failure')?.scrollIntoView({block:'start'}));}}>查看详情</button></div>}{settings?.paused&&<div className="pause-note">已暂停<button disabled={busy} onClick={()=>void act(()=>api.resume(room.roomId))}>继续</button></div>}{pending>0&&<div className="pending-note">{pending} 条消息发送结果待核对<button disabled={busy} onClick={reconcileNow}>核对结果</button></div>}{sendRechecking&&<div className="send-recheck-note" role="status">正在自动核对发送结果…</div>}{sendOutcome==='delivered'&&<div className="send-recheck-note" role="status">已自动核对：刚才的消息已送达。</div>}{sendOutcome==='not_delivered'&&<div className="send-recheck-note" role="status">已自动核对：暂未看到这条消息送达，可直接重试。</div>}{sendOutcome==='undetermined'&&<div className="send-recheck-note" role="status"><span>发送结果暂未确认，自动核对后仍无法确认。</span><button disabled={busy} onClick={reconcileNow}>核对结果</button></div>}<ComposerAttachmentList drafts={attachments} roomId={room.roomId} busy={busy||sending} onNew={()=>{const identity=sendIdentity.current.get(room.roomId);if(identity)setDrafts(value=>value[room.roomId]===identity.text?{...value,[room.roomId]:''}:value);sendIdentity.current.delete(room.roomId);attachments.newDraft();}} onResume={async receipt=>{if(typeof receipt.text!=='string')throw Error('attachment_not_ready');setBusy(true);try{await sendAttachmentMessage({roomId:room.roomId,id:receipt.id,text:receipt.text,replyToMessageId:receipt.replyToMessageId,uploadIds:receipt.uploadIds,mentions:receipt.mentions});await load();await refresh();}finally{setBusy(false);}}} onCancelSend={async receipt=>{await api.cancelAttachmentSend({roomId:room.roomId,id:receipt.id});await attachments.refresh(room.roomId);}} onSource={id=>void act(async()=>{const target=room.roomId,result=await api.conversationMessage({roomId:target,messageId:id});if(activeRoom.current===target)setRaw(result.message);})}/><SkillCommands roomId={room.roomId} botId={room.botId??roomBots[0]?.id} kind={room.kind} value={draft} onSelect={text=>{setDraft(text);document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus();}}/><Composer followup={followup} mentionMembers={room.kind==='group'?[{address:'human://kteam.local/user.local',name:'我'},...bots.filter(bot=>memberIds.includes(bot.id)).map(bot=>({address:'agent://kteam.local/'+encodeURIComponent(bot.id),name:bot.name.replace(/ · KTeam .+$/,'')+(bots.filter(other=>memberIds.includes(other.id)&&other.name.replace(/ · KTeam .+$/,'')===bot.name.replace(/ · KTeam .+$/,'')).length>1?' ('+bot.id+')':'')}))]:[]} onPasteFiles={pasteFiles} onReference={()=>setModal('message-reference')} onOpenVoiceSettings={()=>{setSettingsTab('voice');void open('settings');}} onAddFiles={(files,context)=>attachments.add(files,context)} attachmentCount={attachments.rows.length} attachmentsBusy={attachments.rows.length>0&&!attachments.ready} attachDisabled={!attachments.canAttach||attachments.claimed} contextKey={room.roomId} sendShortcut={preferences?.sendShortcut} reply={reply} onCancelReply={()=>setReply(undefined)} value={draft} setValue={setDraft} onSend={send} busy={busy||sending} placeholder={'给'+room.title+'发消息…'}/><small className="composer-hint">{preferences?.sendShortcut==='modifier-enter'?'⌘ / Ctrl + Enter':'Enter'} {followup?'打开跟进':'发送'} · {preferences?.sendShortcut==='modifier-enter'?'Enter':'Shift Enter'} 换行 · {voiceShortcut} 听写</small></div></div></div></>}
 </>}
 {notice&&<div className="conversation-toast" role="status">{notice}</div>}
 </main>
 {grokBotDraft&&grokBotDraft.roomId===room?.roomId?<GrokBotDraft initialText={grokBotDraft.text} onClose={()=>setGrokBotDraft(current=>current===grokBotDraft?undefined:current)}/>:null}
 <ArtifactViewer messages={messages} jobs={jobs} roomId={modal==='settings'||modal==='status-board'?undefined:room?.roomId}/>
 {modal!=='settings'&&modal!=='status-board'&&panel&&room&&<ConversationWorkspace onBusinessFollowups={()=>openBusinessFollowup(room.roomId)} onOpenGrokBotDraft={draft.trim()&&!attachments.rows.length?()=>setGrokBotDraft({roomId:room.roomId,text:draft}):undefined} codexDispatch={codexMembers.length?{disabled:busy||sending||attachments.rows.length>0,open:()=>setCodexDraft({roomId:room.roomId,text:draft})}:undefined} fleetPaused={status?.workPaused===true} workControl={room.kind==='group'&&typeof status?.workPaused==='boolean'?{paused:status.workPaused,disabled:fleetBusy||reconnecting,toggle:toggleAllWork}:undefined} sourceMessage={sharedSource?.roomId===room.roomId?sharedSource:undefined} onClearSource={()=>setSharedSource(undefined)} onCreateMember={()=>setModal('create')} onMembersChanged={async()=>{await load();await refresh({force:true});}} onGeneratedWork={id=>{setNotificationJob(id);setPanel('inspector');}} onRecipe={()=>setModal('recipe-export')} onToday={()=>setModal('assistant-today')} focusJobId={notificationJob} key={room.roomId} room={room} bots={roomBots} settings={settings} jobs={jobs} tasks={tasks} inputReceipts={inputReceipts} data={conversationData} tab={panel} setTab={setPanel} roles={groupRoles} attention={workAttention} recovery={workRecovery} onContinue={continueWork} reconnecting={reconnecting} onData={loadConversation} onClose={closeWorkDetails} onBot={bot=>setMemberProfile({botId:bot.id,roomId:room.roomId})} onRename={()=>setModal('rename')} onPause={async()=>{await (settings?.paused?api.resume(room.roomId):api.pause(room.roomId));await refresh();}} onReview={task=>void act(()=>api.review({roomId:room.roomId,taskRef:task.taskRef,decision:'pass'}))} onNew={newMemberConversation} onDraft={text=>{setDraft(text);document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus();}} onReply={m=>messageAction('reply',m)} onMessage={m=>setRaw(m)}/>}
 {modal==='team-coordinator'&&room?.kind==='group'&&<TeamCoordinatorPicker key={'team-coordinator:'+room.roomId} roomId={room.roomId} bots={roomBots} roles={groupRoles} onChanged={roles=>applyGroupRoles(room.roomId,roles)} onClose={()=>setModal(current=>current==='team-coordinator'?undefined:current)}/>} {peerView&&<PeerExchangeDialog key={peerView.roomId+peerView.exchange.id+peerView.botId+(peerView.focusMessageId??'')} focusMessageId={peerView.focusMessageId} sourceRoomId={peerView.roomId} sourceTitle={peerView.title} exchange={peerView.exchange} botId={peerView.botId} bots={bots} onClose={()=>{const saved=peerReturn.current;setPeerView(undefined);requestAnimationFrame(()=>{if(saved&&activeRoom.current===saved.roomId&&scroll.current){scroll.current.scrollTop=saved.top;follow.current=saved.follow&&scroll.current.scrollHeight===saved.height;}peerReturn.current=undefined;});}}/>}
 {modal==='business-followup'&&businessTarget&&room?.roomId===businessTarget.roomId&&<BusinessFollowupDialog key={JSON.stringify(businessTarget)} {...businessTarget} onClose={()=>{setModal(undefined);setBusinessTarget(undefined);}}/>}
 {raw&&<Modal title="消息内容" onClose={()=>setRaw(undefined)}><p className="form-note">{raw.createdAt?new Date(raw.createdAt).toLocaleString():''} · {raw.messageId}</p><pre className="raw-markdown">{raw.text}</pre><button className="secondary" onClick={()=>void navigator.clipboard.writeText(raw.text??'').then(()=>setNotice('消息已复制')).catch(e=>setError(explain(e)))}>复制原文</button><button className="secondary" onClick={()=>{messageAction('reply',raw);setRaw(undefined);}}>回复这条</button></Modal>}
 {(modal==='recipe-import'||modal==='recipe-export')&&<TeamRecipeDialog mode={modal==='recipe-import'?'import':'export'} roomId={roomId} onClose={()=>setModal(undefined)} onDone={async id=>{await load();select(id);}}/>}
 {modal==='create'&&<Modal title="开始新的交流" onClose={()=>setModal(undefined)}><div className="create-options"><button onClick={()=>void open('bot')}><MessageCircle size={24}/><span><strong>创建成员</strong><small>取个名字，直接开聊</small></span><ArrowRight size={18}/></button><button onClick={()=>{setEditingBot(undefined);setInviteId(undefined);setModal('connect');}}><Link size={24}/><span><strong>接入外部 Agent</strong><small>使用现有 Agent 会话创建成员</small></span><ArrowRight size={18}/></button><button onClick={()=>void open('recipe-import')}><Users size={24}/><span><strong>从团队配方创建</strong><small>先审阅，再创建新成员与新团队</small></span><ArrowRight size={18}/></button><button onClick={()=>void open('team')}><Users size={24}/><span><strong>新建群聊</strong><small>邀请已有成员，一起讨论</small></span><ArrowRight size={18}/></button></div>{chatCandidates.length>0&&<div className="existing-members"><p>与已有成员聊聊</p>{chatCandidates.map(bot=><button disabled={busy} key={bot.id} onClick={()=>void act(async()=>{const generation=navigation.current;const result=await api.direct({botId:bot.id});if(navigation.current===generation)select(result.roomId);})}><Avatar {...bot}/><span>{bot.name}</span></button>)}</div>}<p className="form-note">也可以直接告诉小K你的目标，让它帮你准备组队方案。</p></Modal>}
 {modal==='bot'&&<Modal title="创建成员" onClose={()=>{botCreation.current.abort();setModal(undefined);}}>
  <form onSubmit={event=>{
   event.preventDefault();
   if(busy||!name.trim()||memberSetup&&(!memberSetup.description.trim()||!memberSetup.instructions.trim()))return;
   if(agent===LINGEE_SESSION_AGENT){
    if(!memberSetup)setModal('create-lingee');
    return;
   }
   const controller=botCreation.current;
   const creationId=requestId.current!;
   void act(async()=>{
    const generation=navigation.current,driver=localDriver(agent);
    const builtinProof=driver?undefined:await ensureBuiltinAgent(modelId,controller.signal);
    if(driver)await ensureLocalAgent(driver,controller.signal);
    controller.signal.throwIfAborted();
    if(memberSetup)setPresetSubmitted(true);
    const setup=memberSetup?{setup:memberSetup}:{};
    const result=driver
     ?await api.createLocalBot({name,driver,requestId:creationId,...setup})
     :await api.createBot({name,modelId,requestId:creationId,expectedFingerprint:builtinProof?.fingerprint,...setup});
    const direct=result.roomId?result:await api.direct({botId:result.bot.id});
    if(navigation.current===generation&&!controller.signal.aborted)selectCreatedMember({...direct,presetId:result.presetId});
   });
  }}>
   <MemberPresetFields setup={memberSetup} disabled={busy||presetSubmitted} onSelect={chooseMemberPreset} onChange={setMemberSetup}/>
   <label>名字<input placeholder="例如 方案评审、产品经理" maxLength={60} disabled={busy||presetSubmitted} value={name} onChange={event=>setName(event.target.value)}/></label>
   {!memberSetup&&<p className="form-note">取好名字，选择 Agent，就能开始。</p>}
   <LocalAgentSelect value={agent} onChange={setAgent} disabled={busy||presetSubmitted||memberSetup?.presetId===processReviewPreset.id} modelId={modelId} lingee={memberSetup?'preset-selected':'available'}/>
   {agent===BUILTIN&&<details className="advanced"><summary>更多设置<ChevronDown size={14}/></summary>
    <label>模型<select value={modelId} disabled={busy||presetSubmitted} onChange={event=>setModelId(event.target.value)}>
     {models.map(model=><option value={model.id} key={model.id}>{model.label}</option>)}
    </select></label>
   </details>}
   <button className="primary full" disabled={busy||!name.trim()||(agent===BUILTIN&&!modelId)
    ||!!memberSetup&&(!memberSetup.description.trim()||!memberSetup.instructions.trim())}>
    {busy?'正在检测并创建…':presetSubmitted?'核对并继续创建':agent===LINGEE_SESSION_AGENT?'连接 Lingee CLI':'创建并开聊'}<ArrowRight size={16}/>
   </button>
  </form>
 </Modal>}
 {modal==='create-lingee'&&<AgentConnect fixedDriver={LINGEE_SESSION_AGENT} initialName={name} onClose={()=>setModal('bot')} onDone={async id=>{await load();select(id);}}/>}
 {modal==='team'&&<Modal title="新建群聊" onClose={()=>{botCreation.current.abort();setModal(undefined);}}><form onSubmit={event=>{event.preventDefault();void act(async()=>{const generation=navigation.current;const result=await api.createTeam({title:name,memberAgentIds:selectedBots,requestId:requestId.current!});if(navigation.current===generation)select(result.room.roomId);});}}><label>群名称<input autoFocus placeholder="例如 经营复盘" maxLength={80} value={name} onChange={event=>setName(event.target.value)}/></label><p className="form-note">先邀请成员，方向和目标直接在群里讨论。</p><fieldset><legend>邀请成员 · 最多 5 位</legend>{chatCandidates.map(bot=><label className="member-choice" key={bot.id}><input type="checkbox" checked={selectedBots.includes(bot.id)} onChange={event=>setSelectedBots(current=>event.target.checked?[...current,bot.id]:current.filter(id=>id!==bot.id))}/><Avatar {...bot}/><strong>{bot.name}</strong></label>)}</fieldset><button className="primary full" disabled={busy||!name.trim()||!selectedBots.length||selectedBots.length>5}>创建群聊<ArrowRight size={16}/></button></form></Modal>}
 {modal==='quick-jump'&&<QuickJump targets={jumpTargets} currentRoom={room} loading={!inboxLoaded} onClose={()=>setModal(undefined)} onOpen={target=>{
  select(target.roomId);
  if(target.attention){
   setNotificationFocus({roomId:target.roomId,id:target.attention.id});
   void readInbox(target.attention).catch(error=>setError(explain(error)));
  }
  if(target.jobId){setNotificationJob(target.jobId);setPanel('inspector');}
  if(target.toolCallId)void showGeneratedFile({roomId:target.roomId,toolCallId:target.toolCallId})
   .catch(error=>setError(explain(error)));
 }}/>}
 {modal==='assistant-today'&&<Modal title="简报" onClose={()=>setModal(undefined)}><AssistantDailyToday onPlan={customizeDailyPlan} destinations={rooms.filter(item=>item.kind==='group'||item.kind==='direct')} onTask={(target,text)=>{
  setDrafts(previous=>({...previous,[target]:previous[target]?.trim()?previous[target]+'\n\n'+text:text}));
  select(target);
 }}/><details className="assistant-team-attention"><summary>团队事项</summary><AttentionWorkbench onOpen={value=>{select(value.roomId);if(value.message)setRaw(value.message);}}/></details></Modal>}
 {modal==='message-reference'&&room&&<Modal title="引用其他会话的消息" onClose={()=>setModal(undefined)}><ReferencePicker room={room} rooms={rooms} onInsert={reference=>{setDraft([draft,reference.quote].filter(Boolean).join('\n\n'));setModal(undefined);requestAnimationFrame(()=>document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus());}}/></Modal>}
 {appendJob?.roomId===roomId&&appendJob&&<Modal title={appendJob.independent?"另提问题":"补充当前工作"} onClose={()=>setAppendJob(undefined)}>
  <textarea value={appendText} maxLength={6000} aria-label="补充要求" onChange={event=>setAppendText(event.target.value)}/>
  <p className="muted">{appendJob.independent?'单独安排这条消息。':inputCapabilities.find(item=>item?.jobId===appendJob.jobId)?.supported?'将在可接入的执行边界送达。':'将在原工作结束后处理。'}</p>
  <button className="primary" disabled={busy||!appendText.trim()} onClick={()=>void act(submitAppend)}>{appendJob.independent?'提交问题':'提交补充'}</button>
 </Modal>}
 {modal==='inbox'&&<Modal title="收件箱" onClose={()=>setModal(undefined)}><AttentionInbox needsLoaded={inboxLoaded} needsError={inboxError} onRetry={()=>void loadInbox()} onOpen={value=>{select(value.roomId);if(value.message)setRaw(value.message);}}><DueFollowups due={followupDue} open={(id,messageId)=>{select(id);openBusinessFollowup(id,messageId,'reminder');}}/><InboxToolbar items={[...(inbox.questions??[]),...(inbox.approvals??[]),...inbox.proposals,...(inbox.creations??[]),...inbox.jobs]} onChange={changeInbox}/>{inbox.questions?.map((question:any)=><InboxEntry key={question.id} item={question} onChange={changeInbox}><button className="inbox-row" key={question.id} onClick={()=>void act(async()=>{await readInbox(question);select(question.roomId);setModal(undefined);})}><Info size={19}/><span><strong>{bots.find(b=>b.id===question.botId)?.name.replace(/ · KTeam .+$/,'')??'团队成员'} 在私聊中询问你</strong><small>{question.question}</small></span><ArrowRight size={16}/></button></InboxEntry>)}{!!inbox.approvals?.length&&<h3>待审批 · {inbox.activeApprovalCount??inbox.approvals.length} 项</h3>}{inbox.approvals?.map((a:any)=><InboxEntry key={a.id} item={a} onChange={changeInbox}><ToolApprovalCard key={a.id} approval={a} bot={bots.find(b=>b.id===a.botId)} onDecide={async (decision,applyToGroup)=>{await api.decideToolApproval({id:a.id,expectedHash:a.hash,decision,...(applyToGroup===undefined?{}:{applyToGroup})});await loadInbox();await refresh();}}/></InboxEntry>)}{!!inbox.recentApprovals?.length&&<h3>最近审批</h3>}{inbox.recentApprovals?.map((a:any)=><ApprovalReceiptNotice key={a.id} approval={a} bot={bots.find(b=>b.id===a.botId)}/>)}{inbox.proposals.map((item:any)=><InboxEntry key={item.id} item={item} onChange={changeInbox}>{proposalCard(item)}</InboxEntry>)}{inbox.creations?.map((creation:any)=><InboxEntry key={creation.id} item={creation} onChange={changeInbox}><button className="inbox-row" disabled={busy} key={creation.id} onClick={()=>void act(async()=>{const generation=navigation.current;await readInbox(creation);const result=await api.resumeCreation({id:creation.id});if(navigation.current===generation)selectCreatedMember(result);})}><Info size={19}/><span><strong>{creation.title}</strong><small>创建结果待核对，点击核对并继续</small></span><ArrowRight size={16}/></button></InboxEntry>)}{!!inbox.jobs.length&&<h3>待核对与历史提醒</h3>}{inbox.jobs.map((job:any)=><InboxEntry key={job.id} item={job} onChange={changeInbox}><button className="inbox-row" key={job.id} onClick={()=>void act(async()=>{await readInbox(job);select(job.roomId);})}><Info size={19}/><span><strong>{rooms.find(r=>r.roomId===job.roomId)?.title??'会话'}</strong><small>{explain(job.reason)}</small></span><ArrowRight size={16}/></button></InboxEntry>)}{inboxLoaded&&!followupDue.items.length&&!followupDue.limited&&!inboxError&&!inbox.jobs.length&&!inbox.proposals.length&&!inbox.creations?.length&&!inbox.approvals?.length&&!inbox.recentApprovals?.length&&!inbox.questions?.length&&<div className="inbox-empty"><Inbox size={32}/><h3>暂无待处理事项</h3></div>}</AttentionInbox></Modal>}
 {modal==='welcome'&&<WelcomeFlow onPrepared={async id=>{await load();setOnboarding((await api.onboarding()).onboarding);setRoomId(current=>current??id);}} state={onboarding??{}} onClose={()=>setModal(undefined)} onConnect={id=>{setEditingBot(undefined);setInviteId(id);setModal('connect');}} onDone={async id=>{const [initial,catalog]=await Promise.all([api.onboarding(),api.models()]);setOnboarding(initial.onboarding);setModels(catalog.models);setModelId(catalog.defaultModelId);setNeedsModel(catalog.models.length===0);await load();select(id);}}/>}
 {modal==='connect'&&<AgentConnect key={(editingBot?.id??'new')+(inviteId??'')} bot={editingBot} initial={inviteId} onClose={()=>setModal(undefined)} onSave={async id=>{if(onboarding?.status!=='done'&&!editingBot){const saved=await api.saveOnboarding({step:'connect',inviteId:id});setOnboarding(saved.onboarding);}}} onDone={async id=>{if(onboarding?.status!=='done'&&!editingBot){const result=await api.finishOnboarding({roomId:id});setOnboarding(result.onboarding);}await load();select(id);}}/>}
 {memberProfile&&!modal&&bots.find(bot=>bot.id===memberProfile.botId)&&<MemberProfile key={memberProfile.botId+':'+memberProfile.roomId} bot={bots.find(bot=>bot.id===memberProfile.botId)!} roomId={memberProfile.roomId} initialTab={memberProfile.tab} onTabChange={tab=>setMemberProfile(previous=>previous?{...previous,tab}:previous)} onClose={()=>setMemberProfile(undefined)} onSettings={tab=>{setEditingBot(bots.find(bot=>bot.id===memberProfile.botId));setEditingTab(tab);setModal('bot-settings');}} onNavigate={tab=>{select(memberProfile.roomId);setPanel(tab);}} onNew={()=>newMemberConversation(bots.find(bot=>bot.id===memberProfile.botId)!)} onWork={id=>{select(memberProfile.roomId);setNotificationJob(id);setPanel('inspector');}} onMessage={id=>void act(async()=>{const target=memberProfile.roomId,result=await api.conversationMessage({roomId:target,messageId:id});select(target);setRaw(result.message);})}/>}
 {codexDraft&&room?.roomId===codexDraft.roomId&&<CodexDispatchDialog roomId={room.roomId} bots={codexMembers} initialText={codexDraft.text} initialBot={codexDraft.botId} continuation={codexDraft.continuation} onClose={()=>setCodexDraft(undefined)} onSent={()=>{if(draft===codexDraft.text)setDraft('');setCodexDraft(undefined);void refresh({force:true});void load().catch(()=>{});}}/>}
 {modal==='bot-settings'&&editingBot&&<BotEditor onMailSettings={()=>{setConnectorTarget('mail');setSettingsTab('connectors');setModal('settings');}} roomId={memberProfile?.botId===editingBot.id?memberProfile.roomId:roomBots.some(bot=>bot.id===editingBot.id)?room?.roomId:undefined} key={editingBot.id+':'+editingTab} initialTab={editingTab} bot={editingBot} onOpenRoom={id=>{select(id);setModal(undefined);}} onClose={()=>setModal(undefined)} onSaved={async()=>{await load();await refresh();}} onConnect={()=>{setInviteId(undefined);setModal('connect');}}/>}
 {modal==='rename'&&room&&<GroupEditor key={room.roomId} room={room} settings={settings} onClose={()=>setModal(undefined)} onDone={async()=>{await load();await refresh();}}/>}
 </div></UserProfileProvider>;
}
createRoot(document.getElementById('root')!).render(<App/>);
