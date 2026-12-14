// 完全磁盘访问权限用于读取本机「信息」。连接时检查账号和批准后发送都需要自动化权限。
// Once a send starts, an ambiguous result must never trigger another send.
import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {KTeamError} from '../../errors.js';
import {readChatMessages, readConversations, recipientExists} from './database.js';
import {imessageAvailability, type IMessageBridge, type SendOutcome} from './contract.js';

export interface ScriptResult {code: number | null; stdout: string; stderr: string; killed: boolean}
type ScriptWait = (script: string, args: string[], signal?: AbortSignal) => Promise<ScriptResult>;

const accountLookup = `set imAccounts to every account whose service type is iMessage
if (count of imAccounts) is 0 then return false
set imAccount to item 1 of imAccounts`;
const accountScript = `tell application "Messages"
${accountLookup}
return enabled of imAccount
end tell`;
const resolveScript = `on run argv
set targetHandle to item 1 of argv
tell application "Messages"
${accountLookup}
if enabled of imAccount is false then error "imessage_signed_out"
return id of participant targetHandle of imAccount
end tell
end run`;
const sendScript = `on run argv
set targetHandle to item 1 of argv
set messageText to item 2 of argv
tell application "Messages"
set imAccount to first account whose service type is iMessage
set targetBuddy to participant targetHandle of imAccount
send messageText to targetBuddy
end tell
return "sent"
end run`;

export function localMessagesPresent(platform: string, exists: (path: string) => boolean) {
  if (platform !== 'darwin') return false;
  return ['/System/Applications/Messages.app', '/Applications/Messages.app'].some(path => exists(path)) && exists('/usr/bin/osascript');
}

export function messagesDatabasePath(home: string) {
  return join(home, 'Library', 'Messages', 'chat.db');
}

function automationRequired(result: ScriptResult) {
  return result.code !== 0 && /(?:^|[\s(])-174[34](?=\)|\s|$)/u.test(result.stderr);
}

export function classifyAccount(result: ScriptResult): 'signed-in' | 'signed-out' {
  if (result.killed || result.code === null) throw new KTeamError('imessage_unavailable');
  if (automationRequired(result)) throw new KTeamError('imessage_automation_required');
  if (result.code === 0 && result.stdout.trim() === 'true') return 'signed-in';
  if (result.code === 0 && result.stdout.trim() === 'false') return 'signed-out';
  throw new KTeamError('imessage_unavailable');
}

export function classifyResolve(result: ScriptResult): 'ready' | SendOutcome {
  if (result.killed || result.code === null) return {status: 'rejected', code: 'imessage_unavailable'};
  if (automationRequired(result)) return {status: 'rejected', code: 'imessage_automation_required'};
  const signedOut = result.code === 0 ? result.stdout.trim() === 'false' : result.stderr.includes('imessage_signed_out');
  if (signedOut) return {status: 'rejected', code: 'imessage_not_signed_in'};
  if (result.code === 0 && result.stdout.trim()) return 'ready';
  return {status: 'rejected', code: 'imessage_send_rejected'};
}

export function classifySend(result: ScriptResult): SendOutcome {
  if (!result.killed && result.code === 0 && result.stdout.trim() === 'sent') return {status: 'accepted'};
  return {status: 'unknown'};
}

export function createMacosIMessageBridge(options: {
  platform: string;
  home: string;
  exists(path: string): boolean;
  run: ScriptWait;
}): IMessageBridge {
  const availability = imessageAvailability(options.platform, localMessagesPresent(options.platform, options.exists));
  const database = messagesDatabasePath(options.home);
  const requireReady = () => {if (!availability.supported) throw new KTeamError('imessage_unsupported');};
  return {
    availability,
    async account(signal) {
      requireReady();
      return classifyAccount(await options.run(accountScript, [], signal));
    },
    async conversations(limit, signal) {
      requireReady();
      signal?.throwIfAborted();
      return readConversations(database, limit);
    },
    async messages(chatId, limit, signal) {
      requireReady();
      signal?.throwIfAborted();
      return readChatMessages(database, chatId, limit);
    },
    async recipient(handle, signal) {
      requireReady();
      signal?.throwIfAborted();
      return recipientExists(database, handle);
    },
    async send(recipient, text, signal) {
      requireReady();
      signal?.throwIfAborted();
      const resolved = classifyResolve(await options.run(resolveScript, [recipient], signal));
      if (resolved !== 'ready') return resolved;
      if (signal?.aborted) return {status: 'rejected', code: 'imessage_unavailable'};
      return classifySend(await options.run(sendScript, [recipient, text], signal));
    },
  };
}

export function runOsascript(script: string, args: string[], signal?: AbortSignal): Promise<ScriptResult> {
  return new Promise(resolve => {
    execFile('/usr/bin/osascript', ['-e', script, ...args], {
      timeout: 25000, maxBuffer: 256 * 1024, killSignal: 'SIGKILL', signal, windowsHide: true,
    }, (error, stdout, stderr) => {
      const failed = error as (NodeJS.ErrnoException & {killed?: boolean}) | null;
      const code = typeof failed?.code === 'number' ? failed.code : failed ? null : 0;
      resolve({
        code, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''),
        killed: !!failed?.killed || failed?.code === 'ETIMEDOUT' || signal?.aborted === true,
      });
    });
  });
}

export function macosIMessageBridge(): IMessageBridge {
  return createMacosIMessageBridge({
    platform: process.platform, home: homedir(), exists: existsSync, run: runOsascript,
  });
}
