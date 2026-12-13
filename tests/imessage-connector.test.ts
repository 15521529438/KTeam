import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test, type TestContext} from 'node:test';
import {imessageApprovalFront, imessageSendApproval, imessageSendNeedsCard} from '../src/protocol/imessage-approval.js';
import {approvalNotificationPreview, toolApprovalSummary} from '../src/protocol/tool-approval-summary.js';
import {matchApprovalRule, parseApprovalSettings} from '../src/service/approval-settings.js';
import {messageTextFromAttributedBody} from '../src/service/imessage/attributed-body.js';
import {IMessageConnector, IMessageStore} from '../src/service/imessage/connector.js';
import {appleDateToIso, imessageAvailability, type IMessageBridge, type Scope, type SendOutcome} from '../src/service/imessage/contract.js';
import {openMessagesDatabase, readChatMessages, readConversations, recipientExists} from '../src/service/imessage/database.js';
import {classifyAccount, classifyResolve, classifySend, createMacosIMessageBridge, type ScriptResult} from '../src/service/imessage/macos.js';
import {IMessageMember} from '../src/service/imessage/member.js';
import {persistentToolEligible} from '../src/service/tool-permissions.js';

const scope: Scope = {botId: 'bot-1', roomId: 'room-1'};
const recipient = '+15551212';
const body = '完整正文\n第二行';
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const hashOf = (address: string, text: string) => createHash('sha256').update(JSON.stringify([address, text])).digest('hex');

function temp(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'kteam-imessage-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  return root;
}

function typed(text: string) {
  const bytes = Buffer.from(text);
  return Buffer.concat([Buffer.from([0x2b, bytes.length]), bytes]);
}

