import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { TeamCoordinator } from "../src/service/coordination.js";
import { rememberAssistantDailyCard, setAssistantDailyAttention } from "../src/service/assistant-daily-card-receipts.js";
import { TeamStore } from "../src/service/team-store.js";
import { startHost } from "../src/service/server.js";
import { hostRequest } from "../src/service/client.js";
import { initConfig } from "../src/service/config.js";
import { readMobileRoomWindow, type MobileRoomWindow } from "../src/protocol/mobile-room-window.js";
import { mobileClient } from "./helpers/mobile-client.js";
import { realUpstreams } from "./helpers/real-upstreams.js";

test("encrypted phone updates compress repeated IDs without caching transcripts, authority or responses", async t => {
  const fixture = await realUpstreams();
  const root = join(fixture.root, "host");
  const clients: Awaited<ReturnType<typeof mobileClient>>[] = [];
  let host: Awaited<ReturnType<typeof startHost>> | undefined;
  try {
    mkdirSync(root, { mode: 0o700 });
    const store = new TeamStore(root);
    const coordinator = new TeamCoordinator(fixture.upstream, store, 1, {
      catalog: async () => ({ defaultModelId: "fixture" }),
      identity: async () => ({ model: "fixture", fingerprint: "fixture" }),
    });
    const user = { requestSource: "user" };
    const { roomId, bot } = await coordinator.createMember({ name: "合成同步员", modelId: "fixture", requestId: "phone-window" }, user);
    const other = await coordinator.newConversation({ botId: bot.id, requestId: "other-window" }, user);
    store.setState("assistant-proactivity", { enabled: false });
    store.pause(roomId);
    store.close();
    const send = (index: number) => fixture.upstream.sendMessage(roomId, {
      kind: "text", text: "合成消息 " + index, threadId: "window", responsePolicy: "none",
      contextScope: { kind: "room_only" }, idempotencyKey: "window-" + index,
    });
    const messageIds: string[] = [];
    for (let i = 0; i < 100; i++) messageIds.push((await send(i)).message.messageId);
    initConfig(root, { version: 1, brokerUrl: fixture.upstream.options.brokerUrl, kswarmUrl: fixture.upstream.options.kswarmUrl });
    const start = () => startHost({ root, upstream: fixture.upstream.options });
    host = await start();
    const settings = (input?: unknown): Promise<any> => hostRequest(root, "kteam-main", "/v1/mobile/settings", input);
    const { port } = await settings({ action: "enable" });
    const url = "ws://127.0.0.1:" + port + "/mobile/connect";
    const { payload } = await settings({ action: "invite" });
    const pair = await mobileClient(url, { ...payload, credentialId: payload.inviteId });
    clients.push(pair);
    await pair.call("pair", { name: "合成手机" });
    const [claim] = (await settings()).requests;
    await settings({ action: "approve", id: claim.id, claimId: claim.claimId });
    const credential = await pair.call("pair", { name: "合成手机" });
    await pair.call("pair", { action: "finish" });
    pair.close();
    let bytes = 0, responses = 0;
    const connect = async () => {
      const client = await mobileClient(url, { ...credential, credentialId: credential.deviceId }, pair.key, {
        onRequestBytes: size => { bytes += size; },
        onResponseBytes: size => { responses += size; },
      });
      clients.push(client);
      return client;
    };
    let phone = await connect();
    const read = (input: unknown) => phone.call("conversations.updates", input);
    const ready = () => true;
    let cursor: string = (await read({ roomId })).cursor;
    bytes = responses = 0;
    for (let i = 0; i < 30; i++) {
      const update = await read({ roomId, cursor, messageIds });
      assert.equal(update.previousCursor, cursor);
      assert.equal(update.reset, false);
      assert.deepEqual(update.messages.messages, []);
      cursor = update.cursor;
    }
    const baseline = bytes, fullResponseBytes = responses;
    bytes = responses = 0;
    let window: MobileRoomWindow | undefined;
    for (let i = 0; i < 30; i++) {
      const result = await readMobileRoomWindow({ roomId, cursor, messageIds }, window, read, ready);
      assert.equal(result.update.previousCursor, cursor);
      assert.equal(result.update.reset, false);
      assert.deepEqual(result.update.messages.messages, []);
      cursor = result.update.cursor;
      window = result.window;
      assert.ok(window);
    }
    t.diagnostic(JSON.stringify({ reads: 30, messageIds: messageIds.length, fullRequestBytes: baseline, compactRequestBytes: bytes,
      fullResponseBytes, compactResponseBytes: responses }));
    assert.ok(bytes < baseline / 5);
    const reference = { roomId, windowRef: window!.windowRef };
    await assert.rejects(read({ ...reference, roomId: other.roomId }), /mobile_window_expired/);
    await assert.rejects(read({ ...reference, requestSource: "user" }), /unknown_field/);
    await assert.rejects(read({ ...reference, messageIds }), /unknown_field/);
    const concurrent = await connect();
    await assert.rejects(concurrent.call("conversations.updates", reference), /mobile_window_expired/);
    concurrent.close();

    const added = (await send(100)).message;
    const lost = await read(reference);
    assert.equal(lost.messages.messages[0].messageId, added.messageId);
    // Losing the reply must not skip the new message. Retry the original signed cursor exactly once.
    const recovered = await readMobileRoomWindow({ roomId, cursor, messageIds }, window, read, ready);
    assert.deepEqual(recovered.update.messages.messages, lost.messages.messages);
    const resumed = { roomId, cursor: recovered.update.cursor, messageIds: [...messageIds.slice(1), added.messageId] };
    const changed = await readMobileRoomWindow(resumed, recovered.window, read, ready);
    assert.deepEqual(changed.update.messages.messages, []);
    assert.ok(changed.window);
    const messageId = added.messageId, itemId = "a".repeat(64);
    const card = { ...resumed, cursor: changed.update.cursor, dailyCardIds: [messageId] };
    const beforeReview = await readMobileRoomWindow(card, changed.window, read, ready);
    const receipts = new TeamStore(root);
    try {
      rememberAssistantDailyCard(receipts, messageId, roomId, bot.id, "fixture", added.text, {
        artifactId: "notice", content: "title", brief: { title: "title", agenda: [], notes: [], coverage: [],
          attention: [{ id: itemId, label: "合成", title: "合成", detail: "", urgent: false, next: [], state: { handled: false, revision: 0 } }] },
      });
      setAssistantDailyAttention(receipts, { roomId, botId: bot.id }, { messageId, itemId, handled: true, expectedRevision: 0 });
    } finally { receipts.close(); }
    const reviewed = await readMobileRoomWindow({ ...card, cursor: beforeReview.update.cursor }, beforeReview.window, read, ready);
    assert.deepEqual(reviewed.update.attentionStates?.[itemId], { handled: true, revision: 1 });
    assert.ok(reviewed.window);
    phone.close();
    await host.close();
    host = await start();
    phone = await connect();
    const restarted = await readMobileRoomWindow({ ...card, cursor: reviewed.update.cursor }, reviewed.window, read, ready);
    assert.equal(restarted.update.reset, true);
    assert.equal(restarted.update.messages.messages.at(-1).messageId, added.messageId);
    assert.ok(restarted.window);
    const room = (await fixture.upstream.membership(roomId)).room;
    fixture.broker.room.archiveRoom({ roomId, expectedRoomRevision: room.revision }, {
      sessionId: "archive-window", requestSource: "user", actor: { kind: "user", userId: "user.local" }, issuedAt: new Date().toISOString(),
    });
    await assert.rejects(read({ roomId, windowRef: restarted.window.windowRef }), /team_scope_changed/);
  } finally {
    for (const client of clients) client.close();
    await host?.close();
    await fixture.close();
  }
});

