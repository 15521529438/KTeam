import {blockCodes} from '../protocol/block-codes.js';
import {toolLifecycle} from './tool-lifecycle.js';
import {BusinessAdvice} from './business-advice.js';
import {businessDue} from './business-due.js';
import {ScreenAssistHost} from './screen-assist.js';
import {AssistWrites} from './assist-write.js';
import {BusinessFollowups} from './business-followup.js';
import {previewMessageReference} from './message-references.js';
import {setAssistantDailyAttention} from './assistant-daily-card-receipts.js';
import {createEvidenceLinker} from './assistant-evidence-links.js';
import {dailyBriefPublisher} from './assistant-daily-delivery.js';
import {AssistantDaily} from './assistant-daily.js';
import {AssistantDailySources} from './assistant-daily-sources.js';
import {Plugins} from './plugins.js';
import {codexModelView,saveCodexModelSettings} from './codex-model-settings.js';
import {assertCodexBinding,codexWriteGrant,saveCodexWriteGrant,type CodexDispatch} from './codex-write-grants.js';
import {codexWorkspaceDirectory,planCodexWorkspace,recordedCodexWorkspaceDirectory} from './codex-workspace.js';
import {WorkFacts} from './work-facts.js';
import {ProjectReview} from './project-review.js';
import {TeamWorkspace} from './team-workspace.js';
import {groupDirectoryApproval} from './group-directory-approval.js';
import {MobileDevices} from '../mobile/devices.js';
import {SharedDevices,privateSharedEndpoint} from './shared-devices.js';
import {SharedDesktopClient} from './shared-client.js';
import {assertSharedCertificate,certificateDigest,createSharedTLS,type SharedTLS} from './shared-tls.js';
import {SharedArtifactWork} from './shared-artifact-work.js';
import {SharedGateway} from './shared-gateway.js';
import {MobileGateway} from '../mobile/gateway.js';
import {MobileFacade} from '../mobile/facade.js';
import {RewardMemory} from './reward-memory.js';
import {GroupMembers} from './group-members.js';
import {InboxState,projectInbox} from './inbox.js';
import {StatusBoard} from './status-board.js';
import {MailConnectors} from './mail-connectors.js';
import https from 'node:https';
import {ConversationSidebar} from './sidebar.js';
import {join} from 'node:path';
import {windowsCertificate,windowsEndpointPath,publishWindowsEndpoint,windowsPipe} from './windows-transport.js';
import {ToolOutput} from './tool-output.js';
import {originalMessage,originalSequences} from './room-reads.js';
import {messageHtmlArtifacts} from '../protocol/message-html.js';
import {DesktopChanges} from './desktop-changes.js';
import {ConversationUpdates} from './conversation-updates.js';
import {MemberWorkspace} from './member-workspace.js';
import {BotMemory} from './bot-memory.js';
import {ComposerAttachments} from './composer-attachments.js';
import {generatedFileRecords} from '../runtime/generated-file-receipts.js';
import {ArtifactReview} from './artifact-review.js';
import {generatedFileBytes,generatedFilePath,generatedFilePreview} from '../runtime/generated-files.js';
import {artifactDownloadIdentity,artifactDownloadRoute,artifactLocationRoute} from '../protocol/artifact-download.js';
import {TeamRecipes} from './team-recipes.js';
import {BotToolScopes} from './bot-tool-scopes.js';
import {SkillLearning} from './skill-learning.js';
import {WorkNotifications,saveNotificationPreferences} from './work-notifications.js';
import {BotCapabilities} from './bot-capabilities.js';
import {Followups} from './followups.js';
import {legacySharedNoticeView,dismissLegacySharedNotice} from './legacy-notice.js';
import {ensureSharedServices} from '../runtime/services.js';
import {WorkRecovery} from './work-recovery.js';
import {TeamRoles} from './team-roles.js';
import {loadConfig} from './config.js';
import {loadVoiceContext} from './voice-context.js';
import {VoiceDuplex} from './voice-duplex.js';
import {VoiceStream} from './voice-stream.js';
import {transcribeAudio} from './voice.js';
import {IntegrationSettings} from './integration-settings.js';
import {EnterpriseConnectors} from './enterprise-connectors.js';
import {ModelSettings} from './model-settings.js';
import {testLocalVoiceModel} from './voice-local-model.js';
import {attentionSource} from './attention.js';
import {systemOneChoice,kimJudgment,decisionModels} from '../runtime/decision.js';
import {ToolApprovals} from './tool-approvals.js';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { chmodSync, existsSync, lstatSync, unlinkSync } from 'node:fs';
import { timingSafeEqual, randomUUID, X509Certificate } from 'node:crypto';
import { KTeamError, record,fields,text } from '../errors.js';
import { parseJson } from '../protocol/json.js';
import { AIMP_SPEC, AIMP_WIRE,validateL0,intentHash } from '../protocol/aimp.js';
import { Upstreams, type UpstreamOptions } from '../adapters/upstream.js';
import { CLIENTS, clientToken, ensurePrivateRoot, socketPath, type ClientId } from './config.js';
import { acquireOwner } from './owner.js';
import { CollaborationService,LOCAL_HUMAN } from './collaboration.js';
import { TeamStore } from './team-store.js';
import { TeamAutomation } from './automation.js';
import {profile,saveBotProfile} from './bot-profile.js';
import {PeerExchanges} from './peer-exchanges.js';
import {LocalAgents} from './local-agents.js';
import {BuiltinAgent} from './builtin-agent.js';
import {ConversationService} from './conversation.js';
import {isLocalAgent,isNativeModel} from '../runtime/local-agents.js';
import { AgentLinks,type AgentCredential } from './agent-links.js';
import {isSessionAgentSource} from '../session-agent-sources.js';
import { OnboardingService } from './onboarding.js';
import { LocalDiscovery } from './local-discovery.js';
import { TeamCoordinator } from './coordination.js';
import { modelCatalog, modelIdentity } from '../runtime/native.js';
import { createHash } from 'node:crypto';
import {appResources} from './app-settings.js';
import {configuredWorkspace,initializeSpace,saveSpaceSettings,spaceSettings} from './kteam-space.js';
import {appPreferences,saveAppPreferences} from './app-preferences.js';