function seed(path: string) {
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, guid TEXT, chat_identifier TEXT, display_name TEXT, service_name TEXT);
    CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT);
    CREATE TABLE message (ROWID INTEGER PRIMARY KEY, guid TEXT, text TEXT, attributedBody BLOB, date INTEGER, is_from_me INTEGER, handle_id INTEGER);
    CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
    CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);`);
  const insert = db.prepare('INSERT INTO chat (guid, chat_identifier, display_name, service_name) VALUES (?, ?, ?, ?)');
  insert.run('iMessage;-;+15551212', '+15551212', '', 'iMessage');
  insert.run('iMessage;+;chat-group', 'chat-group', '家人', 'iMessage');
  insert.run('SMS;-;+1999', '+1999', '', 'SMS');
  db.prepare('INSERT INTO handle (id) VALUES (?)').run('+15551212');
  db.prepare('INSERT INTO handle (id) VALUES (?)').run('ada@example.com');
  db.prepare('INSERT INTO handle (id) VALUES (?)').run('+1999');
  db.prepare('INSERT INTO chat_handle_join (chat_id, handle_id) VALUES (?, ?)').run(1, 1);
  db.prepare('INSERT INTO chat_handle_join (chat_id, handle_id) VALUES (?, ?)').run(2, 1);
  db.prepare('INSERT INTO chat_handle_join (chat_id, handle_id) VALUES (?, ?)').run(2, 2);
  db.prepare('INSERT INTO chat_handle_join (chat_id, handle_id) VALUES (?, ?)').run(3, 3);
  const nano = (iso: string) => (Date.parse(iso) / 1000 - 978307200) * 1e9;
  const message = db.prepare('INSERT INTO message (guid, text, attributedBody, date, is_from_me, handle_id) VALUES (?, ?, ?, ?, ?, ?)');
  message.run('m-text', '明文你好', null, nano('2024-06-01T00:00:00.000Z'), 0, 1);
  message.run('m-body', null, Buffer.concat([Buffer.from('NSString'), typed('NSString'), typed('属性正文🙂')]), nano('2024-06-02T00:00:00.000Z'), 1, 1);
  message.run('m-group', '群消息', null, nano('2024-05-01T00:00:00.000Z'), 0, 2);
  db.prepare('INSERT INTO chat_message_join (chat_id, message_id) VALUES (?, ?)').run(1, 1);
  db.prepare('INSERT INTO chat_message_join (chat_id, message_id) VALUES (?, ?)').run(1, 2);
  db.prepare('INSERT INTO chat_message_join (chat_id, message_id) VALUES (?, ?)').run(2, 3);
  db.prepare('INSERT INTO message (guid, text, date, is_from_me, handle_id) VALUES (?, ?, ?, ?, ?)').run('m-sms', '短信', 0, 0, 3);
  db.prepare('INSERT INTO chat_message_join (chat_id, message_id) VALUES (?, ?)').run(3, 4);
  db.close();
}

function bridge(t: TestContext, availability: IMessageBridge['availability'] = {supported: true}) {
  const root = temp(t);
  let account: 'signed-in' | 'signed-out' = 'signed-in';
  let sends = 0;
  let outcome: SendOutcome = {status: 'accepted'};
  let conversations = [{chatId: 'iMessage;-;+15551212', title: 'Ada', handles: [recipient], service: 'iMessage' as const}];
  const native: IMessageBridge = {
    availability,
    account: async () => account,
    conversations: async () => conversations,
    messages: async () => [{id: 'm1', text: body, textUnavailable: false, truncated: false, at: null, fromMe: false, sender: recipient}],
    recipient: async handle => handle === recipient,
    send: async () => {sends += 1; return outcome;},
  };
  const connector = new IMessageConnector(native, new IMessageStore(root));
  return {
    root, connector, native,
    sent: () => sends,
    account(value: 'signed-in' | 'signed-out') {account = value;},
    outcome(value: SendOutcome) {outcome = value;},
    failRead() {conversations = []; native.conversations = async () => {throw Object.assign(new Error('imessage_permission_required'), {code: 'imessage_permission_required'});};},
  };
}

async function connected(fixture: ReturnType<typeof bridge>) {
  const view = await fixture.connector.control({action: 'connect'}, 'user');
  assert.ok(view && 'phase' in view && view.phase === 'connected' && view.revision);
  const scoped = await fixture.connector.control({action: 'scope', revision: view.revision, scope}, 'user');
  assert.ok(scoped && 'revision' in scoped && scoped.revision);
  return scoped.revision!;
}

test('platform limits name Windows and Macs that cannot use local Messages', () => {
  assert.deepEqual(imessageAvailability('win32', false), {supported: false, reason: 'windows'});
  assert.deepEqual(imessageAvailability('win32', true), {supported: false, reason: 'windows'});
  assert.deepEqual(imessageAvailability('linux', false), {supported: false, reason: 'other'});
  assert.deepEqual(imessageAvailability('darwin', false), {supported: false, reason: 'mac-without-messages'});
  assert.deepEqual(imessageAvailability('darwin', true), {supported: true});
  const settings = readFileSync('desktop/renderer/src/imessage-connector.tsx', 'utf8');
  assert.match(settings, /Windows 不能连接本机 iMessage/);
  assert.match(settings, /这台 Mac 无法使用本机「信息」/);
  assert.match(settings, /完全磁盘访问权限/);
  assert.match(settings, /自动化/);
  assert.match(readFileSync('src/service/imessage/macos.ts', 'utf8'), /完全磁盘访问权限/);
});

test('a local database read keeps iMessage text, attributed bodies and hides other services', t => {
  const root = temp(t);
  const path = join(root, 'chat.db');
  seed(path);
  assert.equal(appleDateToIso(0), '2001-01-01T00:00:00.000Z');
  assert.equal(messageTextFromAttributedBody(typed('属性正文🙂')), '属性正文🙂');
  const conversations = readConversations(path, 40);
  assert.deepEqual(conversations.map(row => row.chatId), ['iMessage;-;+15551212', 'iMessage;+;chat-group']);
  assert.equal(conversations[1]?.title, '家人');
  assert.deepEqual([...(conversations[1]?.handles ?? [])].sort(), ['+15551212', 'ada@example.com']);
  const messages = readChatMessages(path, 'iMessage;-;+15551212', 50);
  assert.deepEqual(messages.map(row => row.text), ['明文你好', '属性正文🙂']);
  assert.equal(messages[1]?.fromMe, true);
  assert.equal(messages[1]?.sender, '我');
  assert.equal(recipientExists(path, recipient), true);
  assert.equal(recipientExists(path, '+1999'), false);
  const link = join(root, 'linked.db');
  symlinkSync(path, link);
  assert.throws(() => openMessagesDatabase(link), /imessage_unavailable/);
  const linkedDir = join(root, 'via-link');
  symlinkSync(root, linkedDir);
  assert.equal(readConversations(join(linkedDir, 'chat.db'), 40)[0]?.chatId, 'iMessage;-;+15551212');
  assert.throws(() => openMessagesDatabase(join(root, 'missing.db')), /imessage_database_missing/);
  const invalid = join(root, 'invalid.db');
  writeFileSync(invalid, 'This is not a SQLite database.');
  assert.throws(() => readConversations(invalid, 1), /imessage_unavailable/);
});

test('denied file access guides to disk privacy settings and a restored file is readable without a new database',
  {skip: process.platform === 'win32' || process.getuid?.() === 0}, t => {
    const path = join(temp(t), 'chat.db');
    seed(path);
    chmodSync(path, 0);
    try {
      assert.throws(() => readConversations(path, 1), /imessage_permission_required/);
    } finally {chmodSync(path, 0o600);}
    assert.equal(readConversations(path, 1).length, 1);
  });

test('connect requires a signed-in local Messages account and disconnects only the current revision', async t => {
  const windows = bridge(t, {supported: false, reason: 'windows'});
  assert.equal(windows.connector.view().reason, 'windows');
  await assert.rejects(windows.connector.control({action: 'connect'}, 'user'), /imessage_unsupported/);
  const missing = bridge(t, {supported: false, reason: 'mac-without-messages'});
  assert.equal(missing.connector.view().phase, 'unsupported');
  const fixture = bridge(t);
  fixture.account('signed-out');
  await assert.rejects(fixture.connector.control({action: 'connect'}, 'user'), /imessage_not_signed_in/);
  assert.equal(fixture.connector.view().phase, 'disconnected');
  fixture.account('signed-in');
  fixture.failRead();
  await assert.rejects(fixture.connector.control({action: 'connect'}, 'user'), /imessage_permission_required/);
  assert.equal(fixture.connector.view().phase, 'disconnected');
  const again = bridge(t);
  const revision = await connected(again);
  await assert.rejects(again.connector.control({action: 'connect'}, 'user'), /imessage_busy/);
  await assert.rejects(again.connector.control({action: 'disconnect', revision: randomUUID()}, 'user'), /imessage_changed/);
  await assert.rejects(again.connector.control({action: 'conversations', revision}, 'agent'), /imessage_denied/);
  const listed = await again.connector.control({action: 'conversations', revision}, 'user');
  assert.ok(listed && 'conversations' in listed && listed.conversations?.[0]?.handles[0] === recipient);
  const disconnected = await again.connector.control({action: 'disconnect', revision}, 'user');
  assert.ok(disconnected && 'phase' in disconnected && disconnected.phase === 'disconnected');
});

test('a send uses the approved recipient and text once, and an unknown result is not retried', async t => {
  const fixture = bridge(t);
  const revision = await connected(fixture);
  const signal = new AbortController().signal;
  await assert.rejects(fixture.connector.deliver(scope, revision, {action: 'send', requestId: randomUUID(), recipient: '+1999', text: body}, signal), /imessage_unknown_recipient/);
  assert.equal(fixture.sent(), 0);
  const requestId = randomUUID();
  const command = {action: 'send' as const, requestId, recipient, text: body};
  const accepted = await fixture.connector.deliver(scope, revision, command, signal);
  assert.equal(accepted.status, 'accepted');
  assert.equal(fixture.sent(), 1);
  await fixture.connector.deliver(scope, revision, command, signal);
  assert.equal(fixture.sent(), 1);
  const repeated = await fixture.connector.deliver(scope, revision, {...command, requestId: randomUUID()}, signal);
  assert.equal(repeated.status, 'accepted');
  assert.equal(fixture.sent(), 2);
  fixture.outcome({status: 'rejected', code: 'imessage_automation_required'});
  await assert.rejects(fixture.connector.deliver(scope, revision, {...command, requestId: randomUUID(), text: '另一条'}, signal), /imessage_automation_required/);
  assert.equal(fixture.sent(), 3);
  fixture.outcome({status: 'accepted'});
  const retry = await fixture.connector.deliver(scope, revision, {...command, requestId: randomUUID(), text: '另一条'}, signal);
  assert.equal(retry.status, 'accepted');
  assert.equal(fixture.sent(), 4);
  fixture.outcome({status: 'unknown'});
  const unknownText = '结果未知的正文';
  await assert.rejects(fixture.connector.deliver(scope, revision, {...command, requestId: randomUUID(), text: unknownText}, signal), /imessage_send_unknown/);
  assert.equal(fixture.sent(), 5);
  await assert.rejects(fixture.connector.deliver(scope, revision, {...command, requestId: randomUUID(), text: unknownText}, signal), /imessage_send_unknown/);
  assert.equal(fixture.sent(), 5);
  const restarted = new IMessageConnector(fixture.native, new IMessageStore(fixture.root));
  await assert.rejects(restarted.deliver(scope, revision, {...command, requestId: randomUUID(), text: unknownText}, signal), /imessage_send_unknown/);
  assert.equal(fixture.sent(), 5);
});

test('a pending receipt left by a crash becomes unknown and is not sent again', async t => {
  const fixture = bridge(t);
  const revision = await connected(fixture);
  const requestId = randomUUID();
  new IMessageStore(fixture.root).saveReceipts([{requestId, hash: hashOf(recipient, body), status: 'pending'}]);
  const reloaded = new IMessageStore(fixture.root);
  assert.equal(reloaded.loadReceipts()[0]?.status, 'unknown');
  const connector = new IMessageConnector(fixture.native, reloaded);
  await assert.rejects(connector.deliver(scope, revision, {action: 'send', requestId: randomUUID(), recipient, text: body}, new AbortController().signal), /imessage_send_unknown/);
  assert.equal(fixture.sent(), 0);
});

test('member tools read only the selected private chat and stop after an unknown send', async t => {
  const fixture = bridge(t);
  const revision = await connected(fixture);
  const host = new IMessageMember();
  const grant = {version: 1 as const, revision, scope};
  host.exchange({version: 1, action: 'poll', grant});
  const signal = new AbortController().signal;
  assert.equal(host.tools({botId: 'other', roomId: scope.roomId}, signal, async () => {}).length, 0);
  const tools = host.tools(scope, signal, async () => {});
  assert.equal(tools.find(tool => tool.definition.name === 'imessage_conversations')?.permission, 'safe');
  const send = tools.find(tool => tool.definition.name === 'send_imessage');
  assert.equal(send?.permission, 'write');
  const reading = tools.find(tool => tool.definition.name === 'imessage_messages')!.execute({chatId: 'iMessage;-;+15551212'});
  await tick();
  const request = host.exchange({version: 1, action: 'poll', grant}).request;
  assert.equal(request?.command.action, 'messages');
  const value = await fixture.connector.readForMember(request!.scope, request!.revision, request!.command, signal);
  host.exchange({version: 1, action: 'finish', id: request!.id, result: {ok: true, value}});
  assert.equal(JSON.parse(await reading).ok, true);
  fixture.outcome({status: 'unknown'});
  const requestId = randomUUID();
  const sending = send!.execute({requestId, recipient, text: body});
  await tick();
  const delivery = host.exchange({version: 1, action: 'poll', grant}).request;
  assert.equal(delivery?.command.action, 'send');
  await assert.rejects(fixture.connector.deliver(delivery!.scope, delivery!.revision, delivery!.command, signal), /imessage_send_unknown/);
  host.exchange({version: 1, action: 'finish', id: delivery!.id, result: {ok: false, code: 'imessage_send_unknown'}});
  assert.equal(JSON.parse(await sending).code, 'imessage_send_unknown');
  assert.equal(fixture.sent(), 1);
  const blocked = JSON.parse(await send!.execute({requestId: randomUUID(), recipient, text: '另一条'}));
  assert.equal(blocked.code, 'imessage_send_unknown');
  assert.equal(host.exchange({version: 1, action: 'poll', grant}).request, undefined);
  assert.equal(fixture.sent(), 1);
  host.close();
});

test('Messages distinguishes a signed-out account from unavailable scripts and Apple Events permissions', () => {
  const disabled = {code: 0, stdout: 'false\n', stderr: '', killed: false};
  assert.equal(classifyAccount(disabled), 'signed-out');
  assert.deepEqual(classifyResolve(disabled), {status: 'rejected', code: 'imessage_not_signed_in'});
  assert.deepEqual(classifyResolve({...disabled, code: 1, stdout: '', stderr: 'imessage_signed_out (-2700)'}), {status: 'rejected', code: 'imessage_not_signed_in'});
  for (const code of ['-1743', '-1744']) {
    const denied = {code: 1, stdout: '', stderr: `Apple event error (${code})`, killed: false};
    assert.throws(() => classifyAccount(denied), /imessage_automation_required/);
    assert.deepEqual(classifyResolve(denied), {status: 'rejected', code: 'imessage_automation_required'});
    assert.deepEqual(classifySend(denied), {status: 'unknown'});
    assert.equal(classifyResolve({...disabled, stdout: `buddy${code}`}), 'ready');
  }
  for (const failed of [
    {...disabled, stdout: 'missing value'},
    {...disabled, code: 1, stderr: 'execution error (-17430)'},
    {...disabled, code: 1, stderr: 'execution error (-1728)'},
  ]) assert.throws(() => classifyAccount(failed), /imessage_unavailable/);
  for (const interrupted of [
    {...disabled, code: null, stdout: ''},
    {...disabled, code: 1, killed: true, stderr: '(-1743)'},
  ]) {
    assert.throws(() => classifyAccount(interrupted), /imessage_unavailable/);
    assert.deepEqual(classifyResolve(interrupted), {status: 'rejected', code: 'imessage_unavailable'});
  }
});

test('Messages automation receives the recipient and text as arguments and does not send after a denied resolve', async t => {
  const root = temp(t);
  const path = join(root, 'Library', 'Messages');
  mkdirSync(path, {recursive: true});
  seed(join(path, 'chat.db'));
  const calls: {script: string; args: string[]}[] = [];
  const exists = (candidate: string) => candidate === '/System/Applications/Messages.app' || candidate === '/usr/bin/osascript';
  const scripted = (result: ScriptResult) => createMacosIMessageBridge({
    platform: 'darwin', home: root, exists,
    run: async (script, args) => {calls.push({script, args}); return result;},
  });
  const secret = '不要写进脚本的正文';
  calls.length = 0;
  const ready = createMacosIMessageBridge({
    platform: 'darwin', home: root, exists,
    run: async (script, args) => {
      calls.push({script, args});
      if (!args.length) return {code: 0, stdout: 'true\n', stderr: '', killed: false};
      if (script.includes('return "sent"')) {
        assert.equal(script.includes(secret), false);
        assert.deepEqual(args, [recipient, secret]);
        return {code: 0, stdout: 'sent\n', stderr: '', killed: false};
      }
      assert.deepEqual(args, [recipient]);
      assert.equal(script.includes(secret), false);
      return {code: 0, stdout: 'buddy\n', stderr: '', killed: false};
    },
  });
  assert.equal((await ready.account()).valueOf(), 'signed-in');
  assert.equal((await ready.conversations(10))[0]?.chatId, 'iMessage;-;+15551212');
  assert.deepEqual(await ready.send(recipient, secret), {status: 'accepted'});
  const denied = scripted({code: 1, stdout: '', stderr: 'Not authorized (-1743)', killed: false});
  calls.length = 0;
  assert.deepEqual(await denied.send(recipient, secret), {status: 'rejected', code: 'imessage_automation_required'});
  assert.equal(calls.length, 1);
  const lost = createMacosIMessageBridge({
    platform: 'darwin', home: root, exists,
    run: async (script, args) => {
      calls.push({script, args});
      if (script.includes('return "sent"')) return {code: null, stdout: '', stderr: '', killed: true};
      return {code: 0, stdout: 'buddy\n', stderr: '', killed: false};
    },
  });
  calls.length = 0;
  assert.deepEqual(await lost.send(recipient, secret), {status: 'unknown'});
  assert.equal(calls.length, 2);
  const unavailable = createMacosIMessageBridge({platform: 'darwin', home: root, exists: () => false, run: async () => {throw new Error('unused');}}).availability;
  assert.equal(unavailable.supported, false);
  if (!unavailable.supported) assert.equal(unavailable.reason, 'mac-without-messages');
});

test('the approval card front shows the recipient and the full message, without a reusable send grant', () => {
  const text = body + '尾'.repeat(500);
  const display = JSON.stringify({requestId: randomUUID(), recipient, text});
  assert.deepEqual(imessageApprovalFront('send_imessage', display), {recipient, text});
  assert.equal(imessageApprovalFront('send_connected_mail', display), undefined);
  assert.deepEqual(toolApprovalSummary('send_imessage', display), {summary: '发送 iMessage', target: recipient});
  assert.equal(toolApprovalSummary('send_imessage', display).summary.includes(text), false);
  const preview = approvalNotificationPreview({toolName: 'send_imessage', display});
  assert.match(preview, /发送 iMessage（\+15551212）/);
  assert.equal(preview.includes('完整正文'), false);
  assert.equal(approvalNotificationPreview({toolName: 'send_connected_mail', display: '{}', change: {kind: 'mail'}}), '请求发送邮件，待你批准');
  const approval = imessageSendApproval();
  assert.equal(approval.canAlways, false);
  assert.equal(approval.highRisk, true);
  assert.equal(persistentToolEligible(undefined, 'send_imessage', {}), false);
  assert.equal(imessageSendNeedsCard('send_imessage'), true);
  assert.equal(imessageSendNeedsCard('send_connected_mail'), false);
  const harness = readFileSync('src/runtime/harness.ts', 'utf8');
  assert.ok(harness.includes("if(imessageSendNeedsCard(name)||['send_connected_mail'"));
  assert.ok(harness.includes("if(imessageSendNeedsCard(name)||['send_mail'"));
  assert.match(readFileSync('src/service/tool-approvals.ts', 'utf8'), /if\(name===imessageSendTool\)return imessageSendApproval\(\)/);
  const card = readFileSync('desktop/renderer/src/harness-status.tsx', 'utf8');
  const front = card.indexOf('className="imessage-approval-front"');
  const details = card.indexOf('<details className="operation-details approval-details">');
  assert.ok(front > 0 && front < details);
  assert.match(card, /\{imessage\.text\}/);
  assert.match(card, /approvalChangeText/);
  const mobile = readFileSync('mobile/App.tsx', 'utf8');
  const mobileFront = mobile.indexOf('完整正文');
  const mobileDetails = mobile.indexOf('收起技术详情');
  assert.ok(mobileFront > 0 && mobileFront < mobileDetails);
  assert.match(readFileSync('desktop/renderer/src/styles.css', 'utf8'), /\.imessage-approval-front pre\{[^}]*max-height:none/);
  const ask = parseApprovalSettings({mode: 'auto-review', rules: [{id: 'messages', decision: 'ask', action: 'message', target: ''}]});
  assert.equal(matchApprovalRule(ask, 'send_imessage', {recipient, text}, '/tmp')?.decision, 'ask');
  const allow = parseApprovalSettings({mode: 'auto-review', rules: [{id: 'one', decision: 'allow', action: 'message', target: recipient}]});
  assert.equal(matchApprovalRule(allow, 'send_imessage', {recipient, text}, '/tmp')?.target, recipient);
  assert.equal(matchApprovalRule(allow, 'send_imessage', {recipient: '+1999', text}, '/tmp'), undefined);
  assert.equal(matchApprovalRule(allow, 'send_connected_mail', {to: [recipient], subject: '主题', text}, '/tmp'), undefined);
});

test('settings and the desktop bridge are wired without a second send confirmation', () => {
  const settings = readFileSync('desktop/renderer/src/settings.tsx', 'utf8');
  assert.match(settings, /<IMessageSettings\/>/);
  const main = readFileSync('desktop/main.ts', 'utf8');
  assert.match(main, /imessageSettings:async\(\)=>imessage\.view\(\),controlIMessage:input=>imessage\.control\(input,'user'\)/);
  assert.match(main, /\/v1\/app\/imessage\/bridge/);
  assert.match(readFileSync('src/service/server.ts', 'utf8'), /\/v1\/app\/imessage\/bridge/);
  assert.match(readFileSync('src/service/automation.ts', 'utf8'), /imessageTools/);
  assert.doesNotMatch(readFileSync('desktop/imessage-connector.ts', 'utf8'), /showMessageBox|approve\(/);
});