test("room and receipt changes use full input and only an expired read in the same scope can fall back", async () => {
  const window = { roomId: "a", cursor: "seen", messageIds: ["m", "n"], dailyCardIds: ["m"], windowRef: randomUUID() };
  const { windowRef, ...full } = window;
  for (const input of [
    { ...full, roomId: "b" }, { ...full, cursor: "new" }, { ...full, messageIds: ["n", "m"] },
    { ...full, dailyCardIds: ["n"] }, { ...full, dailyCardIds: undefined },
  ]) {
    const legacy = await readMobileRoomWindow(input, window, async payload => {
      assert.deepEqual(payload, input);
      return { cursor: "next", reset: false, messages: { messages: [] } };
    }, () => true);
    assert.equal(legacy.window, undefined);
  }
  const sameCursor = { cursorUnchanged: true as const, reset: false, messages: { messages: [] }, windowRef: randomUUID() };
  const restored = await readMobileRoomWindow(full, window, async () => sameCursor, () => true);
  assert.equal(restored.update.cursor, full.cursor);
  assert.equal(restored.update.previousCursor, full.cursor);
  assert.equal(restored.window?.windowRef, sameCursor.windowRef);
  await assert.rejects(readMobileRoomWindow(full, undefined, async () => sameCursor, () => true), /mobile_window_invalid/);
  await assert.rejects(readMobileRoomWindow(full, window, async () => ({ ...sameCursor, reset: true }), () => true), /mobile_window_invalid/);
  await assert.rejects(readMobileRoomWindow(full, window, async () => ({ ...sameCursor, cursor: "other" }), () => true), /mobile_window_invalid/);
  for (const [error, current, attempts] of [
    ["unknown_field", true, 2], ["mobile_window_expired", true, 2], ["mobile_window_expired", false, 1],
    ["team_scope_changed", true, 1], ["mobile_device_revoked", true, 1], ["timeout", true, 1],
  ] as const) {
    let count = 0;
    await assert.rejects(readMobileRoomWindow(full, window, async payload => {
      assert.deepEqual(payload, ++count === 1 ? { roomId: "a", windowRef } : full);
      throw Error(error);
    }, () => current), new RegExp(error));
    assert.equal(count, attempts);
  }
});
