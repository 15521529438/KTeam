import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { build } from "esbuild";
import { activityForBot, groupWorkActivity, type ActivityCue } from "../src/protocol/group-activity.js";

// Run the mobile module with the same extensionless protocol imports Metro resolves.
const bundle = await build({
  entryPoints: ["mobile/src/gestures.ts"], bundle: true, platform: "node", format: "esm", write: false,
});
const { animatedMembers, eyeLayers, latestSpeaker, workMotion } = await import(
  "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0]!.contents).toString("base64")
) as typeof import("../mobile/src/gestures.js");

test("the rail reserves one of two animation slots for a visible speaker and pauses without motion", () => {
  const visible = [
    { id: "a", cue: "file-read" }, { id: "b", cue: "busy" }, { id: "c", cue: "group" },
  ] as const;
  assert.deepEqual([...animatedMembers(visible, true)], ["c", "a"]);
  assert.deepEqual([...animatedMembers(visible, false)], []);
  assert.deepEqual([...animatedMembers(visible.slice(0, 2), true)], ["a", "b"]);
  const still: ActivityCue[] = ["unknown", "idle", "offline", "attention", "done", "peer"];
  assert.equal(animatedMembers(still.map(cue => ({ id: cue, cue })), true).size, 0);
});

test("work gestures reflect scoped active jobs and stop at a pending decision or stale snapshot", () => {
  const members = ["a", "b", "c"];
  const now = Date.parse("2026-12-12T10:00:00Z");
  const work = groupWorkActivity("r", new Set(members), {
    jobs: ["a", "b", "c", "absent"].map(id => ({
      id, roomId: id === "b" ? "other" : "r", activeBotId: id, state: "running",
      execution: { botId: id, phase: "tool", toolName: "write" },
      toolTrace: [{ name: "write", botId: id, state: "running", startedAt: new Date(now).toISOString() }],
    })),
    approvals: [{ botId: "c", roomId: "r" }],
  }, now);
  const visible = (ready: boolean, at = now) => members.map(id => ({
    id, cue: activityForBot({ members, work, ready, complete: true, impulses: [] }, id, "online", at),
  }));
  assert.deepEqual(visible(true).map(item => item.cue), ["file-write", "idle", "attention"]);
  assert.deepEqual([...animatedMembers(visible(true), true)], ["a"]);
  assert.deepEqual([...animatedMembers(visible(false), true)], []);
  assert.equal(visible(true, now + 6500)[0]?.cue, "busy");
  assert.ok(workMotion.busy!.duration > workMotion.group!.duration);
});

test("the mobile rail ignores history, forbidden or repeated activity and rebaselines on resume", () => {
  const now = Date.parse("2026-12-12T10:00:00Z");
  const cursor = { seen: new Set<string>() };
  const members = new Set(["a", "b"]);
  const entry = (roomSequence: number, id = "a", roomId = "r") => ({
    messageId: String(roomSequence), roomSequence, roomId, createdAt: new Date(now).toISOString(),
    sender: { kind: "agent", logicalAgentId: id },
  });
  const read = (messages: ReturnType<typeof entry>[], live = true) => latestSpeaker(cursor, "r", members, messages, live, now);
  assert.equal(read([entry(2)]), undefined);
  assert.equal(read([entry(1), entry(2)]), undefined);
  assert.equal(read([entry(3, "absent"), entry(4, "a", "other")]), undefined);
  assert.equal(read([{ ...entry(5), createdAt: new Date(now - 8000).toISOString() }]), undefined);
  assert.deepEqual(read([entry(6, "b")])?.bots, ["b"]);
  assert.equal(read([{ ...entry(7), messageId: "6" }]), undefined);
  assert.equal(read([entry(8)], false), undefined);
  assert.equal(read([entry(9)]), undefined);
  assert.deepEqual(read([entry(9), entry(10)])?.bots, ["a"]);
});

test("long histories do not evict the newest deduplication keys when only one message arrives", () => {
  const now = Date.parse("2026-12-12T10:00:00Z");
  const cursor = { seen: new Set<string>() };
  const members = new Set(["a"]);
  const history = Array.from({ length: 600 }, (_, id) => ({
    roomSequence: id + 1, messageId: String(id), roomId: "r", createdAt: new Date(now).toISOString(),
    sender: { kind: "agent", logicalAgentId: "a" },
  }));
  assert.equal(latestSpeaker(cursor, "r", members, history, true, now), undefined);
  const duplicate = { ...history[401]!, roomSequence: 601 };
  const snapshot = history.filter(message => message.messageId !== duplicate.messageId);
  assert.equal(latestSpeaker(cursor, "r", members, [...snapshot, duplicate], true, now), undefined);
  const next = { ...duplicate, roomSequence: 602, messageId: "new" };
  assert.deepEqual(latestSpeaker(cursor, "r", members, [...snapshot, duplicate, next], true, now)?.bots, ["a"]);
});

test("every bundled full-color pose blinks only the eyes, keeping the clip, shadow and shell intact", () => {
  const root = "desktop/renderer/public/brand/bot-v3";
  const files = readdirSync(root).filter(name => name.endsWith(".svg") && !name.endsWith("-mono.svg"));
  assert.equal(files.length, 42);
  for (const name of files) {
    const xml = readFileSync(join(root, name), "utf8");
    const layers = eyeLayers(xml);
    assert.ok(layers, name);
    const paths = (source: string) => source.match(/<path [^>]*\/>/g) ?? [];
    const original = paths(xml);
    assert.deepEqual(paths(layers.body), original.filter(path => !path.includes("av-eye-")), name);
    assert.deepEqual(paths(layers.eyes), original.filter(path => /av-(clip|eye-)/.test(path)), name);
    assert.ok(layers.centerY > 25 && layers.centerY < 90, name);
  }
  const sample = readFileSync(join(root, "k-front.svg"), "utf8");
  assert.equal(eyeLayers(sample.replace("av-eye-left", "av-eye-right")), undefined);
  assert.equal(eyeLayers(sample.replace("av-mask", "changed")), undefined);
  assert.equal(eyeLayers("<svg/>"), undefined);
});