import {API_VERSION,SCHEMA_VERSION} from './api-version.js';
export {API_VERSION,SCHEMA_VERSION,versionHeaders} from './api-version.js';
function equal(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
async function body(req: IncomingMessage,maxBytes=256*1024): Promise<unknown> {
  let size = 0; const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new KTeamError('message_too_large', 413);
    chunks.push(chunk);
  }
  try { return parseJson(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks)),maxBytes); }
  catch (error) { if (error instanceof KTeamError) throw error; throw new KTeamError('invalid_utf8'); }
}
function send(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(value));
}
function page(value: string | null, fallback: number, max: number): number {
  if (value === null) return fallback;
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) > max) throw new KTeamError('invalid_pagination');
  return Number(value);
}
export async function startHost(options: { root: string; upstream: UpstreamOptions; sharedGroups?:SharedTLS; managedSharedListener?:boolean }) {
  ensurePrivateRoot(options.root);
  const windows=process.platform==='win32';
  const path = windows?windowsPipe('host'):socketPath(options.root);
  const certificate=windows?windowsCertificate():undefined;
  const tokens = CLIENTS.map(id => ({ id, token: clientToken(options.root, id) }));
  if (tokens.some(v => v.token.length < 32) || new Set(tokens.map(v => v.token)).size !== tokens.length) throw new KTeamError('client_credentials_invalid');
  const instanceId = randomUUID();
  const changes:DesktopChanges=new DesktopChanges(instanceId,()=>teamStore.viewRevision());
  const upstream = new Upstreams(options.upstream,changes.upstreamWrite);
  const owner = acquireOwner(options.root);
  const teamStore = new TeamStore(options.root,changes.notify);
  const collaboration = new CollaborationService(upstream,teamStore);
  initializeSpace(teamStore);
  const localAgents=new LocalAgents(options.root,teamStore,upstream);
  const localDiscovery=new LocalDiscovery();
  void localAgents.rememberBoundInstallations().catch(()=>{/* An unavailable CLI stays visible through normal diagnostics. */});
  const builtinAgent=new BuiltinAgent(teamStore);
  const voiceStream=new VoiceStream();
  const modelSettings=new ModelSettings(undefined,()=>onboarding.ensureConfigured()),integrationSettings=new IntegrationSettings(),enterpriseConnectors=new EnterpriseConnectors({configRoot:process.env.KTEAM_MODEL_CONFIG_DIR??join(options.root,'runtime')}),mailConnectors=new MailConnectors();
  const conversations=new ConversationService(options.root,upstream,teamStore);
  const approvals=new ToolApprovals(teamStore);
  approvals.setDirectoryGroupProvider(scope=>groupDirectoryApproval(upstream,teamStore,scope));
  const peerExchanges=new PeerExchanges(upstream,teamStore);
  const coordinator=new TeamCoordinator(upstream,teamStore,owner.epoch,{catalog:modelCatalog,identity:id=>isNativeModel(id)?localAgents.identity(id):modelIdentity(id),boundIdentity:binding=>isNativeModel(binding.modelId)?localAgents.boundIdentity(binding):modelIdentity(binding.modelId)});
  const voiceDuplex=new VoiceDuplex((roomId,botId)=>loadVoiceContext(upstream,teamStore,coordinator,roomId,botId));
  const groupMembers=new GroupMembers(upstream,teamStore);
  const teamRoles = new TeamRoles(upstream,teamStore,undefined,localAgents);
  const businessFollowups=new BusinessFollowups(conversations,upstream,teamStore);
  let pendingOutcomeRecovery:Promise<void>|undefined;
  const automation = new TeamAutomation(upstream,teamStore,owner.epoch,undefined,coordinator,localAgents,conversations,approvals,{choose:systemOneChoice,judge:kimJudgment},teamRoles);
  const screenAssist:ScreenAssistHost=new ScreenAssistHost(upstream,teamStore,coordinator,id=>assistWrites.cancelAssist(id));
  const assistWrites:AssistWrites=new AssistWrites(businessFollowups,teamStore,(id,room)=>screenAssist.canAppend(id,room));
  const businessAdvice=new BusinessAdvice(businessFollowups,teamStore,automation.assistant);
  const dailyWork=new AssistantDaily(teamStore,new AssistantDailySources(mailConnectors,enterpriseConnectors),()=>automation.assistant.identity()?.roomId,Date.now,()=>automation.assistant.verifyDailyScope(),dailyBriefPublisher(upstream,teamStore,coordinator,()=>automation.assistant.identity(),owner.epoch),createEvidenceLinker(teamStore,()=>automation.assistant.identity(),systemOneChoice));
  automation.dailyWork=dailyWork;
  const composerAttachments=new ComposerAttachments(options.root,upstream,teamStore,conversations,roomId=>automation.reconcileSubmissions(roomId),(roomId,id,messageId)=>automation.automatic!.accept(roomId,id,messageId));
  const workRecovery = new WorkRecovery(upstream,teamStore,coordinator);
  let ensuringServices: Promise<void> | undefined;
  const notifications=new WorkNotifications(upstream,teamStore,coordinator,()=>automation.privateChats?.questions()??[],()=>approvals.list(),async job=>{await automation.routines.guard(job);await automation.handoffs?.guard(job);await automation.privateChats?.validatePeer(job);},Date.now,()=>approvals.recent(undefined,200));
  const sidebar=new ConversationSidebar(upstream,teamStore,roomId=>automation.pause(roomId));
  const links=new AgentLinks(upstream,teamStore,coordinator);
  const conversationUpdates=new ConversationUpdates(upstream,teamStore,conversations,automation,coordinator,approvals,links,workRecovery,teamRoles,String(owner.epoch));
  const onboarding=new OnboardingService(teamStore,coordinator,upstream);
  const inboxState=new InboxState(teamStore);
  const projectReview=new ProjectReview(upstream,teamStore,businessFollowups);
  const workFacts=new WorkFacts(upstream,teamStore,(room,link)=>projectReview.evidenceCurrent(room,link));
  const artifactReview=new ArtifactReview(upstream,teamStore,conversations,automation.inputs!);
  const inboxSource=()=>({ok:true,workingBotIds:teamStore.workingBotIds(),approvals:approvals.list().map(item=>attentionSource(item,id=>teamStore.job(id))),recentApprovals:approvals.recent(undefined,12,true).map(item=>attentionSource(item,id=>teamStore.job(id))),questions:(automation.privateChats?.questions()??[]).map(item=>attentionSource(item,id=>teamStore.job(id))),creations:coordinator.pendingCreations(),proposals:coordinator.proposals().filter(p=>!p.operation&&p.expiresAt>Date.now()),jobs:teamStore.inboxJobs().filter(item=>!teamStore.state('deleted-conversation:'+item.roomId))});
  const sendHumanMessage=async(value:unknown,dispatch?:CodexDispatch)=>{
        const input=validateL0(value);
        const dispatchId='codex-dispatch:'+input.id;
        if(!dispatch&&teamStore.operation(dispatchId))throw new KTeamError('codex_dispatch_conflict',409);
        await new BotCapabilities(upstream,teamStore).validateCommand(input.room_id,String(input.body??''));
        if(input.from!==LOCAL_HUMAN)throw new KTeamError('sender_identity_mismatch',403);if(teamStore.operation('composer-send:'+input.id))throw new KTeamError('attachment_id_conflict',409);if(teamStore.operation('work-input:'+input.id)&&!teamStore.operation('work-input:'+input.id).automatic)throw new KTeamError('work_input_id_conflict',409);
        await coordinator.guardConversation(input.room_id);
        const managed=!!teamStore.settings(input.room_id);
        const result=await collaboration.send(input,envelope=>{if(!managed)return;teamStore.transaction(()=>{
          const previous=teamStore.operation(dispatchId),submission=teamStore.submission(envelope.id);
          if(previous&&(!dispatch||previous.roomId!==envelope.room_id||previous.botId!==dispatch.botId||previous.allowWrite!==dispatch.allowWrite||dispatch.allowWrite&&previous.grantRevision!==dispatch.grantRevision)||dispatch&&submission&&!previous)throw new KTeamError('codex_dispatch_conflict',409);
          if(dispatch&&!previous){
            if(dispatch.allowWrite&&codexWriteGrant(teamStore,dispatch.botId).revision!==dispatch.grantRevision)throw new KTeamError('codex_write_grant_changed',409);
            if(dispatch.workspace?.previousJobId){
              const key='codex-continuation:'+dispatch.workspace.previousJobId;
              if(teamStore.operation(key))throw new KTeamError('codex_workspace_already_continued',409);
              teamStore.saveOperation({id:key,dispatchId},0);
            }
            if(dispatch.workspace?.approvedJobId){
              const key='codex-workspace-approval:'+dispatch.workspace.approvedJobId;
              if(teamStore.operation(key))throw new KTeamError('codex_workspace_already_approved',409);
              teamStore.saveOperation({id:key,dispatchId},0);
            }
            teamStore.saveOperation({id:dispatchId,roomId:envelope.room_id,...dispatch},0);
          }
          teamStore.prepareSubmission(envelope.id,envelope.room_id,intentHash(envelope),envelope);
        });},snapshot=>coordinator.guardConversation(input.room_id,snapshot));
        if(managed) {const settings=teamStore.settings(input.room_id)!;const membership=await upstream.membership(input.room_id);const hasHosted=(membership.members as any[]).some(m=>m.status==='active'&&m.subject?.kind==='agent'&&teamStore.binding(m.subject.logicalAgentId));if(hasHosted&&settings.delivery!=='external-agent')await automation.automatic!.accept(input.room_id,input.id,String(result.messageId));else teamStore.completeSubmission(input.id,String(result.messageId),false);void automation.tick();}
        return result;
  };
  const statusBoard=new StatusBoard({
    store:teamStore,
    scope:roomId=>conversations.scope(roomId),peerExchanges,
    approvals:()=>approvals.list(),
    questions:()=>automation.privateChats?.questions()??[],
    proposals:()=>coordinator.proposals().filter(p=>!p.operation&&p.expiresAt>Date.now()),
    creations:()=>coordinator.pendingCreations(),
    workingBotIds:()=>teamStore.workingBotIds(),
    rooms:async()=>((await collaboration.teams()).rooms as any[]).filter(room=>room.status==='active'&&teamStore.settings(room.roomId)&&!teamStore.state('deleted-conversation:'+room.roomId)),
    bots:async()=>((await upstream.listBots()).agents as any[]).filter(bot=>!bot.archivedAt),
    now:Date.now,
  });
  const mobileDevices=new MobileDevices(teamStore);
  const sharedDevices=new SharedDevices(teamStore);
  const sharedArtifacts=new SharedArtifactWork(teamStore,sharedDevices,conversations,upstream);
  const sharedGateway=new SharedGateway(sharedDevices,upstream,sharedArtifacts);
  let sharedListener:Awaited<ReturnType<SharedGateway['listen']>>|undefined;
  const sharedClient=new SharedDesktopClient(teamStore);
  const sharedTLSKey='shared-gateway-tls:v1';
  let sharedPendingCleanup:ReturnType<typeof setInterval>|undefined;
  let sharedListenError:string|undefined;
  let hostClosing=false;
  let sharedListenerTail=Promise.resolve();
  const changeSharedListener=<T>(work:()=>Promise<T>)=>{
    const result=sharedListenerTail.then(()=>{
      if(hostClosing)throw new KTeamError('host_closing',503);
      return work();
    });
    sharedListenerTail=result.then(()=>undefined,()=>undefined);
    return result;
  };
  const enableSharedListener=async(endpointValue:unknown)=>{
    if(!options.managedSharedListener)throw new KTeamError('shared_listener_unavailable',503);
    const endpoint=privateSharedEndpoint(endpointValue);
    const settings=sharedDevices.view();
    if(settings.trust&&settings.trust.endpoint!==endpoint)throw new KTeamError('shared_identity_rotation_required',409);
    if(sharedListener)return;
    let material=teamStore.state<SharedTLS>(sharedTLSKey);
    if(!material){
      if(settings.trust)throw new KTeamError('shared_certificate_mismatch',403);
      material=createSharedTLS(endpoint);
    }
    const certificate=new X509Certificate(material.certificate);
    const trust=settings.trust??{endpoint,coordinatorId:settings.coordinatorId,publicKey:settings.publicKey,
      certificateSha256:certificateDigest(certificate)};
    assertSharedCertificate(certificate,trust);
    teamStore.transaction(()=>{
      sharedDevices.configureTrust(trust);
      teamStore.setState(sharedTLSKey,material);
      teamStore.setState('shared-gateway-enabled:v1',true);
    });
    try{
      sharedListener=await sharedGateway.listen(material);
      sharedListenError=undefined;
    }catch(error){
      sharedListenError=error instanceof KTeamError?error.code:'shared_listener_unavailable';
      throw new KTeamError(sharedListenError,503);
    }
  };

  approvals.setApprovalDeviceGuard(device=>mobileDevices.assert({kind:'device',...device},true));
  approvals.setMailAuthority(id=>mailConnectors.sendAuthority(id));
  approvals.setMailReplyNote(input=>mailConnectors.replyApprovalNote(input));
  const mobileFacade=new MobileFacade({coordinator,collaboration,sidebar,upstream,conversations,conversationUpdates,peerExchanges,workRecovery,automation,approvals,composerAttachments,artifactReview,mailConnectors,inboxSource,inboxState,statusBoard,sendHumanMessage,epoch:owner.epoch},teamStore,mobileDevices);
  const mobileGateway=new MobileGateway(mobileDevices,(p,method,input)=>mobileFacade.call(p,method,input));
  automation.setMobileListener(()=>mobileGateway.port);
  const directoryMembers=new Map<string,{revision:number;at:number;ids:string[]}>();
  const sourceChanges=new Set<string>();
  const changeSource=async<T>(botId:string,action:()=>Promise<T>,preserveRoomSettings=false)=>{if(sourceChanges.has(botId))throw new KTeamError('source_change_pending',409);sourceChanges.add(botId);teamStore.setState('source-changing:'+botId,{instanceId});try{await automation.quiesceBot(botId,preserveRoomSettings);return await action();}finally{teamStore.setState('source-changing:'+botId,null);sourceChanges.delete(botId);}};
  // A previous process's gate cannot outlive its fenced model calls.
  teamStore.resetSourceGates();

  let shutdown:(()=>Promise<void>)|undefined;
  const handler=async(req:IncomingMessage,res:ServerResponse)=>{
    try {
      // Even a local browser with a stolen URL gets no access; there is no CORS surface.
      if (req.headers.origin !== undefined) throw new KTeamError('browser_origin_forbidden', 403);
      const incomingUrl=new URL(req.url??'/','http://kteam.local');
      if(incomingUrl.pathname.startsWith('/v1/agent/')){
        if(req.headers['x-kteam-api-version']!==String(API_VERSION)||req.headers['x-kteam-schema-version']!==String(SCHEMA_VERSION))throw new KTeamError('client_upgrade_required',409);
        const route=incomingUrl.pathname.slice('/v1/agent/'.length);
        if(route==='claim'&&req.method==='POST'){const input=record(await body(req));const id=String(input.inviteId??'');delete input.inviteId;return send(res,200,{ok:true,connection:links.claim(id,input)});}
        const header=typeof req.headers.authorization==='string'?req.headers.authorization:'',match=/^Agent (invite-[a-f0-9]{32})\.([a-f0-9]{64})$/.exec(header);if(!match)throw new KTeamError('agent_authentication_required',401);const credential:AgentCredential={id:match[1]!,token:match[2]!};
        if(route==='session'&&req.method==='GET')return send(res,200,{ok:true,connection:links.session(credential)});
        if(route==='rooms'&&req.method==='GET')return send(res,200,await links.rooms(credential));
        if(route==='messages'&&req.method==='GET'){
          const options={roomId:incomingUrl.searchParams.get('roomId')??'',after:page(incomingUrl.searchParams.get('after'),0,Number.MAX_SAFE_INTEGER),wait:page(incomingUrl.searchParams.get('wait'),0,10)};
          return send(res,200,incomingUrl.searchParams.get('view')==='readiness'?await links.readiness(credential,options):await links.listen(credential,options));
        }
        if(route==='reply'&&req.method==='POST')return send(res,201,await links.reply(credential,await body(req)));
        if(route==='disconnect'&&req.method==='POST'){links.session(credential);return send(res,200,{ok:true,connection:await links.revoke(credential.id)});}
        throw new KTeamError('agent_operation_forbidden',403);
      }
      const bearer = typeof req.headers.authorization === 'string' ? req.headers.authorization.replace(/^Bearer /, '') : '';
      const client = tokens.find(entry => equal(entry.token, bearer));
      if (!client) throw new KTeamError('authentication_required', 401);
      const url = new URL(req.url ?? '/', 'http://kteam.local');
      const compatible = req.headers['x-kteam-api-version'] === String(API_VERSION)
        && req.headers['x-kteam-schema-version'] === String(SCHEMA_VERSION);
      if (url.pathname === '/v1/handshake' && req.method === 'GET') {
        return send(res, 200, { ok: true, product: 'KTeam', clientId: client.id,
          apiVersion: API_VERSION, schemaVersion: SCHEMA_VERSION, ownerEpoch: owner.epoch, instanceId,
          access: compatible ? 'read_write' : 'read_only',
          aimp: { specification: AIMP_SPEC, wire: AIMP_WIRE, implementedBaseline:'3.1-experimental', sessionNegotiation:false, templates:false, fastJoin:false, enabledLevels: ['L0'], compatibilityClaim: null,
            executionEnabled: false, localDiscussionPolicy:'experimental',reason:'full_core_l2_profile_not_verified' },
          capabilities: ['independent-model-settings','bundled-services','conversation-pins','peer-exchange-summary','working-bot-presence','master-team-awareness','bot-private-conversations','owned-platform-runtime','inline-a2ui','kteam-harness','existing-agent-roster','broker-owned-teams','aimp-l0-message','bounded-history','bounded-model-discussion','human-delivery-review','project-collaboration-v1','root-work-budget-v1','conversation-first-coordinator','guided-onboarding','original-agent-session-link','direct-local-agents','builtin-runtime-readiness','conversation-workspace'],
        });
      }
      if (req.method !== 'GET' && !compatible) throw new KTeamError('client_upgrade_required', 409);
      if(url.pathname==='/v1/shared-groups/settings'||url.pathname==='/v1/shared-groups/client'){
        if(client.id!=='kteam-main')throw new KTeamError('shared_admin_forbidden',403);
        if(url.pathname.endsWith('/client')&&req.method==='POST'){
          const input=record(await body(req));
          if(input.action==='pair-local'&&!sharedListener)throw new KTeamError('shared_listener_unavailable',503);
          return send(res,200,await sharedClient.run(input,sharedDevices));
        }
        if(req.method==='GET'&&url.pathname.endsWith('/settings'))return send(res,200,{
          ...sharedDevices.view(),listening:!!sharedListener,listenError:sharedListenError
        });
        if(req.method==='POST'&&url.pathname.endsWith('/settings')){
          const input=record(await body(req));
          if(typeof input.action==='string'&&input.action.startsWith('artifact-')){
            if((input.action==='artifact-assign'||input.action==='artifact-claim')&&!sharedListener)throw new KTeamError('shared_listener_unavailable',503);
            return send(res,200,await sharedArtifacts.admin(input));
          }
          fields(input,['action','trust','endpoint','inviteId','publicKey','deviceId']);
          if(input.action==='trust'){
            if(options.managedSharedListener&&!teamStore.state(sharedTLSKey))throw new KTeamError('shared_listener_setup_required',409);
            return send(res,200,sharedDevices.configureTrust(input.trust));
          }
          if(input.action==='enable'){
            await changeSharedListener(()=>enableSharedListener(input.endpoint));
            return send(res,200,{ok:true});
          }
          if(input.action==='disable'){
            await changeSharedListener(async()=>{
              teamStore.setState('shared-gateway-enabled:v1',false);
              const previous=sharedListener;
              sharedListener=undefined;
              await previous?.close();
            });
            return send(res,200,{ok:true});
          }
          if(input.action==='invite')return send(res,200,sharedDevices.invite());
          if(input.action==='approve')return send(res,200,sharedDevices.approve(text(input.inviteId,'invite_id'),text(input.publicKey,'public_key',2048)));
          if(input.action==='revoke')return send(res,200,await sharedGateway.serializeMutation(()=>{
            const deviceId=text(input.deviceId,'device_id');
            const result=sharedDevices.revoke(deviceId);
            sharedClient.invalidateLocal(sharedDevices.view().trust,deviceId);
            return result;
          }));
          if(input.action==='rotate-coordinator-key')return send(res,200,await sharedGateway.serializeMutation(()=>{
            sharedClient.invalidateLocal(sharedDevices.view().trust);
            return sharedDevices.rotateCoordinatorKey();
          }));
          throw new KTeamError('shared_admin_action_invalid');
        }
        throw new KTeamError('route_not_found',404);
      }
      if(url.pathname===artifactLocationRoute&&req.method==='POST'){
        if(client.id!=='kteam-main')throw new KTeamError('artifact_location_forbidden',403);
        const source=artifactDownloadIdentity(await body(req));
        if('htmlIndex' in source)throw new KTeamError('artifact_location_forbidden',403);
        if('toolCallId' in source){
          await conversations.scope(source.roomId);
          const path=generatedFilePath(teamStore,source.roomId,source.toolCallId);
          await conversations.scope(source.roomId);
          return send(res,200,{ok:true,path});
        }
        const file=await composerAttachments.publishedFile(source);
        return send(res,200,{ok:true,path:file.path});
      }
      if(url.pathname===artifactDownloadRoute&&req.method==='POST'){
        if(client.id!=='kteam-main')throw new KTeamError('artifact_download_forbidden',403);
        const source=artifactDownloadIdentity(await body(req));
        let name:string,data:Buffer;
        if('toolCallId' in source){
          await conversations.scope(source.roomId);
          ({name,data}=generatedFileBytes(teamStore,source.roomId,source.toolCallId));
          await conversations.scope(source.roomId);
        }else if('htmlIndex' in source){
          await conversations.scope(source.roomId);
          const message=await originalMessage(upstream,source.roomId,source.messageId);
          if(message?.roomId!==source.roomId||message.messageId!==source.messageId)throw new KTeamError('message_html_unavailable',404);
          const artifact=messageHtmlArtifacts(message)[source.htmlIndex];
          if(!artifact)throw new KTeamError('message_html_unavailable',404);
          await conversations.scope(source.roomId);
          name=artifact.name;
          data=Buffer.from(artifact.content,'utf8');
        }else{
          const file=await composerAttachments.publishedFile(source);
          name=file.file.name;
          data=file.body;
        }
        if(url.searchParams.get('metadata')==='1'){
          if(url.searchParams.get('preview')==='html'){
            if(!name.toLowerCase().endsWith('.html'))throw new KTeamError('message_html_unavailable',404);
            return send(res,200,{ok:true,name,bytes:data.length,sha256:createHash('sha256').update(data).digest('hex')});
          }
          return send(res,200,{ok:true,name});
        }
        res.writeHead(200,{'content-type':'application/octet-stream','content-length':data.length,'cache-control':'no-store','x-content-type-options':'nosniff'});
        res.end(data);
        return;
      }
      if(url.pathname==='/v1/mobile/settings'){if(client.id!=='kteam-main')throw new KTeamError('mobile_admin_forbidden',403);if(req.method==='GET')return send(res,200,{...mobileDevices.view(),port:mobileGateway.port,relayStatus:mobileGateway.relayStatus});if(req.method==='POST'){const input=record(await body(req));if(input.action==='invite')return send(res,200,mobileDevices.invite(mobileGateway.port,input.confirmation));const before=mobileDevices.enabled;const result=mobileDevices.configure(input);mobileGateway.reconcile();if(!mobileDevices.enabled)await mobileGateway.close();else if(!before)await mobileGateway.start();return send(res,200,{...result,port:mobileGateway.port,relayStatus:mobileGateway.relayStatus});}throw new KTeamError('route_not_found',404);}
      if(url.pathname==='/v1/host/stop'&&req.method==='POST'){if(client.id!=='kteam-main')throw new KTeamError('host_stop_forbidden',403);fields(record(await body(req)),[]);if(!shutdown)throw new KTeamError('host_starting',503);send(res,200,{ok:true,stopping:true});setImmediate(()=>{void shutdown!().catch(()=>{process.exitCode=1;});});return;}
      if(url.pathname.startsWith('/v1/conversation-view/')){
        if(client.id!=='kteam-main')throw new KTeamError('conversation_view_forbidden',403);
        if(req.method!=='POST')throw new KTeamError('route_not_found',404);
        const input=await body(req,96*1024);
        if(url.pathname==='/v1/conversation-view/watch'){
          const controller=new AbortController();
          const cancel=()=>controller.abort();
          res.once('close',cancel);
          try{
            if(res.destroyed)return;
            const result=await changes.wait(input,controller.signal);
            if(!res.destroyed)send(res,200,result);
            return;
          }finally{res.off('close',cancel);}
        }
        if(url.pathname==='/v1/conversation-view/updates')return send(res,200,await conversationUpdates.read(input));
        if(url.pathname==='/v1/conversation-view/history')return send(res,200,await conversationUpdates.history(input));
        if(url.pathname==='/v1/conversation-view/records')return send(res,200,await conversationUpdates.records(input));
        if(url.pathname==='/v1/conversation-view/output')return send(res,200,await new ToolOutput(upstream,teamStore).read(input));
        if(url.pathname==='/v1/conversation-view/detail')return send(res,200,await conversationUpdates.detail(input));
        throw new KTeamError('route_not_found',404);
      }
      if(url.pathname.startsWith('/v1/app/')){
        if(client.id!=='kteam-main')throw new KTeamError('app_settings_forbidden',403);
        if(url.pathname==='/v1/app/local-discovery'&&req.method==='GET')return send(res,200,await localDiscovery.catalog());
        if(url.pathname==='/v1/app/github-member/bridge'&&req.method==='POST')return send(res,200,automation.githubReads.exchange(await body(req,128*1024)));
        if(url.pathname==='/v1/app/obsidian-member/bridge'&&req.method==='POST')return send(res,200,automation.obsidianReads.exchange(await body(req,1024*1024)));
        if(url.pathname==='/v1/app/mac-personal/bridge'&&req.method==='POST')return send(res,200,await automation.macPersonal.exchange(await body(req,512*1024)));
        if(url.pathname==='/v1/app/imessage/bridge'&&req.method==='POST')return send(res,200,automation.imessage.exchange(await body(req,512*1024)));
        if(url.pathname==='/v1/app/mail-connectors'&&req.method==='GET')return send(res,200,await mailConnectors.view());
        if(url.pathname==='/v1/app/mail-connectors'&&req.method==='POST')return send(res,200,await mailConnectors.control(await body(req)));
        if(url.pathname==='/v1/app/enterprise-connectors'&&req.method==='GET')return send(res,200,await enterpriseConnectors.view());
        if(url.pathname==='/v1/app/enterprise-connectors'&&req.method==='POST')return send(res,200,await enterpriseConnectors.control(await body(req)));
        if(url.pathname==='/v1/app/integrations/cua'&&req.method==='POST')return send(res,200,await integrationSettings.controlCua(await body(req)));
        if(url.pathname==='/v1/app/plugins'&&req.method==='GET')return send(res,200,new Plugins(teamStore).list());
        if(url.pathname==='/v1/app/plugins/commands'&&req.method==='GET')return send(res,200,new Plugins(teamStore).commands());
        if(req.method==='POST'&&url.pathname.startsWith('/v1/app/plugins/')){
          const plugins=new Plugins(teamStore);
          switch(url.pathname){
            case '/v1/app/plugins/preview': return send(res,200,plugins.preview(await body(req,512*1024)));
            case '/v1/app/plugins/install': return send(res,200,plugins.install(await body(req,512*1024)));
            case '/v1/app/plugins/change': return send(res,200,plugins.change(await body(req)));
            case '/v1/app/plugins/draft': return send(res,200,plugins.draft(await body(req)));
          }
        }
        if(url.pathname==='/v1/app/space'){
          if(req.method==='GET')return send(res,200,{ok:true,space:spaceSettings(teamStore)});
          if(req.method==='POST')return send(res,200,{ok:true,space:saveSpaceSettings(teamStore,await body(req))});
        }
        if(url.pathname==='/v1/app/preferences'){
          if(req.method==='GET')return send(res,200,{ok:true,preferences:appPreferences(teamStore)});
          if(req.method==='POST')return send(res,200,{ok:true,preferences:saveAppPreferences(teamStore,await body(req))});
        }
        if(url.pathname==='/v1/app/notices/legacy-shared-services'&&req.method==='GET')return send(res,200,legacySharedNoticeView(options.root));
        if(url.pathname==='/v1/app/notices/legacy-shared-services/dismiss'&&req.method==='POST'){fields(record(await body(req)),[]);return send(res,200,dismissLegacySharedNotice(options.root));}
        if(url.pathname==='/v1/app/voice/duplex'&&req.method==='POST')return send(res,200,await voiceDuplex.handle(await body(req,16000)));
        if(url.pathname==='/v1/app/voice/stream'&&req.method==='POST')return send(res,200,await voiceStream.handle(await body(req,16000)));
        if(url.pathname==='/v1/app/voice/transcribe'&&req.method==='POST')return send(res,200,await transcribeAudio(await body(req,12*1024*1024)));
        if(url.pathname==='/v1/app/tool-lifecycle'&&req.method==='POST')return send(res,200,toolLifecycle(teamStore,await body(req)));
        if(url.pathname==='/v1/app/tool-permissions'&&req.method==='GET')return send(res,200,{ok:true,permissions:approvals.permissions.list()});
        if(url.pathname==='/v1/app/tool-permissions/revoke'&&req.method==='POST')return send(res,200,approvals.permissions.revoke(await body(req)));
        if(url.pathname==='/v1/app/integrations'&&req.method==='GET')return send(res,200,await integrationSettings.view());
        if(url.pathname==='/v1/app/integrations'&&req.method==='POST'){
          const input=record(await body(req)),result=await integrationSettings.save(input);
          if(input.section==='approval')await approvals.invalidateApprovalSettings();
          return send(res,200,result);
        }
        if(url.pathname==='/v1/app/integrations/import-mcp'&&req.method==='POST')return send(res,200,await integrationSettings.importMcp(await body(req,512*1024)));
        if(url.pathname==='/v1/app/integrations/test'&&req.method==='POST')return send(res,200,await integrationSettings.test(await body(req)));
        if(url.pathname==='/v1/app/resources'&&req.method==='GET')return send(res,200,{ok:true,...await appResources()});
        throw new KTeamError('app_settings_operation_forbidden',403);
      }
      if(url.pathname==='/v1/screen-assist/preferences'&&!url.searchParams.size&&['GET','POST'].includes(req.method??'')){
        if(client.id!=='kteam-main')throw new KTeamError('user_action_required',403);
        return send(res,200,await screenAssist.preferences(req.method==='POST'?await body(req):undefined));
      }
      if(url.pathname==='/v1/screen-assist'&&req.method==='POST'&&!url.searchParams.size){
        if(client.id!=='kteam-main')throw new KTeamError('user_action_required',403);
        return send(res,200,await screenAssist.invoke(await body(req,6*1024*1024)));
      }
      if(url.pathname.startsWith('/v1/business-followups')){
        if(client.id!=='kteam-main')throw new KTeamError('user_action_required',403);
        if(url.pathname==='/v1/business-followups/assist-write'&&req.method==='POST'&&!url.searchParams.size)return send(res,200,await assistWrites.invoke(await body(req)));
        if(url.pathname==='/v1/business-followups/due'&&req.method==='GET'&&!url.searchParams.size)return send(res,200,await businessDue(businessFollowups));
        if(url.pathname==='/v1/business-followups/advice'&&req.method==='POST'&&!url.searchParams.size)return send(res,200,await businessAdvice.suggest(await body(req)));
        if(url.pathname==='/v1/business-followups'&&req.method==='GET'){
          const after=url.searchParams.get('after')??undefined;
          if(url.searchParams.size!==(after===undefined?1:2)||!url.searchParams.has('roomId'))throw new KTeamError('followup_invalid');
          return send(res,200,await businessFollowups.page(text(url.searchParams.get('roomId'),'room_id'),after));
        }
        if(url.pathname==='/v1/business-followups/change'&&req.method==='POST'&&!url.searchParams.size)return send(res,200,await businessFollowups.change(await body(req)));
      }
      if(url.pathname==='/v1/routines'||url.pathname==='/v1/routines/remove'||url.pathname==='/v1/routines/pause'||url.pathname==='/v1/routines/trial'){
        if(client.id!=='kteam-main')throw new KTeamError('user_action_required',403);
        if(url.pathname==='/v1/routines'&&req.method==='GET'){
          const roomId=url.searchParams.get('roomId')??'';
          const routines=await automation.routines.list(roomId);
          return send(res,200,{...routines,assistantDaily:dailyWork.routineSummary(roomId)});
        }
        if(url.pathname==='/v1/routines'&&req.method==='POST')return send(res,200,await automation.routines.save(await body(req)));
        if(url.pathname==='/v1/routines/trial'&&req.method==='POST'){const result=await automation.routines.trial(await body(req));void automation.tick();return send(res,200,result);}
        if(url.pathname==='/v1/routines/pause'&&req.method==='POST')return send(res,200,await automation.routines.pause(await body(req)));
        if(url.pathname==='/v1/routines/remove'&&req.method==='POST')return send(res,200,await automation.routines.remove(await body(req)));
        throw new KTeamError('route_not_found',404);
      }
      if(url.pathname==='/v1/work/pause-all'||url.pathname==='/v1/work/resume-all'){
        if(client.id!=='kteam-main')throw new KTeamError('app_settings_forbidden',403);
        if(req.method==='POST')return send(res,200,await (url.pathname.endsWith('/pause-all')?automation.pauseAll():automation.resumeAll()));
      }
      if(url.pathname==='/v1/block-codes'&&req.method==='GET'){
        const code=url.searchParams.get('code');
        const codes=code===null?blockCodes:blockCodes.filter(row=>row.code===code);
        if(!codes.length||url.searchParams.getAll('code').length>1)throw new KTeamError('invalid_input');
        return send(res,200,{ok:true,codes});
      }
      if (url.pathname === '/v1/status' && req.method === 'GET') return send(res, 200, { ok: true, ownerEpoch: owner.epoch, instanceId, workPaused:teamStore.workPaused(), upstream: await upstream.probe() });
      if(url.pathname==='/v1/builtin-agent'&&req.method==='GET')return send(res,200,{ok:true,agent:await builtinAgent.status(url.searchParams.get('modelId')??undefined)});
      if(url.pathname==='/v1/builtin-agent/probe'&&req.method==='POST')return send(res,202,{ok:true,agent:await builtinAgent.start(await body(req))});
      if(url.pathname==='/v1/local-agents'&&req.method==='GET')return send(res,200,await localAgents.catalog());
      if(url.pathname==='/v1/local-agents/probe'&&req.method==='POST'){
        const input=record(await body(req)),member=Object.hasOwn(input,'botId');
        if(member&&client.id!=='kteam-main')throw new KTeamError('user_action_required',403);
        return send(res,member?200:202,{ok:true,probe:await localAgents.startProbe(input)});
      }
      const nativeProbe=/^\/v1\/local-agents\/([a-z0-9-]+)\/probe$/.exec(url.pathname)?.[1];if(isLocalAgent(nativeProbe)&&req.method==='GET')return send(res,200,{ok:true,probe:localAgents.probeView(nativeProbe)});
      if(url.pathname==='/v1/local-agents/bind'&&req.method==='POST'){const input=record(await body(req));if(typeof input.botId!=='string')throw new KTeamError('invalid_bot_id');return send(res,200,await changeSource(input.botId,()=>localAgents.bind(input,links)));}
      if(url.pathname==='/v1/local-agents/create'&&req.method==='POST')return send(res,201,await localAgents.create(await body(req),coordinator));
      if(url.pathname==='/v1/conversations/new'&&req.method==='POST')return send(res,201,await coordinator.newConversation(await body(req),{requestSource:'user'}));
      if(url.pathname==='/v1/onboarding/ensure'&&req.method==='POST'){if(client.id!=='kteam-main')throw new KTeamError('app_settings_forbidden',403);fields(record(await body(req)),[]);return send(res,200,await onboarding.ensureConfigured());}
      if(url.pathname==='/v1/onboarding'&&req.method==='GET')return send(res,200,{ok:true,onboarding:onboarding.snapshot()});
      if(url.pathname==='/v1/onboarding'&&req.method==='POST')return send(res,200,{ok:true,onboarding:onboarding.update(await body(req))});
      if(url.pathname==='/v1/onboarding/create'&&req.method==='POST')return send(res,201,{ok:true,...await onboarding.create(await body(req))});
      if(url.pathname==='/v1/onboarding/finish'&&req.method==='POST')return send(res,200,{ok:true,onboarding:await onboarding.finish(await body(req))});
      if(url.pathname==='/v1/agent-links'&&req.method==='GET')return send(res,200,{ok:true,connections:links.list()});
      if(url.pathname==='/v1/agent-links'&&req.method==='POST'){const input=record(await body(req));if(!isSessionAgentSource(input.driver))throw new KTeamError('native_known_requires_direct',409);return send(res,201,{ok:true,connection:await links.invite(input),dataRoot:options.root});}
      const linkRoute=/^\/v1\/agent-links\/(invite-[a-f0-9]{32})\/(status|approve|revoke)$/.exec(url.pathname);
      if(linkRoute){const id=linkRoute[1]!,action=linkRoute[2];if(action==='status'&&req.method==='GET')return send(res,200,{ok:true,connection:links.view(id),dataRoot:options.root});if(action==='approve'&&req.method==='POST'){const value=record(await body(req));if(Object.keys(value).some(k=>k!=='expectedHash'))throw new KTeamError('unknown_field');const current=links.view(id) as any;const op=teamStore.operation('agent-link:'+id);const activate=()=>links.approve({id,expectedHash:value.expectedHash});return send(res,200,{ok:true,connection:op.existingBotId?await changeSource(op.existingBotId,activate):await activate()});}if(action==='revoke'&&req.method==='POST')return send(res,200,{ok:true,connection:await links.revoke(id)});}
      if(url.pathname==='/v1/bot-profile'&&req.method==='POST'){const value=record(await body(req));if(typeof value.botId!=='string')throw new KTeamError('invalid_bot_id');return send(res,200,await changeSource(value.botId,()=>saveBotProfile(upstream,teamStore,value)));}
      if(url.pathname==='/v1/bot-source'&&req.method==='POST'){const value=record(await body(req));if(typeof value.botId!=='string')throw new KTeamError('invalid_bot_id');return send(res,200,await changeSource(value.botId,()=>links.useSystem(value),teamStore.binding(value.botId)?.kind==='xiaok-hosted'));}
      if(url.pathname==='/v1/tool-approvals'&&req.method==='GET')return send(res,200,{ok:true,approvals:approvals.list(),recent:approvals.recent(),...(client.id==='kteam-main'?{statistics:approvals.statistics()}:{})});
      if(url.pathname==='/v1/tool-approvals/decide'&&req.method==='POST'){if(client.id!=='kteam-main')throw new KTeamError('app_settings_forbidden',403);return send(res,200,await approvals.decide(await body(req)));}
      if(url.pathname==='/v1/decision-models'&&req.method==='GET')return send(res,200,{ok:true,...await decisionModels()});
      if(url.pathname.startsWith('/v1/desktop-notifications')){if(client.id!=='kteam-main')throw new KTeamError('notification_client_forbidden',403);if(url.pathname==='/v1/desktop-notifications/settings'){if(req.method==='GET')return send(res,200,notifications.settings());if(req.method==='POST')return send(res,200,saveNotificationPreferences(teamStore,await body(req)));}if(req.method==='GET'&&url.pathname==='/v1/desktop-notifications/pending')return send(res,200,await notifications.pending());if(req.method==='POST'&&url.pathname==='/v1/desktop-notifications/test')return send(res,200,notifications.test());if(req.method==='POST'&&url.pathname==='/v1/desktop-notifications/claim')return send(res,200,await notifications.claim(await body(req)));if(req.method==='POST'&&url.pathname==='/v1/desktop-notifications/receipt')return send(res,200,notifications.acknowledge(await body(req)));if(req.method==='POST'&&url.pathname==='/v1/desktop-notifications/locate')return send(res,200,await notifications.locate(await body(req)));throw new KTeamError('route_not_found',404);}
      if(url.pathname==='/v1/assistant/workbench'&&req.method==='GET'){if(client.id!=='kteam-main')throw new KTeamError('assistant_workbench_forbidden',403);return send(res,200,await automation.assistant.workbench());}
      if(url.pathname==='/v1/assistant/workbench/locate'&&req.method==='POST'){if(client.id!=='kteam-main')throw new KTeamError('assistant_workbench_forbidden',403);return send(res,200,await automation.assistant.locateAttention(await body(req)));}
      if(url.pathname==='/v1/assistant/state'&&req.method==='GET')return send(res,200,{ok:true,...automation.assistant.state()});
      if(url.pathname.startsWith('/v1/assistant/daily')){
        if(client.id!=='kteam-main')throw new KTeamError('assistant_scope_required',403);
        await automation.assistant.verifyDailyScope();
        const action=url.pathname.slice('/v1/assistant/daily'.length);
        if(req.method==='GET'){
          if(action==='/plan')return send(res,200,await dailyWork.clientPlan());
          if(action==='/watches')return send(res,200,await dailyWork.watches.view());
          if(action==='/today')return send(res,200,await dailyWork.view());
          if(action==='/sources')return send(res,200,await dailyWork.catalog(url.searchParams.get('yzj')==='1'));
        }
        if(req.method==='POST'){
          if(action==='/restore-replies')return send(res,200,await dailyWork.restoreCardReplies(await body(req),automation.assistant.identity()!));
          if(action==='/reply-address')return send(res,200,await dailyWork.setReplyAddress(await body(req),automation.assistant.identity()!));
          if(action==='/send-reply')return send(res,200,await dailyWork.sendCardReply(await body(req),automation.assistant.identity()!));
          if(action==='/attention'){
            const input=await body(req);
            await automation.assistant.verifyDailyScope();
            return send(res,200,setAssistantDailyAttention(teamStore,automation.assistant.identity()!,input));
          }
          if(action==='/watch')return send(res,200,await dailyWork.watches.change(await body(req)));
          if(action==='/preset')return send(res,200,await dailyWork.choosePreset(await body(req)));
          if(action==='/confirm')return send(res,200,await dailyWork.confirm(await body(req)));
          if(action==='/refresh')return send(res,200,await dailyWork.refresh());
          if(action==='/news')return send(res,200,await dailyWork.news(await body(req)));
          if(action==='/snooze')return send(res,200,await dailyWork.snooze(await body(req)));
          if(action==='/reply-draft')return send(res,200,await dailyWork.replyDraft(await body(req),automation.assistant.identity()!.botId));
          if(action==='/original'){
           const input=record(await body(req));
           return send(res,200,'messageId' in input?await dailyWork.cardOriginal(input,automation.assistant.identity()!):await dailyWork.original(input));
          }
        }
        throw new KTeamError('route_not_found',404);
      }
      if(url.pathname==='/v1/assistant/proactivity'&&req.method==='POST'){if(client.id!=='kteam-main')throw new KTeamError('assistant_scope_required',403);const input=record(await body(req));if(Object.keys(input).some(k=>k!=='enabled')||typeof input.enabled!=='boolean')throw new KTeamError('invalid_input');return send(res,200,{ok:true,...automation.assistant.setEnabled(input.enabled)});}
      if(url.pathname.startsWith('/v1/team-recipes/')){if(client.id!=='kteam-main')throw new KTeamError('recipe_client_forbidden',403);const recipes=new TeamRecipes(upstream,teamStore,coordinator,teamRoles);if(req.method==='GET'&&url.pathname==='/v1/team-recipes/imports')return send(res,200,recipes.imports());if(req.method==='GET'&&url.pathname==='/v1/team-recipes/export')return send(res,200,await recipes.export(url.searchParams.get('roomId')??''));if(req.method==='POST'&&url.pathname==='/v1/team-recipes/preview')return send(res,200,await recipes.preview(await body(req,80*1024)));if(req.method==='POST'&&url.pathname==='/v1/team-recipes/import')return send(res,200,await recipes.import(await body(req)));throw new KTeamError('route_not_found',404);}
      if(url.pathname==='/v1/bot-questions/answer'&&req.method==='POST')return send(res,200,await automation.privateChats!.answer(await body(req)));
      if(url.pathname==='/v1/work-facts'&&req.method==='GET')return send(res,200,await workFacts.list());
      if(url.pathname==='/v1/work-facts/locate'&&req.method==='POST'){
        if(client.id!=='kteam-main')throw new KTeamError('work_fact_forbidden',403);
        return send(res,200,await workFacts.locate(await body(req)));
      }
      if(url.pathname==='/v1/project-review'){
        if(client.id!=='kteam-main')throw new KTeamError('project_review_forbidden',403);
        const roomId=url.searchParams.get('roomId')??'';
        if(req.method==='GET')return send(res,200,await projectReview.view(roomId));
        if(req.method==='POST')return send(res,200,await projectReview.change(roomId,await body(req)));
        throw new KTeamError('route_not_found',404);
      }
      if(url.pathname==='/v1/team-workspace'){if(client.id!=='kteam-main')throw new KTeamError('app_settings_forbidden',403);const service=new TeamWorkspace(upstream,teamStore),roomId=url.searchParams.get('roomId')??'';if(req.method==='GET')return send(res,200,await service.view(roomId));if(req.method==='POST')return send(res,200,await service.save(roomId,await body(req)));throw new KTeamError('route_not_found',404);}
      if(url.pathname==='/v1/member-workspace'||url.pathname.startsWith('/v1/member-workspace/')){if(client.id!=='kteam-main')throw new KTeamError('member_workspace_forbidden',403);const member=new MemberWorkspace(upstream,teamStore),botId=url.searchParams.get('botId')??'',roomId=url.searchParams.get('roomId')??'';if(req.method==='GET'&&url.pathname==='/v1/member-workspace')return send(res,200,await member.view(botId,roomId));if(req.method==='GET'&&url.pathname==='/v1/member-workspace/library')return send(res,200,await member.library(botId,roomId));if(req.method==='GET'&&url.pathname==='/v1/member-workspace/check')return send(res,200,await member.check(botId,roomId));if(req.method==='GET'&&url.pathname==='/v1/member-workspace/folder')return send(res,200,await member.folder(botId,roomId,Number(url.searchParams.get('expectedProfileRevision')??'invalid')));if(req.method==='POST'&&url.pathname==='/v1/member-workspace/recover')return send(res,200,await member.recover(await body(req)));throw new KTeamError('route_not_found',404);}
      if(url.pathname==='/v1/bot-memory'||url.pathname.startsWith('/v1/bot-memory/')){if(client.id!=='kteam-main')throw new KTeamError('memory_review_client_forbidden',403);const memory=new BotMemory(upstream,teamStore);if(req.method==='GET'&&url.pathname==='/v1/bot-memory')return send(res,200,await memory.view({botId:url.searchParams.get('botId')??'',roomId:url.searchParams.get('roomId')??undefined,backend:url.searchParams.get('backend')??undefined,layer:Number(url.searchParams.get('layer')??0),after:url.searchParams.get('after')??undefined,query:url.searchParams.get('query')??undefined}));if(req.method==='POST'){const input=await body(req),method=url.pathname.slice('/v1/bot-memory/'.length);if(method==='detail')return send(res,200,await memory.detail(input));if(method==='preview')return send(res,200,await memory.preview(input));if(method==='change')return send(res,200,await memory.change(input));if(method==='undo')return send(res,200,await memory.undo(input));}throw new KTeamError('route_not_found',404);}
      if(url.pathname==='/v1/bot-tool-scope'){if(client.id!=='kteam-main')throw new KTeamError('app_settings_forbidden',403);const tools=new BotToolScopes(upstream,teamStore);if(req.method==='GET')return send(res,200,await tools.view(url.searchParams.get('botId')??'',url.searchParams.get('roomId')??undefined));if(req.method==='POST')return send(res,200,await tools.save(await body(req)));throw new KTeamError('route_not_found',404);}
      if(url.pathname.startsWith('/v1/skill-learning')){if(client.id!=='kteam-main')throw new KTeamError('app_settings_forbidden',403);const learning=new SkillLearning(upstream,teamStore);if(url.pathname==='/v1/skill-learning'&&req.method==='GET')return send(res,200,await learning.list(url.searchParams.get('botId')??'',url.searchParams.get('roomId')??undefined));if(req.method==='POST'&&url.pathname==='/v1/skill-learning/save')return send(res,200,await learning.save(await body(req)));if(req.method==='POST'&&url.pathname==='/v1/skill-learning/undo')return send(res,200,await learning.undo(await body(req)));if(req.method==='POST'&&url.pathname==='/v1/skill-learning/dismiss')return send(res,200,await learning.dismiss(await body(req)));throw new KTeamError('route_not_found',404);}
      if(url.pathname==='/v1/bot-capabilities'&&req.method==='GET'){if(client.id!=='kteam-main')throw new KTeamError('app_settings_forbidden',403);return send(res,200,await new BotCapabilities(upstream,teamStore).view(url.searchParams.get('botId')??'',url.searchParams.get('roomId')??undefined,()=>mailConnectors.capabilityAccounts()));}
      if(['/v1/bot-skill-preview','/v1/bot-skill-pin'].includes(url.pathname)&&req.method==='POST'){if(client.id!=='kteam-main')throw new KTeamError('app_settings_forbidden',403);const skills=new BotCapabilities(upstream,teamStore);return send(res,200,await (url.pathname.endsWith('preview')?skills.preview(await body(req)):skills.pin(await body(req))));}
      if(url.pathname==='/v1/bot-skills'&&req.method==='POST'){if(client.id!=='kteam-main')throw new KTeamError('app_settings_forbidden',403);return send(res,200,await new BotCapabilities(upstream,teamStore).save(await body(req)));}
      if(url.pathname==='/v1/bot-followups'&&req.method==='GET'){if(client.id!=='kteam-main')throw new KTeamError('app_settings_forbidden',403);return send(res,200,await new Followups(upstream,teamStore).list(url.searchParams.get('botId')??'',url.searchParams.get('roomId')??undefined));}
      if(url.pathname==='/v1/bot-followups/cancel'&&req.method==='POST'){if(client.id!=='kteam-main')throw new KTeamError('app_settings_forbidden',403);return send(res,200,await new Followups(upstream,teamStore).cancel(await body(req)));}
      if(url.pathname==='/v1/bot-questions'&&req.method==='GET')return send(res,200,{ok:true,workingBotIds:teamStore.workingBotIds(),questions:automation.privateChats?.questions()??[]});
      if(url.pathname==='/v1/status-board'||url.pathname==='/v1/status-board/share'){
        if(client.id!=='kteam-main')throw new KTeamError('status_board_forbidden',403);
        if(url.pathname==='/v1/status-board/share'){if(req.method!=='GET')throw new KTeamError('route_not_found',404);return send(res,200,statusBoard.share());}
        if(req.method==='GET')return send(res,200,statusBoard.view());
        if(req.method==='POST'){fields(record(await body(req)),[]);return send(res,200,await statusBoard.refresh());}
        throw new KTeamError('route_not_found',404);
      }
      if(url.pathname==='/v1/inbox'&&req.method==='GET')return send(res,200,projectInbox(inboxState,inboxSource()));
      if(url.pathname==='/v1/inbox/change'&&req.method==='POST'){if(client.id!=='kteam-main')throw new KTeamError('inbox_client_forbidden',403);const input=record(await body(req));const current=input.collection==='attention'?(await automation.assistant.workbench(true)).items:Object.entries(inboxSource()).flatMap(([key,rows])=>Array.isArray(rows)&&['questions','approvals','proposals','creations','jobs'].includes(key)?rows.map(item=>inboxState.project(({questions:'question',approvals:'approval',proposals:'proposal',creations:'creation',jobs:'job'} as Record<string,string>)[key]!,item)):[]);return send(res,200,inboxState.change(input,current));}
      if(url.pathname==='/v1/creations/resume'&&req.method==='POST'){const result=await coordinator.resumeCreation(await body(req),{requestSource:'user'});return send(res,200,{...result,roomId:result.roomId??result.room?.roomId});}
      if(url.pathname==='/v1/bootstrap'&&req.method==='POST')return send(res,200,{ok:true,...await coordinator.bootstrap({requestSource:'user'})});
      if(url.pathname==='/v1/direct'&&req.method==='POST'){const input=record(await body(req));if(Object.keys(input).some(k=>k!=='botId')||typeof input.botId!=='string')throw new KTeamError('invalid_input');return send(res,200,{ok:true,...await coordinator.direct(input.botId,{requestSource:'user'})});}
      if(url.pathname==='/v1/proposals/accept'&&req.method==='POST'){const input=record(await body(req));if(typeof input.roomId!=='string'||typeof input.proposalId!=='string'||typeof input.expectedHash!=='string')throw new KTeamError('invalid_input');const result=await coordinator.accept(input as any,{requestSource:'user'});void automation.tick();return send(res,200,{ok:true,...result});}
      if(url.pathname==='/v1/model-settings/test-local'&&req.method==='POST'&&!url.searchParams.size){
        if(client.id!=='kteam-main')throw new KTeamError('user_action_required',403);
        return send(res,200,await testLocalVoiceModel(modelSettings,await body(req)));
      }
      if(url.pathname==='/v1/model-settings'&&req.method==='GET')return send(res,200,await modelSettings.view());
      if(req.method==='POST'&&url.pathname.startsWith('/v1/model-settings/')){const action=url.pathname.slice('/v1/model-settings/'.length),input=await body(req,2*1024*1024);if(action==='discover')return send(res,200,await modelSettings.discover(input));if(action==='remove')return send(res,200,await modelSettings.remove(input));if(action==='model')return send(res,200,await modelSettings.save(input));if(action==='storage')return send(res,200,await modelSettings.storage(input));if(action==='decision')return send(res,200,await modelSettings.decision(input));if(action==='import-xiaok')return send(res,200,await modelSettings.importXiaok(input));if(action==='import-provider')return send(res,200,await modelSettings.importProvider(input));throw new KTeamError('route_not_found',404);}
      if(url.pathname==='/v1/services/ensure'&&req.method==='POST'){await (ensuringServices??=(ensureSharedServices(loadConfig(options.root),options.root).finally(()=>{ensuringServices=undefined;})));return send(res,200,{ok:true,upstream:await upstream.probe()});}
      if (url.pathname === '/v1/models' && req.method === 'GET') return send(res,200,{ok:true,...await modelCatalog()});
      if (url.pathname === '/v1/bot-create' && req.method === 'POST') {
        return send(res,201,await coordinator.createMember(await body(req),{requestSource:'user'}));
      }
      if (url.pathname === '/v1/bots' && req.method === 'GET') {const result=await collaboration.bots();return send(res,200,{...result,bots:result.bots.map(bot=>({...bot,isAssistant:automation.assistant.identity()?.botId===bot.id,binding:teamStore.binding(String(bot.id)),connection:links.forBot(String(bot.id))}))});}
      if (url.pathname === '/v1/runtimes' && req.method === 'GET') return send(res, 200, await collaboration.runtimes());
      if (url.pathname === '/v1/teams') {
        if (req.method === 'GET') {
          const result=await collaboration.teams(),managed=(result.rooms as any[]).filter(room=>teamStore.settings(room.roomId)),present=new Set(managed.map(room=>room.roomId));for(const id of directoryMembers.keys())if(!present.has(id))directoryMembers.delete(id);
          const rooms=await Promise.all(managed.map(async room=>{const kind=teamStore.settings(room.roomId)?.kind??'group';let memberAgentIds:string[]|undefined;if(kind==='group'){const previous=directoryMembers.get(room.roomId);if(previous&&previous.revision===room.revision&&Date.now()-previous.at<10000)memberAgentIds=previous.ids;else{const snapshot=await upstream.membership(room.roomId),ids=(snapshot.members as any[]).filter(m=>m.status==='active'&&m.subject?.kind==='agent').map(m=>String(m.subject.logicalAgentId));directoryMembers.set(room.roomId,{revision:Number((snapshot.room as any).revision),at:Date.now(),ids});memberAgentIds=ids;}}return {...room,kind,memberAgentIds,pinnedAt:teamStore.state<any>('sidebar:'+room.roomId)?.pinnedAt??null,botId:teamStore.state<any>('conversation:'+room.roomId)?.members?.length===1?teamStore.state<any>('conversation:'+room.roomId)?.members[0]?.botId:undefined};}));
          return send(res,200,{...result,rooms:await sidebar.decorate(rooms)});
        }
        if (req.method === 'POST') {
          return send(res,201,await coordinator.createGroup(await body(req),{requestSource:'user'}));
        }
      }
      if(url.pathname.startsWith('/v1/composer-attachments')){if(client.id!=='kteam-main')throw new KTeamError('attachment_client_forbidden',403);if(req.method==='GET'&&url.pathname==='/v1/composer-attachments')return send(res,200,await composerAttachments.view(url.searchParams.get('roomId')??''));if(req.method==='GET'&&url.pathname==='/v1/composer-attachments/content')return send(res,200,await composerAttachments.content({roomId:url.searchParams.get('roomId')??'',id:url.searchParams.get('id')??''}));if(req.method==='POST'&&url.pathname==='/v1/composer-attachments/upload')return send(res,201,await composerAttachments.stage(await body(req,8*1024*1024)));if(req.method==='POST'&&url.pathname==='/v1/composer-attachments/cancel')return send(res,200,await composerAttachments.cancel(await body(req)));if(req.method==='POST'&&url.pathname==='/v1/composer-attachments/send'){const input=record(await body(req));await new BotCapabilities(upstream,teamStore).validateCommand(String(input.roomId??''),String(input.text??''));const result=await composerAttachments.send(input);void automation.tick();return send(res,201,result);}if(req.method==='POST'&&url.pathname==='/v1/composer-attachments/cancel-send')return send(res,200,await composerAttachments.cancelSend(await body(req)));if(req.method==='POST'&&url.pathname==='/v1/composer-attachments/preview')return send(res,200,await composerAttachments.preview(await body(req)));throw new KTeamError('route_not_found',404);}
      if(url.pathname==='/v1/work-inputs'||url.pathname==='/v1/work-inputs/release'){if(client.id!=='kteam-main')throw new KTeamError('work_input_forbidden',403);if(req.method==='GET'&&url.pathname==='/v1/work-inputs')return send(res,200,await automation.inputs!.view(url.searchParams.get('roomId')??''));if(req.method==='POST'){const result=url.pathname.endsWith('/release')?await automation.inputs!.release(await body(req)):await (async()=>{const input=record(await body(req));await new BotCapabilities(upstream,teamStore).validateCommand(String(input.roomId??''),String(input.text??''));return automation.inputs!.submit(input);})();void automation.tick();return send(res,201,result);}throw new KTeamError('route_not_found',404);}
      if(url.pathname==='/v1/codex/model-settings'){
        if(client.id!=='kteam-main')throw new KTeamError('user_action_required',403);
        if(req.method==='GET')return send(res,200,await codexModelView(teamStore,text(url.searchParams.get('botId'),'bot_id')));
        if(req.method==='POST')return send(res,200,await saveCodexModelSettings(teamStore,await body(req)));
      }
      if(url.pathname==='/v1/codex/write-grant'){
        if(client.id!=='kteam-main')throw new KTeamError('user_action_required',403);
        if(req.method==='GET'){
          const botId=text(url.searchParams.get('botId'),'bot_id');assertCodexBinding(teamStore,botId);
          return send(res,200,{ok:true,supported:process.platform==='darwin',grant:codexWriteGrant(teamStore,botId)});
        }
        if(req.method==='POST'){
          const input=record(await body(req)),botId=text(input.botId,'bot_id');fields(input,['botId','path','expectedRevision']);assertCodexBinding(teamStore,botId);
          if(codexWriteGrant(teamStore,botId).revision!==input.expectedRevision)throw new KTeamError('codex_write_grant_changed',409);
          if(input.path!==null&&process.platform!=='darwin')throw new KTeamError('native_codex_write_sandbox_unavailable',409);
          const grant=await localAgents.changeCodexGrant(botId,()=>saveCodexWriteGrant(teamStore,input));
          return send(res,200,{ok:true,supported:process.platform==='darwin',grant});
        }
      }
      if(url.pathname==='/v1/codex/dispatch'&&req.method==='POST'){
        if(client.id!=='kteam-main')throw new KTeamError('user_action_required',403);
        const input=record(await body(req));fields(input,['envelope','botId','allowWrite','expectedGrantRevision','isolatedWorkspace','previousJobId']);
        const envelope=validateL0(input.envelope),botId=text(input.botId,'bot_id');
        if(typeof input.allowWrite!=='boolean'||input.isolatedWorkspace!==undefined&&typeof input.isolatedWorkspace!=='boolean')throw new KTeamError('invalid_input');
        const previousJobId=input.previousJobId===undefined?undefined:text(input.previousJobId,'job_id');
        const isolated=input.isolatedWorkspace===true;
        if(isolated&&!input.allowWrite||previousJobId&&!isolated)throw new KTeamError('invalid_input');
        const settings=teamStore.settings(envelope.room_id),membership=await upstream.membership(envelope.room_id);
        await coordinator.guardConversation(envelope.room_id,membership);
        if(settings?.kind!=='group'||settings.delivery==='external-agent'||!(membership.members as any[]).some(member=>member.status==='active'&&member.subject?.kind==='agent'&&member.subject.logicalAgentId===botId))throw new KTeamError('codex_dispatch_member_unavailable',403);
        const binding=assertCodexBinding(teamStore,botId),grant=codexWriteGrant(teamStore,botId);
        if(input.allowWrite&&(!Number.isSafeInteger(input.expectedGrantRevision)||Number(input.expectedGrantRevision)<0))throw new KTeamError('invalid_input');
        const existing=teamStore.operation('codex-dispatch:'+envelope.id);
        if(input.allowWrite&&!existing&&input.expectedGrantRevision!==grant.revision)throw new KTeamError('codex_write_grant_changed',409);
        const dispatch:CodexDispatch={botId,bindingRevision:binding.revision,allowWrite:input.allowWrite,grantRevision:input.allowWrite?Number(input.expectedGrantRevision):grant.revision,path:grant.path};
        if(existing){
          if(!!existing.workspace!==isolated||existing.workspace?.previousJobId!==previousJobId||existing.workspace?.approvedJobId)throw new KTeamError('codex_dispatch_conflict',409);
          dispatch.workspace=existing.workspace;
        }else if(previousJobId){
          const prior=teamStore.job(previousJobId);
          const previous=prior?.codexDispatch as CodexDispatch|undefined;
          const result=prior?.results?.find((item:any)=>item.botId===botId&&typeof item.taskRef==='string'&&item.messageId===envelope.reply_to);
          if(prior?.roomId!==envelope.room_id||prior.state!=='delivered'||!prior.codexWorkspace||!previous?.workspace||
             previous.botId!==botId||previous.bindingRevision!==binding.revision||previous.grantRevision!==grant.revision||
             !result?.messageId)throw new KTeamError('codex_workspace_continuation_invalid',409);
          if(teamStore.operation('codex-continuation:'+previousJobId))throw new KTeamError('codex_workspace_already_continued',409);
          dispatch.workspace={...previous.workspace,approvedJobId:undefined,previousJobId,originalMessageId:previous.workspace.originalMessageId??prior.originId,expectedHead:prior.codexWorkspace.head};
          codexWorkspaceDirectory(teamStore,dispatch);
        }else if(isolated){
          const bot=((await upstream.listBots()).agents as any[]).find(item=>item.id===botId);
          if(!bot)throw new KTeamError('codex_dispatch_member_unavailable',403);
          const workspace=configuredWorkspace(teamStore,envelope.room_id,profile(bot).workspace);
          dispatch.workspace=await planCodexWorkspace(teamStore,dispatch,envelope.id,workspace);
        }
        return send(res,201,await sendHumanMessage(envelope,dispatch));
      }
      if(url.pathname==='/v1/codex/workspace/approve'&&req.method==='POST'){
        if(client.id!=='kteam-main')throw new KTeamError('user_action_required',403);
        const input=record(await body(req));fields(input,['roomId','jobId','id']);
        const roomId=text(input.roomId,'room_id'),jobId=text(input.jobId,'job_id'),id=text(input.id,'message_id');
        const membership=await upstream.membership(roomId);
        await coordinator.guardConversation(roomId,membership);
        const job=teamStore.job(jobId),proposal=job?.codexWorkspaceRequest;
        if(job?.roomId!==roomId||job.trigger||job.state!=='blocked'||job.failure?.code!=='codex_workspace_approval_required'||!proposal||
           teamStore.settings(roomId)?.kind!=='group'||!(membership.members as any[]).some(member=>member.status==='active'&&member.subject?.logicalAgentId===proposal.botId)){
          throw new KTeamError('codex_workspace_approval_invalid',409);
        }
        const source=(await upstream.conversationMessage(roomId,job.originId)).message as any;
        if(source?.sender?.kind!=='user'||source.sender.userId!=='user.local'||typeof source.text!=='string')throw new KTeamError('codex_workspace_approval_invalid',409);
        const envelope=validateL0({aimp:'1.0',id,room_id:roomId,thread_id:source.threadId,from:LOCAL_HUMAN,to:[],mentions:['agent://kteam.local/'+proposal.botId],
          ts:new Date().toISOString(),act:'chat',source_level:'principal',classification:'internal',
          reply_to:source.messageId,body:'同意在独立 Git 工作区执行这项任务。'});
        const existing=teamStore.operation('codex-dispatch:'+id);
        if(existing){
          if(existing.workspace?.approvedJobId!==jobId)throw new KTeamError('codex_dispatch_conflict',409);
          return send(res,201,await sendHumanMessage(envelope,existing));
        }
        const grant=codexWriteGrant(teamStore,proposal.botId),binding=assertCodexBinding(teamStore,proposal.botId);
        if(grant.revision!==proposal.grantRevision||binding.revision!==proposal.bindingRevision)throw new KTeamError('codex_write_grant_changed',409);
        const bot=((await upstream.listBots()).agents as any[]).find(item=>item.id===proposal.botId&&!item.archivedAt);
        const sourceWorkspace=bot?configuredWorkspace(teamStore,roomId,profile(bot).workspace)??grant.path:undefined;
        if(!sourceWorkspace||sourceWorkspace!==proposal.source)throw new KTeamError('codex_workspace_approval_invalid',409);
        if(teamStore.operation('codex-workspace-approval:'+jobId))throw new KTeamError('codex_workspace_already_approved',409);
        const dispatch:CodexDispatch={botId:proposal.botId,allowWrite:true,bindingRevision:binding.revision,grantRevision:grant.revision,path:grant.path};
        dispatch.workspace={...await planCodexWorkspace(teamStore,dispatch,id,sourceWorkspace),approvedJobId:jobId,originalMessageId:source.messageId};
        return send(res,201,await sendHumanMessage(envelope,dispatch));
      }
      if(url.pathname==='/v1/codex/workspace'&&req.method==='GET'){
        if(client.id!=='kteam-main')throw new KTeamError('user_action_required',403);
        const roomId=text(url.searchParams.get('roomId'),'room_id'),jobId=text(url.searchParams.get('jobId'),'job_id');
        await conversations.owner(roomId);
        const job=teamStore.job(jobId);
        if(job?.roomId!==roomId||!job.codexWorkspace||!job.codexDispatch?.workspace)throw new KTeamError('work_record_not_found',404);
        return send(res,200,{ok:true,path:recordedCodexWorkspaceDirectory(teamStore,job.codexDispatch.workspace)});
      }
      if (['/v1/work/stage-review','/v1/work/stage-evidence'].includes(url.pathname) && req.method === 'POST'){
        if(client.id!=='kteam-main')throw new KTeamError('work_review_forbidden',403);
        const input=await body(req);
        return send(res,200,await (url.pathname.endsWith('review')?conversationUpdates.reviewStage(input):conversationUpdates.stageEvidence(input)));
      }
      if (url.pathname === '/v1/work/stop' && req.method === 'POST'){
        if(client.id!=='kteam-main')throw new KTeamError('work_stop_forbidden',403);
        const input=record(await body(req));fields(input,['roomId','jobId']);
        const roomId=text(input.roomId,'room_id');await conversations.owner(roomId);
        return send(res,200,await automation.stopWork(roomId,text(input.jobId,'job_id')));
      }
      if (url.pathname === '/v1/message-reference' && req.method === 'POST'){
        if(client.id!=='kteam-main')throw new KTeamError('message_reference_forbidden',403);
        return send(res,200,await previewMessageReference(upstream,await body(req)));
      }
      if (url.pathname === '/v1/messages' && req.method === 'POST')return send(res,201,await sendHumanMessage(await body(req)));
      const peerRoute=/^\/v1\/teams\/([^/]+)\/peer-exchanges(?:\/(exchange-[a-f0-9]{32}))?$/.exec(url.pathname);
      if(peerRoute){const sourceRoom=decodeURIComponent(peerRoute[1]!);if(!peerRoute[2]&&req.method==='POST')return send(res,200,await peerExchanges.list(sourceRoom,await body(req)));if(peerRoute[2]&&req.method==='GET')return send(res,200,await peerExchanges.messages(sourceRoom,peerRoute[2]));throw new KTeamError('route_not_found',404);}
      const rolesRoute=/^\/v1\/teams\/([^/]+)\/roles$/.exec(url.pathname);
      if(rolesRoute){const roomId=decodeURIComponent(rolesRoute[1]!);if(req.method==='GET')return send(res,200,await teamRoles.view(roomId));if(req.method==='POST'){if(client.id!=='kteam-main')throw new KTeamError('user_action_required',403);const input=record(await body(req));if(input.action==='ensure'){fields(input,['action','force']);if(input.force!==undefined&&typeof input.force!=='boolean')throw new KTeamError('invalid_input');return send(res,202,await teamRoles.start(roomId,input.force===true));}if(input.action==='assign'){delete input.action;return send(res,200,await teamRoles.assign(roomId,input));}throw new KTeamError('invalid_input');}}
      const teamRoute=/^\/v1\/teams\/([^/]+)\/(settings|members|work|recover|pause|resume|seen|review|reconcile|proposals|edit|shared|message-state|message|search|library-import|library-file|library-open|generated-file-preview|generated-file-review|generated-file-peer-review|generated-file-open|generated-files|library-remove|computer|usage|regenerate|sidebar)$/.exec(url.pathname);
      if(teamRoute){
        const roomId=decodeURIComponent(teamRoute[1]!),action=teamRoute[2];
        if(action==='members'){if(client.id!=='kteam-main')throw new KTeamError('room_actor_forbidden',403);if(req.method==='GET')return send(res,200,await groupMembers.view(roomId));if(req.method==='POST'){const result=await groupMembers.control(roomId,await body(req),{requestSource:'user'});directoryMembers.delete(roomId);return send(res,200,result);}throw new KTeamError('route_not_found',404);}
        if(req.method==='POST'&&action==='sidebar'){if(client.id!=='kteam-main')throw new KTeamError('sidebar_conversation_forbidden',403);return send(res,200,await sidebar.control(roomId,await body(req)));}
        const membership=await upstream.membership(roomId);
        if(req.method==='POST'&&action==='edit')return send(res,200,await coordinator.editGroup({...record(await body(req)),roomId}));
        if(req.method==='GET'&&action==='shared')return send(res,200,await conversations.data(roomId));
        if(req.method==='POST'&&action==='shared')return send(res,200,await conversations.shared(roomId,await body(req)));
        if(req.method==='POST'&&action==='message-state')return send(res,200,await conversations.updateMessage(roomId,await body(req)));
        if(req.method==='GET'&&action==='message')return send(res,200,await conversations.message(roomId,url.searchParams.get('messageId')??''));
        if(req.method==='GET'&&action==='search')return send(res,200,await conversations.search(roomId,url.searchParams.get('query')??'',url.searchParams.has('before')?Number(url.searchParams.get('before')):undefined));
        if(req.method==='POST'&&action==='library-import')return send(res,201,await conversations.importFile(roomId,await body(req,8*1024*1024)));
        if(req.method==='GET'&&action==='library-file')return send(res,200,await conversations.preview(roomId,url.searchParams.get('fileId')??''));
        if(req.method==='GET'&&action==='generated-files'){await conversations.scope(roomId);const botId=url.searchParams.get('botId')??undefined;if(botId)await new BotCapabilities(upstream,teamStore).scope(botId,roomId);const value=generatedFileRecords(teamStore,roomId,url.searchParams.get('cursor')??undefined,botId);await conversations.scope(roomId);if(botId)await new BotCapabilities(upstream,teamStore).scope(botId,roomId);return send(res,200,value);}
        if(action==='generated-file-peer-review'&&req.method==='POST'){
          if(client.id!=='kteam-main')throw new KTeamError('generated_file_forbidden',403);
          const result=await artifactReview.requestPeer(roomId,await body(req));void automation.tick();return send(res,200,result);
        }
        if(action==='generated-file-review'){
          if(client.id!=='kteam-main')throw new KTeamError('generated_file_forbidden',403);
          if(req.method==='GET')return send(res,200,await artifactReview.view(roomId,url.searchParams.get('toolCallId')??''));
          if(req.method==='POST'){const result=await artifactReview.submit(roomId,await body(req));void automation.tick();return send(res,200,result);}
        }
        if(req.method==='GET'&&action==='generated-file-preview'){if(client.id!=='kteam-main')throw new KTeamError('generated_file_forbidden',403);await conversations.scope(roomId);const result=generatedFilePreview(teamStore,roomId,url.searchParams.get('toolCallId')??'');await conversations.scope(roomId);return send(res,200,result);}
        if(req.method==='GET'&&action==='generated-file-open'){if(client.id!=='kteam-main')throw new KTeamError('generated_file_forbidden',403);await conversations.scope(roomId);const path=generatedFilePath(teamStore,roomId,url.searchParams.get('toolCallId')??'');await conversations.scope(roomId);return send(res,200,{ok:true,path});}
        if(req.method==='GET'&&action==='library-open'){const file=await conversations.file(roomId,url.searchParams.get('fileId')??'');return send(res,200,{ok:true,path:file.path});}
        if(req.method==='POST'&&action==='library-remove'){const input=record(await body(req));return send(res,200,await conversations.removeFile(roomId,String(input.fileId),String(input.requestId)));}
        if(req.method==='GET'&&action==='computer')return send(res,200,await conversations.computer(roomId));
        if(req.method==='GET'&&action==='usage')return send(res,200,await conversations.usage(roomId));
        if(req.method==='POST'&&action==='regenerate'){const result=await conversations.regenerate(roomId,await body(req));void automation.tick();return send(res,202,result);}
        if(req.method==='GET'&&action==='proposals')return send(res,200,{ok:true,proposals:coordinator.proposals(roomId)});
        if(req.method==='GET'&&action==='settings')return send(res,200,{ok:true,settings:teamStore.settings(roomId),seen:teamStore.seen(roomId),members:membership.members});
        if(req.method==='GET'&&action==='work'){const snapshot=await upstream.aimp(roomId,'tasks');return send(res,200,{ok:true,workingBotIds:teamStore.workingBotIds(),questions:automation.privateChats?.questions(roomId)??[],approvals:approvals.list(roomId),recentApprovals:approvals.recent(roomId,5,true),connection:links.forRoom(roomId),jobs:teamStore.jobs(roomId),recovery:workRecovery.view(roomId,snapshot.tasks as any[]),pendingSubmissions:teamStore.pendingSubmissions(roomId),inputReceipts:[...automation.automatic?.receipts(roomId)??[],...automation.inputs?.receipts(roomId)??[]],inputCapabilities:teamStore.jobs(roomId).filter(job=>['routing','running','waiting'].includes(job.state)).map(job=>automation.inputs?.capability(job)),...snapshot});}
        if(req.method==='POST'&&action==='recover'){if(client.id!=='kteam-main')throw new KTeamError('recovery_forbidden',403);const result=await workRecovery.continue(roomId,await body(req));void automation.tick();return send(res,202,result);}
        if(req.method==='POST'&&action==='reconcile'){await automation.reconcileSubmissions(roomId);await automation.inputs?.view(roomId);await automation.retirePriorClaims(roomId);return send(res,200,{ok:true,pendingSubmissions:teamStore.pendingSubmissions(roomId)});}
        if(req.method==='POST'&&action==='pause')return send(res,200,await automation.pause(roomId));
        if(req.method==='POST'&&action==='resume'){
          return send(res,200,{ok:true,settings:teamStore.resume(roomId)});
        }
        if(req.method==='POST'&&action==='seen'){
          const input=record(await body(req));fields(input,['sequences','responseScope']);if(input.responseScope!==undefined&&input.responseScope!=='requested')throw new KTeamError('seen_input_invalid');if(!Array.isArray(input.sequences)||input.sequences.length>200||input.sequences.some(n=>!Number.isSafeInteger(n)||Number(n)<1))throw new KTeamError('seen_input_invalid');
          await conversations.scope(roomId);const valid=new Set(await originalSequences(upstream,roomId,input.sequences as number[]));await conversations.scope(roomId);
          if(input.sequences.some(n=>!valid.has(n)))throw new KTeamError('seen_scope_invalid');
          teamStore.markSeen(roomId,input.sequences as number[]);return send(res,200,{ok:true,seen:input.responseScope==='requested'?teamStore.seenWithin(roomId,input.sequences as number[]):teamStore.seen(roomId),...(input.responseScope==='requested'?{seenScope:'requested'}:{})});
        }
        if(req.method==='POST'&&action==='review'){
          const input=record(await body(req));if(typeof input.taskRef!=='string'||input.decision!=='pass')throw new KTeamError('review_decision_not_supported');
          const tasks=(await upstream.aimp(roomId,'tasks')).tasks as any[],task=tasks.find(task=>task.taskRef===input.taskRef);if(!task)throw new KTeamError('task_not_found');
          const result=await upstream.aimp(roomId,'event',{id:'msg_'+createHash('sha256').update(String(input.taskRef)+String(task.revision)+String(input.decision)).digest('hex').slice(0,32),roomId,threadId:task.threadId,taskRef:task.taskRef,targetEvent:{id:task.headId,hash:task.headHash},act:'review',body:input.decision==='pass'?'用户验收通过。':'用户要求返工。',payload:{kind:'task.review@1',must_understand:true,decision:input.decision,findings:[],trust_root:'human://kteam.local/user.local'}});
          if((result as any).ok!==false){try{const accepted=((await upstream.aimp(roomId,'tasks')).tasks as any[]).find(t=>t.taskRef===task.taskRef);if(accepted)new RewardMemory(teamStore).recordAccepted(roomId,accepted);}catch{/* Optional memory never changes the accepted task or blocks its response. */}}
          return send(res,200,result);
        }
      }
      const history = /^\/v1\/teams\/([^/]+)\/messages$/.exec(url.pathname);
      if (history && req.method === 'GET') {
        const after = page(url.searchParams.get('after'), 0, Number.MAX_SAFE_INTEGER);
        const limit = page(url.searchParams.get('limit'), 50, 100);
        if (!limit) throw new KTeamError('invalid_pagination');
        const before=url.searchParams.has('before')?page(url.searchParams.get('before'),0,Number.MAX_SAFE_INTEGER):undefined;
        return send(res, 200, await collaboration.messages(decodeURIComponent(history[1]!), after, limit,before,url.searchParams.get('tail')==='true'));
      }
      throw new KTeamError('route_not_found', 404);
    } catch (error) {
      const known = error instanceof KTeamError;
      send(res, known ? error.status : 500, { ok: false, code: known ? error.code : 'internal_error', ...(known && error.details ? { details: error.details } : {}) });
    }
  };
  const server=certificate?https.createServer({pfx:certificate.pfx,passphrase:certificate.passphrase,minVersion:'TLSv1.2'},handler):http.createServer(handler);
  server.requestTimeout = 20_000;
  server.headersTimeout = 5_000;
  server.maxHeadersCount = 32;
  try {
    // Only the exclusive owner may remove a socket left by its crashed predecessor.
    if (!windows&&existsSync(path)) {
      if (!lstatSync(path).isSocket()) throw new KTeamError('host_socket_path_occupied');
      unlinkSync(path);
    }
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(path, resolve); });
    if(windows)await publishWindowsEndpoint(options.root,path,certificate!.ca,owner.epoch);
    else chmodSync(path, 0o600);
    await mobileGateway.start();
    if(options.sharedGroups)sharedListener=await sharedGateway.listen(options.sharedGroups);
    if(options.managedSharedListener&&teamStore.state('shared-gateway-enabled:v1')){
      const trust=sharedDevices.view().trust;
      if(trust)await enableSharedListener(trust.endpoint).catch(error=>{
        sharedListenError=error instanceof KTeamError?error.code:'shared_listener_unavailable';
      });
    }
    sharedClient.prune();
    sharedPendingCleanup=setInterval(()=>sharedClient.prune(),60*60_000).unref();
    automation.start();
    pendingOutcomeRecovery=businessFollowups.reconcileOutcomes();
    dailyWork.start();
    void localDiscovery.catalog().catch(()=>{/* Onboarding can retry discovery independently. */});
  } catch (error) { clearInterval(sharedPendingCleanup);sharedClient.close();await sharedListener?.close();await mobileGateway.close();server.close();teamStore.close(); owner.release(); throw error; }
  let closePromise: Promise<void> | undefined;
  const host={ epoch: owner.epoch, instanceId, path,
    close() {
      if (!closePromise) closePromise = (async () => {
        hostClosing=true;changes.close();
        await sharedListenerTail;
        await mobileGateway.close();
        await sharedListener?.close();
        await dailyWork.close();
        await pendingOutcomeRecovery;
        screenAssist.close();voiceDuplex.close();voiceStream.close();links.close();approvals.close();automation.githubReads.close();automation.obsidianReads.close();automation.macPersonal.close();automation.imessage.close();await enterpriseConnectors.close();await mailConnectors.close();await integrationSettings.close();
        await Promise.all([builtinAgent.close(),localAgents.close(),automation.close(),teamRoles.close()]);
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        if(windows&&existsSync(windowsEndpointPath(options.root)))unlinkSync(windowsEndpointPath(options.root));
        clearInterval(sharedPendingCleanup);
        sharedClient.close();
        teamStore.close();
        owner.release();
      })();
      return closePromise;
    },
  };
  shutdown=()=>host.close();
  return host;
}


export type { ClientId };
