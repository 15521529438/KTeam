import {attentionJobIds} from './conversation-work.js';
import {toolApprovalSummary} from './tool-approval-summary.js';

/** Read-only projection over existing work, approval and inbox records. The board never owns task state. */
export interface StatusBoardRunFailure { source: 'teams' | 'bots'; code: string }
export interface StatusBoardRun { at: string; ok: boolean; failures: StatusBoardRunFailure[] }
interface StatusBoardItem {
  roomId: string;
  roomTitle?: string;
  botId?: string;
  memberName?: string;
  label: string;
  createdAt?: string;
  finishedAt?: string;
  activity?: string;
  /** A confirmed group handoff. The underlying conversation and action target stay unchanged. */
  sourceRoomId?: string;
  sourceRoomTitle?: string;
}
export interface StatusBoardWorkItem extends StatusBoardItem { jobId: string; state: string }
export interface StatusBoardBlockedItem extends StatusBoardItem { jobId: string; state: string; reason?: string }
export interface StatusBoardNeedsItem extends StatusBoardItem { kind: 'approval' | 'question' | 'proposal' | 'creation'; title?: string; expiresAt?: number }
export interface StatusBoardNumbers { inProgress: number; completed?: number; inactive?: number; blocked: number; needsYou: number; workingMembers: number; teams: number | null }
export interface StatusBoardSnapshot {
  ranAt: string;
  run: StatusBoardRun;
  blocks: { inProgress: StatusBoardWorkItem[]; completed?: StatusBoardWorkItem[]; inactive?: StatusBoardWorkItem[]; blocked: StatusBoardBlockedItem[]; needsYou: StatusBoardNeedsItem[] };
  numbers: StatusBoardNumbers;
  limited: boolean;
  /** Scoped lookup keys only. Authorized exchange details are read on demand. */
  origins?: { roomId: string; originIds: string[] }[];
}

export interface StatusBoardSource {
  jobs: any[];
  jobsLimited?: boolean;
  handoffs?: ReadonlyMap<string, {roomId: string; sourceRoomId: string; botId: string}>;
  approvals: any[];
  questions: any[];
  proposals: any[];
  creations: any[];
  workingBotIds: string[];
  teams: number | null;
  rooms: Record<string, string | undefined>;
  bots: Record<string, string | undefined>;
  run: { at: string; failures: StatusBoardRunFailure[] };
}

const activeStates = new Set(['queued', 'routing', 'running', 'stopping', 'waiting']);
const blockedStates = new Set(['blocked', 'unknown']);
const workLabels: Record<string, string> = { queued: '等待执行', routing: '正在选择成员', running: '正在执行', stopping: '正在停止', waiting: '等待结果', blocked: '工作受阻', unknown: '结果待核对' };
const otherLabels: Record<string,string> = { stopped: '已停止', held: '会话已暂停', cancelled: '已取消', noop: '本轮无答复' };
const noReplyLabels: Record<string,string> = {
  group_discussion_dispatched: '已派发讨论', external_agent_delivery: '外部成员模式', mentions_only: '未指定成员',
  routine_missed: '已错过执行时间', no_relevant_action: '无需处理', mentioned_member_unavailable: '指定成员不可用',
};
const activities: Record<string,string> = {
  routine: '例行任务', followup: '主动跟进', peer: '成员交接', 'assistant-notice': '助理提醒',
  'group-response': '群内答复', 'group-discussion': '群内讨论', recovery: '恢复工作', regenerate: '重新生成', 'codex-dispatch': '委派任务',
};
const needsLabels: Record<StatusBoardNeedsItem['kind'], string> = { approval: '待批准的工具操作', question: '成员提问待回复', proposal: '创建方案待确认', creation: '创建结果待核对' };
function member(source: StatusBoardSource, botId: unknown, jobId?: string, roomId?: string) {
  const handoff = jobId && source.handoffs?.get(jobId);
  const confirmed = handoff && handoff.roomId === roomId && (!botId || botId === handoff.botId) ? handoff : undefined;
  const id = confirmed?.botId ?? botId;
  const identity = typeof id === 'string' && id.trim()
    ? { botId: id, memberName: Object.hasOwn(source.bots, id) ? source.bots[id] : undefined } : {};
  if (!confirmed) return identity;
  return { ...identity, sourceRoomId: confirmed.sourceRoomId, sourceRoomTitle: source.rooms[confirmed.sourceRoomId] };
}
const blockCap = 50;

