import type {FollowupList,FollowupWrite,FollowupResponse} from '../../../src/protocol/business-followup';
import type {PointAskSettings,PointPermission,PointShortcutChange} from '../../point-shortcut';
import type {CodexModelView} from '../../../src/service/codex-model-settings';
import type {TeamRolesState} from '../../../src/service/team-roles';
import type {GitHubCommand, GitHubReadResult, GitHubView, GitHubWriteReceipt} from '../../../src/service/github/contract';
import {macPersonalErrors} from '../../../src/service/mac-personal-contract';
import {imessageErrors, type IMessageView} from '../../../src/service/imessage/contract';
import type {SpaceSettings} from '../../../src/service/kteam-space';
import type {MacPersonalView} from './mac-personal-settings';
import type {DailyPresetSelection} from '../../../src/protocol/assistant-daily-types';
import type {PluginCommandChoice,PluginManifest,PluginPreview,PluginRegistryView} from '../../../src/protocol/plugins';
import type {SplashOpenInput,SplashOpenResult} from '../../splash-input';
import type {MemberPresetSetup} from '../../../src/protocol/member-presets';
import type {ArtifactReviewDecision,ArtifactReviewNote,ArtifactReviewView} from '../../../src/protocol/artifact-review';
export interface Bot {directoryMember?:boolean;isAssistant?:boolean;id:string;name:string;binding?:{modelId:string;model:string;kind:string;revision:number}|null;connection?:any;description?:string;instructions?:string;profile?:any}
export const isCodexMember = (bot: Bot) => bot.binding?.kind==='local-native'&&bot.binding.modelId==='local-agent:codex';
export interface AgentConnectionSummary {id:string;name:string;driver:string;status:string;receiving?:boolean}
export interface CodexGrantView {supported:boolean;grant:{path:string|null;revision:number}}
export interface Room {revision?:number;sidebarRevision?:number;manualUnread?:boolean;unread?:boolean;lastMessage?:{messageId:string;roomSequence:number;text:string;sender:{kind:string;logicalAgentId?:string};createdAt?:string}|null;pinnedAt?:string|null;memberAgentIds?:string[];botId?:string;roomId:string;title:string;description?:string;kind?:'assistant'|'direct'|'group'|'peer'}
import type {InlineConversationCard} from '../../../src/protocol/inline-card';
import type {AssistantDailyCard,DailyAttentionAction,DailyAttentionState,DailyReplyAction,DailyReplyReceipt,DailyAddressAction,DailyQuickReply} from '../../../src/protocol/assistant-daily-card';
export interface Message {mentions?:string[];introductionSuggestions?:string[];inlineCard?:InlineConversationCard;assistantDailyCard?:AssistantDailyCard;messageId:string;roomId?:string;sender:{kind:string;userId?:string;logicalAgentId?:string};text?:string;roomSequence:number;createdAt?:string;workRef?:string;workRecordAvailable?:boolean;sourceRef?:any;replyToMessageId?:string;artifactReplyMessageId?:string}
import type {AssistPreferences,AssistRequest,AssistView} from '../../../src/protocol/screen-assist';
import type {AssistWriteRequest,AssistWriteResult} from '../../../src/protocol/assist-write';
export interface KTeamAPI {
 openVoiceAssist?(roomId?:string):Promise<{ok:boolean;code?:string}>;
 assistVisible?(visible:boolean):void;
 mainMicrophone?(token?:string):Promise<string|undefined>;
 assistPreferences(input?:Omit<AssistPreferences,'ok'|'revision'>&{expectedRevision:number}):Promise<AssistPreferences>;
 screenAssist(input:AssistRequest):Promise<AssistView>;
 assistWrite(input:AssistWriteRequest):Promise<AssistWriteResult>;
 businessFollowupDue():Promise<import('../../../src/protocol/business-followup').FollowupDue>;
 businessFollowups(input:{roomId:string}):Promise<FollowupList>;
 changeBusinessFollowup(input:FollowupWrite):Promise<FollowupResponse>;
 businessFollowupAdvice(input:{roomId:string;messageId:string;expectedRevision:number;index:number}):Promise<{ok:true;advice:{suggestion:string;tradeoff:string;draft:string}}>;
 pointAskSettings():Promise<PointAskSettings>;
 savePointAskSettings(input:PointShortcutChange):Promise<PointAskSettings>;
 openPointAskPermission(input:{permission:PointPermission}):Promise<{ok:true}>;
 onPointAskSettingsChanged?:(listener:()=>void)=>()=>void;
 macPersonalSettings():Promise<MacPersonalView>;controlMacPersonal(input:unknown):Promise<MacPersonalView>;
 imessageSettings():Promise<IMessageView>;controlIMessage(input:unknown):Promise<IMessageView>;
 sharedGroupSettings():Promise<any>;changeSharedGroupSettings(input:unknown):Promise<any>;sharedGroupClient(input:unknown):Promise<any>;
 mobileSettings():Promise<any>;changeMobileSettings(input:any):Promise<any>;
 workFacts():Promise<any>;locateWorkFact(input:{id:string;roomId:string;version:string}):Promise<any>;
 projectReview(roomId:string):Promise<any>;changeProjectReview(input:any):Promise<any>;
 teamWorkspace(roomId:string):Promise<any>;saveTeamWorkspace(input:any):Promise<any>;
 groupMembers(roomId:string):Promise<any>;changeGroupMembers(input:any):Promise<any>;
 copyMobileInvitation(input:{link:string}):Promise<{ok:true}>;
 openWebLink(input:{url:string}):Promise<{ok:true}>;
 openGrokBotDraft(input:{target?:string;text:string}):Promise<{ok:true}>;
 openSplash(input:SplashOpenInput):Promise<SplashOpenResult>;
 controlCua(input:any):Promise<any>;openComputerPermissionSettings(input:{permission:string}):Promise<any>;
 ensureAssistant():Promise<any>;
 pasteAttachments(input:{roomId:string;allowFiles?:boolean}):Promise<{ok:boolean;count:number;directories?:string[];duplicates?:string[]}>;
 toolOutput(input:{roomId:string;jobId:string;eventId:string;offset?:number}):Promise<any>;
 watchDesktopChanges(input:{cursor?:string}):Promise<{cursor:string;changed:boolean;upstreamChanged:boolean}>;
 conversationUpdates(input:{roomId:string;cursor?:string;resumeAfter?:number;tail?:boolean;messageIds?:string[];dailyCardIds?:string[];sequences?:number[];force?:boolean}):Promise<any>;conversationHistory(input:{roomId:string;after?:number;before?:number;tail?:boolean}):Promise<any>;workRecords(input:{roomId:string;before?:number}):Promise<any>;workRecord(input:{roomId:string;jobId?:string;messageId?:string;eventId?:string;part?:'summary'|'draft'|'cards'}):Promise<any>;
 memberWorkspace(input:{botId:string;roomId:string}):Promise<any>;memberLibrary(input:{botId:string;roomId:string}):Promise<any>;checkMemberWorkspace(input:{botId:string;roomId:string}):Promise<any>;recoverMemberWorkspace(input:{botId:string;roomId:string;expectedProfileRevision:number}):Promise<any>;openMemberWorkspace(input:{botId:string;roomId:string;expectedProfileRevision:number}):Promise<any>;
 botMemory(input:any):Promise<any>;botMemoryDetail(input:any):Promise<any>;previewBotMemory(input:any):Promise<any>;changeBotMemory(input:any):Promise<any>;undoBotMemory(input:any):Promise<any>;
 cancelAttachmentSend(input:any):Promise<any>;composerAttachments(roomId:string):Promise<any>;stageAttachment(input:any):Promise<any>;cancelAttachment(input:any):Promise<any>;sendAttachments(input:any):Promise<any>;previewMessageAttachment(input:{roomId:string;messageId:string;fileId:string;variant?:'thumbnail'|'full'}):Promise<any>;attachmentContent(input:{roomId:string;id:string}):Promise<any>;
 generatedFiles(input:{roomId:string;cursor?:string;botId?:string}):Promise<any>;
 teamRecipeImports():Promise<any>;exportTeamRecipe(roomId:string):Promise<any>;previewTeamRecipe(input:any):Promise<any>;importTeamRecipe(input:any):Promise<any>;
 stageEvidence(input:unknown):Promise<{text:string}>;
 reviewStage(input:unknown):Promise<any>;
 stopWork(input:{roomId:string;jobId:string}):Promise<any>;
 workInputs(roomId:string):Promise<any>;appendWorkInput(input:any):Promise<any>;releaseWorkInput(input:any):Promise<any>;
 botToolScope(input:{botId:string;roomId?:string}):Promise<any>;saveBotToolScope(input:any):Promise<any>;
 testDesktopNotification():Promise<any>;notificationSettings():Promise<any>;saveNotificationSettings(input:any):Promise<any>;notificationDeliveryState():Promise<any>;takeNotificationNavigation():Promise<any>;onNotificationOpen?:(listener:()=>void)=>()=>void;
 dailyWatches():Promise<{items:import('../../../src/protocol/assistant-watch').WatchItem[]}>;
 changeDailyWatch(input:import('../../../src/protocol/assistant-watch').WatchCommand):Promise<{items:import('../../../src/protocol/assistant-watch').WatchItem[]}>;
 dailyWorkPlan():Promise<any>;
 dailyWorkToday():Promise<any>;
 dailyWorkSources(includeYzj:boolean):Promise<any>;
 chooseDailyWorkPreset(input:DailyPresetSelection):Promise<any>;
 confirmDailyWork(input:unknown):Promise<any>;
 refreshDailyWork():Promise<any>;
 dailyWorkNews(input:{topic:string}):Promise<any>;
 snoozeDailyWork(input:{id:string}):Promise<any>;
 dailyWorkReplyDraft(input:{id:string;allowModel:true}):Promise<{text:string}>;
 setDailyReplyAddress(input:DailyAddressAction):Promise<{reply:DailyQuickReply;conflict:boolean}>;
 restoreDailyReplies(input:{messageId:string}):Promise<{replies:Record<string,DailyQuickReply>}>;
 sendDailyReply(input:DailyReplyAction):Promise<DailyReplyReceipt>;
 setDailyAttention(input:DailyAttentionAction):Promise<{state:DailyAttentionState;conflict?:boolean}>;
 dailyWorkOriginal(input:{id:string}|{messageId:string;itemId:string}):Promise<any>;
 assistantWorkbench():Promise<any>;locateAttention(input:{id:string;expectedRevision:number;expectedHash?:string}):Promise<any>;
 trialRoutine(input:{roomId:string;id:string;expectedRevision:number;requestId:string}&import('../../../src/protocol/routine-execution').RoutineTrialAction):Promise<{jobId:string;reused:boolean;waiting?:boolean}>;
 pauseRoutine(input:{roomId:string;id:string;expectedRevision:number}):Promise<any>;routines(roomId:string):Promise<any>;saveRoutine(input:any):Promise<any>;removeRoutine(input:{roomId:string;id:string;expectedRevision:number}):Promise<any>;
 teamRoles(roomId:string):Promise<{roles:TeamRolesState|null}>;ensureTeamRoles(input:{roomId:string;force?:boolean}):Promise<any>;assignTeamCoordinator(input:{roomId:string;coordinatorBotId:string;expectedRevision:number;requestId:string}):Promise<{roles:TeamRolesState}>;
 skillLearning(input:{botId:string;roomId?:string}):Promise<any>;saveLearnedSkill(input:any):Promise<any>;undoLearnedSkill(input:any):Promise<any>;dismissLearnedSkill(input:any):Promise<any>;
 botCapabilities(input:string|{botId:string;roomId:string}):Promise<any>;previewBotSkill(input:any):Promise<any>;pinBotSkill(input:any):Promise<any>;saveBotSkills(input:{botId:string;expectedRevision:number;disabledSkills:string[]}):Promise<any>;botFollowups(input:string|{botId:string;roomId:string}):Promise<any>;cancelBotFollowup(input:{botId:string;id:string;expectedRevision:number}):Promise<any>;
 recoverWork(input:{roomId:string;jobId:string;requestId:string}):Promise<any>;
 requestPeerReview(input:{roomId:string;toolCallId:string;expectedSha256:string;botId:string;requestId:string}):Promise<{messageId:string;jobId?:string}>;
 artifactReview(input:{roomId:string;toolCallId:string}):Promise<ArtifactReviewView>;
 submitArtifactReview(input:{roomId:string;toolCallId:string;expectedSha256:string;action:ArtifactReviewDecision['action'];notes:ArtifactReviewNote[]}):Promise<{ok:true;decision:ArtifactReviewDecision}>;
 previewGeneratedFile(input:{roomId:string;toolCallId:string}):Promise<{ok:true;name:string;bytes:number;kind:string;content:string;mediaType?:string;reason?:string}>;
 prepareHtmlPreview(input:ArtifactDownloadIdentity):Promise<{ok:true;url:string;name:string;bytes:number}>;
 openMessageHtml(input:{roomId:string;messageId:string;htmlIndex:number}):Promise<{ok:true}>;
 downloadArtifact(input:ArtifactDownloadIdentity):Promise<{ok:true;cancelled:boolean}>;
 openArtifactFolder(input:ArtifactDownloadIdentity):Promise<{ok:true}>;
 openGeneratedFile(input:{roomId:string;toolCallId:string;target?:'browser'|'system'}):Promise<any>;
 conversationAction(input:any):Promise<any>;
 telegramConnector:(input:unknown)=>Promise<import('../../../src/service/telegram/telegram-connector.js').TelegramStatus|{ok:true;outcome:'cancelled'|'accepted';messageId?:number}>;
 githubConnector:()=>Promise<GitHubView>;
 controlGitHubConnector:(input:GitHubCommand)=>Promise<GitHubView | {result:GitHubReadResult} | {receipt:GitHubWriteReceipt}>;
 obsidianVault():Promise<import('../../../src/service/obsidian-vault').VaultView>;
 controlObsidianVault(input:import('../../../src/service/obsidian-vault').VaultControl):Promise<import('./obsidian-connector').VaultResponse>;
 mailConnectors:()=>Promise<any>;controlMailConnector:(input:unknown)=>Promise<any>;
 enterpriseConnectors():Promise<any>;controlEnterpriseConnector(input:any):Promise<any>;
 toolPermissions():Promise<any>;revokeToolPermission(input:{id:string}):Promise<any>;
 testLocalModel(input:{modelId:string;expectedRevision:string}):Promise<{ok:true;elapsedMs:number}>;
 discoverModels(input:any):Promise<any>;removeModel(input:any):Promise<any>;importMcpServers(input:any):Promise<any>;
 integrationSettings():Promise<any>;saveIntegrationSettings(input:any):Promise<any>;testIntegration(input:any):Promise<any>;importProviderModels(input:any):Promise<any>;voiceOptions():Promise<any>;previewVoice():Promise<any>;voiceDuplex(input:{action:'start';expectedRevision:string;roomId:string;botId:string}|{action:'audio';id:string;sequence:number;pcm:string;muted:boolean}|{action:'end';id:string}):Promise<{id:string;audio:string;user:string;reply:string;interrupt:number}>;
 voiceStream(input:{action:'start';expectedRevision:string}|{action:'audio'|'finish';id:string;sequence:number;pcm:string}|{action:'cancel';id:string}):Promise<{id:string;text:string}>;transcribeAudio(input:any):Promise<any>;
 legacySharedNotice():Promise<{ok:true;show:boolean}>;dismissLegacySharedNotice():Promise<{ok:true;show:boolean}>;
 plugins():Promise<PluginRegistryView>;
 previewPlugin(input:{manifest:unknown}):Promise<PluginPreview>;
 installPlugin(input:{manifest:PluginManifest;expectedRevision:number;expectedDigest:string}):Promise<PluginRegistryView>;
 changePlugin(input:{id:string;action:'enable'|'disable'|'remove';expectedRevision:number}):Promise<PluginRegistryView>;
 pluginCommands():Promise<{ok:true;commands:PluginCommandChoice[]}>;
 pluginDraft(input:{pluginId:string;commandId:string;revision:number}):Promise<{ok:true;draft:string}>;
 spaceSettings():Promise<{ok:true;space:SpaceSettings}>;
 saveSpaceSettings(input:{path:string;expectedRevision:number}):Promise<{ok:true;space:SpaceSettings}>;
 appPreferences():Promise<any>;saveAppPreferences(input:any):Promise<any>;appResources():Promise<any>;openSettingsLocation(input:any):Promise<any>;updateStatus():Promise<any>;checkForUpdates():Promise<any>;downloadUpdate():Promise<any>;installUpdate():Promise<any>;openKTeamReleases():Promise<any>;
 reconnectServices():Promise<any>;localDiscovery():Promise<import('../../../src/service/local-discovery.js').LocalDiscoveryCatalog>;modelSettings():Promise<any>;importXiaokModels(input:any):Promise<any>;saveModel(input:any):Promise<any>;setCredentialStorage(input:any):Promise<any>;saveDecisionModels(input:any):Promise<any>;
 pinConversation(input:{roomId:string;pinned:boolean}):Promise<{ok:boolean;pinnedAt:string|null}>;
 peerExchanges(input:{roomId:string;originIds:string[]}):Promise<{exchanges:import('../../../src/service/peer-exchanges').PeerExchange[]}>;peerExchangeMessages(input:{roomId:string;exchangeId:string}):Promise<any>;
 decisionModels():Promise<any>;assistantState():Promise<any>;setAssistantProactivity(input:{enabled:boolean}):Promise<any>;
 botQuestions():Promise<any>;answerBotQuestion(input:any):Promise<any>;
 toolApprovals():Promise<any>;decideToolApproval(input:any):Promise<any>;
 conversationData(input?:any):Promise<any>;
 saveShared(input?:any):Promise<any>;
 messageState(input?:any):Promise<any>;
 conversationMessage(input?:any):Promise<any>;
 searchConversation(input?:any):Promise<any>;
 importLibrary(input?:any):Promise<any>;
 previewLibrary(input?:any):Promise<any>;
 removeLibrary(input?:any):Promise<any>;
 computer(input?:any):Promise<any>;
 usage(input?:any):Promise<any>;
 regenerate(input?:any):Promise<any>;
 newConversation(input?:any):Promise<any>;
 openLibrary(input?:any):Promise<any>;
 readAloud(input?:any):Promise<any>;
 stopSpeech(input?:any):Promise<any>;
 speechStatus(input?:any):Promise<any>;
 exportConversation(input?:any):Promise<any>;
 codexModelSettings(botId:string):Promise<CodexModelView>;
 saveCodexModelSettings(input:{botId:string;model:string|null;effort:string|null;bindingRevision:number;expectedRevision:number}):Promise<CodexModelView>;
 codexWriteGrant(botId:string):Promise<CodexGrantView>;
 saveCodexWriteGrant(input:{botId:string;path:string|null;expectedRevision:number}):Promise<CodexGrantView>;
 dispatchCodex(input:{roomId:string;botId:string;text:string;id:string;allowWrite:boolean;expectedGrantRevision?:number;replyToMessageId?:string;isolatedWorkspace?:boolean;previousJobId?:string}):Promise<{messageId:string}>;
 approveCodexWorkspace(input:{roomId:string;jobId:string;id:string}):Promise<{messageId:string}>;
 openCodexWorkspace(input:{roomId:string;jobId:string}):Promise<{ok:boolean}>;
 chooseWorkspace(input?:any):Promise<any>;

