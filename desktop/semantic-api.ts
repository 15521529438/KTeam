import {randomBytes} from 'node:crypto';
import {LINGEE_SESSION_AGENT,sessionAgentWaitInstruction,sessionAgentRenewAfter} from '../src/session-agent-sources.js';
export {DESKTOP_METHODS} from './semantic-methods.js';
type Call=(route:string,value?:unknown)=>Promise<any>;
const text=(value:unknown)=>{if(typeof value!=='string'||!value||value.length>32768)throw Error('invalid_input');return value;};
const room=(value:unknown)=>encodeURIComponent(text(value));
const quote=(value:string)=>"'"+value.replaceAll("'","'\\''")+"'";
const messageEnvelope=(input:any)=>({aimp:'1.0',id:input.id??'msg_'+randomBytes(16).toString('hex'),room_id:text(input.roomId),thread_id:'thread-'+text(input.roomId),from:'human://kteam.local/user.local',to:[],mentions:input.mentions??[],ts:new Date().toISOString(),act:'chat',source_level:'principal',classification:'internal',...(input.replyToMessageId?{reply_to:text(input.replyToMessageId)}:{}),body:text(input.text)});
export function createDesktopAPI(call:Call,options:{agentLauncher?:string[];agentLauncherShell?:'powershell'|'electron-posix';nativeActions?:Record<string,(input?:any)=>Promise<any>>}={}){
 const powershell=options.agentLauncherShell==='powershell';
 const shellQuote=powershell?(value:string)=>"'"+value.replaceAll("'","''")+"'":quote;
 const commandLine=(args:string[])=>{
  const parts=[...(options.agentLauncher??['kteam']),'agent',...args];
  return powershell
   ?"$env:ELECTRON_RUN_AS_NODE = '1'; & "+parts.map(shellQuote).join(' ')
   :(options.agentLauncherShell==='electron-posix'?'ELECTRON_RUN_AS_NODE=1 ':'')+parts.map(quote).join(' ');
 };
 const invitation=(result:any)=>{
  const {connection,dataRoot}=result;
  const lingee=connection.driver===LINGEE_SESSION_AGENT;
  const waitTool=sessionAgentWaitInstruction(connection.driver);
  const common=['--root',dataRoot,'--invite',connection.id];
  const renewAfter=sessionAgentRenewAfter(connection.driver);
  const renewArgs=renewAfter?['--renew-after',String(renewAfter)]:[];
  const wait=commandLine(['wait-next','--connection','CONNECTION_FILE','--scope','joined',...renewArgs]);
  const renewal=renewAfter?`回传时给 reply-and-wait 加 --renew-after ${renewAfter}。收到 renew_wait 时只重新运行上面的等待命令，继续接收。`:'';
  const receive='将下方命令的 CONNECTION_FILE 换成返回的 connectionFile。它会等待 KTeam 确认，再接收单聊和已加入群的消息。\n\n'
   +wait+'\n\n读取 skillFile。'+waitTool+'收到 message_ready 后，按事件的 roomId 和 after 用 listen --room ROOM_ID --after AFTER --wait 0 读取消息。仅处理匹配 origin 的未回复请求，处理后用 reply-and-wait --room ROOM_ID --origin ORIGIN --scope joined 回传并继续收件。'+renewal+'如果两种等待方式均不可用，请说明持续收件尚未启动。令牌留在本机连接文件中。';
  const instructionFor=(prompt:string)=>lingee?'lingee-cli run --runtime local --interactive -- '+shellQuote(prompt):prompt;
  if(connection.status==='connected'&&connection.candidate?.clientId){
   const command=commandLine(['resume',...common,'--client-id',connection.candidate.clientId]);
   const instruction=instructionFor('KTeam 已确认接入。请在原 Agent 会话的本机工作环境运行以下命令，恢复已有连接。\n\n'
    +command+'\n\n如果原会话保留了同一连接的 connectionFile，可直接复用。确认当前没有收件任务后，启动一个后台等待。'+receive);
   return {...result,command,instruction};
  }
  const command=commandLine(['connect',...common]);
  const instruction=instructionFor('请在当前 Agent 的本机工作会话中执行以下'+(powershell?' PowerShell':'')+'命令。\n\n'
   +command+'\n\n先告诉我返回的确认码。'+receive);
  return {...result,command,instruction};
 };
 return {
 screenAssist:(input:unknown)=>options.nativeActions?.screenAssist?.(input)??Promise.reject(Error('assist_unavailable')),
 assistPreferences:(input?:unknown)=>call('/v1/screen-assist/preferences',input),
 assistWrite:(input:unknown)=>call('/v1/business-followups/assist-write',input),
 pointAskSettings:()=>options.nativeActions?.pointAskSettings?.()??Promise.resolve({supported:false,shortcut:'off',revision:0}),
 savePointAskSettings:(input:unknown)=>options.nativeActions?.savePointAskSettings?.(input)??Promise.reject(Error('point_settings_unavailable')),
 openPointAskPermission:(input:unknown)=>options.nativeActions?.openPointAskPermission?.(input)??Promise.reject(Error('point_settings_unavailable')),
 macPersonalSettings:()=>options.nativeActions?.macPersonalSettings?.()??Promise.reject(Error('mac_personal_unavailable')),
 controlMacPersonal:(input:unknown)=>options.nativeActions?.controlMacPersonal?.(input)??Promise.reject(Error('mac_personal_unavailable')),
 imessageSettings:()=>options.nativeActions?.imessageSettings?.()??Promise.reject(Error('imessage_unavailable')),
 controlIMessage:(input:unknown)=>options.nativeActions?.controlIMessage?.(input)??Promise.reject(Error('imessage_unavailable')),
 sharedGroupSettings:()=>call('/v1/shared-groups/settings'),
 changeSharedGroupSettings:(input:unknown)=>call('/v1/shared-groups/settings',input),
 sharedGroupClient:(input:unknown)=>call('/v1/shared-groups/client',input),
 mobileSettings:()=>call('/v1/mobile/settings'),changeMobileSettings:(input:unknown)=>call('/v1/mobile/settings',input),
 workFacts:()=>call('/v1/work-facts'),locateWorkFact:(input:any)=>call('/v1/work-facts/locate',input),
 projectReview:(roomId:string)=>call('/v1/project-review?roomId='+room(roomId)),
 changeProjectReview:(input:any)=>{const {roomId,...value}=input;return call('/v1/project-review?roomId='+room(roomId),value);},
 teamWorkspace:(roomId:string)=>call('/v1/team-workspace?roomId='+room(roomId)),saveTeamWorkspace:(input:any)=>{const {roomId,...value}=input;return call('/v1/team-workspace?roomId='+room(roomId),value);},
 groupMembers:(roomId:string)=>call('/v1/teams/'+room(roomId)+'/members'),changeGroupMembers:(input:any)=>{const {roomId,...value}=input;return call('/v1/teams/'+room(roomId)+'/members',value);},
 openSplash:(input:unknown)=>options.nativeActions?.openSplash?.(input)??Promise.reject(Error('desktop_action_unavailable')),
 controlCua:(input:unknown)=>call('/v1/app/integrations/cua',input),
 openComputerPermissionSettings:(input:unknown)=>options.nativeActions?.openComputerPermissionSettings?.(input)??Promise.reject(Error('desktop_action_unavailable')),
 watchDesktopChanges:(input:unknown)=>call('/v1/conversation-view/watch',input),
 toolOutput:(input:unknown)=>call('/v1/conversation-view/output',input),conversationUpdates:(input:unknown)=>call('/v1/conversation-view/updates',input),conversationHistory:(input:unknown)=>call('/v1/conversation-view/history',input),workRecords:(input:unknown)=>call('/v1/conversation-view/records',input),workRecord:(input:unknown)=>call('/v1/conversation-view/detail',input),
 memberWorkspace:(input:{botId:string;roomId:string})=>call('/v1/member-workspace?botId='+room(input.botId)+'&roomId='+room(input.roomId)),memberLibrary:(input:{botId:string;roomId:string})=>call('/v1/member-workspace/library?botId='+room(input.botId)+'&roomId='+room(input.roomId)),checkMemberWorkspace:(input:{botId:string;roomId:string})=>call('/v1/member-workspace/check?botId='+room(input.botId)+'&roomId='+room(input.roomId)),recoverMemberWorkspace:(input:{botId:string;roomId:string;expectedProfileRevision:number})=>call('/v1/member-workspace/recover',input),
 botMemory:(input:{botId:string;roomId?:string;backend?:string;layer?:number;after?:string;query?:string})=>call('/v1/bot-memory?'+new URLSearchParams(Object.entries(input).filter(([,value])=>value!==undefined).map(([key,value])=>[key,String(value)])).toString()),botMemoryDetail:(input:unknown)=>call('/v1/bot-memory/detail',input),previewBotMemory:(input:unknown)=>call('/v1/bot-memory/preview',input),changeBotMemory:(input:unknown)=>call('/v1/bot-memory/change',input),undoBotMemory:(input:unknown)=>call('/v1/bot-memory/undo',input),
 cancelAttachmentSend:(input:unknown)=>call('/v1/composer-attachments/cancel-send',input),composerAttachments:(roomId:string)=>call('/v1/composer-attachments?roomId='+room(roomId)),stageAttachment:(input:unknown)=>call('/v1/composer-attachments/upload',input),cancelAttachment:(input:unknown)=>call('/v1/composer-attachments/cancel',input),sendAttachments:(input:unknown)=>call('/v1/composer-attachments/send',input),previewMessageAttachment:(input:any)=>{if(options.nativeActions?.previewMessageAttachment)return options.nativeActions.previewMessageAttachment(input);const {variant,...value}=input;if(variant!==undefined&&!['thumbnail','full'].includes(variant))throw Error('attachment_invalid');return call('/v1/composer-attachments/preview',value);},
 requestPeerReview:({roomId,...input}:{roomId:string;toolCallId:string;expectedSha256:string;botId:string;requestId:string})=>call('/v1/teams/'+room(roomId)+'/generated-file-peer-review',input),
 artifactReview:(input:{roomId:string;toolCallId:string})=>call('/v1/teams/'+room(input.roomId)+'/generated-file-review?toolCallId='+room(input.toolCallId)),
 submitArtifactReview:(input:any)=>{const {roomId,...value}=input;return call('/v1/teams/'+room(roomId)+'/generated-file-review',value);},
 previewGeneratedFile:(input:{roomId:string;toolCallId:string})=>call('/v1/teams/'+room(input.roomId)+'/generated-file-preview?toolCallId='+room(input.toolCallId)),
 attachmentContent:(input:{roomId:string;id:string})=>call('/v1/composer-attachments/content?roomId='+room(input.roomId)+'&id='+room(input.id)),
 generatedFiles:(input:any)=>call('/v1/teams/'+room(input.roomId)+'/generated-files'+'?'+new URLSearchParams(Object.entries({cursor:input.cursor,botId:input.botId}).filter(([,value])=>value!==undefined).map(([key,value])=>[key,String(value)])).toString()),
 teamRecipeImports:()=>call('/v1/team-recipes/imports'),exportTeamRecipe:(roomId:string)=>call('/v1/team-recipes/export?roomId='+room(roomId)),previewTeamRecipe:(input:unknown)=>call('/v1/team-recipes/preview',input),importTeamRecipe:(input:unknown)=>call('/v1/team-recipes/import',input),
 businessFollowups:async(input:{roomId:string})=>{
  const path='/v1/business-followups?roomId='+room(input.roomId),seen=new Set<string>();
  let page=await call(path);
  if(!page.next)return page;
  const items=[...page.items];let limited=!!page.limited;
  while(page.next){
   if(seen.has(page.next))throw Error('followup_invalid');
   seen.add(page.next);
   page=await call(path+'&after='+room(page.next));
   items.push(...page.items);
   limited ||= !!page.limited;
  }
  return {ok:true,items,...(limited?{limited:true}:{})};
 },
 businessFollowupDue:()=>call('/v1/business-followups/due'),
 businessFollowupAdvice:(input:unknown)=>call('/v1/business-followups/advice',input),
 changeBusinessFollowup:(input:unknown)=>call('/v1/business-followups/change',input),
 stageEvidence:(input:unknown)=>call('/v1/work/stage-evidence',input),
 reviewStage:(input:unknown)=>call('/v1/work/stage-review',input),
 stopWork:(input:unknown)=>call('/v1/work/stop',input),
 workInputs:(roomId:string)=>call('/v1/work-inputs?roomId='+room(roomId)),appendWorkInput:(input:unknown)=>call('/v1/work-inputs',input),releaseWorkInput:(input:unknown)=>call('/v1/work-inputs/release',input),
 botToolScope:(input:any)=>call('/v1/bot-tool-scope?botId='+room(input.botId)+(input.roomId?'&roomId='+room(input.roomId):'')),saveBotToolScope:(input:unknown)=>call('/v1/bot-tool-scope',input),
 skillLearning:(input:any)=>call('/v1/skill-learning?botId='+room(input.botId)+(input.roomId?'&roomId='+room(input.roomId):'')),saveLearnedSkill:(input:unknown)=>call('/v1/skill-learning/save',input),undoLearnedSkill:(input:unknown)=>call('/v1/skill-learning/undo',input),dismissLearnedSkill:(input:unknown)=>call('/v1/skill-learning/dismiss',input),
 testDesktopNotification:()=>options.nativeActions?.testDesktopNotification?.()??Promise.reject(Error('notification_desktop_unavailable')),notificationSettings:()=>call('/v1/desktop-notifications/settings'),saveNotificationSettings:(input:unknown)=>call('/v1/desktop-notifications/settings',input),notificationDeliveryState:()=>options.nativeActions?.notificationDeliveryState?.()??Promise.resolve({ok:true,available:false,supported:false}),takeNotificationNavigation:()=>options.nativeActions?.takeNotificationNavigation?.()??Promise.resolve({ok:true,navigation:null}),
 dailyWatches:()=>call('/v1/assistant/daily/watches'),
 changeDailyWatch:(input:unknown)=>call('/v1/assistant/daily/watch',input),
 dailyWorkPlan:()=>call('/v1/assistant/daily/plan'),
 dailyWorkToday:()=>call('/v1/assistant/daily/today'),
 dailyWorkSources:(includeYzj:boolean)=>call('/v1/assistant/daily/sources?yzj='+(includeYzj?'1':'0')),
 chooseDailyWorkPreset:(input:unknown)=>call('/v1/assistant/daily/preset',input),
 confirmDailyWork:(input:unknown)=>call('/v1/assistant/daily/confirm',input),
 refreshDailyWork:()=>call('/v1/assistant/daily/refresh',{}),
 dailyWorkNews:(input:unknown)=>call('/v1/assistant/daily/news',input),
 snoozeDailyWork:(input:unknown)=>call('/v1/assistant/daily/snooze',input),
 dailyWorkReplyDraft:(input:unknown)=>call('/v1/assistant/daily/reply-draft',input),
 setDailyReplyAddress:(input:unknown)=>call('/v1/assistant/daily/reply-address',input),
 restoreDailyReplies:(input:unknown)=>call('/v1/assistant/daily/restore-replies',input),
 sendDailyReply:(input:unknown)=>call('/v1/assistant/daily/send-reply',input),
 setDailyAttention:(input:unknown)=>call('/v1/assistant/daily/attention',input),
 dailyWorkOriginal:(input:unknown)=>call('/v1/assistant/daily/original',input),
 assistantWorkbench:()=>call('/v1/assistant/workbench'),locateAttention:(input:unknown)=>call('/v1/assistant/workbench/locate',input),
 trialRoutine:(input:unknown)=>call('/v1/routines/trial',input),
 routines:(id:unknown)=>call('/v1/routines?roomId='+room(id)),pauseRoutine:(input:unknown)=>call('/v1/routines/pause',input),saveRoutine:(input:unknown)=>call('/v1/routines',input),removeRoutine:(input:unknown)=>call('/v1/routines/remove',input),
 botCapabilities:(input:any)=>call('/v1/bot-capabilities?botId='+room(typeof input==='string'?input:input.botId)+(input?.roomId?'&roomId='+room(input.roomId):'')),previewBotSkill:(input:unknown)=>call('/v1/bot-skill-preview',input),pinBotSkill:(input:unknown)=>call('/v1/bot-skill-pin',input),saveBotSkills:(input:unknown)=>call('/v1/bot-skills',input),botFollowups:(input:string|{botId:string;roomId:string})=>call('/v1/bot-followups?botId='+room(typeof input==='string'?input:input.botId)+(typeof input==='string'?'':'&roomId='+room(input.roomId))),cancelBotFollowup:(input:unknown)=>call('/v1/bot-followups/cancel',input),
 telegramConnector:(input:unknown)=>options.nativeActions?.telegramConnector?.(input)??Promise.reject(Error('desktop_action_unavailable')),
 githubConnector:()=>options.nativeActions?.githubConnector?.()??Promise.reject(Error('desktop_action_unavailable')),
 controlGitHubConnector:(input:unknown)=>options.nativeActions?.controlGitHubConnector?.(input)??Promise.reject(Error('desktop_action_unavailable')),
 mailConnectors:()=>call('/v1/app/mail-connectors'),controlMailConnector:(input:unknown)=>call('/v1/app/mail-connectors',input),
 enterpriseConnectors:()=>call('/v1/app/enterprise-connectors'),controlEnterpriseConnector:(input:unknown)=>call('/v1/app/enterprise-connectors',input),
 toolLifecycle:(input:unknown)=>call('/v1/app/tool-lifecycle',input),
 toolPermissions:()=>call('/v1/app/tool-permissions'),revokeToolPermission:(input:unknown)=>call('/v1/app/tool-permissions/revoke',input),
 discoverModels:(input:unknown)=>call('/v1/model-settings/discover',input),removeModel:(input:unknown)=>call('/v1/model-settings/remove',input),importMcpServers:(input:unknown)=>call('/v1/app/integrations/import-mcp',input),
 integrationSettings:()=>call('/v1/app/integrations'),saveIntegrationSettings:(input:unknown)=>call('/v1/app/integrations',input),testIntegration:(input:unknown)=>call('/v1/app/integrations/test',input),importProviderModels:(input:unknown)=>call('/v1/model-settings/import-provider',input),voiceDuplex:(input:unknown)=>call('/v1/app/voice/duplex',input),voiceStream:(input:unknown)=>call('/v1/app/voice/stream',input),transcribeAudio:(input:unknown)=>call('/v1/app/voice/transcribe',input),
 legacySharedNotice:()=>call('/v1/app/notices/legacy-shared-services'),dismissLegacySharedNotice:()=>call('/v1/app/notices/legacy-shared-services/dismiss',{}),
 plugins:()=>call('/v1/app/plugins'),previewPlugin:(input:unknown)=>call('/v1/app/plugins/preview',input),
 installPlugin:(input:unknown)=>call('/v1/app/plugins/install',input),changePlugin:(input:unknown)=>call('/v1/app/plugins/change',input),
 pluginCommands:()=>call('/v1/app/plugins/commands'),pluginDraft:(input:unknown)=>call('/v1/app/plugins/draft',input),
 spaceSettings:()=>call('/v1/app/space'),saveSpaceSettings:(input:unknown)=>call('/v1/app/space',input),
 appPreferences:()=>call('/v1/app/preferences'),saveAppPreferences:(input:unknown)=>call('/v1/app/preferences',input),appResources:()=>call('/v1/app/resources'),
 decisionModels:()=>call('/v1/decision-models'),assistantState:()=>call('/v1/assistant/state'),setAssistantProactivity:(input:unknown)=>call('/v1/assistant/proactivity',input),
 botQuestions:()=>call('/v1/bot-questions'),answerBotQuestion:(input:unknown)=>call('/v1/bot-questions/answer',input),
 toolApprovals:()=>call('/v1/tool-approvals'),decideToolApproval:(input:unknown)=>call('/v1/tool-approvals/decide',input),
 conversationData:(id:unknown)=>call(`/v1/teams/${room(id)}/shared`),
 saveShared:(input:any)=>{const{roomId,...value}=input;return call(`/v1/teams/${room(roomId)}/shared`,value);},
 messageState:(input:any)=>{const{roomId,...value}=input;return call(`/v1/teams/${room(roomId)}/message-state`,value);},
 conversationMessage:(input:any)=>call(`/v1/teams/${room(input.roomId)}/message?messageId=${room(input.messageId)}`),
 searchConversation:(input:any)=>call(`/v1/teams/${room(input.roomId)}/search?query=${encodeURIComponent(typeof input.query==='string'?input.query:'')}${input.before!==undefined?'&before='+encodeURIComponent(input.before):''}`),
 importLibrary:(input:any)=>{const{roomId,...value}=input;return call(`/v1/teams/${room(roomId)}/library-import`,value);},
 previewLibrary:(input:any)=>call(`/v1/teams/${room(input.roomId)}/library-file?fileId=${room(input.fileId)}`),
 removeLibrary:(input:any)=>{const{roomId,...value}=input;return call(`/v1/teams/${room(roomId)}/library-remove`,value);},
 computer:(id:unknown)=>call(`/v1/teams/${room(id)}/computer`),usage:(id:unknown)=>call(`/v1/teams/${room(id)}/usage`),
 regenerate:(input:any)=>{const{roomId,...value}=input;return call(`/v1/teams/${room(roomId)}/regenerate`,value);},
 newConversation:(input:unknown)=>call('/v1/conversations/new',input),
 ...Object.fromEntries(['obsidianVault','controlObsidianVault','copyMobileInvitation','openWebLink','openGrokBotDraft','pasteAttachments','openMemberWorkspace','openCodexWorkspace','voiceOptions','previewVoice','openGeneratedFile','openMessageHtml','prepareHtmlPreview','downloadArtifact','openArtifactFolder','openLibrary','readAloud','stopSpeech','speechStatus','exportConversation','chooseWorkspace','openSettingsLocation','updateStatus','checkForUpdates','downloadUpdate','installUpdate','openKTeamReleases'].map(name=>[name,(input?:unknown)=>{if(!options.nativeActions?.[name])throw Object.assign(Error('desktop_action_unavailable'),{code:'desktop_action_unavailable'});return options.nativeActions[name]!(input);}])) as any,
 builtinAgent:(id?:unknown)=>call('/v1/builtin-agent'+(id?'?modelId='+room(id):'')),probeBuiltinAgent:(input:unknown)=>call('/v1/builtin-agent/probe',input),
 localAgents:()=>call('/v1/local-agents'),probeLocalAgent:(input:unknown)=>call('/v1/local-agents/probe',input),localAgentProbe:(id:unknown)=>call(`/v1/local-agents/${room(id)}/probe`),bindLocalAgent:(input:unknown)=>call('/v1/local-agents/bind',input),createLocalBot:(input:unknown)=>call('/v1/local-agents/create',input),saveBot:(input:unknown)=>call('/v1/bot-profile',input),ensureAssistant:()=>call('/v1/onboarding/ensure',{}),onboarding:()=>call('/v1/onboarding'),saveOnboarding:(input:unknown)=>call('/v1/onboarding',input),createFirstBot:(input:unknown)=>call('/v1/onboarding/create',input),finishOnboarding:(input:unknown)=>call('/v1/onboarding/finish',input),
 agentConnections:()=>call('/v1/agent-links'),inviteAgent:async(input:unknown)=>invitation(await call('/v1/agent-links',input)),agentInvitation:async(id:unknown)=>invitation(await call(`/v1/agent-links/${room(id)}/status`)),approveAgent:(input:any)=>call(`/v1/agent-links/${room(input.id)}/approve`,{expectedHash:input.expectedHash}),revokeAgent:(id:unknown)=>call(`/v1/agent-links/${room(id)}/revoke`,{}),useSystemAgent:(input:unknown)=>call('/v1/bot-source',input),editGroup:(input:any)=>{const{roomId,...value}=input;return call(`/v1/teams/${room(roomId)}/edit`,value);},
 resumeCreation:(input:any)=>call('/v1/creations/resume',{id:text(input.id)}),inbox:()=>call('/v1/inbox'),statusBoard:()=>call('/v1/status-board'),refreshStatusBoard:()=>call('/v1/status-board',{}),changeInbox:(input:unknown)=>call('/v1/inbox/change',input),bootstrap:()=>call('/v1/bootstrap',{}),direct:(input:any)=>call('/v1/direct',{botId:text(input.botId)}),proposals:(id:unknown)=>call(`/v1/teams/${room(id)}/proposals`),acceptProposal:(input:unknown)=>call('/v1/proposals/accept',input),
 reconnectServices:()=>call('/v1/services/ensure',{}),
 localDiscovery:()=>call('/v1/app/local-discovery'),
 testLocalModel:(input:unknown)=>call('/v1/model-settings/test-local',input),
 modelSettings:()=>call('/v1/model-settings'),importXiaokModels:(input:unknown)=>call('/v1/model-settings/import-xiaok',input),saveModel:(input:unknown)=>call('/v1/model-settings/model',input),setCredentialStorage:(input:unknown)=>call('/v1/model-settings/storage',input),saveDecisionModels:(input:unknown)=>call('/v1/model-settings/decision',input),
 conversationAction:(input:any)=>{const{roomId,...value}=input;return call(`/v1/teams/${room(roomId)}/sidebar`,value);},
 pinConversation:(input:any)=>call(`/v1/teams/${room(input.roomId)}/sidebar`,{pinned:input.pinned}),
 peerExchanges:(input:any)=>call(`/v1/teams/${room(input.roomId)}/peer-exchanges`,{originIds:input.originIds}),peerExchangeMessages:(input:any)=>call(`/v1/teams/${room(input.roomId)}/peer-exchanges/${room(input.exchangeId)}`),status:()=>call('/v1/status'),bots:()=>call('/v1/bots'),teams:()=>call('/v1/teams'),models:()=>call('/v1/models'),runtimes:()=>call('/v1/runtimes'),
 createBot:(input:unknown)=>call('/v1/bot-create',input),createTeam:(input:unknown)=>call('/v1/teams',input),
 messageReference:(input:unknown)=>call('/v1/message-reference',input),
 send:(input:any)=>call('/v1/messages',messageEnvelope(input)),
 codexModelSettings:(botId:string)=>call('/v1/codex/model-settings?botId='+room(botId)),
 saveCodexModelSettings:(input:unknown)=>call('/v1/codex/model-settings',input),
 codexWriteGrant:(botId:string)=>call('/v1/codex/write-grant?botId='+room(botId)),
 saveCodexWriteGrant:(input:unknown)=>call('/v1/codex/write-grant',input),
 approveCodexWorkspace:(input:unknown)=>call('/v1/codex/workspace/approve',input),
 dispatchCodex:(input:any)=>call('/v1/codex/dispatch',{envelope:messageEnvelope({...input,mentions:['agent://kteam.local/'+room(input.botId)]}),botId:input.botId,allowWrite:input.allowWrite,expectedGrantRevision:input.expectedGrantRevision,isolatedWorkspace:input.isolatedWorkspace,previousJobId:input.previousJobId}),
 messages:(input:any)=>{const after=input.after??0,limit=input.limit??100,before=input.before;if(!Number.isSafeInteger(after)||after<0||!Number.isInteger(limit)||limit<1||limit>100||(before!==undefined&&(!Number.isSafeInteger(before)||before<1)))throw Error('invalid_pagination');return call(`/v1/teams/${room(input.roomId)}/messages?after=${after}&limit=${limit}${before!==undefined?'&before='+before:''}${input.tail===true?'&tail=true':''}`);},
 settings:(id:unknown)=>call(`/v1/teams/${room(id)}/settings`),work:(id:unknown)=>call(`/v1/teams/${room(id)}/work`),
 reconcile:(id:unknown)=>call(`/v1/teams/${room(id)}/reconcile`,{}),
 recoverWork:(input:any)=>call(`/v1/teams/${room(input.roomId)}/recover`,{jobId:text(input.jobId),requestId:text(input.requestId)}),
 teamRoles:(id:unknown)=>call(`/v1/teams/${room(id)}/roles`),ensureTeamRoles:(input:any)=>call(`/v1/teams/${room(input.roomId)}/roles`,{action:'ensure',...(input.force===true?{force:true}:{})}),assignTeamCoordinator:(input:any)=>call(`/v1/teams/${room(input.roomId)}/roles`,{action:'assign',coordinatorBotId:text(input.coordinatorBotId),expectedRevision:input.expectedRevision,requestId:text(input.requestId)}),
 pauseAll:()=>call('/v1/work/pause-all',{}),resumeAll:()=>call('/v1/work/resume-all',{}),
 pause:(id:unknown)=>call(`/v1/teams/${room(id)}/pause`,{}),resume:(id:unknown)=>call(`/v1/teams/${room(id)}/resume`,{}),
 seen:(input:any)=>call(`/v1/teams/${room(input.roomId)}/seen`,{sequences:input.sequences,...(input.responseScope?{responseScope:input.responseScope}:{})}),review:(input:any)=>call(`/v1/teams/${room(input.roomId)}/review`,{taskRef:input.taskRef,decision:input.decision}),
};}
export async function dispatchDesktop(api:ReturnType<typeof createDesktopAPI>,method:unknown,args:unknown){
 if(typeof method!=='string'||!Object.hasOwn(api,method)||!Array.isArray(args)||args.length>1)throw Error('desktop_method_forbidden');
 return Reflect.apply((api as any)[method],undefined,args);
}
export function trustedFrame(senderFrame:unknown,mainFrame:unknown){return !!senderFrame&&senderFrame===mainFrame;}