const timestamp = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : undefined;
const updated = (item: StatusBoardItem) => Date.parse(item.finishedAt ?? item.createdAt ?? '') || 0;
const recent = <T extends StatusBoardItem>(items: T[]) => items.sort((a,b) => updated(b)-updated(a)).slice(0,blockCap);

/** Each job appears once. A delivery requiring review is never counted as successful. */
export function statusBoardSnapshot(source: StatusBoardSource): StatusBoardSnapshot {
  const jobs = source.jobs.filter(job => job && typeof job.id === 'string' && typeof job.roomId === 'string');
  const at=Date.parse(source.run.at);
  const current=(item:any)=>(!item.status||item.status==='pending')&&(!Number.isFinite(item.expiresAt)||item.expiresAt>at);
  const approvals=source.approvals.filter(current);
  const questions=source.questions.filter(current);
  const awaiting=new Set([...approvals,...questions].flatMap(attentionJobIds));
  const inProgress: StatusBoardWorkItem[] = [];
  const blocked: StatusBoardBlockedItem[] = [];
  const completed: StatusBoardWorkItem[] = [], inactive: StatusBoardWorkItem[] = [];
  const seen = new Set<string>();
  for (const job of jobs) {
    if (!job.id || !job.roomId || awaiting.has(job.id) || seen.has(job.id)) continue;
    seen.add(job.id);
    const state = String(job.state);
    const base = {
      roomId: job.roomId, roomTitle: source.rooms[job.roomId], jobId: job.id, state,
      createdAt: timestamp(job.createdAt), finishedAt: timestamp(job.finishedAt),
      activity: typeof job.trigger === 'string' && Object.hasOwn(activities,job.trigger) ? activities[job.trigger] : undefined,
      ...member(source, job.activeBotId, job.id, job.roomId),
    };
    if (state === 'queued' && job.prerequisiteBlocked === true) blocked.push({ ...base, label: '前序工作未完成，暂时无法执行' });
    else if (activeStates.has(state)) inProgress.push({ ...base, label: workLabels[state]! });
    else if (blockedStates.has(state)) blocked.push({ ...base, label: workLabels[state]!, reason: typeof job.reason === 'string' && job.reason ? job.reason.slice(0, 200) : undefined });
    else if (state === 'delivered' && job.needsReview === true) blocked.push({ ...base, state: 'needs_review', label: '交付有未完成项，需核对' });
    else if (state === 'delivered') completed.push({ ...base, label: '已交付' });
    else if (state === 'stopped' && job.stopResultUnknown === true) blocked.push({ ...base, label: '停止结果待核对' });
    else if (Object.hasOwn(otherLabels,state)) {
      const label = state === 'noop' && typeof job.reason === 'string' && Object.hasOwn(noReplyLabels,job.reason)
        ? noReplyLabels[job.reason]! : otherLabels[state]!;
      inactive.push({ ...base, label });
    }
  }
  const needsYou: StatusBoardNeedsItem[] = [
    ...approvals.map((item: any) => ({ kind: 'approval' as const, roomId: String(item.roomId ?? ''), roomTitle: source.rooms[String(item.roomId ?? '')], label: needsLabels.approval, title: toolApprovalSummary(String(item.toolName ?? ''), String(item.display ?? '')).summary, ...member(source, item.botId, item.jobId, item.sourceRoomId ?? item.roomId), expiresAt: Number.isFinite(item.expiresAt) ? Number(item.expiresAt) : undefined })),
    ...questions.map((item: any) => ({ kind: 'question' as const, roomId: String(item.roomId ?? ''), roomTitle: source.rooms[String(item.roomId ?? '')] ?? (typeof item.sourceRoomTitle === 'string' ? item.sourceRoomTitle : undefined), label: needsLabels.question, title: typeof item.question === 'string' ? item.question.slice(0, 120) : undefined, ...member(source, item.botId, item.jobId, item.sourceRoomId ?? item.roomId), expiresAt: Number.isFinite(item.expiresAt) ? Number(item.expiresAt) : undefined })),
    ...source.proposals.map((item: any) => ({ kind: 'proposal' as const, roomId: String(item.roomId ?? ''), roomTitle: source.rooms[String(item.roomId ?? '')], label: needsLabels.proposal, title: typeof item.title === 'string' ? item.title.slice(0, 120) : undefined, ...member(source, item.botId), expiresAt: Number.isFinite(item.expiresAt) ? Number(item.expiresAt) : undefined })),
    ...source.creations.map((item: any) => ({ kind: 'creation' as const, roomId: String(item.roomId ?? ''), roomTitle: source.rooms[String(item.roomId ?? '')], label: needsLabels.creation, title: typeof item.title === 'string' ? item.title.slice(0, 120) : undefined, ...member(source, item.botId) })),
  ];
  const limited = [inProgress, completed, blocked, needsYou, inactive].some(rows => rows.length > blockCap)
    || (source.jobsLimited ?? jobs.length >= 100);
  return {
    ranAt: source.run.at,
    run: { ...source.run, ok: source.run.failures.length === 0 },
    blocks: { inProgress: recent(inProgress), completed: recent(completed), blocked: recent(blocked), needsYou: needsYou.slice(0, blockCap), inactive: recent(inactive) },
    numbers: { inProgress: inProgress.length, completed: completed.length, inactive: inactive.length, blocked: blocked.length, needsYou: needsYou.length, workingMembers: source.workingBotIds.length, teams: source.teams },
    limited,
  };
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]!));
const when = (time: string) => escapeHtml(new Date(time).toLocaleString('zh-CN'));

