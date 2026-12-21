import {ActiveConversationWork,MobileReferencePicker,MobileWorkInput} from "./src/conversation-work";
import {messageAnchors,type MessageAnchor} from "../src/protocol/message-reference";
import {AssistantDailyPanel} from "./src/assistant-daily";
import {ArtifactReviewActions,MemberPanel,PluginCommandsPanel,PluginsPanel,RoutinesPanel,WorkDetailPanel,MailCapabilityPanel,WorkListPanel} from "./src/conversation-tools";
import {memberPresets} from "../src/protocol/member-presets";
import {isSessionAgentSource} from "../src/session-agent-sources";
import {isPluginCommand} from "../src/protocol/plugins";
import { ArtifactDiff } from "./src/artifact-diff";
import { MobileStatusBoard } from "./src/status-board";
import { PublishedBrief } from "./src/published-brief";
import { PeerExchangesPanel } from "./src/peer-exchanges";
import { MobileAvatar, MobileGroupPortrait } from "./src/avatar";
import { TouchButton, TouchMotion } from "./src/touch";
import { MobileGroupActivity } from "./src/group-activity";
import { attentionMessageExcerpt } from "../src/protocol/assistant-daily-card";
import { readMobileAsset } from "./src/offline-asset";
import { assetIndexKey, recentArtifactRooms, type ArtifactRow, type AssetTarget, type AssetOptions } from "../src/protocol/mobile-offline-asset";
import { attentionDeadline } from "../src/protocol/attention-order";
import type { ArtifactReviewView } from "../src/protocol/artifact-review";
import React, {
  memo,
  useMemo,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  Alert,
  AccessibilityInfo,
  ActivityIndicator,
  AppState,
  BackHandler,
  Keyboard,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Linking,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useColorScheme,
  useWindowDimensions,
  type NativeScrollEvent,
} from "react-native";
import {
  SafeAreaProvider,
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as Crypto from "expo-crypto";
import { StatusBar } from "expo-status-bar";
import * as ImagePicker from "expo-image-picker";
import * as DocumentPicker from "expo-document-picker";
import * as Clipboard from "expo-clipboard";
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import * as Network from "expo-network";
import Markdown from "react-native-markdown-display";
import { WebView } from "react-native-webview";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronRight,
  FileText,
  FolderOpen,
  ImagePlus,
  Monitor,
  MoreHorizontal,
  Search,
  Settings,
  Sparkles,
  Inbox,
  MessageCircle,
  Paperclip,
  Plus,
  QrCode,
  Quote,
  Radar,
  RefreshCw,
  Smartphone,
  X,
  Zap,
  ZapOff,
} from "lucide-react-native";
import { Buffer } from "buffer";
import { GlassSurface, GlassGroup } from "./src/glass";
import notices from "./third-party-notices.json";
import {
  MobileConnection,
  pairingComputer,
  parseInvitation,
  type Computer,
} from "./src/transport";
import {
  deviceIdentity,
  pruneRoomViews,
  computers,
  saveComputer,
  selectComputer,
  forgetComputer,
  readCache,
  writeCache,
  savePending,
  pending,
  clearPending,
  clearReadCache,
  clearCacheEntry,
  clearRoomContent,
  pruneAssetCache,
} from "./src/storage";
import {
  attachmentMessageView,
  messageDisplayText,
  attachmentImageType,
} from "../src/protocol/message-attachments";
import {
  botMentionMembers,
  mentionQuery,
  rebaseMentions,
  selectedMentions,
  mentionAgentAddress,
  type MentionToken,
} from "../src/protocol/mentions";
import {
  mergeMessages,
  visibleRooms,
} from "../src/protocol/mobile-message-cache";
import {
  mobileDirectoryPlaceholder,
  mobileFilesPlaceholder,
  mobileHistoryPlaceholder,
  restoreMobileOverview,
} from "../src/protocol/mobile-local-cache";
import {
  mobileGroupMemberIds,
  mobileOverviewSections,
  mobileOverviewVersions,
  mobileReconnectDue,
  mobileReconnectLimit,
  mobileRetryDelay,
  mobileRecentMessages,
  reconcileMobileRoom,
  type MobileOverview,
  type MobileOverviewSection,
  mobileHistoryBefore,
  mobileRoomReadCursor,
  type MobileRoomView,
} from "../src/protocol/mobile-sync";
import { readMobileRoomWindow, type MobileRoomWindow } from "../src/protocol/mobile-room-window";
import { latestMobileInbox } from "../src/protocol/mobile-inbox";
import { MailApprovalFront } from "./src/mail-approval-front";
import { mobileApprovalCard } from "../src/protocol/mobile-approval-card";
import { imessageApprovalFront } from "../src/protocol/imessage-approval";
import { approvalChangeText,approvalReceiptSummary,applicationApprovalLabel,fileOperationLabel,mixedInspectionWarning,toolApprovalSummary } from "../src/protocol/tool-approval-summary";
import { mobileRecoveryNotice } from "../src/protocol/work-recovery-view";
import { currentModelFailure, modelFailureMessage } from "../src/protocol/model-failure-notice";
import {
  acceptPairing,
  mobilePairClaimMaterial,
  mobilePairConfirmation,
  mobilePairConfirmationCode,
} from "../src/protocol/mobile-pairing";
import { ResponseBarrier, applyPhoneAuthority } from "../src/protocol/mobile-authority";
import {
  MobileWriteGate,
  MobileWriteRefused,
  isMobileWrite,
  mobileActionDisabled,
  performMobileCall,
} from "../src/protocol/mobile-write-entry";
const uid = () => Crypto.randomUUID().replace(/-/g, "");
type GroupPortraits = Record<string, { ids?: string[]; revision?: number; checkedAt: number }>;
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const names: Record<string, string> = {
  model_authentication_failed:
    "模型凭据无效或无访问权限，请在电脑的模型设置中检查。",
  model_quota_exhausted: "模型额度不足或受到限流，请在电脑检查模型服务。",
  generated_file_not_found: "这份产物暂不可用，请确认连接的是生成它的电脑。",
  generated_file_receipt_changed: "产物记录已变化，请在电脑核对。",
  upstream_rejected: "后台服务未能完成这次操作。",
  upstream_operation_unknown: "发送结果待核对，请先查看会话。",
  mobile_auth_required: "手机连接已失效，请重新配对",
  mobile_device_revoked: "手机权限已被撤销",
  mobile_operation_unknown: "结果待核对，请勿重复发送",
  mobile_method_forbidden: "请更新配对电脑上的 KTeam",
  sidebar_changed: "会话已在别处更新，请重新核对",
  recovery_superseded: "原工作已更新，请查看最新工作记录",
  mobile_approval_scope_forbidden: "请在电脑上修改长期授权",
  team_scope_changed: "会话权限已变化，请刷新",
  generated_file_changed: "文件已变化，请在电脑核对",
};
function safeHTML(content: string) {
  return (
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">" +
    content
  );
}
const MessageRow = memo(function MessageRow({
  message: m,
  work,
  author,
  colors,
  onReply: setReply,
  onFile: viewFile,
  onWork,
  onReference,
  onBrief,
  onCalendarDraft,
  onAnswerOrigin,
  directReceipt,
  onStarter,
  assistant,
  readAsset,
  onAsset,
  offline,
}: any) {
  const job = work?.jobs?.find((j: any) =>
      j.results?.some((r: any) => r.messageId === m.messageId) ||
      m.sender.kind==="user"&&(j.groupPlanAvailable||j.dispatchEvidence)&&j.originId===m.messageId,
    ),
    receipts = (job?.generatedFiles ?? []).filter(
      (f: any) => f.botId === m.sender.logicalAgentId,
    );
  const brief = m.assistantDailyCard?.brief;
  const human = m.sender.kind === "user";
  const authorName = human ? "我" : (author?.name?.replace(/ · KTeam .+$/, "") ?? (assistant ? "小K助理" : "成员"));
  const content = messageDisplayText(m);
  const plain = /^[^\n`*_#\[\]<>]*$/.test(content) && !/https?:\/\//i.test(content);
  const briefLines = brief ? [
    ...brief.attention.slice(0, 2).map((item: any) => [item.title, attentionMessageExcerpt(item)].filter(Boolean).join("：")),
    ...brief.agenda.slice(0, 2).map((item: any) => `${item.start} ${item.title}`),
    ...brief.notes.slice(0, 1).map((item: any) => item.title),
  ].filter(Boolean).slice(0, 3) : [];
  return (
    <View style={[s.messageRow, human && s.userMessageRow]}>
      <MobileAvatar {...author} id={m.sender.logicalAgentId} name={authorName} human={human}
        isAssistant={author?.isAssistant ?? (assistant && !human)} size={34} background={colors.user} color={colors.green} />
      <View style={[s.messageColumn, human && s.userMessageColumn]}>
        <View
          style={[
            s.message,
            (!plain || !!brief) && s.richMessage,
            {
              backgroundColor:
                human ? colors.user : colors.panel,
              borderColor: colors.line,
            },
          ]}
        >
          {!human && (
            <Text style={[s.caption, { color: colors.muted, marginBottom: 5 }]}>
              {authorName}
            </Text>
          )}
          <Pressable
            onLongPress={() =>
              Alert.alert("消息", "", [
                {
                  text: "复制",
                  onPress: () =>
                    void Clipboard.setStringAsync(messageDisplayText(m)),
                },
                { text: "回复", onPress: () => setReply(m) },
                { text: "取消" },
              ] as any)
            }
          >
            {brief ? (
              <View style={s.briefSummary}>
                <Text accessibilityRole="header" style={[s.title, { color: colors.text }]}>{brief.title}</Text>
                {briefLines.map((line, index) => (
                  <Text key={index} numberOfLines={2} style={{ color: colors.muted, lineHeight: 21 }}>{line}</Text>
                ))}
              </View>
            ) : plain ? (
              <Text
                selectable
                style={{ color: colors.text, fontSize: 15, lineHeight: 23 }}
              >
                {content}
              </Text>
            ) : (
              <Markdown
                style={{
                  body: {
                    color: colors.text,
                    fontSize: 15,
                    lineHeight: 23,
                  },
                  heading1: { fontSize: 22, lineHeight: 31, fontWeight: "600", marginBottom: 5 },
                  heading2: { fontSize: 19, lineHeight: 27, fontWeight: "600", marginBottom: 4 },
                  heading3: { fontSize: 17, lineHeight: 24, fontWeight: "600", marginBottom: 4 },
                  heading4: { fontSize: 15, lineHeight: 23, fontWeight: "600" },
                  heading5: { fontSize: 15, lineHeight: 23, fontWeight: "600" },
                  heading6: { fontSize: 15, lineHeight: 23, fontWeight: "600" },
                  link: { color: colors.green },
                  code_inline: {
                    backgroundColor: colors.user,
                    color: colors.text,
                  },
                  fence: {
                    backgroundColor: colors.user,
                    color: colors.text,
                  },
                  table: { borderColor: colors.line, width: "100%" },
                  tr: { borderColor: colors.line, alignItems: "stretch" },
                  th: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 },
                  td: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 },
                }}
                onLinkPress={(url) => {
                  let filename = "";
                  try {
                    filename = decodeURIComponent(url).split("/").pop() ?? "";
                  } catch {}
                  const found = receipts.filter(
                    (f: any) => (f.file?.name ?? f.name) === filename,
                  );
                  if (found.length === 1) void viewFile(found[0], receipts);
                  else if (/^https?:\/\//i.test(url)) void Linking.openURL(url);
                  return false;
                }}
              >
                {content}
              </Markdown>
            )}
          </Pressable>
          {directReceipt && <Text accessibilityLiveRegion="polite" style={[s.caption, { color: colors.muted, marginTop: 6 }]}>
            {directReceipt}
          </Text>}
          {onStarter && m.introductionSuggestions?.map((starter: string) => (
            <TouchButton key={starter} accessibilityRole="button" onPress={() => onStarter(starter)}
              style={[s.button, { borderColor: colors.line, alignSelf: "flex-start", marginTop: 8 }]}>
              <Text style={{ color: colors.green }}>{starter}</Text>
            </TouchButton>
          ))}
          {m.assistantDailyCard?.brief && <TouchButton accessibilityRole="button" onPress={() => onBrief(m)}
            style={[s.button, { borderColor: colors.line, alignSelf: "flex-start", marginTop: 8 }]}>
            <Text style={{ color: colors.green }}>查看简报与回复</Text>
          </TouchButton>}
          {m.assistantDailyCard?.calendarCheckDraft && <TouchButton accessibilityRole="button" onPress={() => onCalendarDraft(m)}
            style={[s.button, { borderColor: colors.line, alignSelf: "flex-start", marginTop: 8 }]}>
            <Text style={{ color: colors.green }}>核对日程</Text>
          </TouchButton>}
          {m.sender.kind === "user" && work?.answerReceipts?.filter((item: any) => item.answerMessageId === m.messageId)
            .map((item: any) => <TouchButton key={item.jobId} accessibilityRole="button" onPress={() => onAnswerOrigin(item)}
              style={[s.button, { borderColor: colors.line, alignSelf: "flex-start", marginTop: 8 }]}>
              <Text style={{ color: colors.green }}>回答已收到 · {item.status} · 查看原工作</Text>
            </TouchButton>)}
          {attachmentMessageView(m)?.attachments.map((file) => (
            <Attachment
              key={file.fileId}
              message={m}
              file={file}
              readAsset={readAsset}
              onOpen={onAsset}
              offline={offline}
              colors={colors}
            />
          ))}
          {m.sender.kind==="user"&&messageAnchors(messageDisplayText(m)).map((anchor,index)=><TouchButton key={index} accessibilityRole="button" onPress={()=>onReference(m.roomId,anchor)} style={{paddingVertical:6}}>
            <Text style={{color:colors.green}}>打开引用原消息</Text>
          </TouchButton>)}
          {(job?.groupPlanAvailable||job?.workEvidenceAvailable||job?.peerReviewVersion||job?.dispatchEvidence)&&(
            <TouchButton accessibilityRole="button" style={[s.button,{borderColor:colors.line,alignSelf:"flex-start",marginTop:8}]}
              onPress={()=>onWork(m.roomId,job.id)}>
              <Text style={{color:colors.green}}>{job.groupPlanAvailable?"群计划":job.peerReviewVersion?"复核记录":job.workEvidenceAvailable?"本轮变更与检查":"触发依据"}</Text>
            </TouchButton>
          )}
          {receipts.map((f: any) => (
            <TouchButton
              key={f.id}
              onPress={() => void viewFile(f, receipts)}
              style={[
                s.artifactCard,
                {
                  borderColor: colors.line,
                  backgroundColor: colors.bg,
                },
              ]}
            >
              <FileText size={25} strokeWidth={1.6} color={colors.green} />
              <View style={{ flex: 1 }}>
                <Text
                  numberOfLines={2}
                  style={{
                    color: colors.text,
                    fontWeight: "500",
                    fontSize: 14,
                  }}
                >
                  {f.file?.name ?? f.name}
                </Text>
                <Text style={[s.caption, { color: colors.muted, marginTop: 3 }]}>
                  轻点在应用内查看
                </Text>
              </View>
              <ChevronRight size={15} color={colors.muted} />
            </TouchButton>
          ))}
        </View>
      </View>
    </View>
  );
});
function LeftEdgeBack({ onBack }: { onBack: () => void }) {
  const back = useRef(onBack);
  back.current = onBack;
  const handlers = useMemo(() => {
    let singleTouch = false;
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderGrant: (_, gesture) => { singleTouch = gesture.numberActiveTouches === 1; },
      onPanResponderStart: (_, gesture) => { if (gesture.numberActiveTouches > 1) singleTouch = false; },
      onPanResponderRelease: (_, { dx, dy }) => {
        if (singleTouch && dx >= 48 && dx > Math.abs(dy) * 1.5) back.current();
      },
    }).panHandlers;
  }, []);
  // Keep the gesture available over native scroll views and file previews.
  return <View {...handlers} collapsable={false} style={s.leftEdgeBack} />;
}

const roomTitle = (target: { kind: string; title: string }) => target.kind === "assistant" ? "小K助理" : target.title;

function AppBody() {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [foreground, setForeground] = useState(AppState.currentState === "active" || AppState.currentState == null);
  const [motionAllowed, setMotionAllowed] = useState(false);
  useEffect(() => {
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(reduce => { if (mounted) setMotionAllowed(!reduce); });
    const listener = AccessibilityInfo.addEventListener("reduceMotionChanged", reduce => setMotionAllowed(!reduce));
    return () => { mounted = false; listener.remove(); };
  }, []);
  const dark = useColorScheme() === "dark",
    colors = useMemo(
      () => ({
        bg: dark ? "#141c1c" : "#f5f8f7",
        panel: dark ? "#202b2b" : "#ffffff",
        text: dark ? "#ecf6f3" : "#20312e",
        muted: dark ? "#afc3be" : "#5c6e69",
        line: dark ? "#364644" : "#e2eae7",
        green: dark ? "#81dfc5" : "#107462",
        user: dark ? "#23443e" : "#dff2ec",
      }),
      [dark],
    );
  const [saved, setSaved] = useState<Computer[]>([]),
    [computer, setComputer] = useState<Computer>(),
    [tab, setTab] = useState("会话"),
    [rooms, setRooms] = useState<any[]>([]),
    [bots, setBots] = useState<any[]>([]),
    [room, setRoom] = useState<any>(),
    [messages, setMessages] = useState<any[]>([]),
    [work, setWork] = useState<any>(),
    [inbox, setInbox] = useState<any>(),
    [files, setFiles] = useState<any[]>([]),
    [text, setText] = useState(""),
    [draftReady, setDraftReady] = useState(false),
    [tokens, setTokens] = useState<MentionToken[]>([]),
    [queryText, setQueryText] = useState(""),
    [roomMembers, setRoomMembers] = useState<any[]>([]),
    [skills, setSkills] = useState<any[]>([]),
    [error, setError] = useState(""),
    [status, setStatus] = useState("未连接"),
    [busy, setBusy] = useState(false),
    [sendFeedback, setSendFeedback] = useState<{
      credentialId: string;
      roomId: string;
      messageId: string;
      phase: "sending" | "sent";
    }>(),
    [offline, setOffline] = useState(false),
    [overviewReady, setOverviewReady] = useState(false),
    [roomCacheReady, setRoomCacheReady] = useState(false),
    [filesReady, setFilesReady] = useState(false),
    [connecting, setConnecting] = useState(false),
    [scan, setScan] = useState(false),
    [scanError, setScanError] = useState(""),
    [torch, setTorch] = useState(false),
    [pairingName, setPairingName] = useState("电脑"),
    [pairingPhase, setPairingPhase] = useState("connecting"),
    [pairCode, setPairCode] = useState(""),
    [authorityLock, setAuthorityLock] = useState(false),
    [manualPair, setManualPair] = useState(false),
    [attachmentMenu, setAttachmentMenu] = useState(false),
    [pairLink, setPairLink] = useState(""),
    [pairRetry, setPairRetry] = useState<string>(),
    [pairing, setPairing] = useState(false),
    [uploads, setUploads] = useState<any[]>([]),
    [uncertain, setUncertain] = useState<any[]>([]),
    [staleWork, setStaleWork] = useState(false),
    [catchingUp, setCatchingUp] = useState(false),
    [reply, setReply] = useState<any>(),
    [preview, setPreview] = useState<any>(),
    [latest, setLatest] = useState(true),
    [permission, requestPermission] = useCameraPermissions();
  const [groupPortraits, setGroupPortraits] = useState<GroupPortraits>({});
  const botById = useMemo(() => new Map(bots.map(bot => [bot.id, bot])), [bots]);
  const members = useMemo(() => roomMembers.flatMap((member: any) => {
    if (member.status !== "active" || member.subject?.kind !== "agent") return [];
    const botId = member.subject.logicalAgentId;
    return [{ address: mentionAgentAddress(botId), name: botById.get(botId)?.name ?? "成员", botId }];
  }), [roomMembers, botById]);
  const [attentionSelection, setAttentionSelection] = useState<{id:string; kind:"approval"|"question"}>();
  const [openApprovalDetails,setOpenApprovalDetails] = useState<string>();
  const [attentionRoom, setAttentionRoom] = useState(false);
  const composer = useRef<React.ComponentRef<typeof TextInput>>(null);
  const focusQuotedDraft = useRef<{ roomId: string; credentialId: string | undefined } | undefined>(undefined);
  const inboxScroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const inboxOffset = useRef(0);
  const restoreInbox = useRef(false);
  type ToolPanel={kind:"work"|"routines"|"commands"|"daily"|"reference"|"append";roomId:string;jobId?:string;independent?:boolean}|{kind:"plugins"|"member"|"statusBoard"}|{kind:"mail";roomId:string;botId:string}
    | { kind: "published"; roomId: string; messageId: string }
    | { kind: "peers"; roomId: string; originIds: string[] };
  const [toolPanel,setToolPanel]=useState<ToolPanel>();
  const focusComposerAfterQuote = () => {
    const target = focusQuotedDraft.current;
    focusQuotedDraft.current = undefined;
    if (target && roomRef.current?.roomId === target.roomId && computerRef.current?.credentialId === target.credentialId) {
      composer.current?.focus();
    }
  };
  useEffect(() => {
    if (Platform.OS === "ios" || toolPanel || !focusQuotedDraft.current) return;
    const timer = setTimeout(focusComposerAfterQuote, 350);
    return () => clearTimeout(timer);
  }, [toolPanel]);
  const initialDraft=useRef<{roomId:string;text:string;append?:boolean}|undefined>(undefined);
  const pendingTools=useRef(new Map<string,Promise<any>>());
  useEffect(()=>{setToolPanel(undefined);pendingTools.current.clear();initialDraft.current=undefined;},[computer?.credentialId]);
  const openWork=useCallback((roomId:string,jobId:string)=>setToolPanel({kind:"work",roomId,jobId}),[]);
  const [diff, setDiff] = useState<{view?:ArtifactReviewView; error?:string}>();
  const diffPositions = useRef(new Map<string,{offset:number;expanded:string[]}>());
  const diffRequest = useRef(0);
  const closeDiff = () => {
    diffRequest.current++;
    setDiff(undefined);
  };
  const removeRoomAssets = (c: Computer, roomId: string) => {
    blockedAssetRooms.current.add(roomId);
    setFiles(old => old.filter(file => file.roomId !== roomId));
    if (previewRef.current?.roomId === roomId) {
      previewRequest.current++;
      previewRef.current = undefined;
      setPreview(undefined);
      closeDiff();
    }
    return clearRoomContent(c, roomId).catch(tell);
  };
  const returnToAttention = () => {
    restoreInbox.current = inboxOffset.current > 0;
    setAttentionRoom(false);
    setRoom(undefined);
    setTab("收件箱");
  };
  const closeAttention = () => {
    if (attentionSelection || tab !== "收件箱") restoreInbox.current = inboxOffset.current > 0;
    setAttentionSelection(undefined);
  };
  const finishAttention = (id:string) => {
    restoreInbox.current = inboxOffset.current > 0;
    setAttentionSelection(current => current?.id === id ? undefined : current);
  };
  const followLatest = useRef(true);
  const followAfterLayout = useRef(true);
  const returnView = useRef<any>(undefined);
  const inboxReturnTab = useRef<"会话" | "产物">("会话");
  const leaveSettings = () => {
    const back = returnView.current;
    returnView.current = undefined;
    setTab(back?.tab ?? "会话");
    setRoom(back?.room);
  };
  const leaveInbox = () => {
    if (attentionSelection) closeAttention();
    else setTab(inboxReturnTab.current);
  };
  const previewRequest = useRef(0);
  const filesRequest = useRef(0);
  const previewRef = useRef<any>(undefined);
  previewRef.current = preview;
  const assetIndexes = useRef(new Map<string, Promise<ArtifactRow[]>>());
  const blockedAssetRooms = useRef(new Set<string>());
  const viewability = useRef({
    itemVisiblePercentThreshold: 100,
    minimumViewTime: 1000,
  }).current;
  const olderLoading = useRef(false);
  const olderError = useRef(false);
  const historyDrag = useRef(false);
  const earlierBoundary = useRef<number | undefined>(undefined);
  const roomHistoryChecked = useRef(false);
  const transcriptThrough = useRef(0);
  const [earlier, setEarlier] = useState<number>();
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [earlierFailed, setEarlierFailed] = useState(false);
  const [historyState, setHistoryState] = useState<"loading" | "ready" | "failed">("loading");
  const updateEarlier = useCallback((before: number | undefined) => {
    if (earlierBoundary.current !== before) {
      olderError.current = false;
      setEarlierFailed(false);
    }
    earlierBoundary.current = before;
    setEarlier(before);
  }, []);
  const connection = useRef<MobileConnection | undefined>(undefined),
    generation = useRef(0),
    roomRef = useRef<any>(undefined),
    messagesRef = useRef<any[]>([]),
    roomView = useRef<MobileRoomView>({ messages: [] }),
    roomWindow = useRef<MobileRoomWindow | undefined>(undefined),
    roomLoaded = useRef<Promise<void>>(Promise.resolve()),
    overview = useRef<MobileOverview>({}),
    groupRosters = useRef<GroupPortraits>({}),
    overviewLoaded = useRef<Promise<void>>(Promise.resolve()),
    inboxRef = useRef<any>(undefined),
    active = useRef(AppState.currentState === "active" || AppState.currentState == null),
    refreshing = useRef<{ transport: MobileConnection; generation: number; task: Promise<void> } | undefined>(undefined),
    overviewRefreshing = useRef<{ transport: MobileConnection; task: Promise<void> } | undefined>(undefined),
    nextSync = useRef(0),
    refreshRoster = useRef(true),
    lastOverviewRead = useRef(0),
    lastInboxRead = useRef(0),
    lastOverviewCached = useRef(0),
    lastRoomCached = useRef(0),
    reconnectFailures = useRef(0),
    reconnectAfter = useRef(0),
    connectionCycle = useRef(0),
    suspendedReconnect = useRef(false),
    verifyConnection = useRef(false),
    legacyOverview = useRef(false),
    networkSignature = useRef<string | undefined>(undefined),
    networkAvailable = useRef<boolean | undefined>(undefined),
    list = useRef<FlatList>(null),
    pairGeneration = useRef(0),
    pairingActive = useRef(false),
    pairConfirmed = useRef(false),
    heldPair = useRef<any>(null),
    computerRef = useRef<any>(undefined),
    writeBarrier = useRef(new ResponseBarrier()),
    writeGate = useRef(new MobileWriteGate()),
    pairingConnection = useRef<MobileConnection | undefined>(undefined),
    scanConsumed = useRef(false),
    pairingCandidate = useRef<Computer | undefined>(undefined),
    pairAction = useRef<(link: string) => void>(() => {}),
    commitPair = useRef<(value: any) => Promise<boolean>>(async () => false);
  const cancelPair = () => {
    pairGeneration.current++;
    pairingConnection.current?.close();
    pairingConnection.current = undefined;
    pairingActive.current = false;
    setPairRetry(undefined);
    setPairing(false);
  };
  roomRef.current = room;
  messagesRef.current = messages;
  computerRef.current = computer;
  const writesLocked = authorityLock || computer?.authorityLocked === true;
  if (writesLocked !== writeGate.current.locked) {
    if (writesLocked) writeGate.current.lock();
    else writeGate.current.unlock();
  }
  const applyAuthority = (event: any) => {
    const current = computerRef.current;
    if (!current) return;
    const reduced = applyPhoneAuthority(
      { computer: current, locked: current.authorityLocked === true },
      event,
      writeBarrier.current,
      () => {
        computerRef.current = undefined;
        previewRequest.current++;
        setPreview(undefined);
        closeDiff();
        setAuthorityLock(false);
        setComputer(undefined);
        setMessages([]);
        setWork(undefined);
        setInbox(undefined);
        setFiles([]);
        setRooms([]);
        setRoom(undefined);
        setStatus("这部手机的连接已撤销");
        void forgetComputer(current).then(computers).then(setSaved).catch(() => {});
      },
    );
    if (reduced.effect === "wipe") {
      writeGate.current.lock();
      return;
    }
    if (reduced.effect === "lock") {
      writeGate.current.lock();
      const locked = { ...current, authorityLocked: true };
      computerRef.current = locked;
      setComputer(locked);
      setAuthorityLock(true);
      if (event.code === 4403) setStatus("连接已失效");
      void saveComputer(locked);
      return;
    }
    if (reduced.effect === "unlock") {
      writeGate.current.unlock();
      const open = {
        ...current,
        authorityLocked: false,
        ...(reduced.epoch != null ? { epoch: reduced.epoch } : {}),
      };
      computerRef.current = open;
      setComputer(open);
      setAuthorityLock(false);
      void saveComputer(open);
    }
  };
  const call = useCallback(
    async (method: string, input: any = {}, timeoutMs?: number) => {
      const transport = connection.current;
      if (!transport) throw Error("请先连接电脑");
      if (!transport.isReady) {
        if (isMobileWrite(method)) throw new MobileWriteRefused(false);
        throw Error("电脑暂未连接");
      }
      const requestedGeneration = generation.current;
      const requestedCycle = connectionCycle.current;
      let result: any;
      try {
        result = await performMobileCall({
          gate: writeGate.current,
          barrier: writeBarrier.current,
          method,
          payload: input,
          sameComputer: transport.computer.credentialId === computerRef.current?.credentialId,
          transport: {
            get isReady() { return transport.isReady; },
            connect: () => transport.connect(),
            call: (name, payload) => transport.call(name, payload, timeoutMs),
          },
        });
      } catch (e) {
        const code = errorText(e);
        if (connection.current === transport && typeof input.roomId === "string" &&
          ["artifacts.list", "artifacts.preview", "attachments.preview", "group.members"].includes(method) &&
          ["team_scope_changed", "conversation_not_managed", "room_not_found", "room_member_required"].includes(code)) {
          const roomId = input.roomId;
          const remaining = (rows: any[]) => rows.filter(row => row.roomId !== roomId);
          const cachedRooms = overview.current.rooms;
          if (cachedRooms) overview.current = { ...overview.current, rooms: { value: remaining(cachedRooms.value) } };
          setRooms(remaining);
          if (roomRef.current?.roomId === roomId) {
            generation.current++;
            setRoom(undefined);
          }
          refreshRoster.current = true;
          nextSync.current = 0;
          const token = writeBarrier.current.token();
          await removeRoomAssets(transport.computer, roomId);
          await writeCache(transport.computer, "overview", overview.current,
            () => connection.current === transport && writeBarrier.current.accepts(token)).catch(() => {});
          throw e;
        }
        if (
          connection.current === transport &&
          (!["messages.page", "conversations.updates"].includes(method) ||
            requestedGeneration === generation.current && requestedCycle === connectionCycle.current) &&
          [
            "team_scope_changed",
            "conversation_not_managed",
            "skill_room_denied",
          ].includes(code)
        ) {
          generation.current++;
          writeBarrier.current.trip();
          overview.current = {};
          inboxRef.current = undefined;
          roomView.current = { messages: [] };
          roomWindow.current = undefined;
          messagesRef.current = [];
          lastOverviewRead.current = 0;
          nextSync.current = 0;
          setMessages([]);
          setWork(undefined);
          previewRequest.current++;
          setPreview(undefined);
          setToolPanel(undefined);
          closeDiff();
          diffPositions.current.clear();
          setAttentionSelection(undefined);
          setAttentionRoom(false);
          setInbox(undefined);
          setFiles([]);
          setRooms([]);
          setRoom(undefined);
          setRoomMembers([]);
          await clearReadCache(transport.computer).catch(tell);
        }
        throw e;
      }
      if (connection.current !== transport) throw Error("电脑已切换，请刷新");
      return result;
    },
    [],
  );
  const updateInbox = useCallback((snapshot: any) => {
    const receivedAt = Date.now();
    const next = { ...snapshot, receivedAt };
    if (latestMobileInbox(inboxRef.current, next) !== next) return false;
    inboxRef.current = next;
    setInbox(next);
    return true;
  }, []);
  const assetScope = useCallback((roomId: string) => {
    const transport = connection.current;
    const c = transport?.computer ?? computerRef.current;
    if (!c || blockedAssetRooms.current.has(roomId)) throw Error("当前无法访问此会话");
    const token = writeBarrier.current.token();
    const current = () => computerRef.current?.credentialId === c.credentialId &&
      writeBarrier.current.accepts(token) && !blockedAssetRooms.current.has(roomId) &&
      (!transport || connection.current === transport);
    return { c, current, online: () => !!transport?.isReady && networkAvailable.current !== false };
  }, []);
  const readAsset = useCallback(async (target: AssetTarget, options?: AssetOptions) => {
    const scope = assetScope(target.roomId);
    return readMobileAsset(scope.c, target, call, scope.current, scope.online, options);
  }, [assetScope, call]);
  const loadArtifactIndex = useCallback(async (roomId: string, localOnly = false) => {
    const { c, current, online } = assetScope(roomId);
    const key = assetIndexKey(roomId);
    if (localOnly || !online()) {
      const cached = await readCache(c, key);
      return current() && Array.isArray(cached) ? cached as ArtifactRow[] : [];
    }
    const scopedKey = c.credentialId + ":" + key;
    const pending = assetIndexes.current.get(scopedKey);
    if (pending) return pending;
    const task = (async () => {
      const response = await call("artifacts.list", { roomId }, 8500);
      if (!current()) return [];
      const items: ArtifactRow[] = response.items;
      await writeCache(c, key, items, current).catch(() => {});
      return current() ? items : [];
    })().finally(() => {
      if (assetIndexes.current.get(scopedKey) === task) assetIndexes.current.delete(scopedKey);
    });
    assetIndexes.current.set(scopedKey, task);
    return task;
  }, [assetScope, call]);
  const mutateTool=useCallback(async(method:string,input:Record<string,unknown>={})=>{
    const current=computerRef.current;
    if(!current)throw Error("请先连接电脑");
    const stamp=writeGate.current.stamp();
    const digest=await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,JSON.stringify([method,input]));
    const key="tool-intent:"+digest;
    const identity=()=>computerRef.current?.credentialId===current.credentialId;
    if(!identity())throw Error("电脑已切换，请重试");
    writeGate.current.ensure(stamp,false);
    const running=pendingTools.current.get(key);
    if(running)return running;
    const work=(async()=>{
      const prior=await readCache(current,key);
      const operationId=typeof prior?.operationId==="string"?prior.operationId:uid();
      if(!prior?.operationId)await writeCache(current,key,{operationId});
      if(!identity())throw Error("电脑已切换，请重试");
      writeGate.current.ensure(stamp,false);
      try{
        const result=await call(method,{...input,operationId});
        await clearCacheEntry(current,key).catch(()=>{});
        return result;
      }catch(error){
        if(!identity())throw error;
        const receipt=await call("operations.get",{operationId}).catch(()=>undefined);
        if(receipt?.status==="completed"){
          await clearCacheEntry(current,key).catch(()=>{});
          return receipt.result;
        }
        if(receipt?.status==="rejected"){
          await clearCacheEntry(current,key).catch(()=>{});
          throw Error(receipt.code??errorText(error));
        }
        if(receipt?.status==="unknown"||receipt?.status==="executing")throw Error("mobile_operation_unknown");
        throw error;
      }
    })();
    pendingTools.current.set(key,work);
    try{return await work;}finally{if(pendingTools.current.get(key)===work)pendingTools.current.delete(key);}
  },[call]);
  const tell = useCallback((e: unknown) => setError(names[errorText(e)] ?? errorText(e)), []);
  const getPending = async (c: Computer) => {
    try {
      const rows = await pending(c);
      if (connection.current?.computer.credentialId === c.credentialId)
        setUncertain(rows);
    } catch {}
  };
  const refresh = useCallback((immediate = true) => {
    const transport = connection.current;
    if (!transport || !active.current || suspendedReconnect.current || !transport.isReady && networkAvailable.current === false)
      return Promise.resolve();
    if (!transport.isReady && !mobileReconnectDue(reconnectFailures.current, reconnectAfter.current, Date.now()))
      return Promise.resolve();
    if (immediate) {
      nextSync.current = 0;
      refreshRoster.current = true;
    }
    const g = generation.current;
    if (refreshing.current?.transport === transport && refreshing.current.generation === g) return refreshing.current.task;
    if (Date.now() < nextSync.current) return Promise.resolve();
    const c = transport.computer;
    const r = roomRef.current;
    const cycle = connectionCycle.current;
    const cacheToken = writeBarrier.current.token();
    const sameScope = () => connection.current === transport && connectionCycle.current === cycle &&
      computerRef.current?.credentialId === c.credentialId && writeBarrier.current.accepts(cacheToken);
    const current = () => sameScope() && generation.current === g && roomRef.current?.roomId === r?.roomId;
    const overviewReady = overviewLoaded.current;
    const roomReady = roomLoaded.current;
    const syncOverview = async (sections: readonly MobileOverviewSection[]) => {
      await overviewReady;
      if (!sameScope()) return;
      let changed: MobileOverview = {};
      if (!legacyOverview.current) {
        try {
          changed = (await call("overview.read", {
            sections,
            versions: mobileOverviewVersions(overview.current),
          }, 12000)).sections;
        } catch (error) {
          if (errorText(error) !== "mobile_method_forbidden" || !sameScope()) throw error;
          legacyOverview.current = true;
        }
      }
      if (legacyOverview.current) {
        const methods = { rooms: "rooms.list", bots: "bots.list", inbox: "inbox.read" };
        const values = await Promise.all(sections.map(section => call(methods[section], {}, 12000)));
        changed = Object.fromEntries(sections.map((section, index) => [
          section, { value: section === "inbox" ? values[index] : values[index][section] },
        ]));
        if (changed.rooms) changed.rooms.value = changed.rooms.value.filter((row: any) => row.status === "active");
      }
      if (!sameScope()) return;
      if (changed.rooms) {
        const rows = changed.rooms.value;
        const activeRoom = roomRef.current;
        const permitted = new Set(rows.map((row: any) => row.roomId));
        for (const previous of overview.current.rooms?.value ?? []) {
          if (!permitted.has(previous.roomId)) void removeRoomAssets(c, previous.roomId);
        }
        for (const id of permitted) blockedAssetRooms.current.delete(id as string);
        setFiles(old => old.filter(file => permitted.has(file.roomId)));
        if (previewRef.current?.roomId && !permitted.has(previewRef.current.roomId)) {
          previewRequest.current++;
          setPreview(undefined);
          closeDiff();
        }
        setRooms(old => JSON.stringify(old) === JSON.stringify(rows) ? old : rows);
        if (activeRoom && !permitted.has(activeRoom.roomId)) {
          generation.current++;
          setRoom(undefined);
          void removeRoomAssets(c, activeRoom.roomId);
          nextSync.current = 0;
        } else if (activeRoom) {
          const remote = rows.find((row: any) => row.roomId === activeRoom.roomId);
          setRoom((selected: any) => selected?.roomId === remote.roomId &&
            JSON.stringify(selected) !== JSON.stringify(remote) ? remote : selected);
        }
      }
      if (changed.bots) {
        const rows = changed.bots.value;
        setBots(old => JSON.stringify(old) === JSON.stringify(rows) ? old : rows);
      }
      if (changed.inbox && !updateInbox(changed.inbox.value)) delete changed.inbox;
      overview.current = { ...overview.current, ...changed };
      if (inboxRef.current && overview.current.inbox?.value?.attentionCursor !== inboxRef.current.attentionCursor) {
        overview.current.inbox = { value: inboxRef.current };
      }
      if (Object.keys(changed).length || Date.now() - lastOverviewCached.current >= 1800000) {
        await writeCache(c, "overview", overview.current, sameScope).catch(() => {});
        if (sameScope()) lastOverviewCached.current = Date.now();
      }
      if (!sameScope() || !sections.includes("rooms")) return;
      const previous = groupRosters.current;
      const pinned = (overview.current.rooms?.value ?? []).filter((row: any) => row.kind === "group" && row.pinnedAt);
      const next: GroupPortraits = Object.fromEntries(pinned.flatMap((row: any) => {
        const entry = previous[row.roomId];
        return entry ? [[row.roomId, entry]] : [];
      }));
      const now = Date.now();
      const due = pinned.filter((row: any) => !Array.isArray(row.memberAgentIds) &&
        (next[row.roomId]?.revision !== row.revision || now - (next[row.roomId]?.checkedAt ?? 0) >= 60000))
        .sort((a: any, b: any) => (next[a.roomId]?.checkedAt ?? 0) - (next[b.roomId]?.checkedAt ?? 0));
      await Promise.all(due.slice(0, 2).map(async (row: any) => {
        const result = await call("group.members", { roomId: row.roomId }, 5000).catch(() => undefined);
        if (!sameScope()) return;
        next[row.roomId] = result ? { ids: mobileGroupMemberIds(result.members), revision: row.revision, checkedAt: now } :
          { ...next[row.roomId], revision: row.revision, checkedAt: now - 45000 };
      }));
      if (!sameScope()) return;
      if (!due.length && Object.keys(previous).length === Object.keys(next).length) return;
      groupRosters.current = next;
      setGroupPortraits(next);
      await writeCache(c, "group-rosters", next, sameScope).catch(() => {});
    };
    const syncRoom = async () => {
      if (!r) return;
      await roomReady;
      if (!current()) return;
      const publishMessages = (messages: any[]) => {
        if (messages === messagesRef.current) return;
        followAfterLayout.current = followLatest.current;
        messagesRef.current = messages;
        setMessages(messages);
      };
      const cacheRoom = async (view: MobileRoomView) => {
        await writeCache(c, "room-view:" + r.roomId, { ...view, messages: mobileRecentMessages(view.messages) }, current).catch(() => {});
        if (current()) lastRoomCached.current = Date.now();
      };
      const syncTranscript = async () => {
        const after = transcriptThrough.current || messagesRef.current.at(-1)?.roomSequence || 0;
        const page = await call("messages.page", { roomId: r.roomId, ...(after ? { after } : { tail: true }) }, 8500);
        if (!current()) return false;
        if (!after) {
          updateEarlier(mobileHistoryBefore(page));
          if (!roomHistoryChecked.current && roomView.current.cursor) roomView.current = { ...roomView.current, cursor: undefined };
        }
        transcriptThrough.current = page.toSequence ?? after;
        roomHistoryChecked.current = true;
        setHistoryState("ready");
        setCatchingUp(page.hasMoreAfter === true);
        if (page.hasMoreAfter) nextSync.current = 0;
        const messages = mergeMessages(messagesRef.current, page.messages);
        if (messages !== messagesRef.current) {
          const next = { ...roomView.current, messages };
          roomView.current = next;
          publishMessages(messages);
          await cacheRoom(next);
        }
        return true;
      };
      // Open the transcript without waiting for shared state, jobs or task metadata.
      const previewSequence = Number(r.lastMessage?.roomSequence ?? 0);
      const latestSequence = Number(messagesRef.current.at(-1)?.roomSequence ?? 0);
      const readTranscript = (!roomHistoryChecked.current || previewSequence > latestSequence) &&
        await syncTranscript().catch(() => false);
      if (!current()) return;
      const previous = roomView.current;
      const recent = previous.messages.slice(-100);
      const cursor = mobileRoomReadCursor(previous, roomHistoryChecked.current);
      const dailyCardIds = recent.filter(message => message.assistantDailyCard).map(message => message.messageId);
      let v;
      try {
        const result = await readMobileRoomWindow({
          roomId: r.roomId,
          ...(cursor ? { cursor } : {}),
          messageIds: recent.map(m => m.messageId),
          ...(dailyCardIds.length ? { dailyCardIds } : {}),
        }, roomWindow.current, input => call("conversations.updates", input, 12000), () => current() && transport.isReady);
        if (!current()) return;
        roomWindow.current = result.window;
        v = result.update;
      } catch (error) {
        if (!current() || !transport.isReady) throw error;
        if (!readTranscript && !await syncTranscript().catch(() => false)) throw error;
        if (current()) setStaleWork(true);
        return;
      }
      if (v.reset || !roomHistoryChecked.current && !previous.messages.length) updateEarlier(mobileHistoryBefore(v.messages));
      const observed = v.messages.toSequence ?? 0;
      transcriptThrough.current = v.reset ? observed : Math.max(transcriptThrough.current, observed);
      roomHistoryChecked.current = true;
      setHistoryState("ready");
      setStaleWork(v.errors?.some((section: { section: string }) => section.section === "work") === true);
      setCatchingUp(v.messages?.hasMoreAfter === true);
      if (v.messages?.hasMoreAfter) nextSync.current = 0;
      const next = reconcileMobileRoom({ ...previous, messages: messagesRef.current }, v);
      roomView.current = next;
      publishMessages(next.messages);
      if (next.work !== previous.work) setWork(next.work);
      if (next.members !== previous.members) setRoomMembers(next.members ?? []);
      const sinceCached = Date.now() - lastRoomCached.current;
      if (v.reset || next.messages !== previous.messages || next.work !== previous.work || next.members !== previous.members ||
          next.cursor !== previous.cursor && sinceCached >= 120000 || sinceCached >= 1800000) {
        await cacheRoom(next);
      }
    };
    const task = (async () => {
      try {
        if (!transport.isReady) setConnecting(true);
        await transport.connect();
        if (verifyConnection.current) {
          verifyConnection.current = false;
          await transport.checkAlive();
        }
        if (!current()) return;
        const recovered = reconnectFailures.current > 0;
        reconnectFailures.current = 0;
        reconnectAfter.current = 0;
        setConnecting(false);
        setOffline(false);
        setStatus("已连接");
        const now = Date.now();
        // Conversation reads keep live replies responsive. Read the global
        // projections less often, even if the user leaves a conversation open.
        const rosterDue = refreshRoster.current || recovered || now - lastOverviewRead.current >= 15000;
        const overviewDue = rosterDue || now - lastInboxRead.current >= 5000;
        nextSync.current = now + (r ? 2000 : 5000);
        let overviewTask = overviewRefreshing.current?.transport === transport ? overviewRefreshing.current.task : undefined;
        if (overviewDue && !overviewTask) {
          if (rosterDue) {
            refreshRoster.current = false;
            lastOverviewRead.current = now;
          }
          lastInboxRead.current = now;
          const queued = syncOverview(rosterDue ? mobileOverviewSections : ["inbox"]).catch(() => {}).finally(() => {
            if (overviewRefreshing.current?.task === queued) overviewRefreshing.current = undefined;
          });
          overviewRefreshing.current = { transport, task: queued };
          overviewTask = queued;
        }
        // A large sidebar refresh must not delay the next conversation delta.
        if (!r) {
          await overviewTask;
          return;
        }
        try { await syncRoom(); }
        catch (error) {
          if (!current()) return;
          if (errorText(error) === "请求超时，操作结果待核对") {
            nextSync.current = Date.now() + 3000;
          }
          if (!transport.isReady) throw error;
          if (current()) {
            if (!messagesRef.current.length && !roomHistoryChecked.current) setHistoryState("failed");
            else setStaleWork(true);
          }
        }
      } catch (error) {
        if (!current()) return;
        const code = errorText(error);
        suspendedReconnect.current = ["mobile_auth_required", "mobile_device_revoked", "mobile_host_key_changed", "mobile_authority_unproven", "电脑身份不一致"].includes(code);
        const failures = ++reconnectFailures.current;
        reconnectAfter.current = Date.now() + mobileRetryDelay(failures);
        setConnecting(false);
        setOffline(!transport.isReady);
        setStatus(suspendedReconnect.current ? "连接已失效，请重新配对" : failures >= mobileReconnectLimit
          ? "自动重连未成功 · 显示已同步内容"
          : "正在自动重连 · 显示已同步内容");
      }
    })().finally(() => {
      if (refreshing.current?.task === task) refreshing.current = undefined;
    });
    refreshing.current = { transport, generation: g, task };
    return task;
  }, [call, updateInbox, updateEarlier]);
  const reconnect = () => {
    if (networkAvailable.current === false) return;
    setError("");
    reconnectFailures.current = 0;
    reconnectAfter.current = 0;
    verifyConnection.current = true;
    void refresh();
  };
  useEffect(() => {
    void computers().then((v) => {
      setSaved(v);
      if (v[0]) setComputer(v[0]);
    }).catch(tell);
    const sub = AppState.addEventListener("change", (state) => {
      const wasActive = active.current;
      active.current = state === "active";
      setForeground(active.current);
      if (!wasActive && active.current) {
        verifyConnection.current = true;
        void refresh();
      }
    });
    return () => sub.remove();
  }, [refresh]);
  useEffect(() => {
    generation.current++;
    writeBarrier.current.trip();
    const old = connection.current;
    connection.current = undefined;
    old?.close();
    assetIndexes.current.clear();
    blockedAssetRooms.current.clear();
    filesRequest.current++;
    roomView.current = { messages: [] };
    roomWindow.current = undefined;
    overview.current = {};
    groupRosters.current = {};
    setGroupPortraits({});
    inboxRef.current = undefined;
    lastOverviewRead.current = 0;
    lastInboxRead.current = 0;
    refreshRoster.current = true;
    lastOverviewCached.current = 0;
    reconnectFailures.current = 0;
    reconnectAfter.current = 0;
    suspendedReconnect.current = false;
    legacyOverview.current = false;
    verifyConnection.current = false;
    nextSync.current = 0;
    messagesRef.current = [];
    setMessages([]);
    setRooms([]);
    setBots([]);
    setOverviewReady(!computer);
    setFilesReady(false);
    setInbox(undefined);
    setAttentionSelection(undefined);
    setAttentionRoom(false);
    inboxOffset.current = 0;
    restoreInbox.current = false;
    previewRequest.current++;
    setPreview(undefined);
    closeDiff();
    diffPositions.current.clear();
    setFiles([]);
    setUncertain([]);
    setRoom(undefined);
    setWork(undefined);
    setRoomMembers([]);
    setUploads([]);
    setError("");
    setOffline(!!computer);
    setConnecting(!!computer);
    if (!computer) return;
    if (computer.authorityLocked) writeGate.current.lock();
    setAuthorityLock(computer.authorityLocked === true);
    setStatus("正在连接电脑");
    const transport = new MobileConnection(
      { ...computer },
      (updated) => {
        const selected = computerRef.current;
        if (connection.current === transport && selected?.credentialId === updated.credentialId)
          void saveComputer({ ...selected, relay: updated.relay, lastEndpoint: updated.lastEndpoint }).catch(() => {});
      },
      (event) => {
        if (connection.current === transport) applyAuthority(event);
      },
      (code) => {
        if (connection.current !== transport) return;
        connectionCycle.current++;
        roomWindow.current = undefined;
        refreshing.current = undefined;
        overviewRefreshing.current = undefined;
        refreshRoster.current = true;
        if (code === "mobile_device_revoked" || code === "mobile_auth_required") suspendedReconnect.current = true;
        setOffline(true);
        setConnecting(false);
        setStatus(suspendedReconnect.current ? "连接已失效，请重新配对" : networkAvailable.current === false ?
          "手机当前未联网" : "正在自动重连 · 显示已同步内容");
        nextSync.current = 0;
        verifyConnection.current = false;
      },
    );
    connection.current = transport;
    const cacheToken = writeBarrier.current.token();
    const current = () => connection.current === transport && computerRef.current?.credentialId === computer.credentialId;
    const canHydrate = () => current() && writeBarrier.current.accepts(cacheToken);
    overviewLoaded.current = (async () => {
      const [cached, portraits] = await Promise.all([
        readCache(computer, "overview"), readCache(computer, "group-rosters"),
      ]);
      const [rooms, bots] = cached ? [undefined, undefined] :
        await Promise.all([readCache(computer, "rooms"), readCache(computer, "bots")]);
      if (!canHydrate()) return;
      groupRosters.current = portraits ?? {};
      setGroupPortraits(groupRosters.current);
      overview.current = restoreMobileOverview(cached, rooms, bots);
      if (overview.current.rooms) setRooms(overview.current.rooms.value);
      if (overview.current.bots) setBots(overview.current.bots.value);
      if (overview.current.inbox) {
        inboxRef.current = overview.current.inbox.value;
        setInbox(inboxRef.current);
      }
    })().catch((error) => {
      if (canHydrate()) tell(error);
    }).finally(() => {
      if (canHydrate()) setOverviewReady(true);
    });
    void overviewLoaded.current.then(() => {
      void pruneRoomViews(computer, canHydrate).catch(tell);
      void pruneAssetCache(computer, canHydrate).catch(tell);
    });
    void getPending(computer);
    const handleNetwork = (state: Network.NetworkState) => {
      if (!current() || typeof state.isConnected !== "boolean" || state.type === Network.NetworkStateType.UNKNOWN) return;
      const signature = [state.type, state.isConnected].join(":");
      transport.preferRelay = state.type === Network.NetworkStateType.CELLULAR;
      const previous = networkSignature.current;
      networkSignature.current = signature;
      networkAvailable.current = state.isConnected;
      if (!state.isConnected) {
        if (!transport.isReady) {
          setConnecting(false);
          setOffline(true);
          setStatus("手机当前未联网");
        }
        return;
      }
      if (previous && previous !== signature) {
        reconnectFailures.current = 0;
        reconnectAfter.current = 0;
        verifyConnection.current = true;
        void refresh();
      }
    };
    const network = Network.addNetworkStateListener(handleNetwork);
    void Network.getNetworkStateAsync().then(handleNetwork).catch(() => {});
    return () => {
      network.remove();
      if (connection.current === transport) connection.current = undefined;
      transport.close();
    };
  }, [computer?.credentialId, computer?.secret, refresh]);
  useEffect(() => {
    const id = setInterval(() => void refresh(false), 500);
    const heartbeat = setInterval(() => {
      const transport = connection.current;
      if (active.current && transport?.isReady) {
        void transport.checkAlive(15000).catch(() => {});
      }
    }, 5000);
    return () => {
      clearInterval(id);
      clearInterval(heartbeat);
    };
  }, [refresh]);
  useEffect(() => {
    const g = ++generation.current;
    roomView.current = { messages: [] };
    roomWindow.current = undefined;
    lastRoomCached.current = 0;
    nextSync.current = 0;
    roomLoaded.current = Promise.resolve();
    olderLoading.current = false;
    olderError.current = false;
    historyDrag.current = false;
    roomHistoryChecked.current = false;
    transcriptThrough.current = 0;
    updateEarlier(undefined);
    setLoadingEarlier(false);
    setEarlierFailed(false);
    setHistoryState("loading");
    setRoomCacheReady(!room);
    setStaleWork(false);
    setCatchingUp(false);
    setDraftReady(false);
    followLatest.current = true;
    followAfterLayout.current = true;
    setLatest(true);
    messagesRef.current = [];
    setMessages([]);
    setWork(undefined);
    setReply(undefined);
    setText("");
    setTokens([]);
    setUploads([]);
    setRoomMembers([]);
    setSkills([]);
    if (!computer || !room) return;
    const key = room.roomId;
    const current = () => g === generation.current && roomRef.current?.roomId === key &&
      computerRef.current?.credentialId === computer.credentialId;
    roomLoaded.current = readCache(computer, "room-view:" + key).then((cached: MobileRoomView | undefined) => {
      if (!current()) return;
      if (cached) {
        roomView.current = cached;
        messagesRef.current = cached.messages;
        setMessages(cached.messages);
        const first = cached.messages[0]?.roomSequence;
        if (first > 1) updateEarlier(first);
        setWork(cached.work);
        setRoomMembers(cached.members ?? []);
        if (cached.messages.length) setHistoryState("ready");
      }
    }).catch((error) => {
      if (current()) tell(error);
    }).finally(() => {
      if (current()) setRoomCacheReady(true);
    });
    void readCache(computer, "draft:" + key)
      .then((v) => {
        if (!current()) return;
        const seeded=initialDraft.current?.roomId===key?initialDraft.current:undefined;
        if(seeded)initialDraft.current=undefined;
        setText(seeded?.append&&v?.text?[v.text,seeded.text].join("\n\n"):v?.text??seeded?.text??"");
        setTokens(v?.tokens ?? []);
        setUploads(v?.uploads ?? []);
        if (v?.replyToMessageId) setReply({ messageId: v.replyToMessageId, text: "已引用消息" });
      })
      .catch(() => {})
      .finally(() => { if (current()) setDraftReady(true); });
    void refresh();
  }, [room?.roomId, computer?.credentialId, refresh, updateEarlier]);
  useEffect(() => {
    if (!computer || !room || !draftReady) return;
    const c = computer,
      r = room;
    const id = setTimeout(() => {
      void writeCache(c, "draft:" + r.roomId, {
        text,
        tokens,
        uploads,
        replyToMessageId: reply?.messageId,
      }).catch(() => {});
    }, 400);
    return () => clearTimeout(id);
  }, [
    computer?.credentialId,
    room?.roomId,
    draftReady,
    text,
    tokens,
    uploads,
    reply?.messageId,
  ]);
  useEffect(() => {
    const handler = ({ url }: { url: string }) => {
      if (url.startsWith("kteam://pair")) {
        setRoom(undefined);
        pairAction.current(url);
      }
    };
    const sub = Linking.addEventListener("url", handler);
    void Linking.getInitialURL().then((url) => {
      if (url) handler({ url });
    });
    return () => sub.remove();
  }, []);
  useEffect(() => {
    let current = true;
    setSkills([]);
    if (
      !room ||
      !["direct", "assistant"].includes(room.kind) ||
      members.length !== 1
    )
      return;
    void call("skills.list", { roomId: room.roomId, botId: members[0].botId })
      .then((v) => {
        if (current)
          setSkills(
            (v.skills ?? []).filter(
              (s: any) => s.enabled && !s.sourceError && !s.versionChanged,
            ),
          );
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [room?.roomId, members.map((m) => m.botId).join(",")]);
  useEffect(() => {
    const listener = Keyboard.addListener("keyboardDidHide", () => {
      if (followAfterLayout.current) {
        list.current?.scrollToOffset({ offset: 0, animated: false });
      }
    });
    return () => listener.remove();
  }, []);
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (room) {
        if (attentionRoom) returnToAttention();
        else setRoom(undefined);
        return true;
      }
      if (tab === "收件箱") {
        leaveInbox();
        return true;
      }
      if (tab === "我") {
        cancelPair();
        leaveSettings();
        return true;
      }
      if (tab !== "会话") {
        setTab("会话");
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [room, tab, attentionRoom, attentionSelection]);
  const pair = async (link: string) => {
    if (pairingActive.current) return;
    pairingActive.current = true;
    setPairRetry(undefined);
    pairConfirmed.current = false;
    heldPair.current = null;
    setRoom(undefined);
    setTab("我");
    setManualPair(false);
    setPairingPhase("connecting");
    setPairCode("");
    const attempt = ++pairGeneration.current;
    setPairing(true);
    setScan(false);
    setError("");
    let transport: MobileConnection | undefined;
    try {
      const invite = parseInvitation(link);
      const previous = pairingCandidate.current;
      const candidate =
        previous?.credentialId === invite.inviteId &&
        previous.publicKey === invite.publicKey &&
        previous.secret === invite.secret
          ? previous
          : pairingComputer(invite, await deviceIdentity());
      if (attempt !== pairGeneration.current) return;
      pairingCandidate.current = candidate;
      const fingerprint = (
        await Crypto.digestStringAsync(
          Crypto.CryptoDigestAlgorithm.SHA256,
          candidate.key.publicKey,
        )
      ).slice(0, 12);
      const shortCode = invite.confirmation === mobilePairConfirmation
        ? mobilePairConfirmationCode(await Crypto.digestStringAsync(
          Crypto.CryptoDigestAlgorithm.SHA256,
          mobilePairClaimMaterial(invite.inviteId, candidate.key.publicKey),
        ))
        : undefined;
      if (attempt !== pairGeneration.current) return;
      setPairingName(invite.computerName);
      transport = new MobileConnection(candidate);
      pairingConnection.current = transport;
      await transport.connect();
      let finished = false;
      let commitTask: Promise<boolean> | undefined;
      const commit = async (v: any) => {
        if (finished) return true;
        if (commitTask) return commitTask;
        const connection = transport;
        if (!connection) throw Error("配对连接已断开");
        const decision = acceptPairing({
          confirmed: pairConfirmed.current,
          paired: v.paired,
          localFingerprint: fingerprint,
          remoteFingerprint: v.fingerprint,
          deviceId: v.deviceId,
          secret: v.secret,
          epoch: v.epoch,
        });
        if (!decision.persist) {
          if (v.paired && v.fingerprint && v.fingerprint !== fingerprint)
            throw Error("配对请求与这部设备不一致");
          return false;
        }
        const saved = {
          ...candidate,
          credentialId: decision.deviceId,
          secret: decision.secret,
          epoch: decision.epoch,
          appliedRevokeSeq: 0,
          authorityLocked: false,
        };
        commitTask = (async () => {
          await connection.call("pair", { action: "finish" });
          await saveComputer(saved);
          finished = true;
          if (attempt !== pairGeneration.current) return true;
          pairingCandidate.current = undefined;
          heldPair.current = null;
          setSaved(await computers());
          setComputer(saved);
          setPairLink("");
          setTab("会话");
          return true;
        })().finally(() => { commitTask = undefined; });
        return commitTask;
      };
      commitPair.current = commit;
      let claimReceived = false;
      while (
        attempt === pairGeneration.current &&
        Date.now() < invite.expiresAt
      ) {
        if (finished) return;
        const v = await transport.call("pair", {
          name: Platform.OS === "ios" ? (Platform.isPad ? "我的 iPad" : "我的 iPhone") : "我的 Android",
          ...(shortCode ? { confirmation: mobilePairConfirmation } : {}),
        });
        if (attempt !== pairGeneration.current) return;
        if (!claimReceived) {
          claimReceived = true;
          setPairCode(v.confirmation === mobilePairConfirmation && shortCode ? shortCode : fingerprint);
          setPairingPhase("confirming");
          setStatus("请核对配对码");
        }
        if (v.paired) {
          heldPair.current = v;
          if (pairConfirmed.current && (await commit(v))) return;
        }
        await new Promise((r) => setTimeout(r, 1200));
      }
      throw Error("配对已取消或二维码已过期");
    } catch (e) {
      if (attempt !== pairGeneration.current) return;
      const code = errorText(e);
      if (code === "暂时无法连接电脑") {
        setPairRetry(link);
        setError("配对信息已读取。连接电脑失败，请确认电脑已唤醒、两端网络可用后重试。");
      } else if (code === "mobile_auth_required") {
        setError("配对邀请已失效，请在电脑上刷新二维码后重新扫描。");
      } else {
        tell(e);
      }
    } finally {
      transport?.close();
      if (pairingConnection.current === transport)
        pairingConnection.current = undefined;
      if (attempt === pairGeneration.current) {
        pairingActive.current = false;
        setPairing(false);
      }
    }
  };
  pairAction.current = (link) => {
    void pair(link);
  };
  const openReferencedMessage=useCallback(async(target:string,anchor:MessageAnchor)=>{
    try{
      await call("messages.reference",{roomId:target,sourceRoomId:anchor.roomId,messageId:anchor.messageId});
      const value=await call("messages.get",anchor);
      if(roomRef.current?.roomId!==target)return;
      setPreview({kind:"markdown",name:"引用原消息",content:messageDisplayText(value.message)});
    }catch(error){setError(errorText(error));}
  },[call]);
  const openRoom = (r: any) => {
    setAttentionRoom(false);
    setRoom(r);
    setTab("会话");
  };
  const openInboxRoom = (roomId: string) => {
    const target = rooms.find((item) => item.roomId === roomId);
    if (!target) {
      tell(Error("当前无法打开原会话"));
      return;
    }
    setAttentionRoom(true);
    setRoom(target);
    setTab("会话");
  };
  const loadOlder = useCallback(async (retry = false) => {
    const r = roomRef.current,
      transport = connection.current,
      before = earlierBoundary.current,
      g = generation.current;
    if (olderLoading.current || olderError.current && !retry || !r || !transport?.isReady || before === undefined) return;
    const current = () => active.current && generation.current === g && connection.current === transport && roomRef.current?.roomId === r.roomId;
    olderLoading.current = true;
    olderError.current = false;
    setEarlierFailed(false);
    setLoadingEarlier(true);
    try {
      let cursor: number | undefined = before;
      // Some pages contain only internal events. Walk past those without a tap.
      while (cursor !== undefined) {
        const page = await call("messages.page", { roomId: r.roomId, before: cursor, tail: true }, 8500);
        if (!current() || earlierBoundary.current !== before) return;
        cursor = mobileHistoryBefore(page, cursor);
        if (!page.messages.length && cursor !== undefined) continue;
        updateEarlier(cursor);
        const next = mergeMessages(messagesRef.current, page.messages);
        messagesRef.current = next;
        roomView.current = { ...roomView.current, messages: next };
        setMessages(next);
        break;
      }
    } catch {
      if (current()) {
        olderError.current = true;
        setEarlierFailed(true);
      }
    } finally {
      if (generation.current === g) {
        olderLoading.current = false;
        setLoadingEarlier(false);
      }
    }
  }, [call, updateEarlier]);
  const loadNearHistoryEdge = (event: NativeScrollEvent) => {
    const { contentSize, layoutMeasurement, contentOffset } = event;
    if (historyDrag.current && contentSize.height - layoutMeasurement.height - contentOffset.y <= layoutMeasurement.height * 0.3) {
      void loadOlder();
    }
  };
  useEffect(() => {
    if (!offline && !messages.length && earlier !== undefined && historyState === "ready") void loadOlder();
  }, [offline, messages.length, earlier, historyState, loadOlder]);
  const openAsset = useCallback(async (target: AssetTarget, siblings?: any[]) => {
    const request = ++previewRequest.current;
    closeDiff();
    const context = { ...target, target, siblings };
    const show = (value: any) => {
      if (request !== previewRequest.current) return;
      const next = { ...context, ...value };
      previewRef.current = next;
      setPreview(next);
    };
    show({ loading: true });
    try {
      const result = await readAsset(target, { onCached: value => show({ ...value, cached: true }) });
      show({ ...result.preview, cached: result.cached });
    } catch (error) {
      show({ error: names[errorText(error)] ?? errorText(error) });
    }
  }, [readAsset]);
  const viewFile = useCallback(async (file: any, siblings?: any[]) => {
    const roomId = file.roomId ?? roomRef.current?.roomId;
    if (!roomId) return;
    if (connection.current?.isReady) void loadArtifactIndex(roomId).catch(() => {});
    await openAsset({
      roomId,
      toolCallId: file.toolCallId ?? file.id,
      name: file.name ?? file.file?.name ?? "产物",
      sha256: file.sha256 ?? file.file?.sha256,
    }, siblings);
  }, [openAsset, loadArtifactIndex]);
  useEffect(() => {
    const cached = previewRef.current;
    if (!offline && cached?.cached && cached.target) void openAsset(cached.target, cached.siblings);
  }, [offline, openAsset]);
  const closePreview = () => {
    previewRequest.current++;
    closeDiff();
    setPreview(undefined);
  };
  const openDiff = async () => {
    const request = ++diffRequest.current;
    setDiff({});
    try {
      const view = await call("artifacts.review", { roomId:preview.roomId, toolCallId:preview.toolCallId });
      if (request === diffRequest.current) setDiff({view});
    } catch (e) {
      if (request !== diffRequest.current) return;
      const code = errorText(e);
      setDiff({error:{
        mobile_method_forbidden:"请更新电脑端以查看版本差异。",
        artifact_review_unavailable:"工作交付后可查看差异。",
        artifact_review_text_unavailable:"此产物超出行内审阅的文本范围。",
        generated_file_changed:"产物已更新，请从原工作打开新版本。",
      }[code] ?? names[code] ?? code});
    }
  };
  const checkSend = async (item: any) => {
    const target = computer;
    if (!target) return;
    const current = () => computerRef.current?.credentialId === target.credentialId;
    setBusy(true);
    try {
      const v = await call("operations.get", { operationId: item.operationId });
      if (!current()) return;
      if (v.status === "completed") {
        await clearPending(target, item.operationId);
        if (!current()) return;
        if (item.method === "approvals.decide") {
          const decision = v.result?.status === "denied" ? "已拒绝" : v.result?.status === "allowed" ? "已批准" : "决定已送达";
          const different = v.result?.matchesRequest === false ? "电脑记录的决定与本机提交的决定不同。" : "";
          Alert.alert("审批回执", decision + "。" + different + "实际执行结果请在原工作中查看。");
        } else if (roomRef.current?.roomId === item.input?.roomId) {
          setText((draft) => draft === item.input?.text ? "" : draft);
          setUploads((drafts) => drafts.filter(draft => !item.input?.uploadIds?.includes(draft.id)));
        }
        await getPending(target);
        await refresh();
      } else if (v.status === "not_received") {
        Alert.alert(
          item.method === "approvals.decide" ? "尚未确认电脑收到这次决定" : "电脑尚未收到",
          item.method === "approvals.decide"
            ? "这不能证明操作没有执行。只有同一个决定、审批仍在等待且哈希未变时才能再试一次。"
            : "沿用同一编号重新发送？",
          [
            { text: "取消" },
            { text: "重新发送", onPress: () => { if (current()) void retrySend(item); } },
          ],
        );
      } else if (v.status === "rejected") {
        setError(names[v.code] ?? v.code);
        await clearPending(target, item.operationId);
        await getPending(target);
      } else setError("原操作结果仍待核对，请先在电脑查看，不会自动重复执行。");
    } catch (e) {
      if (current()) tell(e);
    } finally {
      setBusy(false);
    }
  };
  const retrySend = async (item: any) => {
    const target = computer;
    if (!target) return;
    const current = () => computerRef.current?.credentialId === target.credentialId;
    setBusy(true);
    try {
      if (item.method === "approvals.decide") {
        const inbox = await call("inbox.read");
        if (!current()) return;
        const still = inbox.approvals?.find(
          (approval: any) =>
            approval.id === item.input?.id &&
            approval.hash === item.input?.expectedHash,
        );
        if (!still) throw Error("审批已不在等待，不会重新提交。");
      }
      await call(item.method, { ...item.input, operationId: item.operationId });
      if (!current()) return;
      await clearPending(target, item.operationId);
      await getPending(target);
      if (current()) await refresh();
    } catch (e) {
      if (current()) tell(e);
    } finally {
      setBusy(false);
    }
  };
  const mentionOptions = room?.kind === "direct" || room?.kind === "assistant"
    ? botMentionMembers(bots.filter(bot => bot.canContact && !members.some(member => member.botId === bot.id)))
    : members;
  useEffect(() => {
    if (sendFeedback?.phase !== "sent") return;
    const timer = setTimeout(() => setSendFeedback(current => current === sendFeedback ? undefined : current), 10000);
    return () => clearTimeout(timer);
  }, [sendFeedback]);
  const send = async () => {
    if (!room || !computer || (!text.trim() && !uploads.length)) return;
    if(isPluginCommand(text)){setToolPanel({kind:"commands",roomId:room.roomId});return;}
    const currentComputer = () => computerRef.current?.credentialId === computer.credentialId;
    const currentRoom = () => currentComputer() && roomRef.current?.roomId === room.roomId;
    setBusy(true);
    const operationId = uid(),
      id = "msg_" + uid(),
      mentions = selectedMentions(text, tokens, mentionOptions),
      method = uploads.length ? "attachments.send" : "messages.send",
      input: any = {
        roomId: room.roomId,
        id,
        text,
        mentions,
        ...(reply ? { replyToMessageId: reply.messageId } : {}),
      };
    if (uploads.length) input.uploadIds = uploads.map((v) => v.id);
    else input.createdAt = new Date().toISOString();
    const item = { operationId, method, input };
    const feedback = { credentialId: computer.credentialId, roomId: room.roomId, messageId: id, phase: "sending" as const };
    setSendFeedback(feedback);
    try {
      await savePending(computer, operationId, item);
      if (!currentComputer()) {
        await clearPending(computer, operationId);
        setSendFeedback(current => current === feedback ? undefined : current);
        return;
      }
      const delivered = await call(method, { ...input, operationId });
      setSendFeedback(current => current === feedback
        ? { ...feedback, messageId: delivered?.message?.messageId ?? delivered?.messageId ?? id, phase: "sent" }
        : current);
      await clearPending(computer, operationId);
      if (currentRoom()) {
        setText("");
        setTokens([]);
        setUploads([]);
        setReply(undefined);
      }
      if (!currentComputer()) return;
      await getPending(computer);
      await refresh();
      if (!currentRoom()) return;
      followLatest.current = true;
      followAfterLayout.current = true;
      setLatest(true);
      list.current?.scrollToOffset({ offset: 0 });
    } catch (e) {
      setSendFeedback(current => current === feedback ? undefined : current);
      if (!currentComputer()) return;
      if (e instanceof MobileWriteRefused && !e.sent) await clearPending(computer, operationId).catch(() => {});
      if (errorText(e) === "upstream_rejected") setError("发送操作未完成，草稿已保留。请先查看会话中是否已有这条消息。");
      else tell(e);
      await getPending(computer);
    } finally {
      setBusy(false);
    }
  };
  const upload = async (uri: string, name: string) => {
    setBusy(true);
    try {
      const file = new File(uri);
      if (file.size > 4 * 1024 * 1024) throw Error("单个文件最多 4 MB");
      const data = Buffer.from(await file.arrayBuffer()).toString("base64"),
        id = "upload_" + uid();
      await call("attachments.stage", {
        operationId: uid(),
        roomId: room.roomId,
        id,
        name,
        data,
      });
      setUploads((v) => [...v, { id, name }]);
    } catch (e) {
      tell(e);
    } finally {
      setBusy(false);
    }
  };
  const chooseImage = async () => {
    try {
      const r = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        quality: 0.7,
      });
      if (!r.canceled)
        await upload(r.assets[0].uri, r.assets[0].fileName ?? "image.jpg");
    } catch (e) {
      tell(e);
    }
  };
  const chooseFile = async () => {
    try {
      const r = await DocumentPicker.getDocumentAsync({
        copyToCacheDirectory: true,
      });
      if (!r.canceled) await upload(r.assets[0].uri, r.assets[0].name);
    } catch (e) {
      tell(e);
    }
  };
  const paste = async () => {
    try {
      if (await Clipboard.hasImageAsync()) {
        const image = await Clipboard.getImageAsync({ format: "png" });
        if (image) {
          const id = "upload_" + uid();
          await call("attachments.stage", {
            operationId: uid(),
            roomId: room.roomId,
            id,
            name: "image.png",
            data: image.data.replace(/^data:[^;]+;base64,/, ""),
          });
          setUploads((v) => [...v, { id, name: "image.png" }]);
          return;
        }
      }
      const pasted = await Clipboard.getStringAsync();
      setText((t) => t + pasted);
    } catch (e) {
      tell(e);
    }
  };
  const visibleDirectory = useMemo(() => visibleRooms(rooms), [rooms]);
  const directoryPlaceholder = mobileDirectoryPlaceholder(overviewReady, visibleDirectory.length);
  const requestFiles = async () => {
    const owner = computerRef.current;
    const token = writeBarrier.current.token();
    const request = ++filesRequest.current;
    const current = () => request === filesRequest.current && computerRef.current?.credentialId === owner?.credentialId &&
      writeBarrier.current.accepts(token);
    await overviewLoaded.current;
    if (!current()) return;
    const selected = visibleRooms(overview.current.rooms?.value ?? []);
    const project = (source: any, items: ArtifactRow[]) => items
      .filter(() => !blockedAssetRooms.current.has(source.roomId))
      .map(file => ({ ...file, roomId: source.roomId, roomTitle: source.title }));
    try {
      const cached = await Promise.all(selected.map(source => loadArtifactIndex(source.roomId, true)
        .then(items => project(source, items))));
      if (!current()) return;
      const rows = new Map(selected.map((source, index) => [source.roomId, cached[index] ?? []]));
      const show = () => {
        setFiles([...rows.values()].flat().filter(file => !blockedAssetRooms.current.has(file.roomId))
          .sort((a,b) => b.createdAt - a.createdAt));
        setFilesReady(true);
      };
      show();
      if (!connection.current?.isReady || networkAvailable.current === false) return;
      for (let offset = 0; offset < selected.length && current() && connection.current?.isReady; offset += 4) {
        await Promise.all(selected.slice(offset, offset + 4).map(async source => {
          const result = await loadArtifactIndex(source.roomId).catch(() => undefined);
          if (result && current()) rows.set(source.roomId, project(source, result));
        }));
        if (current()) show();
      }
    } catch (error) {
      if (current()) {
        tell(error);
        setFilesReady(true);
      }
    }
  };
  const loadFiles = useRef(requestFiles);
  loadFiles.current = requestFiles;
  const artifactRoomIds = useMemo(() => JSON.stringify(visibleDirectory.map(value => value.roomId)), [visibleDirectory]);
  useEffect(() => {
    if (tab === "产物" && computer) void loadFiles.current();
    return () => { filesRequest.current++; };
  }, [tab, computer?.credentialId, artifactRoomIds, offline]);

  const hotRooms = useMemo(() => recentArtifactRooms(visibleDirectory, room?.roomId), [visibleDirectory, room?.roomId]);
  const prefetchKey = JSON.stringify(hotRooms.map(value => [value.roomId, value.lastMessage?.messageId]));
  const prefetchRooms = useRef(hotRooms);
  prefetchRooms.current = hotRooms;
  useEffect(() => {
    if (offline || !computer) return;
    let stopped = false;
    const timer = setTimeout(() => {
      void (async () => {
        for (const source of prefetchRooms.current) {
          if (stopped || !active.current || !connection.current?.isReady) return;
          const files = await loadArtifactIndex(source.roomId).catch(() => []);
          for (const file of files.filter(file => file.bytes <= 512 * 1024).slice(0, 2)) {
            if (stopped || !active.current) return;
            await readAsset({ ...file, roomId: source.roomId }, { preferCached: true }).catch(() => {});
          }
        }
      })();
    }, 600);
    return () => { stopped = true; clearTimeout(timer); };
  }, [offline, computer?.credentialId, prefetchKey, loadArtifactIndex, readAsset]);
  const decide = async (a: any, decision: string) => {
    if (!computer) return;
    const current = () => computerRef.current?.credentialId === computer.credentialId;
    if (writeGate.current.locked) {
      setError("撤销状态未核实，暂不能发送或确认");
      return;
    }
    setBusy(true);
    let operationId = "";
    try {
      operationId =
        "approval_" +
        (await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, a.id)).slice(0, 32);
      if (!current()) return;
      if (writeGate.current.locked) throw new MobileWriteRefused(false);
      const earlier = (await pending(computer)).find(
        (item) => item.operationId === operationId || item.input?.id === a.id,
      );
      if (earlier?.input?.decision && earlier.input.decision !== decision) {
        setError("已提交过另一个决定，结果待核对，不能改成相反决定。");
        return;
      }
      if (writeGate.current.locked) throw new MobileWriteRefused(false);
      const item = {
        operationId,
        method: "approvals.decide",
        input: { id: a.id, expectedHash: a.hash, decision },
      };
      await savePending(computer, operationId, item);
      if (!current()) return;
      await call("approvals.decide", { ...item.input, operationId });
      if (!current()) return;
      await clearPending(computer, operationId);
      if (!current()) return;
      const next = await call("inbox.read");
      if (!current()) return;
      updateInbox(next);
      if (!next.approvals?.some((item:any) => item.id === a.id) && !next.recentApprovals?.some((item:any) => item.id === a.id)) finishAttention(a.id);
    } catch (e) {
      if (e instanceof MobileWriteRefused && !e.sent && operationId)
        await clearPending(computer, operationId).catch(() => {});
      if (current()) tell(e);
    } finally {
      setBusy(false);
    }
  };
  const markSeen = useRef(({ viewableItems }: any) => {
    if (!active.current || !roomRef.current || !connection.current?.isReady) return;
    const sequences = viewableItems
      .map((v: any) => v.item.roomSequence)
      .filter(Number.isSafeInteger);
    if (sequences.length)
      void call("messages.seen", {
        operationId: uid(),
        roomId: roomRef.current.roomId,
        sequences,
      }).catch(() => {});
  }).current;
  const button = (
    label: string,
    onPress: () => void,
    icon?: React.ReactNode,
    disabled = false,
  ) => (
    <TouchButton
      accessibilityRole="button"
      accessibilityHint={label === "图片" ? "长按可粘贴剪贴板图片" : undefined}
      onLongPress={label === "图片" ? () => void paste() : undefined}
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={[
        s.button,
        { borderColor: colors.line, opacity: disabled ? 0.45 : 1 },
      ]}
    >
      {icon}
      <Text style={{ color: colors.text, fontSize: 14 }}>{label}</Text>
    </TouchButton>
  );
  const attentionItems = useMemo(() => [
    ...(inbox?.approvals ?? []).map((item:any) => ({ item, kind:"approval" as const })),
    ...(inbox?.questions ?? []).map((item:any) => ({ item, kind:"question" as const })),
  ].sort((a,b) => attentionDeadline(a.item.expiresAt) - attentionDeadline(b.item.expiresAt)), [inbox]);
  const newAttention = attentionItems.filter(({item}) => item.inbox?.read !== true).length;
  const attentionItem = attentionItems.find(({item,kind}) =>
    item.id === attentionSelection?.id && kind === attentionSelection?.kind);
  const selectedReceipt=attentionSelection?.kind==="approval"&&!attentionItem
    ? inbox?.recentApprovals?.find((item:any)=>item.id===attentionSelection.id) : undefined;
  const receipt=selectedReceipt?approvalReceiptSummary(selectedReceipt):undefined;
  const approvalDescription=(item:any)=>{
    const card=mobileApprovalCard(item);
    return toolApprovalSummary(card.toolName,card.parameters);
  };
  const attentionTitle = ({item,kind}:typeof attentionItems[number]) =>
    kind === "question" ? item.question : approvalDescription(item).summary;
  const attentionSource = (item:any) => [
    rooms.find((r) => r.roomId === (item.sourceRoomId ?? item.roomId))?.title,
    botById.get(item.botId)?.name,
  ].filter(Boolean).join(" · ");
  const openAttention = ({item,kind}:typeof attentionItems[number]) => {
    setAttentionSelection({id:item.id,kind});
    if (!item.inbox || item.inbox.read || offline || writesLocked) return;
    const transport = connection.current;
    void call("inbox.change", {operationId:uid(),action:"read",items:[item.inbox]})
      .then(() => connection.current === transport && call("inbox.read"))
      .then((snapshot) => { if (snapshot && connection.current === transport) updateInbox(snapshot); })
      .catch(() => {});
  };
  const previewFiles: any[] = preview?.siblings ??
    (preview?.roomId ? files.filter(file => file.roomId === preview.roomId) : []);
  const previewIndex = previewFiles.findIndex((file) => (file.toolCallId ?? file.id) === preview?.toolCallId);
  const diffKey = diff?.view && preview?.roomId && JSON.stringify([computer?.credentialId,preview.roomId,preview.toolCallId,diff.view.sha256]);
  const reversedMessages = useMemo(() => [...messages].reverse(), [messages]);
  const search = queryText.trim().toLowerCase();
  const { pinnedRooms, regularRooms } = useMemo(() => {
    const filtered = visibleDirectory.filter(r =>
      !search || `${roomTitle(r)} ${r.title ?? ""}`.toLowerCase().includes(search));
    return {
      pinnedRooms: filtered.filter(r => r.pinnedAt).sort((a, b) => a.pinnedAt.localeCompare(b.pinnedAt)),
      regularRooms: filtered.filter(r => !r.pinnedAt).sort((a, b) => Number(b.kind === "assistant") - Number(a.kind === "assistant")),
    };
  }, [visibleDirectory, search]);
  const query = mentionQuery(text, text.length),
    choices = query
      ? mentionOptions.filter((m) =>
          m.name.toLowerCase().includes(query.query.toLowerCase()),
        )
      : [];
  const selectMention = (m: any) => {
    if (!query) return;
    const before = text.slice(0, query.start),
      next = before + "@" + m.name + " " + text.slice(query.end);
    setTokens([
      ...rebaseMentions(text, next, tokens),
      { ...m, start: query.start, end: query.start + 1 + m.name.length },
    ]);
    setText(next);
  };
  const startScan = async () => {
    if (pairing) return;
    setPairRetry(undefined);
    setError("");
    setScanError("");
    setTorch(false);
    scanConsumed.current = false;
    if (permission?.granted || (await requestPermission()).granted)
      setScan(true);
    else
      Alert.alert(
        "需要相机权限",
        "允许访问相机后即可扫码，也可以粘贴电脑端的配对链接。",
        [
          {
            text: "粘贴链接",
            onPress: () => {
              setManualPair(true);
              setTab("我");
            },
          },
          { text: "打开设置", onPress: () => void Linking.openSettings() },
          { text: "取消", style: "cancel" },
        ],
      );
  };
  const toolProps={colors,call,mutate:mutateTool,disabled:offline||writesLocked};
  const organizeRoom = (target:any) => {
    if (offline || writesLocked) return;
    const organize = (action: "pin" | "unread") => void mutateTool("rooms.organize", {
      roomId: target.roomId, action, expectedRevision: target.sidebarRevision ?? 0,
      ...(action === "pin" ? { pinned: !target.pinnedAt } : {}),
    }).catch(tell).finally(() => void refresh());
    Alert.alert(roomTitle(target), "", [
      { text: target.pinnedAt ? "取消置顶" : "置顶", onPress: () => organize("pin") },
      { text: "标记未读", onPress: () => organize("unread") },
      { text: "取消", style: "cancel" },
    ]);
  };
  const roomMemberIds = (target: any): string[] => target.memberAgentIds ?? groupPortraits[target.roomId]?.ids ?? [];
  const roomAvatar = (target: any) => (
    target.kind === "group"
      ? <MobileGroupPortrait ids={roomMemberIds(target)} botById={botById} color={colors.muted} />
      : <MobileAvatar {...botById.get(target.botId ?? target.memberAgentIds?.[0])}
          id={target.botId ?? target.memberAgentIds?.[0] ?? target.roomId}
          name={roomTitle(target)} isAssistant={target.kind === "assistant"} />
  );
  const roomOptions = (target: any, pinned = false) => (
    <TouchButton accessibilityRole="button" accessibilityLabel={`${roomTitle(target)}的会话操作`}
      disabled={offline || writesLocked} onPress={() => organizeRoom(target)}
      style={[s.iconControl, pinned && s.pinnedOptions, { opacity: offline || writesLocked ? 0.45 : 1 }]}>
      <MoreHorizontal size={21} color={colors.muted} />
    </TouchButton>
  );
  const pendingRoom = uncertain.filter((v) => v.input?.roomId === room?.roomId);
  const publishedCard = toolPanel?.kind === "published"
    ? messages.find(message => message.messageId === toolPanel.messageId)?.assistantDailyCard : undefined;
  const showInbox = () => {
    inboxReturnTab.current = tab === "产物" ? "产物" : "会话";
    closeAttention();
    setRoom(undefined);
    setTab("收件箱");
    const transport = connection.current;
    if (!offline && transport?.isReady) {
      void call("inbox.read").then(snapshot => {
        if (connection.current === transport) updateInbox(snapshot);
      }).catch(error => {
        if (connection.current === transport) tell(error);
      });
    }
  };
  const settingsOpen = tab === "我" && !pairing;
  const inboxOpen = tab === "收件箱";
  const headerTitle = room ? (room.kind === "assistant" ? "小K助理" : room.title) :
    settingsOpen ? "设置" : inboxOpen ? "待办" : undefined;
  const assistantOpen = room?.kind === "assistant";
  const groupMembers = useMemo(() => {
    if (room?.kind !== "group") return [];
    const ids: string[] = members.length ? members.map(member => member.botId) : room.memberAgentIds ?? groupPortraits[room.roomId]?.ids ?? [];
    return [...new Set(ids)].map(id => {
      const bot = botById.get(id);
      return { ...bot, id, name: bot?.name?.replace(/ · KTeam .+$/, "") ?? "群成员" };
    });
  }, [botById, groupPortraits, members, room]);
  const liveWork = !offline && !staleWork && historyState === "ready";
  const allowMotion = foreground && motionAllowed;
  const liveMotion = allowMotion && liveWork && latest && !toolPanel && !preview && !pairing && !scan;
  const availableHistory = earlier !== undefined && !offline;
  const historyFooter = availableHistory ? (loadingEarlier ? (
    <View accessibilityLiveRegion="polite" style={s.historyLoading}>
      <ActivityIndicator color={colors.green} />
      <Text style={[s.caption, { color: colors.muted }]}>正在加载历史…</Text>
    </View>
  ) : earlierFailed ? button("重试加载历史", () => void loadOlder(true)) : null) : null;
  const runningJob = room && work?.jobs?.find((job: any) =>
    job.roomId === room.roomId && ["routing", "running", "stopping"].includes(job.state));
  const replyingBotId = runningJob?.activeBotId ?? runningJob?.execution?.botId ?? room?.botId;
  const replyingName = botById.get(replyingBotId)?.name ??
    (room?.kind === "assistant" ? "小K助理" : room?.kind === "direct"
      ? botById.get(members[0]?.botId)?.name ?? room.title
      : "成员");
  const feedbackInRoom = !!room && sendFeedback?.roomId === room.roomId &&
    sendFeedback?.credentialId === computer?.credentialId ? sendFeedback : undefined;
  const deliveredJob = feedbackInRoom?.phase === "sent" && work?.jobs?.find((job: any) =>
    job.roomId === feedbackInRoom.roomId && job.originId === feedbackInRoom.messageId);
  const awaitingJob = feedbackInRoom?.phase === "sent" && (!deliveredJob || deliveredJob.state === "queued");
  const replyProgress = offline ? undefined :
    feedbackInRoom?.phase === "sending" ? "正在发送…" :
      runningJob?.state === "stopping" ? "正在停止…" :
        runningJob?.state === "routing" ? "正在分派成员…" :
          runningJob?.state === "running"
            ? `${replyingName} 正在回复…`
            : awaitingJob ? "消息已发送，等待回复…" : undefined;
  const leaveRoom = () => {
    if (attentionRoom) returnToAttention();
    else setRoom(undefined);
  };
  return (
    <TouchMotion.Provider value={allowMotion}>
    <SafeAreaView style={[s.safe, { backgroundColor: colors.bg }]}>
      <StatusBar style={dark ? "light" : "dark"} />
      <View
        pointerEvents="none"
        style={[s.ambient, { backgroundColor: dark ? "#23443e" : "#dbefe9" }]}
      />
      <GlassGroup style={[s.header, assistantOpen && s.conversationColumn]}>
        {headerTitle ? (
          <GlassSurface interactive style={s.circleControl}>
            <TouchButton
              accessibilityRole="button"
              accessibilityLabel={room ? (attentionRoom ? "返回待办详情" : "返回会话") :
                inboxOpen && attentionSelection ? "返回待办列表" : "返回"}
              onPress={() => {
                if (room) leaveRoom();
                else if (settingsOpen) leaveSettings();
                else leaveInbox();
              }}
              style={s.iconControl}
            >
              <ArrowLeft color={colors.text} size={21} />
            </TouchButton>
          </GlassSurface>
        ) : (
          <Text style={[s.brand, { color: colors.text }]}>
            KTeam<Text style={{ color: colors.green }}>·</Text>
          </Text>
        )}
        {headerTitle ? (
          <View style={s.headerTitle}>
            {room && room.kind !== "group" && <MobileAvatar name={headerTitle}
              id={room.botId ?? members[0]?.botId} isAssistant={assistantOpen} size={34}
              cue={runningJob?.state === "running" && liveWork ? "busy" : undefined} motion={liveMotion} />}
            <Text numberOfLines={1} style={[s.title, { color: colors.text, flexShrink: 1 }]}>
              {headerTitle}
            </Text>
          </View>
        ) : (
          <View style={{ flex: 1 }} />
        )}
        {room?.kind==="assistant"&&button("简报",()=>setToolPanel({kind:"daily",roomId:room.roomId}),undefined,offline||writesLocked)}
        {room&&button("工作",()=>Alert.alert(room.title,"",[
          {text:"工作记录",onPress:()=>setToolPanel({kind:"work",roomId:room.roomId})},
          {text:"成员消息往来",onPress:()=>setToolPanel({
            kind:"peers",roomId:room.roomId,
            originIds:messagesRef.current.filter(message=>message.sender.kind==="user").slice(-100).map(message=>message.messageId),
          })},
          {text:"例行任务",onPress:()=>setToolPanel({kind:"routines",roomId:room.roomId})},
          {text:"取消",style:"cancel"},
        ]),undefined,offline||writesLocked)}
        {!room && computer && !pairing && !inboxOpen && !settingsOpen && (
          <GlassSurface interactive style={s.circleControl}>
            <TouchButton
              accessibilityRole="button"
              accessibilityLabel={newAttention ? `待办，${newAttention} 项未读` : "待办"}
              onPress={showInbox}
              style={s.iconControl}
            >
              <Inbox size={22} color={colors.text} />
              {newAttention > 0 && (
                <View style={[s.headerDot, { backgroundColor: colors.green, borderColor: colors.bg }]} />
              )}
            </TouchButton>
          </GlassSurface>
        )}
        {!pairing && !settingsOpen && (
          <GlassSurface interactive style={s.circleControl}>
            <TouchButton
              accessibilityRole="button"
              accessibilityLabel="设置"
              accessibilityHint={computer ? status : "连接电脑和管理应用"}
              onPress={() => {
                returnView.current = { tab, room };
                setRoom(undefined);
                setTab("我");
              }}
              style={s.iconControl}
            >
              <Settings size={22} color={colors.text} />
              {computer && (
                <View style={[s.headerDot, {
                  backgroundColor: connecting || offline || writesLocked ? colors.muted : colors.green,
                  borderColor: colors.bg,
                }]} />
              )}
            </TouchButton>
          </GlassSurface>
        )}
      </GlassGroup>
      {tab === "会话" && room?.kind === "group" && (
        <MobileGroupActivity key={room.roomId} roomId={room.roomId} members={groupMembers} messages={messages}
          work={work} online={!offline} fresh={liveWork} motion={liveMotion} muted={colors.muted} accent={colors.green} panel={colors.panel} />
      )}
      {room && attentionRoom && (
        <View style={[s.attentionCard,{borderColor:colors.line,marginHorizontal:16}]}>
          <Text style={{color:colors.text,flex:1}} accessibilityRole="header">
            {attentionItem ? attentionTitle(attentionItem) : "原待办已处理或已失效"}
          </Text>
          {button("返回待办",returnToAttention)}
        </View>
      )}
      {(error || (computer && offline)) && !pairing && (
        <View
          style={[
            s.connectionNotice,
            {
              backgroundColor: colors.panel,
              borderColor: colors.line,
              marginHorizontal: 16,
              marginVertical: 8,
            },
          ]}
        >
          <Text style={[s.caption, { color: colors.text, flex: 1 }]} accessibilityLiveRegion="polite">
            {error && computer && offline ? `${error}\n${status}` : error || status}
          </Text>
          {suspendedReconnect.current ? button("重新配对", () => void startScan()) :
            !connecting && networkAvailable.current !== false && reconnectFailures.current >= mobileReconnectLimit ? button("重新连接", reconnect) :
              error && (tab === "我" && pairRetry ? button("重试连接", () => void pair(pairRetry)) : button("关闭", () => setError("")))}
        </View>
      )}
      {tab === "会话" && !room && (
        <View style={s.roomDirectory}>
          {computer && (
            <View style={s.homeHeading}>
              <View style={[s.searchBar, { backgroundColor: colors.panel, flex: 1 }]}>
                <Search size={18} color={colors.muted} />
                <TextInput
                  accessibilityLabel="搜索会话"
                  placeholder="搜索团队与对话"
                  placeholderTextColor={colors.muted}
                  value={queryText}
                  onChangeText={setQueryText}
                  style={{
                    flex: 1,
                    color: colors.text,
                    fontSize: 15,
                    paddingVertical: 10,
                  }}
                />
              </View>
              <TouchButton
                accessibilityRole="button"
                accessibilityLabel="创建成员"
                disabled={offline || writesLocked}
                onPress={() => setToolPanel({ kind: "member" })}
                style={[s.iconControl, s.createMember, {
                  backgroundColor: colors.user,
                  opacity: offline || writesLocked ? 0.45 : 1,
                }]}
              >
                <Plus size={25} strokeWidth={2.4} color={colors.green} />
              </TouchButton>
            </View>
          )}
          {!computer ? (
            <ScrollView contentContainerStyle={s.welcome}>
              <Text style={[s.eyebrow, { color: colors.green }]}>
                让工作，自在流动
              </Text>
              <Text style={[s.welcomeTitle, { color: colors.text }]}>
                你的 AI 团队， 不止在电脑上。
              </Text>
              <Text style={[s.welcomeCopy, { color: colors.muted }]}>
                继续一段对话，确认一个决定， 或看看团队刚完成的作品。
              </Text>
              <View
                style={s.pairIllustration}
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
              >
                <View
                  style={[
                    s.computerSketch,
                    { backgroundColor: colors.panel, borderColor: colors.line },
                  ]}
                >
                  <View style={s.sketchDots}>
                    <View
                      style={[s.sketchDot, { backgroundColor: colors.line }]}
                    />
                    <View
                      style={[s.sketchDot, { backgroundColor: colors.line }]}
                    />
                    <View
                      style={[s.sketchDot, { backgroundColor: colors.line }]}
                    />
                  </View>
                  <Sparkles size={34} strokeWidth={1.1} color={colors.green} />
                  <Text
                    style={{
                      color: colors.text,
                      fontSize: 17,
                      fontWeight: "600",
                      marginTop: 14,
                    }}
                  >
                    KTeam
                  </Text>
                  <View
                    style={[s.sketchLine, { backgroundColor: colors.user }]}
                  />
                  <View
                    style={[
                      s.sketchLine,
                      { backgroundColor: colors.line, width: 70 },
                    ]}
                  />
                </View>
                <GlassSurface style={s.phoneSketch}>
                  <Smartphone
                    size={38}
                    strokeWidth={1.2}
                    color={colors.green}
                  />
                  <Text
                    style={{ color: colors.text, fontSize: 12, marginTop: 10 }}
                  >
                    随身同行
                  </Text>
                </GlassSurface>
              </View>
              <TouchButton
                accessibilityRole="button"
                accessibilityLabel="扫码连接电脑"
                disabled={pairing}
                onPress={() => void startScan()}
                style={[s.primaryAction, { backgroundColor: colors.green }]}
              >
                <QrCode size={21} color={colors.bg} />
                <Text
                  style={{ color: colors.bg, fontSize: 17, fontWeight: "600" }}
                >
                  {pairing ? "等待电脑确认…" : "扫码连接电脑"}
                </Text>
                <ArrowUp
                  size={19}
                  color={colors.bg}
                  style={{ transform: [{ rotate: "45deg" }] }}
                />
              </TouchButton>
              <Text
                style={[
                  s.caption,
                  { color: colors.muted, textAlign: "center", marginTop: 16 },
                ]}
              >
                在电脑端打开「设置 → 手机连接」，再用手机扫码。首次连接使用同一
                Wi-Fi，电脑保持唤醒
              </Text>
              <TouchButton
                accessibilityRole="button"
                onPress={() => {
                  setManualPair(true);
                  setTab("我");
                }}
                style={{ padding: 18, alignItems: "center" }}
              >
                <Text style={{ color: colors.green, fontSize: 14 }}>
                  粘贴配对链接
                </Text>
              </TouchButton>
            </ScrollView>
          ) : (
            <>
            {directoryPlaceholder && (
              <Text style={[s.caption, { color: colors.muted, marginHorizontal: 18, marginTop: 22 }]}>
                {directoryPlaceholder}
              </Text>
            )}
            <FlatList
              contentContainerStyle={{
                paddingHorizontal: 18,
                paddingBottom: 110,
              }}
              data={regularRooms}
              keyExtractor={(r) => r.roomId}
              ListHeaderComponent={pinnedRooms.length ? (
                <View style={s.pinnedSection}>
                  <Text accessibilityRole="header" style={[s.caption, { color: colors.muted }]}>置顶</Text>
                  <View style={s.pinnedGrid}>
                    {pinnedRooms.map(r => (
                      <View key={r.roomId} style={[s.pinnedCell, { width: width >= 700 ? "20%" : "33.333%" }]}>
                        <View style={[s.pinnedCard, { backgroundColor: colors.panel }]}>
                          <TouchButton respond unstable_pressDelay={40} accessibilityRole="button" accessibilityLabel={roomTitle(r)}
                            accessibilityHint={["置顶", r.unread && "未读", r.kind === "group" && roomMemberIds(r).length > 0 &&
                              `${roomMemberIds(r).length} 位 Bot`].filter(Boolean).join("，")}
                            onPress={() => openRoom(r)} onLongPress={() => organizeRoom(r)} style={s.pinnedTarget}>
                            {roomAvatar(r)}
                            <Text numberOfLines={2} style={[s.caption, { color: colors.text, textAlign: "center" }]}>{roomTitle(r)}</Text>
                          </TouchButton>
                          {r.unread && <View style={[s.dot, s.pinnedUnread, { backgroundColor: colors.green }]} />}
                          {roomOptions(r, true)}
                        </View>
                      </View>
                    ))}
                  </View>
                </View>
              ) : undefined}
              refreshControl={
                <RefreshControl
                  refreshing={busy}
                  onRefresh={() => void refresh()}
                  tintColor={colors.green}
                />
              }
              renderItem={({ item: r }) => (
                <View style={[s.roomCard, r.kind === "assistant" && s.assistantRow, { backgroundColor: colors.panel }]}>
                 <TouchButton respond unstable_pressDelay={40}
                  accessibilityRole="button"
                  onPress={() => openRoom(r)}
                  onLongPress={() => organizeRoom(r)}
                  accessibilityActions={[{ name: "organize", label: "会话选项" }]}
                  onAccessibilityAction={event => { if (event.nativeEvent.actionName === "organize") organizeRoom(r); }}
                  style={s.roomTarget}
                >
                  {roomAvatar(r)}
                  <View style={{ flex: 1 }}>
                    <Text style={[s.title, { color: colors.text }]}>
                      {roomTitle(r)}
                    </Text>
                    {(r.kind !== "assistant" || (!!r.lastMessage &&
                      !(r.lastMessage.roomSequence === 1 && r.lastMessage.sender?.kind === "agent"))) && (
                      <Text numberOfLines={2} style={[s.caption, { color: colors.muted }]}>
                        {r.lastMessage?.text ?? "开始对话"}
                      </Text>
                    )}
                  </View>
                  {r.unread && (
                    <View style={[s.dot, { backgroundColor: colors.green }]} />
                  )}
                 </TouchButton>
                 {roomOptions(r)}
                </View>
              )}
            />
            </>
          )}
        </View>
      )}
      {tab === "会话" && room && (staleWork || catchingUp) && (
        <View accessibilityRole="alert" style={[s.conversationNotice, assistantOpen && s.conversationColumn]}>
          {staleWork && <Text style={{ color: colors.muted }}>工作状态暂时无法更新，当前显示上次读取的状态。</Text>}
          {catchingUp && <Text style={{ color: colors.muted }}>正在补齐离线期间的消息。</Text>}
        </View>
      )}
      {tab === "会话" && room && <View style={assistantOpen && s.conversationColumn}><ActiveConversationWork key={room.roomId} roomId={room.roomId}
        jobs={work?.jobs??[]} attention={[...(work?.approvals??[]),...(work?.questions??[]),...(inbox?.approvals??[]),...(inbox?.questions??[])]} bots={bots} button={button} colors={colors}
        disabled={offline||writesLocked||busy} onOpen={id=>openWork(room.roomId,id)}
        onAttention={item => item.roomId !== room.roomId ? openInboxRoom(item.roomId) : showInbox()}
        onAppend={(jobId,independent)=>setToolPanel({kind:"append",roomId:room.roomId,jobId,independent})}
        onStop={jobId=>void mutateTool("work.stopJob",{roomId:room.roomId,jobId}).then(()=>refresh()).catch(tell)}/></View>}
      {tab === "会话" && room && (
        <KeyboardAvoidingView
          style={[s.conversationBody, assistantOpen && s.conversationColumn]}
          behavior={Platform.OS === "ios" ? "padding" : "height"}
        >
          <View style={{ flex: 1 }}>
            <FlatList
              key={room.roomId}
              ref={list}
              data={reversedMessages}
              initialNumToRender={12}
              maxToRenderPerBatch={6}
              windowSize={7}
              scrollEventThrottle={100}
              inverted
              keyExtractor={(m) => m.messageId}
              ListFooterComponent={messages.length ? historyFooter ?? undefined : undefined}
              ListEmptyComponent={
                <View style={s.historyEmpty}>
                  {(!roomCacheReady || historyState === "loading" && !offline) && <ActivityIndicator color={colors.green} />}
                  <Text style={{ color: colors.muted, textAlign: "center" }}>
                    {mobileHistoryPlaceholder({ cacheReady: roomCacheReady, offline, historyState, availableHistory: !!availableHistory })}
                  </Text>
                  {historyFooter ?? (historyState === "failed" && !offline ? button("重试", () => {
                    setHistoryState("loading");
                    void refresh();
                  }) : null)}
                </View>
              }
              onScrollBeginDrag={(event) => {
                historyDrag.current = true;
                loadNearHistoryEdge(event.nativeEvent);
              }}
              onScroll={(e) => {
                const { contentOffset } = e.nativeEvent;
                followLatest.current = contentOffset.y < 100;
                setLatest(followLatest.current);
                loadNearHistoryEdge(e.nativeEvent);
              }}
              onContentSizeChange={() => {
                if (followAfterLayout.current) {
                  followAfterLayout.current = false;
                  list.current?.scrollToOffset({ offset: 0, animated: false });
                }
              }}
              onViewableItemsChanged={markSeen}
              viewabilityConfig={viewability}
              maintainVisibleContentPosition={{
                minIndexForVisible: 0,
                autoscrollToTopThreshold: 100,
              }}
              contentContainerStyle={[s.timeline, !messages.length && s.emptyTimeline]}
              renderItem={({ item: m }) => (
                <MessageRow
                  message={m}
                  assistant={assistantOpen}
                  work={work}
                  author={botById.get(m.sender.logicalAgentId)}
                  colors={colors}
                  onReply={setReply}
                  onFile={viewFile}
                  onAsset={openAsset}
                  readAsset={readAsset}
                  offline={offline}
                  onWork={openWork}
                  onReference={openReferencedMessage}
                  onBrief={(message:any)=>setToolPanel({kind:"published",roomId:room.roomId,messageId:message.messageId})}
                  onCalendarDraft={(message:any)=>{
                    const draft=message.assistantDailyCard?.calendarCheckDraft;
                    if(room.kind==="assistant"&&draftReady&&draft)
                      setText(value=>value.split("\n\n").includes(draft)?value:[value,draft].filter(Boolean).join("\n\n"));
                  }}
                  onAnswerOrigin={(receipt:any)=>{
                    const source=rooms.find(candidate=>candidate.roomId===receipt.sourceRoomId);
                    if(source&&!offline&&!writesLocked){openRoom(source);openWork(source.roomId,receipt.jobId);}
                  }}
                  directReceipt={room.kind==="direct"&&m.sender.kind==="user"&&work?.connection&&m.messageId===work.connection.pendingOriginId&&
                    isSessionAgentSource(work.connection.driver)&&Date.parse(m.createdAt)>=work.connection.connectedAt
                    ? work.connection.pendingPickedUp ? "收件端已取件，等待回复" : "消息已发送，等待取件"
                    : undefined}
                  onStarter={room.kind==="direct"&&messages.length===1&&m.roomSequence===1&&draftReady&&!text
                    ? (starter:string)=>{setText(starter);composer.current?.focus();}
                    : undefined}
                />
              )}
            />
            {!latest && (
              <TouchButton
                accessibilityLabel="到最新消息"
                onPress={() => {
                  followLatest.current = true;
                  setLatest(true);
                  list.current?.scrollToOffset({ offset: 0 });
                }}
                style={[
                  s.latest,
                  { backgroundColor: colors.panel, borderColor: colors.line },
                ]}
              >
                <ArrowDown size={22} color={colors.text} />
              </TouchButton>
            )}
          </View>
          {(() => {
            const recoveryJob = mobileRecoveryNotice(room.roomId, work);
            const notice = currentModelFailure(room.roomId, work?.jobs ?? []);
            const failure = notice?.failure;
            const modelMessage = failure && modelFailureMessage(failure.code, failure.phase, failure.causeCode);
            const job = notice?.job ?? recoveryJob;
            if (!job) return null;
            const member = botById.get(failure?.botId)?.name ?? "成员";
            return (
              <View
                style={[
                  s.card,
                  {
                    backgroundColor: colors.panel,
                    borderColor: colors.line,
                    marginHorizontal: 16,
                  },
                ]}
              >
                <Text style={{ color: colors.text }}>{modelMessage?.title ?? "本次工作未完成"}</Text>
                <Text
                  accessibilityLiveRegion="polite"
                  style={[s.caption, { color: colors.muted, marginTop: 6 }]}
                >
                  {failure && modelMessage
                    ? `${member}${failure.model ? " · " + failure.model : ""}：${modelMessage.reason}${failure.httpStatus ? "（HTTP " + failure.httpStatus + "）" : ""}。`
                    : names[recoveryJob?.reason ?? ""] ?? "电脑上的执行已停止或结果待核对。"}
                </Text>
                {modelMessage && (
                  <Text style={[s.caption, { color: colors.muted, marginTop: 6 }]}>
                    {modelMessage.guidance}
                    {failure?.httpStatus === 429 && "也可在电脑上为该成员更换模型。"}
                  </Text>
                )}
                <View style={s.actions}>
                  {button("工作详情", () => openWork(room.roomId, job.id), undefined, offline || writesLocked)}
                  {recoveryJob && work?.recovery?.canContinue && button("继续原工作", () => Alert.alert("继续原工作？", "", [
                    { text: "取消", style: "cancel" },
                    { text: "继续", onPress: () => void mutateTool("work.recover", {
                      roomId: room.roomId, jobId: recoveryJob.id,
                    }).catch(tell).finally(() => void refresh()) },
                  ]), undefined, offline || writesLocked || busy)}
                </View>
              </View>
            );
          })()}
          {pendingRoom.map((p) => (
            <View
              key={p.operationId}
              style={[s.pending, { backgroundColor: colors.user }]}
            >
              <Text style={{ color: colors.text, flex: 1 }}>
                这条消息发送结果待核对
              </Text>
              {button("核对", () => void checkSend(p))}
            </View>
          ))}
          {reply && (
            <View style={s.pending}>
              <Text numberOfLines={1} style={{ flex: 1, color: colors.muted }}>
                回复：{messageDisplayText(reply)}
              </Text>
              {button(
                "取消引用",
                () => setReply(undefined),
                <X size={15} color={colors.muted} />,
              )}
            </View>
          )}
          {uploads.map((u) => (
            <View key={u.id} style={s.pending}>
              <FileText size={16} color={colors.green} />
              <Text style={{ color: colors.text, flex: 1 }}>{u.name}</Text>
              {button("移除", () => {
                void call("attachments.cancel", {
                  operationId: uid(),
                  roomId: room.roomId,
                  id: u.id,
                })
                  .then(() => setUploads((v) => v.filter((a) => a.id !== u.id)))
                  .catch(tell);
              })}
            </View>
          ))}
          {text.startsWith("/")&&("plugin".startsWith(text.slice(1).trim().toLowerCase())||isPluginCommand(text))&&
            <View style={s.pending}>{button("/plugin · 插件命令",()=>setToolPanel({kind:"commands",roomId:room.roomId}),undefined,offline||writesLocked)}</View>}
          {text.startsWith("/") && !text.includes(" ") && skills.length > 0 && (
            <View
              style={[
                s.mentions,
                { backgroundColor: colors.panel, borderColor: colors.line },
              ]}
            >
              {skills
                .filter((k) =>
                  k.name.toLowerCase().includes(text.slice(1).toLowerCase()),
                )
                .slice(0, 5)
                .map((k) => (
                  <TouchButton
                    key={k.name}
                    onPress={() => setText("/" + k.name + " ")}
                    style={s.mention}
                  >
                    <Text style={{ color: colors.text, textAlign: "left" }}>
                      /{k.name}
                    </Text>
                    <Text
                      numberOfLines={1}
                      style={{ color: colors.muted, fontSize: 12 }}
                    >
                      {k.description}
                    </Text>
                  </TouchButton>
                ))}
            </View>
          )}
          {choices.length > 0 && (
            <View
              style={[
                s.mentions,
                { backgroundColor: colors.panel, borderColor: colors.line },
              ]}
            >
              {choices.slice(0, 6).map((m) => (
                <TouchButton
                  key={m.address}
                  onPress={() => selectMention(m)}
                  style={s.mention}
                >
                  <Text style={{ color: colors.text }}>@ {m.name}</Text>
                </TouchButton>
              ))}
            </View>
          )}
          {attachmentMenu && (
            <View
              style={[s.attachmentActions, { backgroundColor: colors.panel }]}
            >
              {button(
                "照片",
                () => {
                  setAttachmentMenu(false);
                  void chooseImage();
                },
                <ImagePlus size={20} color={colors.green} />,
                busy || offline || uploads.length >= 4,
              )}
              {button(
                "文件",
                () => {
                  setAttachmentMenu(false);
                  void chooseFile();
                },
                <Paperclip size={20} color={colors.green} />,
                busy || offline || uploads.length >= 4,
              )}
              {button(
                "粘贴图片",
                () => {
                  setAttachmentMenu(false);
                  void paste();
                },
                undefined,
                busy || offline || uploads.length >= 4,
              )}
            </View>
          )}
          {replyProgress && (
            <View accessibilityLiveRegion="polite" style={s.replyProgress}>
              {runningJob?.state === "running" && replyingBotId
                ? <MobileAvatar id={replyingBotId} name={replyingName} size={22} cue="busy" motion={liveMotion} />
                : <ActivityIndicator size="small" color={colors.green} />}
              <Text style={[s.caption, { color: colors.muted }]}>{replyProgress}</Text>
            </View>
          )}
          <GlassSurface style={s.composer}>
            <TouchButton
              accessibilityRole="button"
              accessibilityLabel="添加图片或文件"
              accessibilityState={{ expanded: attachmentMenu }}
              onPress={() => setAttachmentMenu(!attachmentMenu)}
              style={s.iconControl}
            >
              <Plus size={22} color={colors.text} />
            </TouchButton>
            <TouchButton
              accessibilityRole="button"
              accessibilityLabel="引用其他会话"
              disabled={offline || writesLocked}
              onPress={() => { Keyboard.dismiss(); setToolPanel({ kind: "reference", roomId: room.roomId }); }}
              style={[s.iconControl, { opacity: offline || writesLocked ? 0.45 : 1 }]}
            >
              <Quote size={20} color={colors.text} />
            </TouchButton>
            <TextInput
              ref={composer}
              accessibilityLabel="消息"
              multiline
              placeholder={"给" + room.title + "发消息…"}
              placeholderTextColor={colors.muted}
              value={text}
              onChangeText={(v) => {
                setTokens(rebaseMentions(text, v, tokens));
                setText(v);
              }}
              style={[s.input, { color: colors.text }]}
            />
            <TouchButton
              accessibilityRole="button"
              accessibilityLabel="发送"
              disabled={
                busy ||
                offline ||
                pendingRoom.length > 0 ||
                (!text.trim() && !uploads.length)
              }
              onPress={() => {
                Keyboard.dismiss();
                void send();
              }}
              style={[
                s.send,
                {
                  backgroundColor: colors.green,
                  opacity: busy || offline ? 0.4 : 1,
                },
              ]}
            >
              <ArrowUp size={20} color={colors.bg} />
            </TouchButton>
          </GlassSurface>
        </KeyboardAvoidingView>
      )}
      {tab === "收件箱" && !attentionSelection && (
        <ScrollView ref={inboxScroll} contentContainerStyle={s.page}
          onContentSizeChange={() => {
            if (!restoreInbox.current) return;
            inboxScroll.current?.scrollTo({y:inboxOffset.current,animated:false});
            restoreInbox.current = false;
          }}
          onScroll={event => {
            if (!restoreInbox.current) inboxOffset.current = event.nativeEvent.contentOffset.y;
          }} scrollEventThrottle={64}>
          <Text accessibilityRole="header" style={[s.sectionTitle,{color:colors.text}]}>需要你处理</Text>
          {computer && <GlassSurface style={{borderRadius:20,marginBottom:14}}>
            <TouchButton accessibilityRole="button" disabled={writesLocked}
              onPress={()=>setToolPanel({kind:"statusBoard"})}
              style={[s.row,{minHeight:48,borderBottomWidth:0,opacity:writesLocked?0.5:1}]}>
              <Radar size={20} color={colors.green}/>
              <Text style={[s.title,{color:colors.text,flex:1}]}>团队指挥室</Text>
              <ChevronRight size={18} color={colors.muted}/>
            </TouchButton>
          </GlassSurface>}
          {offline && inbox?.receivedAt && <Text style={{color:colors.muted}}>
            离线 · 上次读取于 {new Date(inbox.receivedAt).toLocaleTimeString()}
          </Text>}
          {!attentionItems.length && <Text style={{color:colors.muted}}>
            {inbox ? "暂时没有待处理事项" : offline ? "暂无可用的待办快照" : "正在读取待办…"}
          </Text>}
          {attentionItems.map(entry => {
            const deadline = attentionDeadline(entry.item.expiresAt);
            return <TouchButton key={entry.kind+":"+entry.item.id} accessibilityRole="button"
              onPress={() => openAttention(entry)} style={[s.card,{backgroundColor:colors.panel,borderColor:colors.line}]}>
              <Text style={[s.title,{color:colors.text}]} numberOfLines={2}>{attentionTitle(entry)}</Text>
              <Text style={{color:colors.muted}}>{attentionSource(entry.item)}</Text>
              {Number.isFinite(deadline) && <Text style={{color:colors.muted}}>有效期至 {new Date(deadline).toLocaleString()}</Text>}
            </TouchButton>;
          })}
          {!!inbox?.recentApprovals?.length && <Text accessibilityRole="header" style={[s.sectionTitle,{color:colors.text}]}>最近确认记录</Text>}
          {inbox?.recentApprovals?.map((item:any)=>{
            const result=approvalReceiptSummary(item);
            if(!result)return null;
            return <TouchButton key={item.id} accessibilityRole="button"
              onPress={()=>setAttentionSelection({id:item.id,kind:"approval"})}
              style={[s.card,{backgroundColor:colors.panel,borderColor:colors.line}]}>
              <Text style={[s.title,{color:colors.text}]}>{approvalDescription(item).summary}</Text>
              <Text style={{color:colors.muted}}>{result.title}</Text>
            </TouchButton>;
          })}
        </ScrollView>
      )}
      {tab === "收件箱" && attentionSelection && (
        <ScrollView key={attentionSelection.kind+":"+attentionSelection.id} contentContainerStyle={s.page}
          keyboardShouldPersistTaps="handled">
          {!attentionItem && !receipt && <Text accessibilityRole="header" style={{color:colors.text}}>此事项已处理或已失效。</Text>}
          {receipt && <View style={[s.card,{backgroundColor:colors.panel,borderColor:colors.line}]}>
            <Text accessibilityRole="header" style={[s.title,{color:colors.text}]}>{receipt.title}</Text>
            <Text style={{color:colors.text}}>{approvalDescription(selectedReceipt).summary}</Text>
            <Text style={{color:colors.muted}}>{receipt.detail}</Text>
          </View>}
          {attentionItem && <Text style={{color:colors.muted}}>{attentionSource(attentionItem.item)}</Text>}
          {offline && attentionItem && <Text style={{color:colors.muted}}>离线 · 待电脑连接后可操作</Text>}
          {(attentionItem?.kind === "approval" ? [attentionItem.item] : []).map((a: any) => {
            const card = mobileApprovalCard(a);
            const allowDecision=card.decisions.find(decision=>decision!=="deny");
            const description=toolApprovalSummary(card.toolName,card.parameters),change=approvalChangeText(a.change);
            const imessage=imessageApprovalFront(card.toolName,card.parameters);
            const target=a.fileMutation?.path??(a.canAllowWindow===true?a.windowAppName:description.target);
            return (
            <View
              key={a.id}
              style={[
                s.card,
                { backgroundColor: colors.panel, borderColor: colors.line },
              ]}
            >
              <Text style={[s.title, { color: colors.text }]}>
                {botById.get(a.botId)?.name ?? "成员"}请求{a.fileMutation?fileOperationLabel(a.fileMutation.operation):description.summary}
              </Text>
              {target && <Text style={{color:colors.muted}}>{target}</Text>}
              {change && <Text style={{ color: colors.text, marginBottom: 8 }}>{change}</Text>}
              <MailApprovalFront toolName={card.toolName} display={card.parameters} colors={colors}/>
              {card.reason ? (
                <Text style={{ color: colors.text, marginBottom: 8 }}>{card.reason}</Text>
              ) : null}
              {card.risk ? (
                <Text style={{ color: colors.muted, marginBottom: 8 }}>{card.risk}</Text>
              ) : null}
              {card.mixedInspection ? (
                <Text style={{ color: colors.text, marginBottom: 8 }}>{mixedInspectionWarning}</Text>
              ) : null}
              {card.targets.map((target) => (
                <Text key={target.label + target.target} selectable style={{ color: colors.text }}>
                  {target.label} {target.target}
                </Text>
              ))}
              {card.directories.map((directory) => (
                <Text key={directory} selectable style={{ color: colors.text }}>
                  涉及目录 {directory}
                </Text>
              ))}
              {imessage && <>
                <Text style={{ color: colors.text, marginTop: 8 }}>收件人</Text>
                <Text selectable style={{ color: colors.text }}>{imessage.recipient}</Text>
                <Text style={{ color: colors.text, marginTop: 8 }}>完整正文</Text>
                <Text selectable style={{ color: colors.text }}>{imessage.text}</Text>
              </>}
              {button(openApprovalDetails===a.id?"收起技术详情":"技术详情",
                ()=>setOpenApprovalDetails(current=>current===a.id?undefined:a.id))}
              {openApprovalDetails===a.id && <Text
                selectable
                style={{
                  color: colors.text,
                  fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
                  fontSize: 12,
                  marginVertical: 8,
                }}
              >
                {card.parameters}
              </Text>}
              {card.expiresAt ? (
                <Text style={[s.caption, { color: colors.muted, marginBottom: 8 }]}>
                  有效期至 {new Date(card.expiresAt).toLocaleString()}
                </Text>
              ) : null}
              {(a.sourceRoomId || a.roomId) && button("原会话", () => void openInboxRoom(a.sourceRoomId ?? a.roomId), undefined, offline)}
              <View style={s.actions}>
                {card.decisions.includes("deny") && button(
                  "拒绝",
                  () => void decide({ ...a, hash: card.hash }, "deny"),
                  undefined,
                  mobileActionDisabled("approval", { locked: writesLocked, busy, offline }),
                )}
                {allowDecision && button(
                  allowDecision === "allow_window" ? (a.windowAppScope ? applicationApprovalLabel(a.windowAppName) : "允许本次工作操作此窗口") : "仅本次允许",
                  () => void decide({ ...a, hash: card.hash }, allowDecision),
                  <Check size={16} color={colors.green} />,
                  mobileActionDisabled("approval", { locked: writesLocked, busy, offline }),
                )}
              </View>
            </View>
            );
          })}
          {(attentionItem?.kind === "question" ? [attentionItem.item] : []).map((q: any) => (
            <Question
              key={q.id}
              q={q}
              colors={colors}
              disabled={offline || writesLocked}
              onOpen={(q.sourceRoomId || q.roomId) && !offline ? () => void openInboxRoom(q.sourceRoomId ?? q.roomId) : undefined}
              onAnswer={async (answer: string) => {
                await call("questions.answer", {
                  operationId: uid(),
                  id: q.id,
                  answer,
                });
                const snapshot = await call("inbox.read");
                updateInbox(snapshot);
                if (!snapshot.questions?.some((item:any) => item.id === q.id)) finishAttention(q.id);
              }}
            />
          ))}
        </ScrollView>
      )}
      {tab === "产物" && (
        <ScrollView contentContainerStyle={s.page}>
          <Text style={[s.sectionTitle, { color: colors.text }]}>
            生成的文件
          </Text>
          {button(
            "刷新文件",
            () => void requestFiles(),
            <RefreshCw size={16} color={colors.green} />,
          )}
          {!files.length && (
            <Text
              style={[s.caption, { color: colors.muted, marginVertical: 22 }]}
            >
              {mobileFilesPlaceholder({ overviewReady, filesReady, offline })}
            </Text>
          )}
          {files.map((f) => (
            <TouchButton
              key={f.id}
              onPress={() => void viewFile(f)}
              style={[s.row, { borderBottomColor: colors.line }]}
            >
              <FileText size={22} strokeWidth={1.6} color={colors.green} />
              <View style={{ flex: 1 }}>
                <Text style={{ color: colors.text, fontSize: 15 }}>
                  {f.name}
                </Text>
                <Text style={[s.caption, { color: colors.muted }]}>
                  {f.roomTitle} · {(f.bytes / 1024).toFixed(1)} KB
                </Text>
              </View>
              <ChevronRight size={17} color={colors.muted} />
            </TouchButton>
          ))}
        </ScrollView>
      )}
      {tab === "我" && pairing && (
        <ScrollView contentContainerStyle={s.pairingProgress}>
          <View style={s.pairingDetails} accessibilityLiveRegion="polite">
            <View style={[s.pairingSymbol, { backgroundColor: colors.user }]}>
              <Monitor size={36} strokeWidth={1.5} color={colors.green} />
            </View>
            <Text accessibilityRole="header" style={[s.sectionTitle, { color: colors.text, textAlign: "center" }]}>
              {pairingPhase === "connecting" ? "正在连接电脑" :
                pairingPhase === "waiting" ? "等待电脑确认" : "核对配对码"}
            </Text>
            <Text style={[s.caption, { color: colors.muted, textAlign: "center" }]} numberOfLines={2}>
              {pairingName}
            </Text>
            {pairingPhase === "connecting" ? <ActivityIndicator size="small" color={colors.green} /> : (
              <>
                <Text selectable style={[s.pairingCode, { color: colors.text }]}>{pairCode}</Text>
                <Text style={[s.caption, { color: colors.muted, textAlign: "center" }]}>
                  两边显示的配对码一致时，请确认连接。
                </Text>
              </>
            )}
          </View>
          <View style={s.pairingActions}>
            {pairingPhase === "confirming" && (
              <TouchButton
                accessibilityRole="button"
                onPress={() => {
                  pairConfirmed.current = true;
                  const held = heldPair.current;
                  if (held) void commitPair.current(held).catch((e) => tell(e));
                  else setPairingPhase("waiting");
                }}
                style={[s.pairingConfirm, { backgroundColor: colors.green }]}
              >
                <Text style={[s.pairingActionText, { color: colors.bg }]}>确认连接</Text>
              </TouchButton>
            )}
            <TouchButton accessibilityRole="button" onPress={cancelPair} style={s.pairingCancel}>
              <Text style={{ color: colors.muted, fontSize: 15 }}>取消连接</Text>
            </TouchButton>
          </View>
        </ScrollView>
      )}
      {tab === "我" && !pairing && (
        <ScrollView
          contentContainerStyle={s.page}
          keyboardShouldPersistTaps="handled"
        >
          <Text style={[s.sectionTitle, { color: colors.text }]}>
            电脑连接
          </Text>
          {saved.map((c) => (
            <View
              key={c.installationId}
              style={[
                s.card,
                { backgroundColor: colors.panel, borderColor: colors.line },
              ]}
            >
              <Text style={[s.title, { color: colors.text }]}>
                {c.computerName}
              </Text>
              {c.credentialId === computer?.credentialId && (
                <Text style={[s.caption, { color: colors.muted, marginTop: 4 }]}>{status}</Text>
              )}
              <View style={s.actions}>
                {button(
                  c.credentialId === computer?.credentialId
                    ? offline
                      ? "重新连接此电脑"
                      : "当前电脑"
                    : "切换到此电脑",
                  () => {
                    if (c.credentialId === computer?.credentialId) reconnect();
                    else {
                      void selectComputer(c);
                      setComputer(c);
                    }
                    setTab("会话");
                  },
                )}
                {button("移除", () =>
                  Alert.alert(
                    "移除此电脑？",
                    "仅移除手机上的连接，电脑可在设置中撤销设备权限。",
                    [
                      { text: "取消" },
                      {
                        text: "移除",
                        style: "destructive",
                        onPress: () =>
                          void forgetComputer(c).then(async () => {
                            const all = await computers();
                            setSaved(all);
                            if (c.credentialId === computer?.credentialId)
                              setComputer(all[0]);
                          }),
                      },
                    ],
                  ),
                )}
              </View>
            </View>
          ))}
          <Text style={[s.sectionTitle, { color: colors.text, marginTop: 24 }]}>
            连接新电脑
          </Text>
          <Text style={[s.caption, { color: colors.muted, marginBottom: 16 }]}>
            在电脑端打开「设置 → 手机连接」显示二维码。同一 Wi-Fi
            下扫码后，在电脑确认这部手机。
          </Text>
          {button(
            "扫描二维码",
            () => void startScan(),
            <QrCode size={18} color={colors.green} />,
            pairing,
          )}
          {!manualPair && !pairing && (
            <TouchButton
              accessibilityRole="button"
              style={{ paddingVertical: 20 }}
              onPress={() => setManualPair(true)}
            >
              <Text style={{ color: colors.green }}>
                无法扫码？粘贴配对链接
              </Text>
            </TouchButton>
          )}
          {manualPair && (
            <>
              <TextInput
                accessibilityLabel="配对链接"
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="在此粘贴配对链接"
                placeholderTextColor={colors.muted}
                value={pairLink}
                onChangeText={setPairLink}
                style={[
                  s.linkInput,
                  {
                    color: colors.text,
                    borderColor: colors.line,
                    backgroundColor: colors.panel,
                  },
                ]}
              />
              {button(
                pairing ? "等待电脑确认…" : "连接",
                () => void pair(pairLink),
                <Smartphone size={18} color={colors.green} />,
                pairing || !pairLink,
              )}
            </>
          )}
          {pairing &&
            button("取消配对", () => {
              cancelPair();
            })}
          <Text style={[s.caption, { color: colors.muted, marginTop: 24 }]}>
            手机不保存模型密钥。电脑离线时可查看已同步内容并编辑草稿。
          </Text>
          <View style={{ marginTop: 24 }}>
            {computer&&button("插件",()=>setToolPanel({kind:"plugins"}),undefined,offline||writesLocked)}
            {button("开源许可", () =>
              setPreview({ kind: "licenses", name: "开源许可" }),
            )}
          </View>
        </ScrollView>
      )}
      {!room && computer && (tab === "会话" || tab === "产物") && (
        <GlassSurface style={[s.tabs, { bottom: Math.max(insets.bottom, 14) }]}>
          {(
            [
              ["会话", "团队", MessageCircle],
              ["产物", "产物", FolderOpen],
            ] as const
          ).map(([value, label, Icon]) => (
            <TouchButton
              key={value}
              accessibilityRole="tab"
              accessibilityLabel={label}
              accessibilityState={{ selected: tab === value }}
              onPress={() => setTab(value)}
              style={[s.tab, tab === value && { backgroundColor: colors.user }]}
            >
              <Icon
                size={22}
                strokeWidth={1.7}
                color={tab === value ? colors.green : colors.muted}
              />
              <Text
                style={{
                  fontSize: 12,
                  fontWeight: tab === value ? "600" : "400",
                  color: tab === value ? colors.green : colors.muted,
                }}
              >
                {label}
              </Text>
            </TouchButton>
          ))}
        </GlassSurface>
      )}
      <Modal
        visible={scan}
        animationType="slide"
        presentationStyle="fullScreen"
        onRequestClose={() => setScan(false)}
      >
        <View style={{ flex: 1, backgroundColor: "#141c1c" }}>
          {scan && (
            <CameraView
              style={StyleSheet.absoluteFill}
              facing="back"
              enableTorch={torch}
              barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
              onMountError={() =>
                setScanError("相机暂不可用，请检查权限，或改用粘贴链接")
              }
              onBarcodeScanned={(r) => {
                if (scanConsumed.current || pairingActive.current) return;
                try {
                  parseInvitation(r.data);
                } catch (e) {
                  setScanError(
                    errorText(e).includes("过期")
                      ? "二维码已过期，请在电脑上刷新"
                      : "这不是 KTeam 配对二维码，请对准电脑上的二维码",
                  );
                  return;
                }
                scanConsumed.current = true;
                setScan(false);
                setTorch(false);
                void pair(r.data);
              }}
            />
          )}
          <View
            pointerEvents="none"
            collapsable={false}
            renderToHardwareTextureAndroid
            style={s.scanShade}
          >
            <View style={s.scanShadeTop} />
            <View style={s.scanMiddle}>
              <View style={s.scanShadeSide} />
              <View style={s.scanTarget} accessibilityLabel="二维码对准框">
                <View style={[s.scanCorner, s.scanTopLeft]} />
                <View style={[s.scanCorner, s.scanTopRight]} />
                <View style={[s.scanCorner, s.scanBottomLeft]} />
                <View style={[s.scanCorner, s.scanBottomRight]} />
              </View>
              <View style={s.scanShadeSide} />
            </View>
            <View style={s.scanShadeBottom} />
          </View>
          <SafeAreaView collapsable={false} style={s.scanChrome}>
            <View style={s.scanHeader}>
              <TouchButton
                accessibilityRole="button"
                accessibilityLabel="关闭扫码"
                onPress={() => setScan(false)}
                style={s.scanClose}
              >
                <X size={23} color="white" />
              </TouchButton>
              <Text style={{ color: "white", fontSize: 18, fontWeight: "600" }}>
                连接电脑
              </Text>
              <View style={{ width: 44 }} />
            </View>
            <View style={s.scanInstruction} pointerEvents="none">
              <Text
                style={{
                  color: "white",
                  fontSize: 23,
                  fontWeight: "600",
                  textAlign: "center",
                }}
              >
                将二维码放入框内
              </Text>
              <Text
                style={{
                  color: "#d8e8e4",
                  fontSize: 14,
                  textAlign: "center",
                  marginTop: 12,
                }}
              >
                电脑 KTeam → 设置 → 手机连接
              </Text>
            </View>
            <View style={s.scanFooter}>
              <Text
                accessibilityLiveRegion="polite"
                style={{
                  color: scanError ? "#ffe0ba" : "white",
                  textAlign: "center",
                  fontSize: 14,
                  lineHeight: 22,
                  marginBottom: 24,
                }}
              >
                {scanError || "识别后自动连接，无需再次点击"}
              </Text>
              <TouchButton
                accessibilityRole="button"
                accessibilityLabel={torch ? "关闭手电筒" : "打开手电筒"}
                onPress={() => setTorch(!torch)}
                style={s.scanTorch}
              >
                {torch ? (
                  <ZapOff size={23} color="white" />
                ) : (
                  <Zap size={23} color="white" />
                )}
              </TouchButton>
              <TouchButton
                accessibilityRole="button"
                onPress={() => {
                  setScan(false);
                  setManualPair(true);
                  setTab("我");
                }}
                style={{ padding: 20 }}
              >
                <Text style={{ color: "white", fontSize: 14 }}>
                  无法扫码？粘贴链接
                </Text>
              </TouchButton>
            </View>
          </SafeAreaView>
        </View>
      </Modal>
      <Modal visible={!!toolPanel&&!writesLocked} animationType="slide" presentationStyle="pageSheet"
        onRequestClose={()=>setToolPanel(undefined)} onDismiss={focusComposerAfterQuote}>
        <SafeAreaView style={[s.safe,{backgroundColor:colors.bg}]}>
          <View style={[s.header,{borderBottomColor:colors.line}]}>
            <Text accessibilityRole="header" style={[s.title,{color:colors.text,flex:1}]}>
              {toolPanel?.kind==="append"&&toolPanel.independent?"另提问题":toolPanel?({work:"工作记录",routines:"例行任务",daily:"简报",published:"简报详情",peers:"成员消息往来",plugins:"插件",commands:"插件命令",member:"创建成员",reference:"引用其他会话的消息",append:"补充当前工作",mail:"邮箱能力",statusBoard:"团队指挥室"})[toolPanel.kind]:""}
            </Text>
            {toolPanel?.kind==="work"&&toolPanel.jobId&&button("全部工作",()=>setToolPanel({kind:"work",roomId:toolPanel.roomId}))}
            {button("关闭",()=>setToolPanel(undefined))}
          </View>
          {toolPanel?.kind==="statusBoard" && !writesLocked && <MobileStatusBoard
            key={computer?.credentialId} colors={colors} dark={dark} call={call} button={button} offline={offline}
            motion={allowMotion && !offline} directory={rooms} bots={bots}
            onOpenRoom={id=>{setToolPanel(undefined);openInboxRoom(id);}}
            onInbox={()=>{
              setToolPanel(undefined);
              if (!offline) void call("inbox.read").then(updateInbox).catch(tell);
            }}/>}
          {toolPanel?.kind==="reference"&&room?.roomId===toolPanel.roomId&&<MobileReferencePicker room={room} rooms={rooms} call={call} button={button} colors={colors}
            onInsert={reference=>{
              setText(value=>[value,reference.quote].filter(Boolean).join("\n\n"));
              focusQuotedDraft.current = { roomId: room.roomId, credentialId: computer?.credentialId };
              setToolPanel(undefined);
            }}/>}
          {toolPanel?.kind==="append"&&room?.roomId===toolPanel.roomId&&<MobileWorkInput key={toolPanel.jobId} independent={toolPanel.independent}
            cap={work?.inputCapabilities?.find((item:any)=>item?.jobId===toolPanel.jobId)} button={button} colors={colors}
            onSubmit={async text=>{
              const cap=work?.inputCapabilities?.find((item:any)=>item?.jobId===toolPanel.jobId);
              await mutateTool("work.append",{roomId:toolPanel.roomId,jobId:toolPanel.jobId,text,mode:toolPanel.independent?"independent":cap?.supported?"append":"queue",...(!toolPanel.independent&&cap?.supported?{token:cap.token}:{})});
              setToolPanel(undefined);await refresh();
            }}/>}
          {toolPanel?.kind==="work"&&(toolPanel.jobId
            ?<WorkDetailPanel key={toolPanel.jobId} roomId={toolPanel.roomId} jobId={toolPanel.jobId} bots={bots} {...toolProps}/>
            :<WorkListPanel key={toolPanel.roomId} roomId={toolPanel.roomId} onOpen={id=>openWork(toolPanel.roomId,id)}
              onMail={room?.roomId===toolPanel.roomId&&members.length===1?()=>setToolPanel({kind:"mail",roomId:toolPanel.roomId,botId:members[0].botId}):undefined} {...toolProps}/>)}
          {toolPanel?.kind==="mail"&&<MailCapabilityPanel key={toolPanel.roomId+":"+toolPanel.botId} roomId={toolPanel.roomId} botId={toolPanel.botId} {...toolProps}/>}
          {toolPanel?.kind==="published"&&room?.roomId===toolPanel.roomId&&publishedCard&&
            <PublishedBrief key={toolPanel.messageId} roomId={toolPanel.roomId} messageId={toolPanel.messageId}
              card={publishedCard} onUpdate={()=>void refresh()} {...toolProps}/>}
          {toolPanel?.kind==="peers"&&room?.roomId===toolPanel.roomId&&
            <PeerExchangesPanel key={toolPanel.roomId} roomId={toolPanel.roomId} originIds={toolPanel.originIds} bots={bots} {...toolProps}/>}
          {toolPanel?.kind==="routines"&&<RoutinesPanel key={toolPanel.roomId} roomId={toolPanel.roomId} {...toolProps} onDaily={()=>setToolPanel({kind:"daily",roomId:toolPanel.roomId})} onResult={id=>void (async()=>{
            const result=await call("messages.get",{roomId:toolPanel.roomId,messageId:id});
            if(roomRef.current?.roomId!==toolPanel.roomId)return;
            setToolPanel(undefined);
            setPreview({kind:"markdown",name:"例行任务答复",content:messageDisplayText(result.message)});
          })().catch(tell)}/>}
          {toolPanel?.kind==="daily"&&<AssistantDailyPanel key={toolPanel.roomId} roomId={toolPanel.roomId} {...toolProps}
            rooms={rooms.filter(value=>value.kind==="group"||value.kind==="direct")}
            onAttention={() => { setToolPanel(undefined); showInbox(); }}
            onDraft={(target,draft)=>{
              if(roomRef.current?.roomId!==toolPanel.roomId)return;
              if(target===toolPanel.roomId){
                setText(value=>value.trim()?value+"\n\n"+draft:draft);
                setToolPanel(undefined);
                return;
              }
              const next=rooms.find(value=>value.roomId===target);
              if(!next)return;
              initialDraft.current={roomId:target,text:draft,append:true};
              setToolPanel(undefined);
              openRoom(next);
            }}/>}
          {toolPanel?.kind==="plugins"&&<PluginsPanel {...toolProps}/>}
          {toolPanel?.kind==="commands"&&<PluginCommandsPanel {...toolProps} onDraft={draft=>{
            if(roomRef.current?.roomId!==toolPanel.roomId)return;
            if(isPluginCommand(text))setTokens([]);
            setText(value=>!value.trim()||isPluginCommand(value)?draft:value+"\n\n"+draft);
            setToolPanel(undefined);
          }}/>}
          {toolPanel?.kind==="member"&&<MemberPanel {...toolProps} onCreated={result=>{
            const preset=memberPresets.find(candidate=>candidate.id===result.presetId);
            if(preset)initialDraft.current={roomId:result.roomId,text:preset.firstTask};
            setToolPanel(undefined);
            openRoom({roomId:result.roomId,title:result.bot.name,kind:"direct",botId:result.bot.id});
          }}/>}
        </SafeAreaView>
      </Modal>
      <Modal
        visible={!!preview}
        animationType="slide"
        presentationStyle="fullScreen"
        onRequestClose={diff ? closeDiff : closePreview}
      >
        <SafeAreaView style={[s.safe, { backgroundColor: colors.bg }]}>
          <View style={[s.header, { borderBottomColor: colors.line }]}>
            <FileText size={19} color={colors.green} />
            <Text
              numberOfLines={1}
              style={{ flex: 1, color: colors.text, fontWeight: "600" }}
            >
              {preview?.name ?? "产物查看器"}
            </Text>
            {diff ? button("返回预览",closeDiff) : button("关闭", closePreview, <X size={18} color={colors.text} />)}
          </View>
          {preview?.roomId && <View style={[s.actions,{paddingHorizontal:16}]}>
            {previewIndex > 0 && button("上一个产物",() => void viewFile(previewFiles[previewIndex-1],preview.siblings))}
            {previewIndex >= 0 && previewIndex + 1 < previewFiles.length &&
              button("下一个产物",() => void viewFile(previewFiles[previewIndex+1],preview.siblings))}
            {!diff && ["text","markdown"].includes(preview.kind) &&
              button("查看版本差异",() => void openDiff(),undefined,offline)}
          </View>}
          {preview?.cached && !diff && <Text style={[s.caption,{color:colors.muted,paddingHorizontal:16}]}>正在显示手机缓存</Text>}
          {preview?.truncated && !diff && <Text style={[s.caption,{color:colors.muted,paddingHorizontal:16}]}>仅显示文件开头</Text>}
          {diff?.view&&diffKey&&<ScrollView style={{flexGrow:0,maxHeight:280,paddingHorizontal:16}} keyboardShouldPersistTaps="handled">
            <ArtifactReviewActions key={diffKey} {...toolProps} roomId={preview.roomId} toolCallId={preview.toolCallId} view={diff.view} onRefresh={()=>void openDiff()}/>
          </ScrollView>}
          {diff ? (diff.view && diffKey ? <ArtifactDiff key={diffKey} view={diff.view} colors={colors}
            position={diffPositions.current.get(diffKey)}
            onPosition={position => {
              const cache = diffPositions.current;
              if (!cache.has(diffKey) && cache.size >= 50) cache.delete(cache.keys().next().value!);
              cache.set(diffKey,position);
            }}/> : <Text style={{padding:24,color:colors.muted}}>{diff.error ?? "正在读取版本差异…"}</Text>
          ) : preview?.loading ? (
            <Text style={{ padding: 24, color: colors.muted }}>正在读取…</Text>
          ) : preview?.kind === "licenses" ? (
            <FlatList
              data={notices}
              keyExtractor={(n) => n.name + "@" + n.version}
              renderItem={({ item: n }) => (
                <TouchButton
                  onPress={() =>
                    setPreview({
                      kind: "text",
                      name: n.name + " " + n.version,
                      content: n.text,
                    })
                  }
                  style={[s.row, { borderBottomColor: colors.line }]}
                >
                  <Text style={{ color: colors.text, flex: 1 }}>
                    {n.name} {n.version}
                  </Text>
                  <Text style={{ color: colors.muted }}>{n.license}</Text>
                </TouchButton>
              )}
            />
          ) : preview?.kind === "html" ? (
            <WebView
              source={{ html: safeHTML(preview.content) }}
              javaScriptEnabled={false}
              domStorageEnabled={false}
              allowFileAccess={false}
              originWhitelist={["about:blank"]}
              onShouldStartLoadWithRequest={(r) => r.url === "about:blank"}
              setSupportMultipleWindows={false}
              style={{ flex: 1, backgroundColor: colors.panel }}
            />
          ) : preview?.kind === "image" ? (
            <ScrollView
              maximumZoomScale={4}
              minimumZoomScale={1}
              contentContainerStyle={{ flexGrow: 1, justifyContent: "center" }}
            >
              <Image
                accessibilityLabel={preview.name}
                resizeMode="contain"
                source={{
                  uri:
                    "data:" + preview.mediaType + ";base64," + preview.content,
                }}
                style={{ width: "100%", height: 500 }}
              />
            </ScrollView>
          ) : (
            <ScrollView contentContainerStyle={s.page}>
              {preview?.kind === "markdown" ? (
                <Markdown
                  style={{
                    body: { color: colors.text, fontSize: 15, lineHeight: 24 },
                    heading1: { fontSize: 28, lineHeight: 36 },
                    heading2: { fontSize: 24, lineHeight: 32 },
                    heading3: { fontSize: 20, lineHeight: 28 },
                  }}
                  onLinkPress={(url) => {
                    if (/^https?:\/\//i.test(url)) void Linking.openURL(url);
                    return false;
                  }}
                >
                  {preview.content}
                </Markdown>
              ) : (
                <Text selectable style={{ color: colors.text }}>
                  {preview?.kind === "unsupported"
                    ? "此文件暂不支持手机预览，请在电脑核对。"
                    : preview?.kind === "download"
                      ? "可通过系统分享或文件查看器打开。"
                    : preview?.content}
                </Text>
              )}
            </ScrollView>
          )}
          {preview?.error && (
            <View style={s.page}>
              <Text style={{ color: colors.text }}>
                暂时无法打开：{preview.error}
              </Text>
              {preview.target && button("重试", () => void openAsset(preview.target,preview.siblings))}
            </View>
          )}
          {!diff && preview?.content && !preview?.truncated &&
            button("系统分享 / 外部打开", () => {
              void (async () => {
                const f = new File(
                  Paths.cache,
                  "kteam-preview-" +
                    uid() +
                    "-" +
                    String(preview.name).replace(/[^\p{L}\p{N}._-]/gu, "_"),
                );
                f.write(
                  preview.kind === "image" || preview.kind === "download"
                    ? new Uint8Array(Buffer.from(preview.content, "base64"))
                    : preview.content,
                );
                await Sharing.shareAsync(f.uri);
              })().catch(tell);
            })}
          {!!preview && <LeftEdgeBack onBack={diff ? closeDiff : closePreview} />}
        </SafeAreaView>
      </Modal>
      {!!room && !preview && !toolPanel && !pairing && !scan && <LeftEdgeBack onBack={leaveRoom} />}
    </SafeAreaView>
    </TouchMotion.Provider>
  );
}
function Attachment({ message, file, readAsset, onOpen, offline, colors }: any) {
  const target = useMemo<AssetTarget>(() => ({
    roomId: message.roomId, messageId: message.messageId, fileId: file.fileId,
    name: file.name, sha256: file.sha256, extension: file.extension,
  }), [message.roomId, message.messageId, file.fileId, file.name, file.sha256, file.extension]);
  const [image, setImage] = useState<{ mime?: string; content: string }>();
  useEffect(() => {
    let current = true;
    setImage(undefined);
    void readAsset(target, { preferCached: true }).then(({ preview }: any) => {
      if (current && preview.kind === "image") setImage({ mime: preview.mediaType, content: preview.content });
    }).catch(() => {});
    return () => { current = false; };
  }, [readAsset, target, offline]);
  return (
    <TouchButton
      onPress={() => void onOpen(target)}
      accessibilityRole="button"
      style={image ? s.fileImage : [s.file, { borderColor: colors.line }]}
    >
      {image ? (
        <Image
          accessibilityLabel={file.name}
          source={{ uri: "data:" + image.mime + ";base64," + image.content }}
          resizeMode="contain"
          style={{ width: 180, height: 120 }}
        />
      ) : (
        <>
          <FileText size={16} color={colors.green} />
          <Text style={{ color: colors.green }}>{file.name}</Text>
        </>
      )}
    </TouchButton>
  );
}
function Question({ q, colors, disabled, onOpen, onAnswer }: any) {
  const [answer, setAnswer] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  return (
    <View
      style={[
        s.card,
        { backgroundColor: colors.panel, borderColor: colors.line },
      ]}
    >
      <Text style={[s.title, { color: colors.text }]}>{q.question}</Text>
      {onOpen && <TouchButton onPress={onOpen} accessibilityRole="button">
        <Text style={{color: colors.green}}>原会话</Text>
      </TouchButton>}
      <TextInput
        accessibilityLabel="回答问题"
        editable={!disabled}
        multiline
        value={answer}
        onChangeText={setAnswer}
        style={[s.search, { color: colors.text, borderColor: colors.line }]}
      />
      <TouchButton
        accessibilityRole="button"
        disabled={disabled || busy || !answer.trim()}
        onPress={() => {
          setBusy(true);
          void onAnswer(answer)
            .catch((e: any) => setError(errorText(e)))
            .finally(() => setBusy(false));
        }}
        style={s.button}
      >
        <Text style={{ color: colors.green }}>发送回答</Text>
      </TouchButton>
      {error && <Text style={{ color: colors.muted }}>{error}</Text>}
    </View>
  );
}
export default function App() {
  return (
    <SafeAreaProvider>
      <AppBody />
    </SafeAreaProvider>
  );
}
const s = StyleSheet.create({
  leftEdgeBack: { position: "absolute", top: 0, bottom: 0, left: 0, width: 20, zIndex: 2 },
  safe: { flex: 1 },
  pairingProgress: {
    flexGrow: 1,
    alignItems: "center",
    paddingHorizontal: 24,
    paddingTop: 16,
    paddingBottom: 12,
  },
  pairingDetails: {
    flex: 1,
    width: "100%",
    maxWidth: 432,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingBottom: 24,
  },
  pairingSymbol: {
    width: 76,
    height: 76,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 6,
  },
  pairingCode: {
    fontSize: 34,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
    letterSpacing: 3,
    textAlign: "center",
    marginVertical: 8,
  },
  pairingActions: { width: "100%", maxWidth: 432, gap: 4 },
  pairingConfirm: {
    minHeight: 56,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  pairingActionText: { fontSize: 17, fontWeight: "600" },
  pairingCancel: { minHeight: 44, alignItems: "center", justifyContent: "center" },
  scanShade: {
    zIndex: 1,
    elevation: 1,
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  scanShadeTop: { flex: 1, backgroundColor: "#0009" },
  scanMiddle: { height: 252, flexDirection: "row" },
  scanShadeSide: { flex: 1, backgroundColor: "#0009" },
  scanShadeBottom: { flex: 1, backgroundColor: "#0009" },
  scanTarget: { width: 252, height: 252 },
  scanCorner: {
    position: "absolute",
    width: 34,
    height: 34,
    borderColor: "#e3faf4",
  },
  scanTopLeft: {
    top: 0,
    left: 0,
    borderTopWidth: 4,
    borderLeftWidth: 4,
    borderTopLeftRadius: 18,
  },
  scanTopRight: {
    top: 0,
    right: 0,
    borderTopWidth: 4,
    borderRightWidth: 4,
    borderTopRightRadius: 18,
  },
  scanBottomLeft: {
    bottom: 0,
    left: 0,
    borderBottomWidth: 4,
    borderLeftWidth: 4,
    borderBottomLeftRadius: 18,
  },
  scanBottomRight: {
    bottom: 0,
    right: 0,
    borderBottomWidth: 4,
    borderRightWidth: 4,
    borderBottomRightRadius: 18,
  },
  scanChrome: {
    zIndex: 2,
    elevation: 2,
    flex: 1,
    justifyContent: "space-between",
  },
  scanHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 18,
    paddingTop: 8,
  },
  scanClose: {
    height: 44,
    width: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#ffffff22",
  },
  scanInstruction: { position: "absolute", top: "21%", left: 20, right: 20 },
  scanFooter: {
    alignItems: "center",
    paddingHorizontal: 30,
    paddingBottom: 18,
  },
  scanTorch: {
    height: 50,
    width: 50,
    borderRadius: 25,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#ffffff22",
  },
  header: {
    minHeight: 76,
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  brand: { fontSize: 23, fontWeight: "700", letterSpacing: -0.8 },
  ambient: {
    position: "absolute",
    width: 360,
    height: 360,
    borderRadius: 180,
    top: -200,
    right: -100,
    opacity: 0.4,
  },
  circleControl: { borderRadius: 24 },
  iconControl: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  headerDot: { position: "absolute", top: 5, right: 5, width: 10, height: 10, borderRadius: 5, borderWidth: 1 },
  createMember: { borderRadius: 16 },
  assistantRow: { minHeight: 62, paddingHorizontal: 14, paddingVertical: 10 },
  conversationBody: { flex: 1 },
  conversationColumn: { width: "100%", maxWidth: 680, alignSelf: "center" },
  conversationNotice: { paddingHorizontal: 16, paddingVertical: 6 },
  timeline: { padding: 16 },
  emptyTimeline: { flexGrow: 1, justifyContent: "center" },
  historyEmpty: { alignItems: "center", gap: 10, paddingVertical: 20 },
  historyLoading: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 10 },
  replyProgress: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 20, paddingVertical: 7 },
  attentionCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 22,
    marginBottom: 6,
  },
  connectionNotice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 16,
  },
  homeHeading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 18,
    paddingBottom: 10,
  },
  homeTitle: {
    fontSize: 32,
    lineHeight: 41,
    fontWeight: "600",
    letterSpacing: -1,
  },
  searchBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    borderRadius: 20,
  },
  roomCard: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 24,
    marginBottom: 10,
    paddingRight: 5,
  },
  roomDirectory: { flex: 1, width: "100%", maxWidth: 900, alignSelf: "center" },
  headerTitle: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 },
  roomTarget: { borderRadius: 22, flex: 1, minHeight: 68, paddingVertical: 10, paddingLeft: 14, flexDirection: "row", gap: 12, alignItems: "center" },
  pinnedSection: { gap: 7, marginBottom: 9 },
  pinnedGrid: { flexDirection: "row", flexWrap: "wrap", marginHorizontal: -4 },
  pinnedCell: { paddingHorizontal: 4, paddingBottom: 8 },
  pinnedCard: { borderRadius: 16, flex: 1 },
  pinnedTarget: { borderRadius: 16, alignItems: "center", justifyContent: "center", gap: 6, padding: 8, minHeight: 84 },
  pinnedOptions: { position: "absolute", top: 0, right: 0 },
  pinnedUnread: { position: "absolute", left: 8, top: 8 },
  welcome: {
    flexGrow: 1,
    paddingHorizontal: 30,
    paddingTop: 34,
    paddingBottom: 30,
  },
  eyebrow: {
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: 2,
    marginBottom: 16,
  },
  welcomeTitle: {
    fontSize: 38,
    lineHeight: 49,
    fontWeight: "600",
    letterSpacing: -1.5,
  },
  welcomeCopy: { fontSize: 16, lineHeight: 26, marginTop: 18 },
  pairIllustration: {
    height: 240,
    alignItems: "center",
    justifyContent: "center",
    marginVertical: 12,
  },
  computerSketch: {
    width: 210,
    height: 160,
    borderWidth: 1,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    transform: [{ rotate: "-6deg" }],
  },
  sketchDots: {
    position: "absolute",
    top: 12,
    left: 14,
    flexDirection: "row",
    gap: 4,
  },
  sketchDot: { width: 4, height: 4, borderRadius: 2 },
  sketchLine: { width: 100, height: 5, borderRadius: 3, marginTop: 10 },
  phoneSketch: {
    position: "absolute",
    width: 94,
    height: 135,
    right: 16,
    bottom: 18,
    borderRadius: 25,
    alignItems: "center",
    justifyContent: "center",
    transform: [{ rotate: "10deg" }],
  },
  primaryAction: {
    minHeight: 58,
    borderRadius: 30,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
  },
  artifactCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 18,
    padding: 14,
    marginTop: 12,
    minWidth: 230,
    maxWidth: "100%",
  },
  attachmentActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    padding: 12,
    marginHorizontal: 16,
    borderRadius: 22,
    marginBottom: 10,
  },
  title: { fontSize: 16, fontWeight: "600", lineHeight: 23 },
  caption: { fontSize: 12, lineHeight: 19 },
  sectionTitle: { fontSize: 22, fontWeight: "600", marginBottom: 20 },
  button: {
    minHeight: 38,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 20,
    paddingHorizontal: 12,
    paddingVertical: 7,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  search: {
    margin: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
    padding: 12,
    fontSize: 15,
  },
  row: {
    padding: 16,
    minHeight: 82,
    flexDirection: "row",
    alignItems: "center",
    gap: 13,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  dot: { width: 7, height: 7, borderRadius: 4 },
  empty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    paddingBottom: 80,
  },
  page: { padding: 24, paddingBottom: 120 },
  card: {
    padding: 18,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 18,
    marginBottom: 14,
  },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 16 },
  tabs: {
    position: "absolute",
    bottom: 14,
    left: 24,
    right: 24,
    flexDirection: "row",
    padding: 7,
    borderRadius: 38,
    shadowColor: "#112e28",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.08,
    shadowRadius: 20,
    elevation: 4,
  },
  tab: {
    flex: 1,
    flexDirection: "row",
    gap: 7,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 52,
    borderRadius: 30,
  },
  message: {
    maxWidth: "100%",
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  messageRow: { flexDirection: "row", alignItems: "flex-start", gap: 7, marginVertical: 7 },
  userMessageRow: { flexDirection: "row-reverse" },
  messageColumn: { flex: 1, minWidth: 0, alignItems: "flex-start" },
  userMessageColumn: { alignItems: "flex-end" },
  richMessage: { width: "100%" },
  briefSummary: { gap: 5 },
  fileImage: {
    alignSelf: "flex-start",
    marginTop: 10,
  },
  file: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 13,
    padding: 9,
    marginTop: 10,
  },
  composer: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 5,
    marginHorizontal: 10,
    marginBottom: 8,
    padding: 7,
    borderRadius: 30,
  },
  input: {
    flex: 1,
    paddingHorizontal: 7,
    paddingVertical: 8,
    fontSize: 15,
    maxHeight: 160,
    minHeight: 38,
  },
  send: {
    height: 37,
    width: 37,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  pending: {
    paddingHorizontal: 16,
    paddingVertical: 7,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  error: { padding: 12, margin: 10, borderRadius: 12 },
  latest: {
    position: "absolute",
    bottom: 12,
    right: 18,
    borderWidth: StyleSheet.hairlineWidth,
    width: 42,
    height: 42,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  mentions: {
    marginHorizontal: 15,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 15,
    padding: 4,
  },
  mention: { padding: 12 },
  linkInput: {
    minHeight: 100,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
    padding: 14,
    marginVertical: 16,
    fontSize: 13,
  },
});
