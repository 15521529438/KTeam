import {z} from 'zod';
import {KTeamError} from '../src/errors.js';
import {IMessageConnector, IMessageStore} from '../src/service/imessage/connector.js';
import {allowsIMessage, commandSchema, imessageCode, memberScope} from '../src/service/imessage/contract.js';
import {macosIMessageBridge} from '../src/service/imessage/macos.js';

export function imessageDesktop(root: string) {
  return new IMessageConnector(macosIMessageBridge(), new IMessageStore(root));
}

const requestSchema = z.object({
  id: z.string().uuid(),
  revision: z.string().uuid(),
  scope: memberScope,
  command: commandSchema,
}).strict();

export function startIMessageMemberBridge(
  connector: IMessageConnector,
  available: () => boolean,
  exchange: (input: unknown) => Promise<{request?: unknown}>,
) {
  if (!connector.supported) return () => {};
  const lifecycle = new AbortController();
  let active = false;
  let advertised = false;
  const send = (input: object) => exchange({version: 1, ...input});
  async function poll() {
    if (lifecycle.signal.aborted) return;
    try {
      const view = available() ? connector.view() : undefined;
      const grant = view?.supported && view.phase === 'connected' && view.revision && view.scope
        ? {version: 1 as const, revision: view.revision, scope: view.scope, permissions: view.permissions}
        : null;
      if (!grant && !advertised) return;
      advertised = !!grant;
      const reply = await send({action: 'poll', grant});
      if (!reply.request || active || lifecycle.signal.aborted) return;
      const request = requestSchema.parse(reply.request);
      if (!grant || !available() || grant.revision !== request.revision ||
        grant.scope.botId !== request.scope.botId || grant.scope.roomId !== request.scope.roomId ||
        !allowsIMessage(grant.permissions, request.command.action)) {
        await send({action: 'finish', id: request.id, result: {ok: false, code: 'imessage_denied'}});
        return;
      }
      active = true;
      void run(request).finally(() => {active = false;});
    } catch {
      // Message text and native errors stay out of the application log.
    } finally {
      if (!lifecycle.signal.aborted) setTimeout(poll, 750).unref();
    }
  }
  async function run(request: z.infer<typeof requestSchema>) {
    const signal = AbortSignal.any([lifecycle.signal, AbortSignal.timeout(request.command.action === 'send' ? 80000 : 20000)]);
    try {
      let result;
      try {
        const value = request.command.action === 'send'
          ? await connector.deliver(request.scope, request.revision, request.command, signal)
          : await connector.readForMember(request.scope, request.revision, request.command, signal);
        if (request.command.action !== 'send' && (!available() || signal.aborted ||
          connector.view().revision !== request.revision)) throw new KTeamError('imessage_disconnected');
        result = {ok: true as const, value};
      } catch (error) {
        result = {ok: false as const, code: error instanceof KTeamError ? imessageCode(error) : 'imessage_unavailable' as const};
      }
      await send({action: 'finish', id: request.id, result});
    } catch {
      // A lost receipt never causes the send to be repeated.
    }
  }
  void poll();
  return () => {lifecycle.abort(); connector.cancel();};
}
