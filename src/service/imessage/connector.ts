import {createHash, randomUUID} from 'node:crypto';
import {lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {z} from 'zod';
import {KTeamError} from '../../errors.js';
import {
  connectionSchema, controlSchema, sendCommandSchema,
  type Connection, type IMessageBridge, type IMessageCommand, type IMessageView, type Scope,
} from './contract.js';
const storedReceipt = z.object({
  requestId: z.string().uuid(),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  status: z.enum(['pending', 'accepted', 'rejected', 'unknown']),
}).strict();
const receiptFile = z.object({version: z.literal(1), receipts: z.array(storedReceipt).max(200)}).strict();
type Receipt = z.infer<typeof storedReceipt>;

export class IMessageStore {
  private readonly directory: string;
  constructor(root: string) {
    this.directory = join(root, 'imessage');
    this.recoverPending();
  }
  private recoverPending() {
    const value = this.read('sends.json');
    if (value === undefined) return;
    const parsed = receiptFile.safeParse(value);
    if (!parsed.success || !parsed.data.receipts.some(receipt => receipt.status === 'pending')) return;
    this.saveReceipts(parsed.data.receipts.map(receipt => receipt.status === 'pending' ? {...receipt, status: 'unknown' as const} : receipt));
  }
  private file(name: string) {return join(this.directory, name);}
  private assertSafe(path: string, kind: 'dir' | 'file') {
    const stat = lstatSync(path, {throwIfNoEntry: false});
    if (!stat) return;
    if (stat.isSymbolicLink()) throw new KTeamError('imessage_unavailable');
    if (kind === 'dir' ? !stat.isDirectory() : !stat.isFile()) throw new KTeamError('imessage_unavailable');
  }
  private read(name: string): unknown {
    const path = this.file(name);
    this.assertSafe(this.directory, 'dir');
    this.assertSafe(path, 'file');
    if (!lstatSync(path, {throwIfNoEntry: false})) return undefined;
    return JSON.parse(readFileSync(path, 'utf8'));
  }
  private write(name: string, value: object | undefined) {
    const path = this.file(name);
    this.assertSafe(this.directory, 'dir');
    this.assertSafe(path, 'file');
    if (!value) {rmSync(path, {force: true}); return;}
    mkdirSync(this.directory, {recursive: true, mode: 0o700});
    const temporary = path + '.' + randomUUID();
    try {
      writeFileSync(temporary, JSON.stringify(value), {flag: 'wx', mode: 0o600});
      renameSync(temporary, path);
    } finally {rmSync(temporary, {force: true});}
  }
  loadConnection(): Connection | undefined {
    const value = this.read('connection.json');
    if (value === undefined) return;
    const parsed = connectionSchema.safeParse(value);
    if (!parsed.success) throw new KTeamError('imessage_unavailable');
    return parsed.data;
  }
  saveConnection(value: Connection | undefined) {this.write('connection.json', value);}
  loadReceipts(): Receipt[] {
    const value = this.read('sends.json');
    if (value === undefined) return [];
    const parsed = receiptFile.safeParse(value);
    if (!parsed.success) throw new KTeamError('imessage_unavailable');
    return parsed.data.receipts;
  }
  saveReceipts(receipts: Receipt[]) {
    const unknown = receipts.filter(receipt => receipt.status === 'unknown');
    const rest = receipts.filter(receipt => receipt.status !== 'unknown').slice(-80);
    this.write('sends.json', {version: 1, receipts: [...unknown, ...rest].slice(-160)});
  }
}

const hashOf = (recipient: string, text: string) =>
  createHash('sha256').update(JSON.stringify([recipient, text])).digest('hex');

export class IMessageConnector {
  readonly supported: boolean;
  private active?: AbortController;
  constructor(private readonly bridge: IMessageBridge, private readonly store: IMessageStore) {
    this.supported = bridge.availability.supported;
  }
  private requireSupported() {
    if (!this.supported) throw new KTeamError('imessage_unsupported');
  }
  private operation<T>(run: (signal: AbortSignal) => Promise<T>) {
    if (this.active) throw new KTeamError('imessage_busy');
    const controller = new AbortController();
    this.active = controller;
    return run(controller.signal).finally(() => {if (this.active === controller) this.active = undefined;});
  }
  cancel() {this.active?.abort();}
  view(): IMessageView {
    const availability = this.bridge.availability;
    if (!availability.supported) return {supported: false, reason: availability.reason, phase: 'unsupported', revision: null, scope: null};
    const connection = this.store.loadConnection();
    return {
      supported: true,
      phase: connection ? 'connected' : 'disconnected',
      revision: connection?.revision ?? null,
      scope: connection?.scope ?? null,
    };
  }
  private current(revision: string) {
    const connection = this.store.loadConnection();
    if (!connection || connection.revision !== revision) throw new KTeamError('imessage_changed');
    return connection;
  }
  async control(raw: unknown, source: 'user' | 'agent') {
    this.requireSupported();
    if (source !== 'user') throw new KTeamError('imessage_denied');
    const parsed = controlSchema.safeParse(raw);
    if (!parsed.success) throw new KTeamError('imessage_invalid');
    const input = parsed.data;
    if (input.action === 'connect') {
      if (this.store.loadConnection()) throw new KTeamError('imessage_busy');
      return this.operation(async signal => {
        const account = await this.bridge.account(signal);
        signal.throwIfAborted();
        if (account !== 'signed-in') throw new KTeamError('imessage_not_signed_in');
        await this.bridge.conversations(1, signal);
        signal.throwIfAborted();
        if (this.store.loadConnection()) throw new KTeamError('imessage_changed');
        this.store.saveConnection({version: 1, revision: randomUUID(), scope: null});
        return this.view();
      });
    }
    if (input.action === 'disconnect') {
      this.current(input.revision);
      this.cancel();
      this.store.saveConnection(undefined);
      return this.view();
    }
    if (input.action === 'scope') {
      const connection = this.current(input.revision);
      this.store.saveConnection({...connection, scope: input.scope, revision: randomUUID()});
      return this.view();
    }
    return this.operation(async signal => {
      this.current(input.revision);
      if (input.action === 'conversations') return {conversations: await this.bridge.conversations(40, signal)};
      return {messages: await this.bridge.messages(input.chatId, 50, signal)};
    });
  }
  private scoped(scope: Scope, revision: string) {
    const connection = this.store.loadConnection();
    if (!connection || connection.revision !== revision || connection.scope?.botId !== scope.botId ||
      connection.scope.roomId !== scope.roomId) throw new KTeamError('imessage_disconnected');
    return connection;
  }
  async readForMember(scope: Scope, revision: string, command: IMessageCommand, signal: AbortSignal) {
    this.requireSupported();
    if (command.action === 'send') throw new KTeamError('imessage_denied');
    return this.operation(async local => {
      const combined = AbortSignal.any([local, signal]);
      this.scoped(scope, revision);
      combined.throwIfAborted();
      const value = command.action === 'conversations'
        ? await this.bridge.conversations(40, combined)
        : await this.bridge.messages(command.chatId, 50, combined);
      this.scoped(scope, revision);
      return value;
    });
  }
  async deliver(scope: Scope, revision: string, raw: unknown, signal: AbortSignal) {
    this.requireSupported();
    const parsed = sendCommandSchema.safeParse(raw);
    if (!parsed.success) throw new KTeamError('imessage_invalid');
    const input = parsed.data;
    const hash = hashOf(input.recipient, input.text);
    return this.operation(async local => {
      const combined = AbortSignal.any([local, signal]);
      this.scoped(scope, revision);
      combined.throwIfAborted();
      if (!await this.bridge.recipient(input.recipient, combined)) throw new KTeamError('imessage_unknown_recipient');
      this.scoped(scope, revision);
      const receipts = this.store.loadReceipts();
      const same = receipts.find(receipt => receipt.requestId === input.requestId);
      if (same && same.hash !== hash) throw new KTeamError('imessage_changed');
      if (same?.status === 'accepted') return {ok: true as const, status: 'accepted' as const, recipient: input.recipient};
      if (same?.status === 'rejected') throw new KTeamError('imessage_send_rejected');
      if (same?.status === 'unknown' || same?.status === 'pending') throw new KTeamError('imessage_send_unknown');
      if (receipts.some(receipt => receipt.hash === hash && (receipt.status === 'unknown' || receipt.status === 'pending')))
        throw new KTeamError('imessage_send_unknown');
      const next = (status: Receipt['status']) => {
        const latest = this.store.loadReceipts().filter(receipt => receipt.requestId !== input.requestId);
        this.store.saveReceipts([...latest, {requestId: input.requestId, hash, status}]);
      };
      next('pending');
      let outcome;
      try {outcome = await this.bridge.send(input.recipient, input.text, combined);}
      catch {next('unknown'); throw new KTeamError('imessage_send_unknown');}
      if (outcome.status === 'accepted') {
        next('accepted');
        return {ok: true as const, status: 'accepted' as const, recipient: input.recipient};
      }
      if (outcome.status === 'rejected') {
        next('rejected');
        throw new KTeamError(outcome.code === 'imessage_unavailable' ? 'imessage_send_rejected' : outcome.code);
      }
      next('unknown');
      throw new KTeamError('imessage_send_unknown');
    });
  }
}
