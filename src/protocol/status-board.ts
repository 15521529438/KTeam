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
  /** A confirmed group handoff. The underlying conversation and action target stay unchanged. */
  sourceRoomId?: string;
  sourceRoomTitle?: string;
}
export interface StatusBoardWorkItem extends StatusBoardItem { jobId: string; state: string; createdAt?: string }
export interface StatusBoardBlockedItem extends StatusBoardItem { jobId: string; state: string; reason?: string }
export interface StatusBoardNeedsItem extends StatusBoardItem { kind: 'approval' | 'question' | 'proposal' | 'creation'; title?: string; expiresAt?: number }
export interface StatusBoardNumbers { inProgress: number; blocked: number; needsYou: number; workingMembers: number; teams: number | null }
export interface StatusBoardSnapshot {
  ranAt: string;
  run: StatusBoardRun;
  blocks: { inProgress: StatusBoardWorkItem[]; blocked: StatusBoardBlockedItem[]; needsYou: StatusBoardNeedsItem[] };
  numbers: StatusBoardNumbers;
  limited: boolean;
  /** Scoped lookup keys only. Authorized exchange details are read on demand. */
  origins?: { roomId: string; originIds: string[] }[];
}

export interface StatusBoardSource {
  jobs: any[];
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

/** Group the canonical records into the four board blocks. Item titles stay out of the shareable page. */
export function statusBoardSnapshot(source: StatusBoardSource): StatusBoardSnapshot {
  const jobs = source.jobs.filter(job => job && typeof job.id === 'string' && typeof job.roomId === 'string');
  const at=Date.parse(source.run.at);
  const current=(item:any)=>(!item.status||item.status==='pending')&&(!Number.isFinite(item.expiresAt)||item.expiresAt>at);
  const approvals=source.approvals.filter(current);
  const questions=source.questions.filter(current);
  const awaiting=new Set([...approvals,...questions].flatMap(attentionJobIds));
  const inProgress: StatusBoardWorkItem[] = [];
  const blocked: StatusBoardBlockedItem[] = [];
  for (const job of jobs) {
    if(awaiting.has(job.id))continue;
    const base = { roomId: job.roomId, roomTitle: source.rooms[job.roomId], jobId: job.id, state: String(job.state), label: workLabels[String(job.state)] ?? String(job.state), ...member(source, job.activeBotId, job.id, job.roomId) };
    if (activeStates.has(String(job.state))) inProgress.push({ ...base, createdAt: typeof job.createdAt === 'string' ? job.createdAt : undefined });
    else if (blockedStates.has(String(job.state))) blocked.push({ ...base, reason: typeof job.reason === 'string' && job.reason ? job.reason.slice(0, 200) : undefined });
    else if (job.state === 'delivered' && job.needsReview === true) blocked.push({ ...base, state: 'needs_review', label: '交付有未完成项，需核对' });
  }
  const needsYou: StatusBoardNeedsItem[] = [
    ...approvals.map((item: any) => ({ kind: 'approval' as const, roomId: String(item.roomId ?? ''), roomTitle: source.rooms[String(item.roomId ?? '')], label: needsLabels.approval, title: toolApprovalSummary(String(item.toolName ?? ''), String(item.display ?? '')).summary, ...member(source, item.botId, item.jobId, item.sourceRoomId ?? item.roomId), expiresAt: Number.isFinite(item.expiresAt) ? Number(item.expiresAt) : undefined })),
    ...questions.map((item: any) => ({ kind: 'question' as const, roomId: String(item.roomId ?? ''), roomTitle: source.rooms[String(item.roomId ?? '')] ?? (typeof item.sourceRoomTitle === 'string' ? item.sourceRoomTitle : undefined), label: needsLabels.question, title: typeof item.question === 'string' ? item.question.slice(0, 120) : undefined, ...member(source, item.botId, item.jobId, item.sourceRoomId ?? item.roomId), expiresAt: Number.isFinite(item.expiresAt) ? Number(item.expiresAt) : undefined })),
    ...source.proposals.map((item: any) => ({ kind: 'proposal' as const, roomId: String(item.roomId ?? ''), roomTitle: source.rooms[String(item.roomId ?? '')], label: needsLabels.proposal, title: typeof item.title === 'string' ? item.title.slice(0, 120) : undefined, ...member(source, item.botId), expiresAt: Number.isFinite(item.expiresAt) ? Number(item.expiresAt) : undefined })),
    ...source.creations.map((item: any) => ({ kind: 'creation' as const, roomId: String(item.roomId ?? ''), roomTitle: source.rooms[String(item.roomId ?? '')], label: needsLabels.creation, title: typeof item.title === 'string' ? item.title.slice(0, 120) : undefined, ...member(source, item.botId) })),
  ];
  const limited = inProgress.length > blockCap || blocked.length > blockCap || needsYou.length > blockCap || jobs.length >= 100;
  return {
    ranAt: source.run.at,
    run: { ...source.run, ok: source.run.failures.length === 0 },
    blocks: { inProgress: inProgress.slice(0, blockCap), blocked: blocked.slice(0, blockCap), needsYou: needsYou.slice(0, blockCap) },
    numbers: { inProgress: inProgress.length, blocked: blocked.length, needsYou: needsYou.length, workingMembers: source.workingBotIds.length, teams: source.teams },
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
    ['进行中的工作', view.numbers.inProgress], ['受阻或待核对', view.numbers.blocked], ['待处理', view.numbers.needsYou],
    ['正在工作的成员', view.numbers.workingMembers], ['团队', view.numbers.teams ?? '—'],
  ].map(([label, value]) => '<div><b>' + String(value) + '</b><span>' + String(label) + '</span></div>').join('') + '</div>');
  lines.push('<section><h2>进行中</h2>' + list(view.blocks.inProgress.map(item => escapeHtml(item.label))) + '</section>');
  lines.push('<section><h2>受阻</h2>' + list(view.blocks.blocked.map(item => escapeHtml(item.label))) + '</section>');
  lines.push('<section><h2>待处理</h2>' + list(view.blocks.needsYou.map(item => escapeHtml(item.label))) + '</section>');
  lines.push('<footer><p>此页面是 KTeam 团队指挥室的静态快照，仅包含状态与数字；不包含命令、密钥、凭证或可执行任务，也不会向任何机器同步内容。</p></footer></body></html>');
  return lines.join('');
}
