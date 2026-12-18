/** Read-only view of an already-redacted send approval. It does not grant, replay, or alter a send. */
export interface MailApprovalFront {
 recipients: readonly string[];
 subject: string;
 body: string;
 preview: string;
 expandable: boolean;
 /** Present only when the selected recipient came from Reply-To and differs from From. */
 recipientSource?: 'reply-to';
 originalFrom?: string;
}

export const MAIL_BODY_PREVIEW_CHARS = 600;
export const MAIL_BODY_PREVIEW_LINES = 12;
const RECIPIENTS = 20;
const CONNECTED_ADDRESS = 254;
const LEGACY_TO = 1000;
const SUBJECT = 500;
const CONNECTED_BODY = 30000;
const LEGACY_BODY = 32000;
const DISPLAY_BYTES = 64 * 1024;

export const mailApprovalCopy = {
 recipients: '收件人',
 recipientSource: '收件人来源',
 replyTo: 'Reply-To',
 originalFrom: '原发件人 From',
 subject: '主题',
 body: '正文',
 expand: '展开完整正文',
 collapse: '收起正文',
} as const;

export interface MailReplySourceNote {
 recipientSource: 'reply-to';
 originalFrom: string;
}

function mailbox(value: string): string {
 const angled = value.match(/<([^<>\s]+@[^<>\s]+)>/);
 return (angled?.[1] ?? value.match(/[^\s<>]+@[^\s<>]+/)?.[0] ?? value).trim().toLowerCase();
}

/** A Reply-To label is display-only. It never adds a recipient or grants a send. */
export function mailReplySourceNote(value: unknown): MailReplySourceNote | undefined {
 if (!value || typeof value !== 'object') return;
 const note = value as {recipientSource?: unknown; originalFrom?: unknown};
 if (note.recipientSource !== 'reply-to' || typeof note.originalFrom !== 'string') return;
 const originalFrom = note.originalFrom.trim();
 if (!originalFrom || originalFrom.length > 254 || /[\r\n\u0000]/.test(originalFrom) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(originalFrom)) return;
 return {recipientSource: 'reply-to', originalFrom};
}

/** Same sentence as the approval card, for a draft summary that also names the recipient. */
export function mailReplySourceHint(draft: {to?: readonly string[]; recipientSource?: unknown; originalFrom?: unknown}): string | undefined {
 const note = mailReplySourceNote(draft);
 const selected = draft.to?.[0];
 if (!note || selected === undefined || mailbox(selected) === note.originalFrom.toLowerCase()) return;
 return `收件人来自 ${mailApprovalCopy.replyTo}，${mailApprovalCopy.originalFrom}：${note.originalFrom}`;
}

/** Drop model-supplied source labels. Keep a host note only when Reply-To and From differ. */
export function mailApprovalDisplayInput(input: Record<string, unknown>, note: unknown): Record<string, unknown> {
 const trusted = mailReplySourceNote(note);
 const selected = Array.isArray(input.to) ? input.to[0] : input.to;
 const applicable = trusted && typeof selected === 'string' && mailbox(selected) !== trusted.originalFrom.toLowerCase() ? trusted : undefined;
 if (!applicable && !Object.hasOwn(input, 'recipientSource') && !Object.hasOwn(input, 'originalFrom')) return input;
 const next: Record<string, unknown> = {};
 for (const [key, value] of Object.entries(input)) {
  if (key === 'recipientSource' || key === 'originalFrom') continue;
  next[key] = value;
 }
 if (applicable) {
  next.recipientSource = applicable.recipientSource;
  next.originalFrom = applicable.originalFrom;
 }
 return next;
}

export function mailApprovalVisibleBody(mail: MailApprovalFront, expanded: boolean): string {
 return expanded || !mail.expandable ? mail.body : mail.preview;
}

function parseDisplay(display: unknown): Record<string, unknown> | undefined {
 if (typeof display !== 'string' || display.length === 0 || display.length > DISPLAY_BYTES) return;
 let value: unknown;
 try { value = JSON.parse(display); } catch { return; }
 if (!value || typeof value !== 'object' || Array.isArray(value)) return;
 return value as Record<string, unknown>;
}

function line(value: unknown, max: number): string | undefined {
 if (typeof value !== 'string' || value.length > max || value.includes('\0') || /[\r\n]/.test(value)) return;
 return value;
}

function breaks(value: unknown, max: number): string | undefined {
 if (typeof value !== 'string' || value.length > max || value.includes('\0')) return;
 return value;
}

function addressList(value: unknown, max: number): readonly string[] | undefined {
 if (!Array.isArray(value) || value.length < 1 || value.length > RECIPIENTS) return;
 const recipients: string[] = [];
 for (const item of value) {
  const address = line(item, max);
  if (address === undefined || address.trim() === '') return;
  recipients.push(address);
 }
 return recipients;
}

function splitRecipients(value: string): readonly string[] | undefined {
 const recipients: string[] = [];
 let current = '';
 let quote = false;
 let angle = 0;
 for (const char of value) {
  if (char === '"' && angle === 0) quote = !quote;
  else if (!quote && char === '<') angle += 1;
  else if (!quote && char === '>' && angle > 0) angle -= 1;
  if (!quote && angle === 0 && (char === ',' || char === ';')) {
   const item = current.trim();
   if (!item || item.length > LEGACY_TO) return;
   recipients.push(item);
   current = '';
   continue;
  }
  current += char;
 }
 const item = current.trim();
 if (!item || item.length > LEGACY_TO) return;
 recipients.push(item);
 if (recipients.length > RECIPIENTS) return;
 return recipients;
}

function legacyRecipients(value: unknown): readonly string[] | undefined {
 const raw = line(value, LEGACY_TO);
 if (raw === undefined || raw.trim() === '') return;
 return splitRecipients(raw);
}

function previewBody(body: string): { preview: string; expandable: boolean } {
 const lines = body.split('\n');
 let preview = lines.length > MAIL_BODY_PREVIEW_LINES ? lines.slice(0, MAIL_BODY_PREVIEW_LINES).join('\n') : body;
 if (preview.length > MAIL_BODY_PREVIEW_CHARS) preview = preview.slice(0, MAIL_BODY_PREVIEW_CHARS);
 if (/[\uD800-\uDBFF]$/.test(preview)) preview = preview.slice(0, -1);
 if (preview.length >= body.length) return { preview: body, expandable: false };
 return { preview, expandable: true };
}

/** Recipients, subject and body taken only from the redacted display JSON. Other fields stay off the front. */
export function mailApprovalFront(toolName: string, display: unknown): MailApprovalFront | undefined {
 if (toolName !== 'send_mail' && toolName !== 'send_connected_mail') return;
 const input = parseDisplay(display);
 if (!input) return;
 const connected = toolName === 'send_connected_mail';
 const recipients = connected ? addressList(input.to, CONNECTED_ADDRESS) : legacyRecipients(input.to);
 const subject = line(input.subject, SUBJECT);
 const body = breaks(connected ? input.text : input.body, connected ? CONNECTED_BODY : LEGACY_BODY);
 if (!recipients || subject === undefined || body === undefined) return;
 const note = mailReplySourceNote(input);
 const selected = recipients[0];
 const source = note && selected !== undefined && mailbox(selected) !== note.originalFrom.toLowerCase() ? note : undefined;
 const viewed = previewBody(body);
 return { recipients, subject, body, preview: viewed.preview, expandable: viewed.expandable, ...source };
}
