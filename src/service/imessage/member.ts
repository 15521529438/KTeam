import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {KTeamError} from '../../errors.js';
import {imessageSendTool} from '../../protocol/imessage-approval.js';
import {
  allowsIMessage, commandSchema, grantSchema, imessageCode, imessageErrors,
  type IMessageCommand, type Scope,
} from './contract.js';

const exchangeSchema = z.discriminatedUnion('action', [
  z.object({version: z.literal(1), action: z.literal('poll'), grant: grantSchema.nullable()}).strict(),
  z.object({version: z.literal(1), action: z.literal('finish'), id: z.string().uuid(),
    result: z.union([
      z.object({ok: z.literal(true), value: z.unknown()}).strict(),
      z.object({ok: z.literal(false), code: z.string()}).strict(),
    ]),
  }).strict(),
]);
type Grant = z.infer<typeof grantSchema>;
type Pending = {
  id: string;
  revision: string;
  scope: Scope;
  command: IMessageCommand;
  delivered: boolean;
  finish(error?: KTeamError, value?: unknown): void;
};

export class IMessageMember {
  private grant?: Grant;
  private seen = 0;
  private pending?: Pending;
  close() {
    this.grant = undefined;
    const pending = this.pending;
    pending?.finish(this.lost(pending));
  }
  private lost(pending: Pending) {
    return new KTeamError(pending.delivered && pending.command.action === 'send' ? 'imessage_send_unknown' : 'imessage_unavailable');
  }
  private current(scope: Scope) {
    const grant = this.grant;
    return Date.now() - this.seen < 5000 && grant?.scope?.roomId === scope.roomId && grant.scope.botId === scope.botId ? grant : undefined;
  }
  private allowed(scope: Scope, revision: string, action: IMessageCommand['action']) {
    const grant = this.current(scope);
    return grant?.revision === revision && allowsIMessage(grant.permissions, action);
  }
  exchange(raw: unknown) {
    const parsed = exchangeSchema.safeParse(raw);
    if (!parsed.success) {
      if ((raw as {action?: unknown} | null)?.action === 'poll') this.close();
      throw new KTeamError('imessage_invalid');
    }
    const input = parsed.data;
    if (input.action === 'poll') {
      this.grant = input.grant ?? undefined;
      this.seen = Date.now();
      const pending = this.pending;
      if (pending && !this.allowed(pending.scope, pending.revision, pending.command.action)) pending.finish(this.lost(pending));
      const next = this.pending;
      if (!next || next.delivered) return {};
      next.delivered = true;
      return {request: {id: next.id, revision: next.revision, scope: next.scope, command: next.command}};
    }
    const pending = this.pending;
    if (!pending || !pending.delivered || pending.id !== input.id) throw new KTeamError('imessage_denied');
    if (!this.allowed(pending.scope, pending.revision, pending.command.action)) pending.finish(this.lost(pending));
    else if (!input.result.ok) pending.finish(new KTeamError(imessageCode({code: input.result.code})));
    else pending.finish(undefined, input.result.value);
    return {};
  }
  tools(scope: Scope, signal: AbortSignal, guard: () => Promise<void>) {
    const grant = this.current(scope);
    if (!grant) return [];
    let blocked = false;
    const recipient = grant.permissions.read ? '会话列表里的 handle 原文' : '用户明确提供的 handle 原文。没有读取权限，不能搜索会话或猜测收件人';
    const descriptions: Record<IMessageCommand['action'], string> = {
      conversations: '读取用户已连接的本机 iMessage 最近会话，只含会话名和对方标识。内容只用于当前私聊。',
      messages: '读取一个本机 iMessage 会话的最近消息。chatId 使用会话列表里的原文。内容只用于当前私聊。',
      send: `向一个已出现在本机 iMessage 会话中的收件人发送一条消息。recipient 必须是${recipient}。text 是将要送出的完整正文。每次发送都会在审批卡正面显示收件人和完整正文，批准只对这一次有效。requestId 使用新的 UUID。结果未知时停止并请用户核对「信息」，不要更换 requestId 或改写正文后自动重发。`,
    };
    return commandSchema.options.filter(schema => allowsIMessage(grant.permissions, schema.shape.action.value)).map(schema => {
      const action = schema.shape.action.value;
      const send = action === 'send';
      return {
        permission: send ? 'write' as const : 'safe' as const,
        definition: {
          name: send ? imessageSendTool : 'imessage_' + action,
          description: descriptions[action],
          inputSchema: (() => {
            const json = z.toJSONSchema(schema) as {properties?: Record<string, unknown>; required?: string[]};
            const {action: _action, ...properties} = json.properties ?? {};
            return {type: 'object', additionalProperties: false, properties, required: (json.required ?? []).filter(name => name !== 'action')};
          })(),
        },
        execute: async (input: Record<string, unknown>) => {
          const parsed = schema.safeParse({...input, action});
          if (!parsed.success) return this.error('imessage_invalid');
          if (send && blocked) return this.error('imessage_send_unknown');
          try {
            await guard();
            signal.throwIfAborted();
            if (!this.allowed(scope, grant.revision, action)) throw new KTeamError('imessage_disconnected');
            if (this.pending) throw new KTeamError('imessage_busy');
            const value = await this.enqueue(grant, scope, parsed.data, signal, guard);
            if (!send && !this.allowed(scope, grant.revision, action)) throw new KTeamError('imessage_disconnected');
            return JSON.stringify({ok: true, value});
          } catch (error) {
            const code = imessageCode(error);
            if (send && code === 'imessage_send_unknown') blocked = true;
            return this.error(code);
          }
        },
      };
    });
  }
  private enqueue(grant: Grant, scope: Scope, command: IMessageCommand, signal: AbortSignal, guard: () => Promise<void>) {
    const id = randomUUID();
    return new Promise<unknown>((resolve, reject) => {
      const pending: Pending = {
        id, revision: grant.revision, scope, command, delivered: false,
        finish: (error, value) => {
          if (this.pending !== pending) return;
          this.pending = undefined;
          clearTimeout(timer);
          signal.removeEventListener('abort', abort);
          if (error) reject(error);
          else resolve(value);
        },
      };
      const abort = () => pending.finish(this.lost(pending));
      const timer = setTimeout(abort, command.action === 'send' ? 90000 : 20000);
      timer.unref?.();
      this.pending = pending;
      signal.addEventListener('abort', abort, {once: true});
      void guard().catch(error => pending.finish(error instanceof KTeamError ? error : new KTeamError('imessage_disconnected')));
      if (signal.aborted) abort();
    });
  }
  private error(code: keyof typeof imessageErrors) {
    return JSON.stringify({ok: false, code, message: imessageErrors[code]});
  }
}