 builtinAgent(modelId?:string):Promise<any>;probeBuiltinAgent(input:{modelId:string}):Promise<any>;
 localAgents():Promise<any>;probeLocalAgent(input:any):Promise<any>;localAgentProbe(driver:string):Promise<any>;bindLocalAgent(input:any):Promise<any>;createLocalBot(input:{name:string;driver:string;requestId:string;setup?:MemberPresetSetup}):Promise<any>;saveBot(input:any):Promise<any>;onboarding():Promise<any>;saveOnboarding(input:any):Promise<any>;createFirstBot(input:any):Promise<any>;finishOnboarding(input:any):Promise<any>;agentConnections():Promise<{connections:AgentConnectionSummary[]}>;inviteAgent(input:any):Promise<any>;agentInvitation(id:string):Promise<any>;approveAgent(input:any):Promise<any>;revokeAgent(id:string):Promise<any>;useSystemAgent(input:any):Promise<any>;editGroup(input:any):Promise<any>;
 resumeCreation(input:{id:string}):Promise<any>;inbox():Promise<any>;statusBoard():Promise<import('../../../src/protocol/status-board').StatusBoardSnapshot|{neverRan:true}>;refreshStatusBoard():Promise<import('../../../src/protocol/status-board').StatusBoardSnapshot>;changeInbox(input:import('../../../src/protocol/inbox').InboxChange):Promise<any>;bootstrap():Promise<{roomId:string;botId:string}>;direct(input:{botId:string}):Promise<{roomId:string}>;proposals(roomId:string):Promise<any>;acceptProposal(input:{roomId:string;proposalId:string;expectedHash:string}):Promise<{roomId:string}>;
 status():Promise<any>;bots():Promise<{bots:Bot[]}>;teams():Promise<{rooms:Room[]}>;models():Promise<any>;runtimes():Promise<any>;
 createBot(input:{name:string;modelId:string;requestId:string;expectedFingerprint?:string;setup?:MemberPresetSetup}):Promise<any>;
 createTeam(input:{title:string;goal?:string;memberAgentIds:string[];requestId:string}):Promise<any>;
 messageReference(input:{roomId:string;sourceRoomId:string;messageId:string}):Promise<{reference:import('../../../src/protocol/message-reference').MessageReference}>;
 send(input:{roomId:string;text:string;id:string;replyToMessageId?:string;mentions?:string[]}):Promise<any>;
 messages(input:{roomId:string;after?:number;before?:number;tail?:boolean;limit?:number}):Promise<{messages:Message[];hasMoreBefore?:boolean;nextSequence?:number;previousSequence?:number}>;
 settings(roomId:string):Promise<any>;work(roomId:string):Promise<any>;pauseAll():Promise<any>;resumeAll():Promise<any>;pause(roomId:string):Promise<any>;resume(roomId:string):Promise<any>;
 seen(input:{roomId:string;sequences:number[];responseScope?:'requested'}):Promise<any>;review(input:{roomId:string;taskRef:string;decision:'pass'|'rework'}):Promise<any>;
 reconcile(roomId:string):Promise<any>;
}
declare global{interface Window{kteam?:KTeamAPI}}
async function dev(method:string,args:unknown[]){
 const response=await fetch('/__kteam_rpc',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({method,args})});
 const result=await response.json();if(!response.ok||result.ok===false)throw new Error(result.code??'服务请求失败');return result;
}
export const api:KTeamAPI=window.kteam??new Proxy({} as KTeamAPI,{get:(_target,key:string)=>(...args:unknown[])=>dev(key,args)});
const reasons:Record<string,string>={
 voice_panel_busy:'请先结束窗口协作或正在进行的录音。',
 space_path_invalid:'请选择单独的工作资料目录。',
 space_unavailable:'KTeam Space 当前不可用，请检查目录或存储设备。',member_workspace_unavailable:'工作目录暂不可用。可以核对原因后再恢复。',workspace_changed:'工作目录已变成链接或不是普通文件夹，不会自动改写。',handoff_interrupted:'交接没有可核对的恢复标记，已标成中断，不会自动重派。',
 space_directory_changed:'工作目录已变化，请核对目录后再试。',
 space_settings_changed:'默认目录已在其他窗口更新，请重新读取后保存。',
 obsidian_denied:'当前没有这篇 Obsidian 笔记的授权。',
 obsidian_invalid_input:'请核对笔记路径和正文。正文最大为 128 KB。',
 obsidian_invalid_path:'请选择仓库中的普通 Markdown 文件，并使用仓库内的相对路径。',
 obsidian_vault_changed:'仓库或授权已变化，请刷新设置或重新选择目录。',
 obsidian_note_changed:'笔记已变化，请重新打开并核对后再提交。',
 obsidian_note_missing:'笔记已移走或删除，请刷新列表。',
 obsidian_note_limit:'笔记超过 128 KB。',
 obsidian_busy:'请先完成当前的 Obsidian 操作。',
 obsidian_storage:'本机安全存储不可用，无法保存 Obsidian 授权。',
 obsidian_write_unknown:'写入结果待核对。请先检查仓库中的文件，再决定是否重新提交。',
 obsidian_read_unavailable:'本机 Obsidian 笔记暂时无法读取。',
 ...macPersonalErrors,
 ...imessageErrors,
 plugin_manifest_version:'此插件需要受支持的清单版本。',
 plugin_preview_changed:'清单内容已变化，请重新预览。',
 plugin_changed:'插件状态已变化，请刷新后重试。',
 plugin_version_not_newer:'请使用高于已安装版本的插件版本号。',
 plugin_command_duplicate:'插件清单中有重复的命令 ID。',
 invalid_plugin_draft:'插件草稿必须是普通文本，且不能以斜杠开头。',
 plugin_limit:'插件数量或本地清单总大小已达到上限。',
 plugin_not_found:'这个插件或命令已移除。',
 splash_title_invalid:'请输入 1 至 100 字的空间名称。',
 splash_create_limited:'本机空间创建受限，请用 /space 打开工作台查看配额。',
 splash_create_rejected:'这次创建被本机工作台拒绝，请核对空间名称后重试。',
 splash_create_unknown:'创建结果待核对。请先用 /space 查看已有空间，或再次发送同名命令。',
 splash_created_open_failed:'空间已创建，浏览器打开失败。可重新发送同名命令打开。',
 codex_workspace_approval_required:'这项工作等待独立工作区写入授权',
 codex_workspace_approval_invalid:'原任务或工作目录已变更，请重新发起任务',
 codex_workspace_already_approved:'该任务已获授权，请查看后续执行',
 codex_workspace_git_failed:'无法读取或建立任务的 Git 工作区，请检查仓库状态',
 codex_workspace_repo_required:'隔离任务需要一个已有提交的 Git 仓库根目录',
 codex_workspace_changed:'原工作区、分支或授权已变化，请查看执行记录',
 codex_workspace_dirty:'原工作区有未提交修改，请打开核对后再继续',
 codex_workspace_result_unknown:'工作区创建结果待核对，请查看执行记录',
 codex_workspace_continuation_invalid:'原任务或写入授权已变化，请核对后再继续',
 codex_workspace_already_continued:'这个任务已经提交了续作，请查看后续执行',
 codex_workspace_open_failed:'无法打开任务工作区',
 codex_write_grant_required:'该成员尚未获得目录写入授权',
 codex_task_write_required:'本任务尚未获准修改文件',
 codex_write_grant_changed:'成员目录授权已变更，请核对后重新派工',
 codex_write_directory_invalid:'无法使用这个目录，请选择有效的项目父目录',
 codex_write_target_outside:'成员工作目录超出了已授权范围',
 codex_write_sandbox_denied:'Codex 报告文件操作受限，请核对实际目标是否超出授权范围',
 codex_dispatch_member_unavailable:'执行成员已变更或不在当前群组',
 codex_dispatch_conflict:'派工提交已变化，请先核对原任务',
 codex_model_changed:'成员或模型设置已变更，请重新加载',
 codex_model_invalid:'请填写有效的 Codex 模型 ID',
 codex_effort_invalid:'这个模型不支持所选的推理强度，请重新选择',
 codex_member_required:'请选择已绑定本机 Codex 的成员',
 native_codex_write_sandbox_unavailable:'这台电脑尚不支持受限的 Codex 写入任务',
 native_codex_login_unavailable:'无法安全使用本机 Codex 登录，请检查 Codex 的登录状态',
 native_model_unsupported:'当前 Codex 账号不支持所选模型，请选择其他模型',
 native_codex_config_unavailable:'无法读取本机 Codex 配置',
 native_codex_provider_unsupported:'本机 Codex 的模型配置无法用于受限任务',

 tool_command_changed:'命令或本地脚本内容已有变化，请重新确认',attachment_image_invalid:'这张图片暂时无法解码，请检查原文件',web_link_invalid:'此链接无法作为网页打开',inbox_changed:'收件箱记录已有变化，请刷新后重试',inbox_client_forbidden:'请在 KTeam 收件箱内操作',inbox_invalid:'收件箱操作无效，请刷新后重试',
 agent_link_windows_unsupported:'当前服务暂不能链接这个本机 Agent，请检查服务版本与检测结果',
 host_operation_unknown:'请求结果待核对，请先核对原记录',
 clipboard_read_failed:'无法读取剪贴板中的文件或目录，请重新复制后粘贴',clipboard_paths_too_large:'剪贴板中的路径内容过长，请分批粘贴',
 tool_output_not_saved:'原工作没有可核验的完整输出，仅保留记录预览',tool_output_changed:'完整输出已变化或不可用，无法核验原始字节',tool_output_scope_changed:'成员或会话范围已变化，请重新核对来源',tool_output_invalid:'输出读取位置无效，请重新打开',
 conversation_history_limit:'本次无法读完原记录，结果仍待核对',conversation_view_forbidden:'请在 KTeam 主界面查看会话记录',conversation_projection_too_large:'记录超出单次预览范围，请分段查看',conversation_window_scope:'消息范围无法核对，请重新读取会话',conversation_cursor_invalid:'读取位置已失效，请重新打开会话',conversation_cursor_scope:'请从原会话重新打开记录',work_record_not_found:'原工作记录已不可用，请核对来源',work_event_not_recorded:'原工作未保存这条事件',work_record_changed:'原工作有了新记录，请重新读取',
 memory_review_invalid:'记忆审阅参数无效，请重新打开',memory_review_busy:'成员在当前会话仍有工作或等待，请结束或暂停原工作后再审阅',memory_review_scope_changed:'成员、模型、目录或会话范围已变化，请重新读取记忆',memory_review_client_forbidden:'请在 KTeam 主界面审阅成员记忆',memory_review_external:'此成员使用外接 Agent 的原记忆，请在原 Agent 中管理',memory_review_not_found:'原记忆记录已不存在，请刷新',memory_review_changed:'原记忆已变化，请重新预览修改范围',memory_review_id_conflict:'这次修改已有不同内容的记录，请先核对历史',memory_review_undo_changed:'记忆在修改后又发生了变化，不能覆盖新内容撤销',memory_review_recovery_unknown:'本地记忆写入与原文件无法核对，已停止继续修改',memory_review_storage_invalid:'原记忆文件无法安全核对，请检查存储位置',memory_review_lineage_invalid:'旧记忆的来源链无法核对，已停止修改',memory_review_too_large:'原记忆超出本次有界审阅范围，请先核对原存储',memory_review_sensitive:'纠正内容含疑似凭据，请移除敏感内容再保存',memory_review_unavailable:'原记忆存储暂时不可用，请稍后核对',room_scope_mismatch:'这条消息不属于当前会话，请返回原会话查看',harness_session_busy:'成员会话暂时无法接续，正在核对原工作状态',
 attachment_invalid:'附件信息无效，请重新选择文件',attachment_id_conflict:'这次发送内容已变化，请核对原发送回执后另起消息',attachment_not_found:'这份附件不属于当前会话或已不可用',attachment_changed:'附件内容已变化，请重新选择并发送',attachment_storage_invalid:'附件暂存位置不可用',attachment_read_failed:'无法读取这份文件，请重新选择',attachment_limit:'每条消息最多 4 份附件；未完成的暂存过多时请先处理原发送',attachment_already_used:'附件已属于一条发送，请查看原发送回执',attachment_not_ready:'附件尚未暂存完成，请核对后继续',attachment_duplicate:'同一条消息不能重复添加相同文件',attachment_message_invalid:'附件消息无法保存，请减少文字或附件后重试',attachment_registration_unknown:'资料登记结果待核对，不会重复登记；可停止尚未发出的消息',attachment_delivery_unknown:'消息发送结果待核对，不会自动重发',attachment_send_busy:'原发送正在处理，请稍后核对回执',attachment_send_cancelled:'这条消息已停止发送，请另起消息',attachment_already_sent:'原消息已经送达，请查看原消息',attachment_send_changed:'发送状态已变化，请重新核对',attachment_client_forbidden:'请在 KTeam 主界面添加或查看消息附件',attachment_message_changed:'原消息附件信息无法核对，已停止打开',attachment_owner_required:'当前会话只有资料管理者可以添加附件',attachment_finish_send:'请先核对原发送，或另起一条消息',
 message_html_unavailable:'原消息中的网页已不可用，请刷新会话后重试。',message_html_busy:'正在打开网页，请稍候。',
 message_html_too_large:'网页较大，请下载后查看。',message_html_open_failed:'网页未能打开，请重试或下载后查看。',
 generated_file_cursor_invalid:'文件分页位置无效，请重新读取',generated_file_receipt_invalid:'原工具文件回执不完整，不能据此打开文件',generated_file_receipt_changed:'文件回执存在冲突，请核对原工作记录',
 recipe_name_changed:'预览中的成员名已被占用，请重新预览后创建',
 recipe_invalid:'配方格式不正确，请检查成员、职责与例行任务',recipe_version_unsupported:'仅支持 KTeam 团队配方第 1 版',recipe_too_large:'配方最多 64 KiB、5 位成员和 20 项例行任务',recipe_sensitive_content:'配方包含疑似凭据，请删除后重新预览',recipe_preview_changed:'预览已变化或不存在，请重新审阅配方',recipe_preview_expired:'预览已过期，请重新预览后创建',recipe_import_busy:'这次导入正在核对，请稍后刷新回执',recipe_import_conflict:'这次导入编号对应其它预览，请核对已有导入',recipe_scope_changed:'成员或团队范围已变化，已停止导入或导出，请核对来源',recipe_profile_unknown:'成员资料写入结果尚未确认，已保留记录，不会自动重写',recipe_import_unknown:'导入结果待核对，请从最近的导入回执继续',recipe_client_forbidden:'请在 KTeam 主客户端管理团队配方',
 bot_question_changed:'问题状态已变化，请重新读取原会话',bot_question_expired:'原工作或问题已过期、暂停或离开等待阶段，请核对原工作',bot_question_answer_changed:'这道问题已有不同的回答，请查看原回答',bot_question_result_unknown:'回答发送结果待核对，不会自动重发',bot_question_source_changed:'无法核实原问题或回答来源，已停止自动接续',bot_question_invalid:'请检查问题与选项内容',bot_contact_result_unknown:'原联系发送结果待核对，不会重复发送',
 notification_desktop_unavailable:'当前环境无法显示原生通知，请在 KTeam 桌面版测试',notification_quiet:'当前通知已关闭或处于安静时段，未发送测试通知',notification_rate_limited:'测试或提醒过于频繁，请稍后再试',notification_settings_invalid:'请检查通知开关、时段和时区，开始与结束时间不能相同',notification_settings_changed:'通知设置已更新，请重新读取后保存',notification_client_forbidden:'请在 KTeam 桌面版管理系统通知',notification_source_changed:'原通知对应的事项已变化，请回原会话核对',notification_receipt_changed:'通知回执已变化，请刷新',
 internal_error:'服务暂时无法完成读取',
 work_input_invalid:'请检查补充内容与发送方式',work_input_target_changed:'原工作或执行会话已变化，请重新选择发送方式',work_input_id_conflict:'这次发送的内容或目标已变化，请核对已有消息后再发送',work_input_forbidden:'请在 KTeam 主客户端追加指令',work_input_not_found:'这条补充已不存在或不属于当前会话',work_input_changed:'补充状态已变化，请读取最新回执',work_input_delivery_unknown:'发送结果仍待核对，请读取原会话回执，不会自动重发',work_input_limit:'本轮最多接入两条补充，请等待本轮结束或另起工作',work_input_checkpoint_missing:'无法确认补充已进入原运行器，本轮已停止，请核对记录',work_input_source_changed:'补充消息或会话范围已变化，本轮已停止',
 assistant_team_forbidden:'原会话已关闭或不再可访问，请刷新关注记录',attention_changed:'这条关注记录已更新，请刷新后查看来源',assistant_workbench_forbidden:'请在 KTeam 桌面版查看小K关注',
 condition_input_invalid:'请指定支持的条件和 1–60 分钟等待期限',condition_path_denied:'只能观察当前工作目录内原读取权限允许的普通文件，不能使用私有目录或符号链接',condition_scope_changed:'文件、权限或来源范围已变化，已停止旧等待',condition_file_invalid:'等待目标必须是不含硬链接的普通文件',condition_file_too_large:'内容变化观察最多支持 1 MiB 文件，请改用文件到位条件',condition_result_invalid:'无法核实已有工作的实际交付，已停止自动接续',condition_job_denied:'只能等待当前会话已有的其他工作',condition_already_recorded:'这项等待已有记录，不重复创建',condition_wait_expired:'等待条件已超时，原工作已保存，不会自动重做',
 member_preset_unknown:'此成员模板不可用，请重新选择。',invalid_member_preset_description:'请填写模板职责，最多 512 字。',invalid_member_preset_instructions:'请填写评审要求，最多 8192 字。',
 bot_not_group_member:'当前 Bot 没有加入该群。',bot_name_ambiguous:'有多个同名 Bot，请在输入框用 @ 选中收件人。',group_name_ambiguous:'有多个已加入的同名群，请指定目标群。',handoff_human_needed:'成员仍需本人确认，未自动继续执行',work_waiting_for_members:'工作已保存，等待成员的真实结果',work_waiting_for_approval:'工作已保存，等待本人审批',tool_batch_execution_unknown:'此前工具结果暂无法确认，已暂停，请先核对原有结果',tool_approval_result_unknown:'批准后的执行结果待核对，不会自动重做',handoff_input_invalid:'请为 1–3 位不同成员指定工作和完成条件',handoff_capacity_exceeded:'后台等待队列暂满，请稍后继续',handoff_budget_exhausted:'旧版审批计数已停止本项工作，可继续接续原任务',harness_session_persist_failed:'工作进度暂未保存成功，可继续接续并核对已有结果',handoff_scope_changed:'原会话、成员职责或执行来源已变化，已暂停自动接续',handoff_result_unknown:'交接结果待核对，不会自动重派或重做旧操作',handoff_result_invalid:'成员结果的来源暂无法确认，已暂停自动接续',handoff_wait_expired:'等待成员结果已超时，原结果保留供核对',handoff_resume_blocked:'原工作还有未解除的阻塞，暂不自动接续',handoff_source_unavailable:'暂时无法读取交接来源，正在稍后重查',

 artifact_peer_unavailable:'请选择原会话中另一位使用内置 Agent 的成员',artifact_peer_restart_required:'请在当前产物版本重新发起复核',routine_run_active:'这项例行任务还在运行，请等待当前结果',routine_run_not_active:'当前运行已变化，请刷新后核对。没有启动新任务。',routine_cancel_unavailable:'暂时无法停止这次运行，请等待当前结果',routine_cancelled:'已按你的要求停止本次运行',routine_review_private_required:'请在 Bot 私聊配置跨会话复盘',routine_review_source_changed:'复盘来源的访问范围已变化，请重新运行',routine_scope_denied:'你暂时无法在这个会话管理例行任务',routine_bot_unavailable:'请选择本会话中的 KTeam 内置 Agent 或本机 Grok',routine_input_invalid:'请检查例行任务的内容和运行次数',routine_time_invalid:'请选择有效的未来时间、周期与结束条件',routine_timezone_invalid:'请输入有效时区，例如 Asia/Shanghai',routine_room_paused:'请先恢复会话并退出安静状态，再启用例行任务',routine_changed:'这项例行任务已变化，请重新读取后保存',routine_scope_changed:'成员、会话或执行来源已变化，请核对后重新启用',routine_missed:'本次已错过执行时间，不会补跑旧工作',routine_source_unavailable:'暂时无法读取来源，正在退避重试，没有推进执行时间',routine_schedule_ended:'计划中的触发已结束，运行结果请查看历史',routine_result_needs_review:'上次工作需要核对，已停止后续触发',routine_limit_reached:'已达到计划的运行次数或会话例行任务上限',routine_request_conflict:'这次保存的内容与原请求不同，请重新打开编辑',user_paused:'你已暂停后续触发',user_removed:'例行任务已移除',
 bot_tool_scope_invalid:'工具范围配置不完整或已损坏，请核对目录与服务列表后保存',bot_tool_scope_path_changed:'所选目录不存在或已被替换，请重新选择真实目录',bot_tool_scope_denied:'这个工具或路径超出当前成员范围，未执行',bot_tool_scope_external_unverified:'当前外接 Agent 尚未验证此工具范围，已停止执行，请切回内置 Agent 或核对原 Agent 设置',
 skill_learning_input_invalid:'请使用 3–64 位小写英文技能名，并填写说明与方法正文',skill_learning_secret:'方法中含有疑似凭据，请去掉后再保存',skill_learning_source_changed:'来源工作或成员范围已变化，请重新读取并审阅',skill_learning_source_pending:'来源工作尚未交回可核实的答复，候选仍保留',skill_learning_source_unavailable:'暂时无法核实来源工作，请稍后重新读取',skill_learning_not_found:'这条方法候选已不存在或不属于本会话',skill_learning_path_invalid:'技能目录不可安全写入，请核对本机目录',skill_learning_file_changed:'这份技能已被修改或来源不唯一，未覆盖或移除，请在技能页核对',skill_learning_install_unknown:'保存或撤销结果待核对，请重新读取，不会自动重复操作',skill_learning_conflict:'本轮已有同名方法候选，请审阅已有版本',skill_learning_limit:'本会话待审阅候选或本轮候选已达上限，请先处理已有候选',skill_learning_changed:'候选状态已变化，请重新读取',skill_learning_name_exists:'已发现同名技能，请换一个名字，已有技能不会被覆盖',
 member_preset_builtin_required:'此模板需要内置 Agent 才能限制文件写入和终端',
 skill_room_denied:'当前会话已关闭或这个成员不在本会话中',skill_room_changed:'会话成员已变化，请重新读取',skill_pins_invalid:'技能版本设置损坏或已变化，未继续使用',skill_catalog_too_large:'技能目录超过 500 项，请先整理目录',skill_source_unavailable:'技能来源无法安全读取或超过预览限额，当前内容未核实',skill_source_changed:'技能内容已变化，请重新读取并审阅',skill_version_changed:'已固定的技能版本发生变化，已停止旧工作，请审阅后重新固定或取消固定',
 bot_skills_invalid:'技能选择无效，请刷新后重试',bot_skills_external:'请在原 Agent 中管理技能',followup_changed:'跟进状态已变化，请刷新后重试',followup_already_started:'跟进已经开始，请到原会话暂停工作',followup_not_found:'这条跟进已不存在',followup_scope_denied:'当前已不能访问这条跟进的会话',user_cancelled:'你已取消这条跟进',

 generated_file_changed:'文件已被修改或移走，请重新生成后打开',generated_file_not_found:'此会话中没有这份生成结果',generated_file_forbidden:'无法打开这份文件',generated_file_open_failed:'无法打开文件，请检查本机浏览器',
 artifact_folder_open_failed:'无法打开所在文件夹，请检查文件是否已移动',
 artifact_download_forbidden:'当前客户端无法下载产物',artifact_download_busy:'请先完成当前的产物下载',artifact_download_failed:'读取原文件失败，请重试',artifact_save_failed:'无法保存到所选位置，请检查目录权限或选择其他目录',
 memory_scope_forbidden:'此成员不在当前会话中，无法查看记忆',memory_embedding_dimensions:'向量服务返回的维度与配置不一致，请检查模型和维度',
 tool_disabled:'此工具已在工具管理中停用，请启用后重新发起工作',
 mcp_import_invalid:'无法导入 MCP 配置，请检查 JSON 格式和连接字段',
 model_discovery_failed:'无法获取模型列表，请检查地址、密钥或手动填写模型 ID',model_provider_not_found:'服务商已被移除，请重新读取模型设置',model_not_found:'模型已被移除，请重新读取模型设置',
 cua_install_failed:'驱动安装失败，请检查网络后重试',cua_update_failed:'驱动更新失败，请检查网络和安装权限后重试',computer_permission_invalid:'请选择有效权限入口',tool_directory_changed:'目录位置已变化，请重新确认授权',tool_file_changed:'文件或其所在目录已变化，请核对当前目标',automation_action_unverified:'无法核对这项操作的影响，已停止该步骤并继续可执行的工作',
 sidebar_changed:'会话已变化，请重新打开菜单后操作',sidebar_busy:'会话正在更新，请稍后再试',sidebar_title_invalid:'请输入 1–80 个字符的会话名称',sidebar_request_conflict:'此操作内容已变化，请重新打开菜单',sidebar_conversation_forbidden:'没有权限修改此会话',room_delete_pending:'会话中的工作正在停止，请稍后再次确认删除',
 connector_changed:'连接状态已变化，请刷新后重试',connector_busy:'连接器正在执行操作，请完成或取消后重试',connector_cli_unavailable:'CLI 暂不可用，请检查安装',connector_not_found:'连接器不可用，请刷新',connector_action_invalid:'此连接器不支持该操作',
 tool_permission_changed:'此授权已变化，请刷新列表',tool_permission_once_required:'此操作需要逐次确认',
 invalid_profile_name:'请输入 1–40 个字符的名字，不含换行或控制字符',invalid_profile_avatar:'图片无法读取，请重新选择 PNG、JPG 或 WebP 图片',profile_avatar_type:'请选择 PNG、JPG 或 WebP 图片',profile_avatar_too_large:'图片过大，请选择 10 MB、4000 万像素以内的图片',
 memory_embedding_loopback_required:'请使用本机向量服务地址（localhost 或 127.0.0.1）',integration_provider_fallback:'所选服务未成功，运行时已回退到默认服务；请检查所选服务的密钥与网络',approval_settings_invalid:'请填写有效的操作条件，每组最多 20 条规则',integration_input_invalid:'请检查配置格式、端口与必填项',integration_changed:'配置已更新，请重新读取后保存；执行中的旧配置已暂停',integration_busy:'配置正在保存，请稍后重试',integration_not_found:'这个连接已被移除，请刷新',integration_test_failed:'连接检查失败，请检查已保存的地址、凭据、驱动安装与网络',mcp_probe_stop_unconfirmed:'暂时无法确认本次测试启动的 MCP 进程已全部退出',mail_password_required:'启用邮箱前请填写授权码或应用专用密码',cua_macos_required:'CUA 驱动目前仅支持 macOS',group_members_invalid:'请选择要修改的群成员',group_members_busy:'群成员正在更新，请稍后重试',group_members_changed:'群成员列表已变化，请重新读取后操作',group_member_unavailable:'所选成员已加入群聊或暂时不可添加，请重新读取',group_required:'请在群聊中管理成员',voice_credentials_required:'请填写所选语音服务的凭据；已有凭据可留空保留',voice_call_failed:'实时通话连接中断，请重新拨打',voice_context_changed:'通话成员或会话已变化，请重新打开单聊',voice_call_key_required:'请在设置 → 语音中配置实时对话 Key',voice_call_auth_failed:'请检查实时对话的 API Key 和全双工服务权限',voice_stream_closed:'语音连接已结束，请重新录音',voice_stream_busy:'已有录音正在进行',voice_auth_failed:'语音服务认证失败，请检查凭据、地域和资源开通情况',voice_quota_exceeded:'语音服务限流或额度不足，请检查服务额度后重试',voice_no_speech:'未识别到语音，请靠近麦克风后重试',voice_request_timeout:'语音转写超时，请缩短录音后重试',voice_audio_unsupported:'此服务不支持该音频格式，请使用 WAV、MP3 或 OGG OPUS',voice_audio_conversion_failed:'录音格式转换失败，请使用 WAV 音频或重新录音',voice_asr_unconfigured:'请先在语音设置中启用并配置转写接口',voice_transcription_failed:'语音转写失败，请检查接口、模型、凭据与网络',voice_audio_invalid:'录音格式无效或超过 8 MB',voice_recorder_unavailable:'当前环境不支持录音',model_import_schema_unsupported:'配置格式暂不支持，请选择 API 配置 JSON / TOML，或使用服务商预设手动添加',model_import_source_missing:'未发现这个平台的本机 API 配置，可选择导出文件',model_import_source_unsafe:'导入文件必须是当前用户拥有的普通文件',model_import_too_large:'导入配置最多 1 MB 和 128 个模型',
 app_settings_changed:'设置已在其它窗口更新，请重新读取后保存',app_settings_forbidden:'当前客户端不能修改 KTeam 设置',invalid_app_settings:'请检查设置值',harness_skills_changed:'技能启停已更新，当前执行已停止，请重新发起任务',desktop_location_unavailable:'这个位置尚未创建或暂时无法打开',desktop_location_forbidden:'此目录不能从设置中打开',model_settings_changed:'模型配置已变化，请关闭后重新打开设置',model_settings_busy:'模型设置正在保存，请稍后重试',model_binding_not_found:'请先在 KTeam 设置中配置模型，或导入原有模型配置',xiaok_keychain_denied:'未获得读取小K凭据的授权，可以在小K里复制 API Key 后手动填写，或者再点一次导入重试。',xiaok_import_source_missing:'未发现小K的模型配置',private_file_required:'配置文件的访问权限不符合要求，请检查后重新读取；也可以手动添加模型。',private_directory_required:'本机配置目录的访问权限不符合要求，请检查目录权限后重新启动。',credential_missing:'该密钥尚未导入，请在模型设置中重新填写',model_endpoint_invalid:'接口地址不能包含用户名、密码或查询参数',shared_service_history_missing:'原有共享服务数据不可用，已停止启动以保护历史消息',managed_services_start_timeout:'内置消息服务启动超时，请重新连接',ENOENT:'后台连接中断，正在自动重新连接',ECONNREFUSED:'后台连接中断，正在自动重新连接',ECONNRESET:'后台连接中断，正在自动重新连接',EPIPE:'后台连接中断，正在自动重新连接',host_start_timeout:'后台启动较慢，正在自动重试',host_timeout:'后台响应较慢，正在检查连接',peer_exchange_forbidden:'你暂时无法查看这段成员往来',peer_exchange_not_found:'这段消息往来已不可用',peer_exchange_scope_changed:'会话成员已变化，请重新打开',peer_exchange_message_unavailable:'这段消息暂时无法读取，请稍后重试',tool_approval_group_changed:'群成员或配置已变化，请刷新后重新确认目录授权',tool_approval_changed:'工具调用内容已变化，请读取最新请求',tool_approval_expired:'这次批准已失效，请使用当前会话中的新请求',harness_permissions_changed:'工具权限配置已变化，本轮已停止，请重试当前新请求',conversation_revision_conflict:'共享纪要已更新，请读取最新内容后再保存',regeneration_readonly_unavailable:'这个 Agent 暂不支持保证无工具执行的重新生成',regeneration_unavailable:'这条消息无法重新生成；原执行须已完成并有可核对记录',library_file_too_large:'每份资料最多 4 MB',library_file_type_unsupported:'暂不支持这种资料格式',library_file_other_host:'资料保存在另一台电脑，请在原电脑打开',conversation_service_upgrade_required:'请升级协作消息服务后使用会话资料功能',speech_unavailable:'当前电脑无法启动朗读',desktop_generation_busy:'正在完成后台更新，请稍候',desktop_generation_unconfirmed:'后台更新尚未完成，请稍后重试',desktop_action_unavailable:'请在 KTeam 桌面版中使用这个功能',builtin_runtime_unavailable:'KTeam 内置 Agent 运行时暂不可用，请重新启动 KTeam',native_probe_interrupted:'上次检测被中断，请重新检测',native_version_failed:'独立 CLI 的版本检查失败，请检查该 CLI 的安装',native_stop_unconfirmed:'旧 Agent 是否停止尚未确认，已阻止继续执行',native_platform_unverified:'当前系统的原生进程管理尚未验证',native_not_installed:'这台机器尚未安装该 Agent',native_probe_required:'请先检测这个 Agent 的真实调用',grok_bot_target_invalid:'请输入有效的 Grok Bot ID 或分享链接',grok_bot_draft_invalid:'草稿须在 1,000 字以内',grok_bot_unavailable:'暂时无法打开 Grok Bot，请检查本机应用是否可用',native_login_required:'该 Agent 尚未登录，请在它自己的设置中登录后重新检测',native_quota_exhausted:'该 Agent 的模型额度不足，请恢复额度后重新检测',native_timeout:'Agent 调用超时，已停止，不会自动重新执行',native_probe_failed:'Agent 检测失败，请检查它的本机配置',native_execution_failed:'Agent 执行失败，请检查原 Agent 的配置与日志',native_response_invalid:'Agent 没有返回有效答复，请重新检测兼容性',native_headless_approval_required:'原 Agent 的工具需要交互批准，后台运行已停止。可继续使用已有权限处理。',native_approval_required:'原 Agent 需要人工批准，本次没有自动扩大权限',native_result_unknown:'原 Agent 运行结果待核对，不会自动重放，请先检查工作目录',native_installation_changed:'无法确认本机 Agent 的原安装入口，请在设置中确认当前安装',native_installation_refresh_required:'本机 Agent 的安装或配置在验证期间有变化，请重新检测后再继续',native_probe_response_invalid:'Agent 未通过真实生成检测，请检查配置后重试',native_known_requires_direct:'这个 Agent 已支持直接调用，请在列表中选择，无需手动配对',native_readonly_unavailable:'这个 Agent 的后台只读检查尚未支持',native_start_failed:'Agent 程序无法启动，请检查安装',native_workspace_changed:'Agent 工作目录已变化，请核对目录',bot_profile_changed:'Bot 属性已被修改，请重新打开设置后保存',bot_workspace_invalid:'请选择这台机器上存在的资料目录',agent_invite_expired:'接入邀请已过期，请重新生成指令',agent_invite_claimed:'已有另一个客户端申请，请在KTeam核对或重新生成',agent_candidate_changed:'来源会话信息已变化，请刷新后重新核对',agent_approval_required:'等待你在KTeam确认接入',agent_service_upgrade_required:'消息服务需要配套升级才能接入本地Agent',agent_reply_result_unknown:'回复结果待核对，不会自动重新执行',agent_link_revoked:'连接已断开',agent_revocation_pending:'正在核对发出中的回复，核对后可切换',skill_command_private_only:'Skill 命令仅限单聊，请打开某位 Bot 的私聊',skill_command_choose:'请选择一个可用 Skill，再填写要求',skill_command_unavailable:'这个 Skill 不可用、已停用或来源发生变化，请刷新技能列表',onboarding_creation_pending:'正在恢复上次创建，请先核对其结果',conversation_identity_changed:'会话成员或目标已变化，已暂停发送。请核对会话详情',conversation_contract_changed:'会话目标或规则已变化，请核对后重新创建方案',operation_receipt_missing:'原创建结果暂不可用，已停止后续操作，请稍后核对',proposal_expired:'组队方案已过期，请让小K重新准备',proposal_changed:'方案已变化，请刷新后确认',proposal_scope_mismatch:'方案与当前会话不一致，请重新打开原会话',operation_result_unknown:'创建结果待核对，原结果确认前不会重复创建。请稍后重试核对',operation_owner_changed:'后台已更新，请刷新后核对结果',member_identity_changed:'成员信息已变化，请让小K重新准备方案',

 broker_unavailable:'协作消息服务尚未连接',broker_credential_required:'需要重新设置 KTeam 的后台服务，请重启一次 KTeam；如果仍然出现，请联系我们',kswarm_credential_required:'需要重新设置 KTeam 的后台服务，请重启一次 KTeam；如果仍然出现，请联系我们',managed_service_port_foreign:'KTeam 的后台服务端口被其它程序占用，请重启一次 KTeam',kswarm_unavailable:'项目与成员服务尚未连接',upstream_protocol_unavailable:'请先连接小K协作服务',
 aimp_unavailable:'当前协作服务需要升级以支持 KTeam',model_quota_exhausted:'模型请求受到限流或额度限制，本次工作已停止',model_tool_approval_unavailable:'当前模型暂不支持这类任务的工具执行，请更换可用模型',tool_batch_profile_unavailable:'当前模型与工具审批接口不兼容',model_authentication_failed:'模型凭据无效或没有访问权限，请在模型设置中检查',group_plan_invalid:'群聊分工方案未通过校验，成员尚未开始执行',group_dependency_cycle:'成员分工的依赖关系形成循环，暂时无法安排执行',routing_invalid:'未能识别本次成员分派结果',research_summary_scope_changed:'原查证成员、模型或资料范围已变化，暂不能整理答复',
 credential_store_unavailable:'模型凭据暂不可用，请检查 KTeam 模型设置与凭据存储',team_budget_exhausted:'本次或当天调用预算已用完',model_binding_changed:'模型配置发生变化，请重新绑定后继续',
 model_service_unavailable:'模型服务暂时不可用',model_endpoint_unavailable:'模型接口或模型名称不存在',model_request_rejected:'模型服务拒绝了请求',model_request_timeout:'请求模型超时',model_connection_failed:'无法连接模型服务',
 execution_failed:'本次工作执行失败',tool_execution_failed:'工具执行失败',
 team_roles_changed:'团队分工已更新，请读取最新状态后再选择',team_coordinator_not_member:'只能从本群当前成员中选择负责人',team_roles_response_invalid:'分工判断结果不完整，请先选择负责人',team_roles_inference_failed:'暂时未能判断分工，请先选择负责人',recovery_unavailable:'这轮工作暂时不能继续，请读取最新状态',recovery_superseded:'已有更新的工作，请继续最新一轮',recovery_in_progress:'正在处理这项工作，无需重复继续',recovery_waiting_stop:'正在核对原执行是否已停止，稍后会显示继续入口',recovery_member_changed:'原成员或执行方式已变化，请核对成员设置后重新发起',recovery_forbidden:'请在 KTeam 桌面版继续工作',execution_interrupted:'工作执行被中断',execution_timeout:'本次工作执行超时',execution_lease_lost:'执行资格已失效，工作已停止',execution_admission_unverified:'连接校验中断，正在核对恢复条件',model_response_incomplete:'模型未返回完整结果',iteration_budget_exhausted:'成员尚未提交完整答复，已有执行记录已保留',research_path_outside_workspace:'文件在本轮工作区范围之外，读取未执行',group_research_evidence_missing:'本轮尚未取得有效的源码或原始资料读取回执，暂不能交付查证结论',
 team_stopped:'本轮工作已停止',model_execution_failed:'模型执行失败，请检查服务状态',model_response_protocol_invalid:'模型响应格式不完整或返回了未执行的工具请求，已完成的结果已保留',team_has_no_bound_agents:'团队成员尚未绑定 KTeam 执行方式',
 origin_message_missing:'原消息不可用',aimp_session_required:'团队协作契约尚未建立',stop_protocol_result_unknown:'已暂停派工，部分任务的停止结果仍需核对',fleet_stop_pending:'正在停止当前工作，请等待停止结果后再恢复',
 upstream_rejected:'后台服务未能完成这次操作。',
 upstream_operation_unknown:'发送结果待核对，请先核对结果。重复发送会沿用同一编号。',team_scope_changed:'团队设置已变化，本次工作已停止',team_paused:'团队已暂停，未开工的消息会在继续后处理',host_restarted_result_unknown:'后台重启中断了本轮工作，已有结果已保留',
};
Object.assign(reasons,{
 daily_invalid_input:'请核对每日工作方案中的来源和时间。',
 daily_plan_changed:'每日工作方案已更新，请重新核对当前方案。',
 daily_source_changed:'来源或账户授权已变化，请重新选择来源。',
 daily_source_unavailable:'这个事项的原始来源暂不可用。',
 yzj_login_required:'请先重新登录云之家。',
 daily_reply_context_unavailable:'原消息内容不足，请先在原会话核对。',
 daily_reply_model_unavailable:'生成回复草稿需要小 K 绑定一个可用模型。',
 daily_no_previous_plan:'还没有可恢复的上一份方案。',
 assistant_scope_required:'请先完成小 K 助理设置。',
});
export const explain=(error:unknown)=>{const code=error instanceof Error?error.message:String(error);return reasons[code]??code;};
import type {ArtifactDownloadIdentity} from '../../../src/protocol/artifact-download';
