import {z} from 'zod';

export const imessageReadTools = ['imessage_conversations', 'imessage_messages'] as const;
export const isIMessageTool = (name: unknown) =>
  name === 'send_imessage' || (typeof name === 'string' && (imessageReadTools as readonly string[]).includes(name));

export const imessageErrors = {
  imessage_unsupported: '此连接器只在可使用本机「信息」的 Mac 上可用。Windows 以及无法使用本机「信息」的 Mac 不能连接。',
  imessage_not_signed_in: '请先在 Mac 的「信息」中登录 iMessage，然后再连接。',
  imessage_database_missing: '找不到这台 Mac 的「信息」记录。请打开「信息」，确认 iMessage 已登录，等待同步后重试。',
  imessage_permission_required: '无法读取本机「信息」。请在「完全磁盘访问权限」中开启 KTeam，按系统提示重新打开应用后重试。',
  imessage_automation_required: '请在「自动化」中允许 KTeam 控制「信息」后重试。KTeam 不会自动重发消息。',
  imessage_disconnected: 'iMessage 尚未连接，或当前私聊的授权已失效。',
  imessage_busy: '已有一项 iMessage 操作正在处理。',
  imessage_changed: '连接或会话已变化，请重新读取后再提交。',
  imessage_invalid: 'iMessage 请求的收件人或正文无效。',
  imessage_unknown_recipient: '这个收件人不在你可访问的 iMessage 会话里。',
  imessage_send_rejected: '「信息」没有接受这条消息。',
  imessage_send_unknown: '发送结果未知。请先在「信息」中核对这则消息，KTeam 不会自动重发。',
  imessage_unavailable: '本机「信息」暂时无法读取。',
  imessage_denied: '当前没有这项 iMessage 操作的授权。',
} as const;
export type IMessageCode = keyof typeof imessageErrors;
export function imessageCode(error: unknown): IMessageCode {
  const coded = (error as {code?: string} | null)?.code;
  const message = error instanceof Error ? error.message : '';
  const code = coded ?? message;
  return code && Object.hasOwn(imessageErrors, code) ? code as IMessageCode : 'imessage_unavailable';
}

export type IMessageUnavailable = 'windows' | 'mac-without-messages' | 'other';
export function imessageAvailability(platform: string, localMessages: boolean):
  {supported: true} | {supported: false; reason: IMessageUnavailable} {
  if (platform === 'win32') return {supported: false, reason: 'windows'};
  if (platform !== 'darwin') return {supported: false, reason: 'other'};
  if (!localMessages) return {supported: false, reason: 'mac-without-messages'};
  return {supported: true};
}

const scopeId = z.string().min(1).max(256).refine(value => value === value.trim());
export const memberScope = z.object({botId: scopeId, roomId: scopeId}).strict();
export type Scope = z.infer<typeof memberScope>;

const plain = (value: string) => value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value) && !value.startsWith('-');
export const recipientSchema = z.string().min(1).max(256).refine(plain);
export const messageTextSchema = z.string().min(1).max(8000).refine(text => text.trim().length > 0 && !text.includes('\0'));
export const chatIdSchema = z.string().min(1).max(300).refine(plain);

const revision = z.string().uuid();
const permissions = z.object({read: z.boolean(), send: z.boolean()}).strict();
export type IMessagePermissions = z.infer<typeof permissions>;
const enabled = permissions.refine(value => value.read || value.send);
export const grantSchema = z.object({version: z.literal(1), revision, scope: memberScope, permissions: enabled}).strict();

// Only a previously stored v1 connection can imply both permissions. The
// control and bridge protocols always require an explicit choice.
export const connectionSchema = z.discriminatedUnion('version', [
  z.object({version: z.literal(1), revision, scope: memberScope.nullable()}).strict(),
  z.object({version: z.literal(2), revision, scope: memberScope.nullable(), permissions}).strict()
    .refine(value => !!value.scope === (value.permissions.read || value.permissions.send)),
]).transform(value => value.version === 2 ? value : {
  ...value, version: 2 as const, permissions: {read: !!value.scope, send: !!value.scope},
});
export type Connection = z.infer<typeof connectionSchema>;

export const sendCommandSchema = z.object({
  action: z.literal('send'),
  requestId: z.string().uuid(),
  recipient: recipientSchema,
  text: messageTextSchema,
}).strict();
export const commandSchema = z.discriminatedUnion('action', [
  z.object({action: z.literal('conversations')}).strict(),
  z.object({action: z.literal('messages'), chatId: chatIdSchema}).strict(),
  sendCommandSchema,
]);
export type IMessageCommand = z.infer<typeof commandSchema>;

export function allowsIMessage(permissions: IMessagePermissions, action: IMessageCommand['action']) {
  return action === 'send' ? permissions.send : permissions.read;
}

export const controlSchema = z.union([
  z.object({action: z.literal('connect')}).strict(),
  z.object({action: z.literal('check'), revision}).strict(),
  z.object({action: z.literal('disconnect'), revision}).strict(),
  z.object({action: z.literal('scope'), revision, scope: memberScope, permissions: enabled}).strict(),
  z.object({action: z.literal('scope'), revision, scope: z.null()}).strict(),
]);

export interface Conversation {
  chatId: string;
  title: string;
  handles: string[];
  service: 'iMessage';
  lastAt?: string;
}
export interface ChatMessage {
  id: string;
  text: string | null;
  textUnavailable: boolean;
  truncated: boolean;
  at: string | null;
  fromMe: boolean;
  sender: string;
}
export type SendOutcome =
  | {status: 'accepted'}
  | {status: 'rejected'; code: 'imessage_send_rejected' | 'imessage_automation_required' | 'imessage_not_signed_in' | 'imessage_unavailable'}
  | {status: 'unknown'};

export interface IMessageBridge {
  availability: {supported: true} | {supported: false; reason: IMessageUnavailable};
  account(signal?: AbortSignal): Promise<'signed-in' | 'signed-out'>;
  conversations(limit: number, signal?: AbortSignal): Promise<Conversation[]>;
  messages(chatId: string, limit: number, signal?: AbortSignal): Promise<ChatMessage[]>;
  recipient(handle: string, signal?: AbortSignal): Promise<boolean>;
  send(recipient: string, text: string, signal?: AbortSignal): Promise<SendOutcome>;
}

export interface IMessageView {
  supported: boolean;
  reason?: IMessageUnavailable;
  phase: 'unsupported' | 'disconnected' | 'connected';
  revision: string | null;
  scope: Scope | null;
  permissions: IMessagePermissions;
}

function appleNumber(date: unknown): number | undefined {
  if (typeof date === 'bigint' || (typeof date === 'string' && /^-?\d+(?:\.\d+)?$/.test(date))) {
    const value = Number(date);
    return Number.isFinite(value) ? value : undefined;
  }
  return typeof date === 'number' && Number.isFinite(date) ? date : undefined;
}
export function appleDateToIso(date: unknown): string | undefined {
  const value = appleNumber(date);
  if (value === undefined) return;
  const seconds = Math.abs(value) > 1e12 ? value / 1e9 : value;
  const unixMs = Math.round((seconds + 978307200) * 1000);
  if (!Number.isFinite(unixMs)) return;
  const parsed = new Date(unixMs);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}