/**
 * Static shareable page: status text and numbers only. Commands, tool parameters, member questions,
 * credentials and any executable task content never enter this document. Free-form room
 * and member names are omitted as well. No scripts, links or external resources.
 */
export function statusBoardSharePage(view: StatusBoardSnapshot): string {
  const lines: string[] = [];
  const list = (items: string[]) => items.length ? '<ul>' + items.map(line => '<li>' + line + '</li>').join('') + '</ul>' : '<p class="empty">暂无</p>';
  lines.push('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>KTeam 团队指挥室</title><style>body{font:14px/1.8 -apple-system,"Segoe UI","PingFang SC",sans-serif;color:#33422b;max-width:640px;margin:32px auto;padding:0 20px}h1{font-size:20px}h2{font-size:15px;margin:28px 0 8px}ul{padding-left:20px;margin:0}li{margin:6px 0}.numbers{display:flex;flex-wrap:wrap;gap:12px;margin:20px 0}.numbers div{border:1px solid #dfe5d7;border-radius:10px;padding:10px 16px}.numbers b{display:block;font-size:20px}.numbers span{font-size:12px;color:#7a876f}.empty{color:#7a876f}time,.note,footer{color:#7a876f;font-size:12px}footer{margin-top:32px;border-top:1px solid #e8ece2;padding-top:12px}</style></head><body>');
  lines.push('<h1>KTeam 团队指挥室</h1><p>快照时间：<time>' + when(view.ranAt) + '</time></p>');
  if (view.run.failures.length) lines.push('<p class="note">生成快照时部分来源读取未完成：' + view.run.failures.map(failure => failure.source === 'teams' ? '团队' : '成员').join('、') + '，不能据此认为没有团队工作。</p>');
  if (view.limited) lines.push('<p class="note">记录较多，本页只保留每个分类的前 50 条。</p>');
  lines.push('<div class="numbers" aria-label="关键数字">' + [
    ['进行中的工作', view.numbers.inProgress], ['已交付', view.numbers.completed ?? '—'], ['其他状态', view.numbers.inactive ?? '—'], ['受阻或待核对', view.numbers.blocked], ['待处理', view.numbers.needsYou],
    ['正在工作的成员', view.numbers.workingMembers], ['团队', view.numbers.teams ?? '—'],
  ].map(([label, value]) => '<div><b>' + String(value) + '</b><span>' + String(label) + '</span></div>').join('') + '</div>');
  lines.push('<section><h2>进行中</h2>' + list(view.blocks.inProgress.map(item => escapeHtml(item.label))) + '</section>');
  if (view.blocks.completed) lines.push('<section><h2>已交付</h2>' + list(view.blocks.completed.map(item => escapeHtml(item.label))) + '</section>');
  lines.push('<section><h2>受阻</h2>' + list(view.blocks.blocked.map(item => escapeHtml(item.label))) + '</section>');
  lines.push('<section><h2>待处理</h2>' + list(view.blocks.needsYou.map(item => escapeHtml(item.label))) + '</section>');
  if (view.blocks.inactive) lines.push('<section><h2>其他状态</h2>' + list(view.blocks.inactive.map(item => escapeHtml(item.label))) + '</section>');
  lines.push('<footer><p>此快照只包含状态与数字，不包含工作内容和成员信息。</p></footer></body></html>');
  return lines.join('');
}
