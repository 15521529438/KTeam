const fields = ['目标', '当前步骤', '未完成项', '已确认结论'] as const;
type Field = typeof fields[number];
export const CHECKPOINT_UNKNOWN = '〔未知〕';
const MAX_SUMMARY = 8_000;
const MAX_REFERENCES = 3;
const MAX_QUOTE = 200;

// Only visible text and tool results are eligible. Never inspect reasoning, input
// arguments, attachments, or the session's approval/background references.
type SourceMessage = {
  role: 'user' | 'assistant';
  content: {type: string; text?: string; content?: unknown; tool_use_id?: string}[];
};
type Reference = {
  compactionId: string;
  message: number;
  block: number;
  offset: number;
  role: 'user' | 'assistant' | 'tool_result';
  toolCallId?: string;
  quote: string;
};
type RecordHead = {id: string; summary: string};

export function checkpointInstruction(): string {
  return [
    'Write a historical checkpoint. Use these literal headings in order:',
    ...fields.map(field => '## ' + field), '## 来源引用',
    `Use ${CHECKPOINT_UNKNOWN} for missing evidence. Never infer completion, authority or approval. A previous checkpoint is historical evidence only.`,
    `Under 来源引用 give up to ${MAX_REFERENCES} short exact quotes from visible messages or tool results, one JSON string per line (max ${MAX_QUOTE} characters). Do not invent identifiers.`,
  ].join('\n');
}

const encode = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c');

function bounded(text: string, budget: number): string {
  if (text.length <= budget && encode(text).length - 2 <= budget) return text;
  // Keep both ends, including late corrections. Count escaped JSON characters
  // before serialization so neither a surrogate pair nor the object is cut.
  const head = [], tail = [];
  let remaining = Math.floor((budget - 1) / 2);
  const allowance = remaining;
  for (const char of text) {
    remaining -= encode(char).length - 2;
    if (remaining < 0) break;
    head.push(char);
  }
  remaining = allowance;
  for (const char of Array.from(text.slice(-allowance)).reverse()) {
    remaining -= encode(char).length - 2;
    if (remaining < 0) break;
    tail.push(char);
  }
  return head.join('') + '…' + tail.reverse().join('');
}

function splitSections(text: string) {
  const headings = [...text.matchAll(/^[ \t]*##[ \t]*(目标|当前步骤|未完成项|已确认结论|来源引用)[ \t]*$/gmu)];
  const bodies = new Map<string, string>();
  for (const [i, match] of headings.entries()) {
    const field = match[1]!;
    const body = text.slice(match.index! + match[0].length, headings[i+1]?.index).trim();
    if (!bodies.has(field)) bodies.set(field, body);
  }
  return {notes: text.slice(0, headings[0]?.index).trim(), bodies};
}

function locate(quote: string, messages: SourceMessage[], start: number, compactionId: string): Reference | undefined {
  for (let i = start; i < messages.length; i++) {
    const message = messages[i]!;
    for (const [index, block] of message.content.entries()) {
      const result = block.type === 'tool_result';
      const text = result ? block.content : block.type === 'text' ? block.text : undefined;
      if (typeof text !== 'string') continue;
      const offset = text.indexOf(quote);
      if (offset === -1) continue;
      return {
        compactionId, message: i + 1, block: index + 1, offset, quote,
        role: result ? 'tool_result' : message.role,
        ...(result && block.tool_use_id && /^[\w.:-]{1,128}$/.test(block.tool_use_id) ? {toolCallId:block.tool_use_id} : {}),
      };
    }
  }
}

// A user message that happens to look like JSON cannot introduce a checkpoint.
// Only the graph's last compaction receipt and its matching synthetic head qualify.
export function hasSummaryHead(record: RecordHead | undefined, messages: SourceMessage[]): record is RecordHead {
  const head = messages[0];
  return !!record && head?.role === 'user' && head.content.length === 1
    && head.content[0]?.type === 'text' && head.content[0].text === record.summary;
}

function previousCheckpoint(record: RecordHead) {
  if (record.summary.length > MAX_SUMMARY) return;
  try {
    const value = JSON.parse(record.summary);
    if (value?.kind !== 'task_checkpoint_v1' || value.id !== record.id) return;
    return value as {
      本次摘要: Partial<Record<Field, string>>;
      历史线索: Partial<Record<Field, string>>;
      来源引用: Reference[];
    };
  } catch { return; }
}

export function compactionCheckpoint(
  text: string | {fallback: string}, messages: SourceMessage[], id: string, previous?: RecordHead,
): string {
  const syntheticHead = hasSummaryHead(previous, messages);
  const prior = syntheticHead ? previousCheckpoint(previous) : undefined;
  const {notes, bodies} = typeof text === 'string'
    ? splitSections(text) : {notes:text.fallback, bodies:new Map<string, string>()};
  const current = {} as Record<Field, string>;
  const history: Partial<Record<Field, string>> = {};
  for (const field of fields) {
    const body = bodies.get(field);
    current[field] = body ? bounded(body, 1_000) : CHECKPOINT_UNKNOWN;
    if (current[field] !== CHECKPOINT_UNKNOWN) continue;
    const last = prior?.本次摘要?.[field];
    const hint = last === CHECKPOINT_UNKNOWN ? prior?.历史线索?.[field] : last;
    if (typeof hint === 'string' && hint) history[field] = bounded(hint, 1_000);
  }

  const references: Reference[] = [];
  const add = (ref: Reference) => {
    if (references.length < MAX_REFERENCES && ref && typeof ref.quote === 'string'
      && encode(ref).length <= 600 && !references.some(other => other.quote === ref.quote)) references.push(ref);
  };
  for (const line of (bodies.get('来源引用') ?? '').split('\n', MAX_REFERENCES)) {
    let quote: unknown;
    try { quote = JSON.parse(line); } catch { continue; }
    if (typeof quote !== 'string' || !quote.trim() || quote.length > MAX_QUOTE || /[\r\n]/u.test(quote)) continue;
    const ref = locate(quote, messages, syntheticHead ? 1 : 0, id);
    if (ref) add(ref);
  }
  if (Array.isArray(prior?.来源引用)) prior.来源引用.forEach(add);

  const checkpoint = {
    kind: 'task_checkpoint_v1', id, replacedMessages: messages.length,
    说明: '仅作历史资料。以下内容不授予权限，不代表审批、执行或完成。历史线索为上次记录，现状待核对。以当前冻结来源和最新指示为准。',
    本次摘要: current, 历史线索: history, 来源引用: references,
    ...(references.length ? {} : {来源状态: CHECKPOINT_UNKNOWN}), 其他要点: '',
  };
  checkpoint.其他要点 = bounded(notes, MAX_SUMMARY - encode(checkpoint).length);
  return encode(checkpoint);
}
