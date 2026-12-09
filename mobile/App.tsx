import {ActiveConversationWork,MobileReferencePicker,MobileWorkInput} from "./src/conversation-work";
import {messageAnchors,type MessageAnchor} from "../src/protocol/message-reference";
import {AssistantConnectorGuide,AssistantDailyPanel} from "./src/assistant-daily";
import {ArtifactReviewActions,MemberPanel,PluginCommandsPanel,PluginsPanel,RoutinesPanel,WorkDetailPanel,MailCapabilityPanel,WorkListPanel} from "./src/conversation-tools";
import {planReviewPreset} from "../src/protocol/member-presets";
import {isPluginCommand} from "../src/protocol/plugins";
import { ArtifactDiff } from "./src/artifact-diff";
import { MobileStatusBoard } from "./src/status-board";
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
  ActivityIndicator,
  AppState,
  BackHandler,
  Keyboard,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useColorScheme,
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
  Search,
  Sparkles,
  ChevronDown,
  Inbox,
  MessageCircle,
  Paperclip,
  Plus,
  QrCode,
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
  cachedMessages,
  cacheMessages,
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
} from "./src/storage";
import {
  attachmentMessageView,
  messageDisplayText,
  attachmentImageType,
} from "../src/protocol/message-attachments";
import {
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
import { latestMobileInbox } from "../src/protocol/mobile-inbox";
import { mobileApprovalCard } from "../src/protocol/mobile-approval-card";
import { approvalChangeText,approvalReceiptSummary,applicationApprovalLabel,fileOperationLabel,mixedInspectionWarning,toolApprovalSummary } from "../src/protocol/tool-approval-summary";
import { mobileRecoveryNotice } from "../src/protocol/work-recovery-view";
import { acceptPairing } from "../src/protocol/mobile-pairing";
import { ResponseBarrier, applyPhoneAuthority } from "../src/protocol/mobile-authority";
import {
  MobileWriteGate,
  MobileWriteRefused,
  mobileActionDisabled,
  performMobileCall,
} from "../src/protocol/mobile-write-entry";
import { mobileB64 } from "../src/protocol/mobile-wire";
const uid = () => Crypto.randomUUID().replace(/-/g, "");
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
  bots,
  colors,
  call,
  onOpen: setPreview,
  onReply: setReply,
  onFile: viewFile,
  onWork,
  onReference,
}: any) {
  const job = work?.jobs?.find((j: any) =>
      j.results?.some((r: any) => r.messageId === m.messageId) ||
      m.sender.kind==="user"&&(j.groupPlanAvailable||j.dispatchEvidence)&&j.originId===m.messageId,
    ),
    receipts = (job?.generatedFiles ?? []).filter(
      (f: any) => f.botId === m.sender.logicalAgentId,
    );
  return (
    <View
      style={[
        s.message,
        {
          alignSelf: m.sender.kind === "user" ? "flex-end" : "flex-start",
          backgroundColor:
            m.sender.kind === "user" ? colors.user : colors.panel,
          borderColor: colors.line,
        },
      ]}
    >
      {m.sender.kind !== "user" && (
        <Text style={[s.caption, { color: colors.muted, marginBottom: 5 }]}>
          {m.sender.kind === "user"
            ? "我"
            : (bots.find((b: any) => b.id === m.sender.logicalAgentId)?.name ??
              "成员")}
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
        {/^[^\n`*_#\[\]<>]*$/.test(messageDisplayText(m)) &&
        !/https?:\/\//i.test(messageDisplayText(m)) ? (
          <Text
            selectable
            style={{ color: colors.text, fontSize: 15, lineHeight: 23 }}
          >
            {messageDisplayText(m)}
          </Text>
        ) : (
          <Markdown
            style={{
              body: {
                color: colors.text,
                fontSize: 15,
                lineHeight: 23,
              },
              link: { color: colors.green },
              code_inline: {
                backgroundColor: colors.user,
                color: colors.text,
              },
              fence: {
                backgroundColor: colors.user,
                color: colors.text,
              },
              table: { borderColor: colors.line },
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
            {messageDisplayText(m)}
          </Markdown>
        )}
      </Pressable>
      {attachmentMessageView(m)?.attachments.map((file) => (
        <Attachment
          key={file.fileId}
          message={m}
          file={file}
          call={call}
          onOpen={setPreview}
          colors={colors}
        />
      ))}
      {m.sender.kind==="user"&&messageAnchors(messageDisplayText(m)).map((anchor,index)=><Pressable key={index} accessibilityRole="button" onPress={()=>onReference(m.roomId,anchor)} style={{paddingVertical:6}}>
        <Text style={{color:colors.green}}>打开引用原消息</Text>
      </Pressable>)}
      {(job?.groupPlanAvailable||job?.workEvidenceAvailable||job?.peerReviewVersion||job?.dispatchEvidence)&&(
        <Pressable accessibilityRole="button" style={[s.button,{borderColor:colors.line,alignSelf:"flex-start",marginTop:8}]}
          onPress={()=>onWork(m.roomId,job.id)}>
          <Text style={{color:colors.green}}>{job.groupPlanAvailable?"群计划":job.peerReviewVersion?"复核记录":job.workEvidenceAvailable?"本轮变更与检查":"触发依据"}</Text>
        </Pressable>
      )}
      {receipts.map((f: any) => (
        <Pressable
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
        </Pressable>
      ))}
    </View>
  );
});
function AppBody() {
  const insets = useSafeAreaInsets();
  const dark = useColorScheme() === "dark",
    colors = useMemo(
      () => ({
        bg: dark ? "#111914" : "#f5f7f2",
        panel: dark ? "#202a23" : "#ffffff",
        text: dark ? "#edf3e9" : "#24372a",
        muted: dark ? "#9eae9b" : "#74816f",
        line: dark ? "#354235" : "#e1e8de",
        green: dark ? "#a8d3ae" : "#276747",
        user: dark ? "#314331" : "#e6efe2",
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
    [members, setMembers] = useState<any[]>([]),
    [skills, setSkills] = useState<any[]>([]),
    [error, setError] = useState(""),
    [status, setStatus] = useState("未连接"),
    [busy, setBusy] = useState(false),
    [offline, setOffline] = useState(false),
    [connecting, setConnecting] = useState(false),
    [connectionRevision, setConnectionRevision] = useState(0),
    [scan, setScan] = useState(false),
    [scanError, setScanError] = useState(""),
    [torch, setTorch] = useState(false),
    [pairingName, setPairingName] = useState("电脑"),
    [pairingPhase, setPairingPhase] = useState("connecting"),
    [pairFingerprint, setPairFingerprint] = useState(""),
    [authorityLock, setAuthorityLock] = useState(false),
    [manualPair, setManualPair] = useState(false),
    [attachmentMenu, setAttachmentMenu] = useState(false),
    [pairLink, setPairLink] = useState(""),
    [pairing, setPairing] = useState(false),
    [uploads, setUploads] = useState<any[]>([]),
    [uncertain, setUncertain] = useState<any[]>([]),
    [staleWork, setStaleWork] = useState(false),
    [catchingUp, setCatchingUp] = useState(false),
    [reply, setReply] = useState<any>(),
    [preview, setPreview] = useState<any>(),
    [latest, setLatest] = useState(true),
    [permission, requestPermission] = useCameraPermissions();
  const [attentionSelection, setAttentionSelection] = useState<{id:string; kind:"approval"|"question"}>();
  const [openApprovalDetails,setOpenApprovalDetails] = useState<string>();
  const [attentionRoom, setAttentionRoom] = useState(false);
  const inboxScroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const inboxOffset = useRef(0);
  const restoreInbox = useRef(false);
  type ToolPanel={kind:"work"|"routines"|"commands"|"daily"|"reference"|"append";roomId:string;jobId?:string;independent?:boolean}|{kind:"plugins"|"member"|"statusBoard"}|{kind:"mail";roomId:string;botId:string};
  const [toolPanel,setToolPanel]=useState<ToolPanel>();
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
  const previewRequest = useRef(0);
  const viewability = useRef({
    itemVisiblePercentThreshold: 100,
    minimumViewTime: 1000,
  }).current;
  const olderLoading = useRef(false);
  const olderComplete = useRef(new Set<string>());
  const connection = useRef<MobileConnection | undefined>(undefined),
    generation = useRef(0),
    roomRef = useRef<any>(undefined),
    messagesRef = useRef<any[]>([]),
    cursor = useRef<string | undefined>(undefined),
    active = useRef(AppState.currentState === "active"),
    refreshing = useRef<MobileConnection | undefined>(undefined),
    resumeConnection = useRef<() => void>(() => {}),
    networkSignature = useRef<string | undefined>(undefined),
    networkAvailable = useRef<boolean | undefined>(undefined),
    connectingSince = useRef(0),
    list = useRef<FlatList>(null),
    pairGeneration = useRef(0),
    pairingActive = useRef(false),
    pairConfirmed = useRef(false),
    heldPair = useRef<any>(null),
    localFingerprint = useRef(""),
    computerRef = useRef<any>(undefined),
    writeBarrier = useRef(new ResponseBarrier()),
    writeGate = useRef(new MobileWriteGate()),
    pairingConnection = useRef<MobileConnection | undefined>(undefined),
    scanConsumed = useRef(false),
    pairingCandidate = useRef<Computer | undefined>(undefined),
    pairAction = useRef<(link: string) => void>(() => {}),
    commitPair = useRef<(value: any) => Promise<boolean>>(async () => false);
  const openConnections = () => {
    setRoom(undefined);
    setTab("我");
    setError("");
  };
  const reconnect = () => {
    if (networkAvailable.current === false) {
      connection.current?.close();
      setConnecting(false);
      setOffline(true);
      setStatus("手机当前未联网");
      setError("手机当前未联网，网络恢复后会自动连接");
      return;
    }
    setError("");
    setOffline(true);
    setConnecting(true);
    setStatus("正在重新连接…");
    setConnectionRevision((v) => v + 1);
  };
  resumeConnection.current = reconnect;
  const cancelPair = () => {
    pairGeneration.current++;
    pairingConnection.current?.close();
    pairingConnection.current = undefined;
    pairingActive.current = false;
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
        setAuthorityLock(false);
        setComputer(undefined);
        setMessages([]);
        setWork(undefined);
        setInbox(undefined);
        setFiles([]);
        setRooms([]);
        setRoom(undefined);
        setStatus("这部手机的连接已撤销");
        void forgetComputer(current);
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
      setStatus("撤销状态未核实");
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
    async (method: string, input: any = {}) => {
      const transport = connection.current;
      if (!transport) throw Error("请先连接电脑");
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
            call: (name, payload) => transport.call(name, payload),
          },
        });
      } catch (e) {
        if (
          connection.current === transport &&
          [
            "team_scope_changed",
            "skill_room_denied",
          ].includes(errorText(e))
        ) {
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
          setMembers([]);
          await clearReadCache(transport.computer).catch(() => {});
        }
        throw e;
      }
      if (connection.current !== transport) throw Error("电脑已切换，请刷新");
      return result;
    },
    [computer?.credentialId],
  );
  const updateInbox = useCallback((snapshot: any) => {
    const receivedAt = Date.now();
    setInbox((current: any) => latestMobileInbox(current, { ...snapshot, receivedAt }));
  }, []);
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
  const tell = (e: unknown) => setError(names[errorText(e)] ?? errorText(e));
  const persist = async (c: Computer, k: string, v: any) => {
    try {
      await writeCache(c, k, v);
    } catch {}
  };
  const getPending = async (c: Computer) => {
    try {
      const rows = await pending(c);
      if (connection.current?.computer.credentialId === c.credentialId)
        setUncertain(rows);
    } catch {}
  };
  const refresh = useCallback(async () => {
    const transport = connection.current;
    if (!transport || networkAvailable.current === false || refreshing.current === transport || !computer || !active.current) return;
    refreshing.current = transport;
    const g = generation.current,
      r = roomRef.current;
    try {
      await transport.connect();
      if (g !== generation.current || connection.current !== transport) return;
      setConnecting(false);
      setOffline(false);
      setStatus(transport.route);
      if (!r) {
        const [a, b, c] = await Promise.all([
          call("rooms.list"),
          call("bots.list"),
          call("inbox.read"),
        ]);
        if (g !== generation.current) return;
        setRooms((old) =>
          JSON.stringify(old) === JSON.stringify(a.rooms) ? old : a.rooms,
        );
        setBots((old) =>
          JSON.stringify(old) === JSON.stringify(b.bots) ? old : b.bots,
        );
        updateInbox(c);
        await persist(computer, "rooms", a.rooms);
        await persist(computer, "bots", b.bots);
      } else {
        let resumeAfter = messagesRef.current.at(-1)?.roomSequence;
        if (!cursor.current && !resumeAfter) {
          resumeAfter = (await cachedMessages(computer, r.roomId).catch(() => []))?.at(-1)?.roomSequence;
          if (g !== generation.current || roomRef.current?.roomId !== r.roomId) return;
        }
        const [v, attention] = await Promise.all([
          call("conversations.updates", {
            roomId: r.roomId,
            ...(cursor.current ? { cursor: cursor.current } : {}),
            ...(resumeAfter ? { resumeAfter } : {}),
            messageIds: messagesRef.current.slice(-250).map((m) => m.messageId),
          }),
          call("inbox.read").catch(() => undefined),
        ]);
        if (g !== generation.current || roomRef.current?.roomId !== r.roomId)
          return;
        if (attention) updateInbox(attention);
        cursor.current = v.cursor;
        setStaleWork(v.errors?.some((section: { section: string }) => section.section === "work") === true);
        setCatchingUp(v.messages?.hasMoreAfter === true);
        const incoming = v.messages?.messages ?? [];
        const all = mergeMessages(messagesRef.current, incoming);
        if (all !== messagesRef.current) {
          followAfterLayout.current = followLatest.current;
          messagesRef.current = all;
          setMessages(all);
        }
        if (v.work)
          setWork((old: any) =>
            JSON.stringify(old) === JSON.stringify(v.work) ? old : v.work,
          );
        if (v.settings?.members)
          setMembers(
            v.settings.members
              .filter(
                (m: any) =>
                  m.status === "active" && m.subject?.kind === "agent",
              )
              .map((m: any) => ({
                address: mentionAgentAddress(m.subject.logicalAgentId),
                name:
                  bots.find((b: any) => b.id === m.subject.logicalAgentId)
                    ?.name ?? "成员",
                botId: m.subject.logicalAgentId,
              })),
          );
        void cacheMessages(computer, r.roomId, incoming).catch(() => {});
      }
      if (g === generation.current) {
        setConnecting(false);
        setOffline(false);
        setStatus(connection.current?.route ?? "已连接");
        setError("");
        await getPending(computer);
      }
    } catch (e) {
      if (g === generation.current) {
        const terminal = ["mobile_auth_required", "mobile_device_revoked", "mobile_host_key_changed"].includes(errorText(e));
        if (!transport.isReady && !terminal && Date.now() - connectingSince.current < 15000) {
          setConnecting(true);
          setOffline(true);
          setStatus("正在连接电脑…");
          setError("");
          return;
        }
        setConnecting(false);
        setOffline(!transport.isReady);
        setStatus(transport.isReady ? transport.route :
          ["mobile_auth_required", "mobile_device_revoked"].includes(
            errorText(e),
          )
            ? "连接已失效，请重新配对"
            : "离线 · 显示已同步内容",
        );
        tell(e);
      }
    } finally {
      if (refreshing.current === transport) refreshing.current = undefined;
    }
  }, [computer, call, updateInbox, bots]);
  useEffect(() => {
    void computers().then((v) => {
      setSaved(v);
      if (v[0]) setComputer(v[0]);
    });
    const sub = AppState.addEventListener("change", (s) => {
      const wasActive = active.current;
      active.current = s === "active";
      if (!wasActive && active.current && connection.current) resumeConnection.current();
    });
    return () => sub.remove();
  }, []);
  useEffect(() => {
    const changed = connection.current?.computer.credentialId !== computer?.credentialId;
    generation.current++;
    connection.current?.close();
    cursor.current = undefined;
    setStaleWork(false);
    setCatchingUp(false);
    if (changed) {
    setMessages([]);
    setRooms([]);
    setBots([]);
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
    setUploads([]);
    }
    setError("");
    connectingSince.current = Date.now();
    setConnecting(!!computer);
    if (!computer) {
      connection.current = undefined;
      return;
    }
    const c = computer,
      transport = new MobileConnection(
        c,
        (updated) => {
          void saveComputer(updated).catch(() => {});
        },
        (event) => applyAuthority(event),
      );
    connection.current = transport;
    if (c.authorityLocked) writeGate.current.lock();
    setAuthorityLock(c.authorityLocked === true);
    setOffline(true);
    setStatus("连接中…");
    void Promise.all([readCache(c, "rooms"), readCache(c, "bots")])
      .then(([r, b]) => {
        if (connection.current !== transport) return;
        if (r) setRooms(r);
        if (b) setBots(b);
      })
      .catch(() => {});
    void refresh();
    const network = Network.addNetworkStateListener((state) => {
      if (connection.current !== transport || typeof state.isConnected !== "boolean" || state.type === Network.NetworkStateType.UNKNOWN) return;
      // Reachability probes can fluctuate without a link change; they must not
      // repeatedly cancel an authenticated socket.
      const signature = [state.type, state.isConnected].join(":");
      const previous = networkSignature.current;
      networkSignature.current = signature;
      networkAvailable.current = state.isConnected;
      if (!state.isConnected) {
        generation.current++;
        transport.close();
        setOffline(true);
        setConnecting(false);
        setStatus("手机当前未联网");
        setError("手机当前未联网，网络恢复后会自动连接");
        return;
      }
      if (!active.current) return;
      if (previous && previous !== signature) resumeConnection.current();
      else void refresh();
    });
    return () => {
      network.remove();
      transport.close();
    };
  }, [computer?.credentialId, computer?.secret, connectionRevision]);
  useEffect(() => {
    const id = setInterval(() => void refresh(), 2000);
    return () => clearInterval(id);
  }, [refresh]);
  useEffect(() => {
    if (!computer) return;
    cursor.current = undefined;
    setStaleWork(false);
    setCatchingUp(false);
    setDraftReady(false);
    followLatest.current = true;
    followAfterLayout.current = true;
    setLatest(true);
    generation.current++;
    messagesRef.current = [];
    setMessages([]);
    setWork(undefined);
    setReply(undefined);
    setText("");
    setTokens([]);
    setUploads([]);
    const r = room,
      g = generation.current;
    setMembers([]);
    setSkills([]);
    if (r)
      void cachedMessages(computer, r.roomId)
        .then((v) => {
          if (
            g === generation.current &&
            roomRef.current?.roomId === r.roomId &&
            v
          )
            setMessages((old) => {
              const next = mergeMessages(v, old);
              messagesRef.current = next;
              return next;
            });
        })
        .catch(() => {});
    if (r)
      void readCache(computer, "draft:" + r.roomId)
        .then((v) => {
          if (g !== generation.current || roomRef.current?.roomId !== r.roomId)
            return;
          const seeded=initialDraft.current?.roomId===r.roomId?initialDraft.current:undefined;
          if(seeded)initialDraft.current=undefined;
          setText(seeded?.append&&v?.text?[v.text,seeded.text].join("\n\n"):v?.text??seeded?.text??"");
          setTokens(v?.tokens ?? []);
          setUploads(v?.uploads ?? []);
          if (v?.replyToMessageId)
            setReply({ messageId: v.replyToMessageId, text: "已引用消息" });
          setDraftReady(true);
        })
        .catch(() => {
          if (g === generation.current) setDraftReady(true);
        });
    void refresh();
  }, [room?.roomId]);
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
      if (tab === "收件箱" && attentionSelection) {
        closeAttention();
        return true;
      }
      if (tab !== "会话") {
        cancelPair();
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
    pairConfirmed.current = false;
    heldPair.current = null;
    setRoom(undefined);
    setTab("我");
    setManualPair(false);
    setPairingPhase("connecting");
    setPairFingerprint("");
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
      const identity = await deviceIdentity();
      localFingerprint.current = (
        await Crypto.digestStringAsync(
          Crypto.CryptoDigestAlgorithm.SHA256,
          mobileB64(identity.publicKey),
        )
      ).slice(0, 12);
      setPairFingerprint(localFingerprint.current);
      setPairingName(invite.computerName);
      transport = new MobileConnection(candidate);
      pairingConnection.current = transport;
      await transport.connect();
      setPairingPhase("confirming");
      setStatus("请核对指纹并在两端确认");
      let finished = false;
      const commit = async (v: any) => {
        if (finished) return true;
        const connection = transport;
        if (!connection) throw Error("配对连接已断开");
        const decision = acceptPairing({
          confirmed: pairConfirmed.current,
          paired: v.paired,
          localFingerprint: localFingerprint.current,
          remoteFingerprint: v.fingerprint,
          deviceId: v.deviceId,
          secret: v.secret,
          epoch: v.epoch,
        });
        if (!decision.persist) {
          if (v.paired && v.fingerprint && v.fingerprint !== localFingerprint.current)
            throw Error("指纹与这部手机不一致");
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
      };
      commitPair.current = commit;
      while (
        attempt === pairGeneration.current &&
        Date.now() < invite.expiresAt
      ) {
        if (finished) return;
        const v = await transport.call("pair", {
          name: Platform.OS === "ios" ? "我的 iPhone" : "我的 Android",
        });
        if (attempt !== pairGeneration.current) return;
        if (v.paired) {
          heldPair.current = v;
          if (pairConfirmed.current && (await commit(v))) return;
        }
        await new Promise((r) => setTimeout(r, 1200));
      }
      throw Error("配对已取消或二维码已过期");
    } catch (e) {
      if (attempt === pairGeneration.current) tell(e);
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
  const loadOlder = async () => {
    const r = roomRef.current,
      c = computer;
    if (
      olderLoading.current ||
      !r ||
      !c ||
      !messagesRef.current.length ||
      olderComplete.current.has(c.credentialId + ":" + r.roomId)
    )
      return;
    olderLoading.current = true;
    const g = generation.current,
      before = messagesRef.current[0].roomSequence;
    try {
      const local = await cachedMessages(c, r.roomId, before);
      const rows = local.length
        ? local
        : (
            await call("messages.page", {
              roomId: r.roomId,
              before,
              tail: true,
            })
          ).messages;
      if (!local.length) await cacheMessages(c, r.roomId, rows);
      if (g !== generation.current || roomRef.current?.roomId !== r.roomId)
        return;
      if (!rows.length)
        olderComplete.current.add(c.credentialId + ":" + r.roomId);
      const next = mergeMessages(messagesRef.current, rows);
      messagesRef.current = next;
      setMessages(next);
    } catch (e) {
      tell(e);
    } finally {
      olderLoading.current = false;
    }
  };
  const viewFile = useCallback(
    async (file: any, siblings?:any[]) => {
      const request = ++previewRequest.current;
      closeDiff();
      const roomId = file.roomId ?? roomRef.current?.roomId;
      const toolCallId = file.toolCallId ?? file.id;
      const name = file.name ?? file.file?.name ?? "产物";
      setPreview({ name, loading: true });
      try {
        const v = await call("artifacts.preview", {
          roomId,
          toolCallId,
        });
        if (request === previewRequest.current)
          setPreview({ ...v, name: v.name ?? name, roomId, toolCallId, siblings });
      } catch (e) {
        if (request === previewRequest.current)
          setPreview({
            name,
            error: names[errorText(e)] ?? errorText(e),
            retry: file,
            siblings,
          });
      }
    },
    [call],
  );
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
  const send = async () => {
    if (!room || !computer || (!text.trim() && !uploads.length)) return;
    if(isPluginCommand(text)){setToolPanel({kind:"commands",roomId:room.roomId});return;}
    setBusy(true);
    const operationId = uid(),
      id = "msg_" + uid(),
      mentions = selectedMentions(text, tokens, members),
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
    try {
      await savePending(computer, operationId, item);
      await call(method, { ...input, operationId });
      await clearPending(computer, operationId);
      setText("");
      setTokens([]);
      setUploads([]);
      setReply(undefined);
      await getPending(computer);
      await refresh();
      followLatest.current = true;
      followAfterLayout.current = true;
      setLatest(true);
      list.current?.scrollToOffset({ offset: 0 });
    } catch (e) {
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
  const requestFiles = async () => {
    setTab("产物");
    setFiles([]);
    try {
      const selected = room ? [room] : rooms;
      const all = await Promise.all(
        selected.map(async (r) => ({
          room: r,
          ...(await call("artifacts.list", { roomId: r.roomId })),
        })),
      );
      setFiles(
        all.flatMap((v) =>
          v.items.map((f: any) => ({
            ...f,
            roomId: v.room.roomId,
            roomTitle: v.room.title,
          })),
        ),
      );
    } catch (e) {
      tell(e);
    }
  };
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
    if (!active.current || !roomRef.current || !connection.current) return;
    const sequences = viewableItems
      .map((v: any) => v.item.roomSequence)
      .filter(Number.isSafeInteger);
    if (sequences.length)
      void connection.current
        .call("messages.seen", {
          operationId: uid(),
          roomId: roomRef.current.roomId,
          sequences,
        })
        .catch(() => {});
  }).current;
  const button = (
    label: string,
    onPress: () => void,
    icon?: React.ReactNode,
    disabled = false,
  ) => (
    <Pressable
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
    </Pressable>
  );
  const assistantRoom = rooms.find((r) => r.kind === "assistant"),
    needsYou =
      (inbox?.approvals?.length ?? 0) + (inbox?.questions?.length ?? 0);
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
    bots.find((b) => b.id === item.botId)?.name,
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
  const filtered = visibleRooms(rooms).filter((r) =>
      (r.title ?? "").toLowerCase().includes(queryText.toLowerCase()),
    ),
    query = mentionQuery(text, text.length),
    choices = query
      ? members.filter((m) =>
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
  const pendingRoom = uncertain.filter((v) => v.input?.roomId === room?.roomId);
  return (
    <SafeAreaView style={[s.safe, { backgroundColor: colors.bg }]}>
      <StatusBar style={dark ? "light" : "dark"} />
      <View
        pointerEvents="none"
        style={[s.ambient, { backgroundColor: dark ? "#284338" : "#dceada" }]}
      />
      <GlassGroup style={s.header}>
        {room ? (
          <GlassSurface interactive style={s.circleControl}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={attentionRoom ? "返回待办详情" : "返回会话"}
              onPress={() => attentionRoom ? returnToAttention() : setRoom(undefined)}
              style={s.iconControl}
            >
              <ArrowLeft color={colors.text} size={21} />
            </Pressable>
          </GlassSurface>
        ) : (
          <Text style={[s.brand, { color: colors.text }]}>
            KTeam<Text style={{ color: colors.green }}>·</Text>
          </Text>
        )}
        {room ? (
          <View style={{ flex: 1 }}>
            <Text numberOfLines={1} style={[s.title, { color: colors.text }]}>
              {room.title}
            </Text>
            <Text style={[s.caption, { color: colors.muted }]}>{status}</Text>
          </View>
        ) : (
          <View style={{ flex: 1 }} />
        )}
        {room?.kind==="assistant"&&button("简报",()=>setToolPanel({kind:"daily",roomId:room.roomId}),undefined,offline||writesLocked)}
        {room&&button("工作",()=>Alert.alert(room.title,"",[
          {text:"工作记录",onPress:()=>setToolPanel({kind:"work",roomId:room.roomId})},
          {text:"例行任务",onPress:()=>setToolPanel({kind:"routines",roomId:room.roomId})},
          {text:"取消",style:"cancel"},
        ]),undefined,offline||writesLocked)}
        <GlassSurface interactive style={s.computerPill}>
          <Pressable
            accessibilityLabel="电脑与连接"
            onPress={() => {
              if (tab === "我") {
                const back = returnView.current;
                setTab(back?.tab ?? "会话");
                setRoom(back?.room);
              } else {
                returnView.current = { tab, room };
                setRoom(undefined);
                setTab("我");
              }
            }}
            style={s.computerButton}
          >
            <Monitor size={16} color={colors.green} />
            <Text
              numberOfLines={1}
              style={{ color: colors.text, fontSize: 12, maxWidth: 140 }}
            >
              {computer?.computerName ?? "连接电脑"}
            </Text>
            <ChevronDown size={13} color={colors.muted} />
          </Pressable>
        </GlassSurface>
      </GlassGroup>
      {room && attentionRoom && (
        <View style={[s.attentionCard,{borderColor:colors.line,marginHorizontal:16}]}>
          <Text style={{color:colors.text,flex:1}} accessibilityRole="header">
            {attentionItem ? attentionTitle(attentionItem) : "原待办已处理或已失效"}
          </Text>
          {button("返回待办",returnToAttention)}
        </View>
      )}
      {room && !attentionRoom && !preview && !offline && newAttention > 0 && (
        <Pressable accessibilityRole="button"
          style={[s.attentionCard, { borderColor: colors.line, marginHorizontal: 16 }]}
          onPress={() => { closeAttention(); setRoom(undefined); setTab("收件箱"); }}>
          <Inbox size={18} color={colors.green} />
          <Text style={{ color: colors.text, flex: 1 }}>有 {newAttention} 件事需要你处理</Text>
          <ChevronRight size={16} color={colors.muted} />
        </Pressable>
      )}
      {(error || (computer && offline)) && !connecting && !pairing && (
        <View
          style={[
            s.card,
            {
              backgroundColor: colors.panel,
              borderColor: colors.line,
              marginHorizontal: 16,
              marginVertical: 8,
            },
          ]}
        >
          <Text style={[s.title, { color: colors.text }]}>
            {computer && offline ? "暂时连接不上电脑" : "操作提示"}
          </Text>
          <Text style={[s.caption, { color: colors.muted, marginTop: 8 }]}>
            {error || "正在尝试连接电脑。"}
          </Text>
          {computer && offline ? <>
          <Text style={[s.caption, { color: colors.muted, marginTop: 8 }]}>
            确认电脑已联网并开启 KTeam。Wi-Fi 或 5G 均可连接；电脑恢复在线后会自动重连。
          </Text>
          <View style={s.actions}>
            {computer &&
              button(
                "重新连接",
                reconnect,
                <RefreshCw size={16} color={colors.green} />,
              )}
            {button(
              "重新扫码",
              () => void startScan(),
              <QrCode size={16} color={colors.green} />,
            )}
            {tab !== "我" && button("切换电脑", openConnections)}
          </View>
          </> : <View style={s.actions}>{button("关闭",()=>setError(""))}</View>}
        </View>
      )}
      {tab === "会话" && !room && (
        <View style={{ flex: 1 }}>
          {computer && (
            <View style={s.homeHeading}>
              <Text style={[s.homeTitle, { color: colors.text }]}>
                今天，想推进什么？
              </Text>
              <Text style={[s.caption, { color: colors.muted, marginTop: 10 }]}>
                {connecting ? "正在连接电脑…" : offline ? "电脑暂时离线 · 可查看已同步内容" : status}
              </Text>
              {button("创建成员",()=>setToolPanel({kind:"member"}),<Plus size={16} color={colors.green}/>,offline||writesLocked)}
              <View style={[s.searchBar, { backgroundColor: colors.panel }]}>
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
              <Pressable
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
              </Pressable>
              <Text
                style={[
                  s.caption,
                  { color: colors.muted, textAlign: "center", marginTop: 16 },
                ]}
              >
                在电脑端打开「设置 → 手机连接」，再用手机扫码。首次连接使用同一
                Wi-Fi，电脑保持唤醒
              </Text>
              <Pressable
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
              </Pressable>
            </ScrollView>
          ) : (
            <FlatList
              contentContainerStyle={{
                paddingHorizontal: 18,
                paddingBottom: 110,
              }}
              ListHeaderComponent={
                <>
                  {assistantRoom && (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="与小K助理对话"
                      onPress={() => openRoom(assistantRoom)}
                      style={[
                        s.assistantCard,
                        { backgroundColor: colors.user },
                      ]}
                    >
                      <View
                        style={[
                          s.assistantMark,
                          { backgroundColor: colors.panel },
                        ]}
                      >
                        <Sparkles
                          size={26}
                          strokeWidth={1.3}
                          color={colors.green}
                        />
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text
                          style={{
                            color: colors.text,
                            fontSize: 19,
                            fontWeight: "600",
                          }}
                        >
                          交给小K
                        </Text>
                        <Text
                          style={[
                            s.caption,
                            { color: colors.muted, marginTop: 5 },
                          ]}
                        >
                          说说你的想法，让团队接着做。
                        </Text>
                      </View>
                      <ArrowUp
                        size={21}
                        color={colors.green}
                        style={{ transform: [{ rotate: "45deg" }] }}
                      />
                    </Pressable>
                  )}
                  {needsYou > 0 && (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => { closeAttention(); setTab("收件箱"); }}
                      style={[s.attentionCard, { borderColor: colors.line }]}
                    >
                      <Inbox size={18} color={colors.green} />
                      <Text style={{ color: colors.text, flex: 1 }}>
                        有 {needsYou} 件事需要你决定
                      </Text>
                      <ChevronRight size={16} color={colors.muted} />
                    </Pressable>
                  )}
                  <Text
                    style={[
                      s.eyebrow,
                      { color: colors.muted, marginTop: 16, marginBottom: 14 },
                    ]}
                  >
                    继续对话
                  </Text>
                </>
              }
              data={filtered}
              keyExtractor={(r) => r.roomId}
              refreshControl={
                <RefreshControl
                  refreshing={busy}
                  onRefresh={() => void refresh()}
                  tintColor={colors.green}
                />
              }
              renderItem={({ item: r }) => (
                <Pressable
                  onPress={() => openRoom(r)}
                  style={[s.roomCard, { backgroundColor: colors.panel }]}
                >
                  <View style={[s.avatar, { backgroundColor: colors.user }]}>
                    <MessageCircle
                      size={22}
                      strokeWidth={1.6}
                      color={colors.green}
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[s.title, { color: colors.text }]}>
                      {r.title}
                    </Text>
                    <Text
                      numberOfLines={2}
                      style={[s.caption, { color: colors.muted }]}
                    >
                      {r.lastMessage?.text ?? "开始对话"}
                    </Text>
                  </View>
                  {r.unread && (
                    <View style={[s.dot, { backgroundColor: colors.green }]} />
                  )}
                  <ChevronRight size={17} color={colors.muted} />
                </Pressable>
              )}
            />
          )}
        </View>
      )}
      {tab === "会话" && room && (staleWork || catchingUp) && (
        <View accessibilityRole="alert" style={{ paddingHorizontal: 16, paddingVertical: 6 }}>
          {staleWork && <Text style={{ color: colors.muted }}>工作状态暂时无法更新，当前显示上次读取的状态。</Text>}
          {catchingUp && <Text style={{ color: colors.muted }}>正在补齐离线期间的消息。</Text>}
        </View>
      )}
      {tab === "会话" && room && <ActiveConversationWork key={room.roomId} roomId={room.roomId}
        jobs={work?.jobs??[]} attention={[...(work?.approvals??[]),...(work?.questions??[]),...(inbox?.approvals??[]),...(inbox?.questions??[])]} bots={bots} button={button} colors={colors}
        disabled={offline||writesLocked||busy} onOpen={id=>openWork(room.roomId,id)}
        onAttention={item=>{if(item.roomId!==room.roomId)openInboxRoom(item.roomId);else {setRoom(undefined);setTab("收件箱");}}}
        onAppend={(jobId,independent)=>setToolPanel({kind:"append",roomId:room.roomId,jobId,independent})}
        onStop={jobId=>void mutateTool("work.stopJob",{roomId:room.roomId,jobId}).then(()=>refresh()).catch(tell)}/>}
      {tab === "会话" && room && (
        <KeyboardAvoidingView
          style={{ flex: 1 }}
          behavior={Platform.OS === "ios" ? "padding" : "height"}
        >
          <View style={{ flex: 1 }}>
            <FlatList
              ref={list}
              data={reversedMessages}
              initialNumToRender={12}
              maxToRenderPerBatch={6}
              windowSize={7}
              scrollEventThrottle={100}
              inverted
              keyExtractor={(m) => m.messageId}
              onEndReached={() => void loadOlder()}
              onEndReachedThreshold={0.3}
              ListFooterComponent={button(
                "加载更早消息",
                () => void loadOlder(),
              )}
              onScroll={(e) => {
                const { contentOffset, contentSize, layoutMeasurement } =
                  e.nativeEvent;
                followLatest.current = contentOffset.y < 100;
                setLatest(followLatest.current);
                if (
                  contentSize.height -
                    layoutMeasurement.height -
                    contentOffset.y <
                  500
                )
                  void loadOlder();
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
              contentContainerStyle={{ padding: 16 }}
              renderItem={({ item: m }) => (
                <MessageRow
                  message={m}
                  work={work}
                  bots={bots}
                  colors={colors}
                  call={call}
                  onOpen={setPreview}
                  onReply={setReply}
                  onFile={viewFile}
                  onWork={openWork}
                  onReference={openReferencedMessage}
                />
              )}
            />
            {!latest && (
              <Pressable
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
              </Pressable>
            )}
          </View>
          {(() => {
            const recoveryJob = mobileRecoveryNotice(room.roomId, work);
            if (!recoveryJob) return null;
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
                <Text style={{ color: colors.text }}>本次工作未完成</Text>
                <Text
                  style={[s.caption, { color: colors.muted, marginTop: 6 }]}
                >
                  {names[recoveryJob.reason ?? ""] ??
                    "电脑上的执行已停止或结果待核对，请在电脑查看工作记录。"}
                </Text>
              </View>
            );
          })()}
          <View style={{alignItems:"flex-start",paddingHorizontal:16}}>
            {button("引用其他会话",()=>setToolPanel({kind:"reference",roomId:room.roomId}),undefined,offline||writesLocked)}
          </View>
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
                  <Pressable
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
                  </Pressable>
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
                <Pressable
                  key={m.address}
                  onPress={() => selectMention(m)}
                  style={s.mention}
                >
                  <Text style={{ color: colors.text }}>@ {m.name}</Text>
                </Pressable>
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
          {room.kind==="assistant"&&!offline&&!writesLocked&&<AssistantConnectorGuide key={room.roomId} roomId={room.roomId} call={call} colors={colors}/>}
          <GlassSurface style={s.composer}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="添加图片或文件"
              accessibilityState={{ expanded: attachmentMenu }}
              onPress={() => setAttachmentMenu(!attachmentMenu)}
              style={s.iconControl}
            >
              <Plus size={22} color={colors.text} />
            </Pressable>
            <TextInput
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
            <Pressable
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
            </Pressable>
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
            <Pressable accessibilityRole="button" disabled={writesLocked}
              onPress={()=>setToolPanel({kind:"statusBoard"})}
              style={[s.row,{minHeight:48,borderBottomWidth:0,opacity:writesLocked?0.5:1}]}>
              <Text style={[s.title,{color:colors.text,flex:1}]}>团队状态板</Text>
              <ChevronRight size={18} color={colors.muted}/>
            </Pressable>
          </GlassSurface>}
          {offline && inbox?.receivedAt && <Text style={{color:colors.muted}}>
            离线 · 上次读取于 {new Date(inbox.receivedAt).toLocaleTimeString()}
          </Text>}
          {!attentionItems.length && <Text style={{color:colors.muted}}>
            {inbox ? "暂时没有待处理事项" : offline ? "暂无可用的待办快照" : "正在读取待办…"}
          </Text>}
          {attentionItems.map(entry => {
            const deadline = attentionDeadline(entry.item.expiresAt);
            return <Pressable key={entry.kind+":"+entry.item.id} accessibilityRole="button"
              onPress={() => openAttention(entry)} style={[s.card,{backgroundColor:colors.panel,borderColor:colors.line}]}>
              <Text style={[s.title,{color:colors.text}]} numberOfLines={2}>{attentionTitle(entry)}</Text>
              <Text style={{color:colors.muted}}>{attentionSource(entry.item)}</Text>
              {Number.isFinite(deadline) && <Text style={{color:colors.muted}}>有效期至 {new Date(deadline).toLocaleString()}</Text>}
            </Pressable>;
          })}
          {!!inbox?.recentApprovals?.length && <Text accessibilityRole="header" style={[s.sectionTitle,{color:colors.text}]}>最近确认记录</Text>}
          {inbox?.recentApprovals?.map((item:any)=>{
            const result=approvalReceiptSummary(item);
            if(!result)return null;
            return <Pressable key={item.id} accessibilityRole="button"
              onPress={()=>setAttentionSelection({id:item.id,kind:"approval"})}
              style={[s.card,{backgroundColor:colors.panel,borderColor:colors.line}]}>
              <Text style={[s.title,{color:colors.text}]}>{approvalDescription(item).summary}</Text>
              <Text style={{color:colors.muted}}>{result.title}</Text>
            </Pressable>;
          })}
        </ScrollView>
      )}
      {tab === "收件箱" && attentionSelection && (
        <ScrollView key={attentionSelection.kind+":"+attentionSelection.id} contentContainerStyle={s.page}
          keyboardShouldPersistTaps="handled">
          {button("返回待办列表",closeAttention,<ArrowLeft size={18} color={colors.green}/>)}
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
                {bots.find((b: any) => b.id === a.botId)?.name ?? "成员"}请求{a.fileMutation?fileOperationLabel(a.fileMutation.operation):description.summary}
              </Text>
              {target && <Text style={{color:colors.muted}}>{target}</Text>}
              {change && <Text style={{ color: colors.text, marginBottom: 8 }}>{change}</Text>}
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
              生成的报告、文档和图片会显示在这里。
            </Text>
          )}
          {files.map((f) => (
            <Pressable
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
            </Pressable>
          ))}
        </ScrollView>
      )}
      {tab === "我" && pairing && (
        <View style={s.pairingProgress} accessibilityLiveRegion="polite">
          <View style={[s.pairingSymbol, { backgroundColor: colors.user }]}>
            <Monitor size={40} strokeWidth={1.3} color={colors.green} />
          </View>
          <ActivityIndicator size="small" color={colors.green} />
          <Text
            style={[
              s.sectionTitle,
              {
                color: colors.text,
                textAlign: "center",
                marginTop: 18,
                marginBottom: 12,
              },
            ]}
          >
            {pairingPhase === "confirming" ? "请在两端确认同一指纹" : "正在连接电脑"}
          </Text>
          <Text
            style={{ color: colors.text, fontSize: 17, textAlign: "center" }}
          >
            {pairingName}
          </Text>
          <Text
            style={[
              s.caption,
              {
                color: colors.muted,
                textAlign: "center",
                marginTop: 14,
                marginBottom: 28,
              },
            ]}
          >
            {pairingPhase === "confirming"
              ? "电脑上的指纹必须与这里一致。确认后才会保存连接。"
              : "请保持电脑唤醒，稍候即可。"}
          </Text>
          {pairFingerprint ? (
            <Text
              selectable
              style={{ color: colors.text, fontSize: 20, letterSpacing: 1, textAlign: "center" }}
            >
              {pairFingerprint}
            </Text>
          ) : null}
          {pairingPhase === "confirming" &&
            button("确认这部手机", () => {
              pairConfirmed.current = true;
              const held = heldPair.current;
              if (held) void commitPair.current(held).catch((e) => tell(e));
            })}
          {button("取消连接", () => {
            cancelPair();
          })}
        </View>
      )}
      {tab === "我" && !pairing && (
        <ScrollView
          contentContainerStyle={s.page}
          keyboardShouldPersistTaps="handled"
        >
          {button(
            "返回",
            () => {
              const back = returnView.current;
              setTab(back?.tab ?? "会话");
              setRoom(back?.room);
            },
            <ArrowLeft size={18} color={colors.green} />,
          )}
          <Text style={[s.homeTitle, { color: colors.text, marginBottom: 12 }]}>
            电脑与连接
          </Text>
          <Text style={[s.caption, { color: colors.muted, marginBottom: 24 }]}>
            团队在电脑运行，手机让你随时参与。
          </Text>
          <Text style={[s.sectionTitle, { color: colors.text }]}>
            已连接电脑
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
              <View style={s.actions}>
                {button(
                  c.credentialId === computer?.credentialId
                    ? offline
                      ? "重新连接此电脑"
                      : "当前电脑"
                    : "切换到此电脑",
                  () => {
                    void selectComputer(c);
                    setComputer(c);
                    if (c.credentialId === computer?.credentialId) reconnect();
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
            <Pressable
              accessibilityRole="button"
              style={{ paddingVertical: 20 }}
              onPress={() => setManualPair(true)}
            >
              <Text style={{ color: colors.green }}>
                无法扫码？粘贴配对链接
              </Text>
            </Pressable>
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
      {!room && computer && tab !== "我" && (
        <GlassSurface style={[s.tabs, { bottom: Math.max(insets.bottom, 14) }]}>
          {(
            [
              ["会话", "团队", MessageCircle],
              ["收件箱", "待办", Inbox],
              ["产物", "产物", FolderOpen],
            ] as const
          ).map(([value, label, Icon]) => (
            <Pressable
              key={value}
              accessibilityRole="tab"
              accessibilityLabel={label}
              accessibilityState={{ selected: tab === value }}
              onPress={() => {
                setTab(value);
                if (value === "产物") void requestFiles();
                if (value === "收件箱") {
                  closeAttention();
                  if (!offline) void call("inbox.read").then(updateInbox).catch(tell);
                }
              }}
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
              {value === "收件箱" &&
                newAttention > 0 && (
                  <View style={[s.dot, { backgroundColor: colors.green }]} />
                )}
            </Pressable>
          ))}
        </GlassSurface>
      )}
      <Modal
        visible={scan}
        animationType="slide"
        presentationStyle="fullScreen"
        onRequestClose={() => setScan(false)}
      >
        <View style={{ flex: 1, backgroundColor: "#111914" }}>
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
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="关闭扫码"
                onPress={() => setScan(false)}
                style={s.scanClose}
              >
                <X size={23} color="white" />
              </Pressable>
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
                  color: "#d8e2d8",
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
              <Pressable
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
              </Pressable>
              <Pressable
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
              </Pressable>
            </View>
          </SafeAreaView>
        </View>
      </Modal>
      <Modal visible={!!toolPanel&&!writesLocked} animationType="slide" presentationStyle="pageSheet" onRequestClose={()=>setToolPanel(undefined)}>
        <SafeAreaView style={[s.safe,{backgroundColor:colors.bg}]}>
          <View style={[s.header,{borderBottomColor:colors.line}]}>
            <Text accessibilityRole="header" style={[s.title,{color:colors.text,flex:1}]}>
              {toolPanel?.kind==="append"&&toolPanel.independent?"另提问题":toolPanel?({work:"工作记录",routines:"例行任务",daily:"简报",plugins:"插件",commands:"插件命令",member:"创建成员",reference:"引用其他会话的消息",append:"补充当前工作",mail:"邮箱能力",statusBoard:"团队状态板"})[toolPanel.kind]:""}
            </Text>
            {toolPanel?.kind==="work"&&toolPanel.jobId&&button("全部工作",()=>setToolPanel({kind:"work",roomId:toolPanel.roomId}))}
            {button("关闭",()=>setToolPanel(undefined))}
          </View>
          {toolPanel?.kind==="statusBoard" && !writesLocked && <MobileStatusBoard
            key={computer?.credentialId} colors={colors} call={call} button={button} offline={offline}
            onInbox={()=>{
              setToolPanel(undefined);
              if (!offline) void call("inbox.read").then(updateInbox).catch(tell);
            }}/>}
          {toolPanel?.kind==="reference"&&room?.roomId===toolPanel.roomId&&<MobileReferencePicker room={room} rooms={rooms} call={call} button={button} colors={colors}
            onInsert={reference=>{setText(value=>[value,reference.quote].filter(Boolean).join("\n\n"));setToolPanel(undefined);}}/>}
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
          {toolPanel?.kind==="routines"&&<RoutinesPanel key={toolPanel.roomId} roomId={toolPanel.roomId} {...toolProps} onResult={id=>void (async()=>{
            const result=await call("messages.get",{roomId:toolPanel.roomId,messageId:id});
            if(roomRef.current?.roomId!==toolPanel.roomId)return;
            setToolPanel(undefined);
            setPreview({kind:"markdown",name:"例行任务答复",content:messageDisplayText(result.message)});
          })().catch(tell)}/>}
          {toolPanel?.kind==="daily"&&<AssistantDailyPanel key={toolPanel.roomId} roomId={toolPanel.roomId} {...toolProps}
            rooms={rooms.filter(value=>value.kind==="group"||value.kind==="direct")}
            onAttention={()=>{setToolPanel(undefined);setRoom(undefined);setTab("收件箱");}}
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
            if(result.presetId===planReviewPreset.id)initialDraft.current={roomId:result.roomId,text:planReviewPreset.firstTask};
            setToolPanel(undefined);
            openRoom({roomId:result.roomId,title:result.bot.name,kind:"direct",botId:result.bot.id});
          }}/>}
        </SafeAreaView>
      </Modal>
      <Modal
        visible={!!preview}
        animationType="slide"
        presentationStyle="pageSheet"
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
            {previewIndex > 0 && button("上一个产物",() => void viewFile(previewFiles[previewIndex-1],preview.siblings),undefined,offline)}
            {previewIndex >= 0 && previewIndex + 1 < previewFiles.length &&
              button("下一个产物",() => void viewFile(previewFiles[previewIndex+1],preview.siblings),undefined,offline)}
            {!diff && ["text","markdown"].includes(preview.kind) &&
              button("查看版本差异",() => void openDiff(),undefined,offline)}
          </View>}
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
                <Pressable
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
                </Pressable>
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
              {button("重试", () => void viewFile(preview.retry,preview.siblings))}
            </View>
          )}
          {!diff && preview?.content &&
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
                  preview.kind === "image"
                    ? new Uint8Array(Buffer.from(preview.content, "base64"))
                    : preview.content,
                );
                await Sharing.shareAsync(f.uri);
              })().catch(tell);
            })}
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}
function Attachment({ message, file, call, onOpen, colors }: any) {
  const [data, setData] = useState<any>();
  useEffect(() => {
    let current = true;
    void call("attachments.preview", {
      roomId: message.roomId,
      messageId: message.messageId,
      fileId: file.fileId,
    })
      .then((v: any) => {
        if (current) setData(v);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [message.messageId, file.fileId]);
  const image = data?.image;
  return (
    <Pressable
      onPress={() => {
        if (image)
          onOpen({
            kind: "image",
            name: file.name,
            mediaType: image.mediaType,
            content: image.base64,
          });
        else if (data?.preview !== undefined)
          onOpen({
            kind: file.extension === "md" ? "markdown" : "text",
            name: file.name,
            content: data.preview,
          });
      }}
      style={image ? s.fileImage : [s.file, { borderColor: colors.line }]}
    >
      {image ? (
        <Image
          accessibilityLabel={file.name}
          source={{
            uri: "data:" + image.mediaType + ";base64," + image.base64,
          }}
          resizeMode="contain"
          style={{ width: 180, height: 120 }}
        />
      ) : (
        <>
          <FileText size={16} color={colors.green} />
          <Text style={{ color: colors.green }}>{file.name}</Text>
        </>
      )}
    </Pressable>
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
      {onOpen && <Pressable onPress={onOpen} accessibilityRole="button">
        <Text style={{color: colors.green}}>原会话</Text>
      </Pressable>}
      <TextInput
        accessibilityLabel="回答问题"
        editable={!disabled}
        multiline
        value={answer}
        onChangeText={setAnswer}
        style={[s.search, { color: colors.text, borderColor: colors.line }]}
      />
      <Pressable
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
      </Pressable>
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
  safe: { flex: 1 },
  pairingProgress: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 32,
  },
  pairingSymbol: {
    width: 104,
    height: 104,
    borderRadius: 34,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 30,
  },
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
    borderColor: "#e9f8e9",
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
  computerPill: { borderRadius: 24 },
  computerButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 13,
    minHeight: 42,
  },
  circleControl: { borderRadius: 24 },
  iconControl: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  assistantCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    padding: 22,
    borderRadius: 28,
    marginBottom: 12,
    minHeight: 120,
  },
  assistantMark: {
    height: 54,
    width: 54,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  attentionCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 22,
    marginBottom: 6,
  },
  homeHeading: { paddingHorizontal: 24, paddingTop: 20, paddingBottom: 12 },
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
    marginTop: 24,
  },
  roomCard: {
    padding: 18,
    minHeight: 90,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    borderRadius: 24,
    marginBottom: 10,
  },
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
    shadowColor: "#13271a",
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
    maxWidth: "94%",
    minWidth: 100,
    paddingHorizontal: 14,
    paddingVertical: 11,
    marginVertical: 7,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
  },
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
