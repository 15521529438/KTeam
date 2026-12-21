import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  MOBILE_ASSET_BYTE_LIMIT,
  MOBILE_ASSET_ENTRY_LIMIT,
  MOBILE_ROOM_VIEW_LIMIT,
  MobileLocalCache,
  mobileCacheDatabaseName,
  mobileCacheScope,
  mobileDirectoryPlaceholder,
  mobileFilesPlaceholder,
  mobileHistoryPlaceholder,
  restoreMobileOverview,
  type MobileCacheDatabase,
} from "../src/protocol/mobile-local-cache.js";
import { assetContentKey, assetIndexKey, resolveMobileAsset, type AssetPreview, type AssetTarget } from "../src/protocol/mobile-offline-asset.js";
import { visibleRooms } from "../src/protocol/mobile-message-cache.js";

const DAY = 86_400_000;

function sqliteCache(path: string) {
  const db = new DatabaseSync(path);
  const adapter: MobileCacheDatabase = {
    async getFirst<T>(sql: string, params: readonly unknown[] = []) {
      return db.prepare(sql).get(...params as never[]) as T | undefined;
    },
    async getAll<T>(sql: string, params: readonly unknown[] = []) {
      return db.prepare(sql).all(...params as never[]) as T[];
    },
    async run(sql: string, params: readonly unknown[] = []) {
      db.prepare(sql).run(...params as never[]);
    },
    async exec(sql: string) {
      db.exec(sql);
    },
  };
  return { db, cache: new MobileLocalCache(adapter) };
}

async function withCache(run: (fixture: ReturnType<typeof sqliteCache> & { folder: string; path: string }) => Promise<void>) {
  const folder = mkdtempSync(join(tmpdir(), "kteam-mobile-local-cache-"));
  const path = join(folder, "cache.db");
  const opened = sqliteCache(path);
  try {
    await opened.cache.ensureSchema();
    await run({ ...opened, folder, path });
  } finally {
    opened.db.close();
    rmSync(folder, { recursive: true, force: true });
  }
}

function ageAll(db: DatabaseSync, ageMs = 3 * DAY) {
  db.prepare("UPDATE cache SET at=?").run(Date.now() - ageMs);
}

test("cache scope stays bound to installation and credential, and storage no longer expires history after a day", () => {
  assert.equal(mobileCacheScope({ installationId: "pc", credentialId: "device-1" }), "pc-device-1");
  assert.equal(mobileCacheDatabaseName({ installationId: "pc", credentialId: "device-1" }), "kteam-pc-device-1.db");
  assert.notEqual(
    mobileCacheDatabaseName({ installationId: "pc", credentialId: "device-1" }),
    mobileCacheDatabaseName({ installationId: "pc", credentialId: "device-2" }),
  );
  const storage = readFileSync(join(process.cwd(), "mobile/src/storage.ts"), "utf8");
  const protocol = readFileSync(join(process.cwd(), "src/protocol/mobile-local-cache.ts"), "utf8");
  assert.equal(storage.includes("86400000"), false);
  assert.equal(protocol.includes("86400000"), false);
  assert.match(storage, /MobileLocalCache/);
});

test("cold start after more than a day still restores rooms, messages, artifact indexes and viewed files", async () => {
  await withCache(async ({ db, cache, path }) => {
    const rooms = [
      { roomId: "direct-1", kind: "direct", title: "项目讨论" },
      { roomId: "peer-1", kind: "peer", title: "内部" },
    ];
    const messages = [{ messageId: "m1", roomSequence: 1, text: "已同步的历史消息" }];
    const artifacts = [{ id: "a1", toolCallId: "tool-1", name: "纪要.md", sha256: "v1", bytes: 12, createdAt: 1 }];
    const preview: AssetPreview = { name: "纪要.md", kind: "markdown", sha256: "v1", content: "# 本地产物" };
    const target: AssetTarget = { roomId: "direct-1", toolCallId: "tool-1", name: "纪要.md", sha256: "v1" };
    await cache.write("overview", { rooms: { value: rooms }, bots: { value: [{ id: "bot-1" }] } });
    await cache.write("room-view:direct-1", { messages, work: { jobs: [] }, members: [] });
    await cache.write(assetIndexKey("direct-1"), artifacts);
    await cache.write(assetContentKey(target), preview);
    await cache.write("tool-intent:abc", { operationId: "op-1" });
    ageAll(db);

    const reopened = sqliteCache(path);
    try {
      await reopened.cache.ensureSchema();
      await reopened.cache.pruneRoomViews();
      await reopened.cache.pruneAssetCache();
      const overview = restoreMobileOverview(await reopened.cache.read("overview"), undefined, undefined);
      assert.deepEqual(visibleRooms(overview.rooms?.value ?? []).map((room: { roomId: string }) => room.roomId), ["direct-1"]);
      assert.deepEqual((await reopened.cache.read("room-view:direct-1")).messages, messages);
      assert.deepEqual(await reopened.cache.read(assetIndexKey("direct-1")), artifacts);
      assert.equal((await reopened.cache.read("tool-intent:abc")).operationId, "op-1");

      const opened = await resolveMobileAsset(target, {
        read: () => reopened.cache.read(assetContentKey(target)),
        remote: async () => { throw Error("暂时无法连接电脑"); },
        write: async () => {},
        remove: async () => {},
        current: () => true,
        online: () => false,
      });
      assert.deepEqual(opened, { preview, cached: true });
    } finally {
      reopened.db.close();
    }
  });
});

test("offline placeholders wait for local cache instead of treating history as missing", () => {
  assert.equal(mobileDirectoryPlaceholder(false, 0), "正在读取已保存的会话…");
  assert.equal(mobileDirectoryPlaceholder(true, 0), undefined);
  assert.equal(mobileHistoryPlaceholder({
    cacheReady: false, offline: true, historyState: "loading", availableHistory: false,
  }), "正在读取已保存的消息…");
  assert.equal(mobileHistoryPlaceholder({
    cacheReady: true, offline: true, historyState: "loading", availableHistory: false,
  }), "没有已缓存的消息");
  assert.equal(mobileFilesPlaceholder({ overviewReady: false, filesReady: false, offline: true }), "正在读取已保存的产物…");
  assert.equal(restoreMobileOverview(undefined, [{ roomId: "r1" }], [{ id: "b1" }]).rooms?.value[0]?.roomId, "r1");
});

test("lost room access and team scope changes still delete the matching local history", async () => {
  await withCache(async ({ cache }) => {
    await cache.write("overview", { rooms: { value: [{ roomId: "keep" }, { roomId: "gone" }] } });
    await cache.write("room-view:gone", { messages: [{ messageId: "x" }] });
    await cache.write("draft:gone", { text: "草稿" });
    await cache.write(assetIndexKey("gone"), [{ id: "a" }]);
    await cache.write(assetContentKey({ roomId: "gone", toolCallId: "t", name: "a.md" }), { name: "a.md", kind: "markdown", content: "x" });
    await cache.write("room-view:keep", { messages: [{ messageId: "y" }] });
    await cache.write("pending:op", { operationId: "op" });
    await cache.write("tool-intent:keep", { operationId: "tool" });

    await cache.clearRoomContent("gone");
    assert.equal(await cache.read("room-view:gone"), undefined);
    assert.equal(await cache.read("draft:gone"), undefined);
    assert.equal(await cache.read(assetIndexKey("gone")), undefined);
    assert.equal((await cache.read("room-view:keep")).messages[0].messageId, "y");

    await cache.clearReadCache();
    assert.equal(await cache.read("overview"), undefined);
    assert.equal(await cache.read("room-view:keep"), undefined);
    assert.equal((await cache.pending())[0]?.operationId, "op");
    assert.equal((await cache.read("tool-intent:keep")).operationId, "tool");
  });
});

test("capacity pruning keeps recently opened history and never wipes the whole cache", async () => {
  await withCache(async ({ db, cache }) => {
    await cache.write("overview", { rooms: { value: [{ roomId: "listed" }] } });
    for (let index = 0; index < MOBILE_ROOM_VIEW_LIMIT + 5; index++) {
      await cache.write("room-view:room-" + index, { messages: [{ messageId: String(index) }] });
      db.prepare("UPDATE cache SET at=? WHERE k=?").run(index + 1, "room-view:room-" + index);
    }
    await cache.read("room-view:room-0");
    await cache.pruneRoomViews();
    const remaining = db.prepare("SELECT k FROM cache WHERE k LIKE 'room-view:%' ORDER BY k").all() as { k: string }[];
    assert.equal(remaining.length, MOBILE_ROOM_VIEW_LIMIT);
    assert.equal(remaining.some((row) => row.k === "room-view:room-0"), true);
    assert.equal(remaining.some((row) => row.k === "room-view:room-1"), false);
    assert.equal((await cache.read("overview")).rooms.value[0]?.roomId, "listed");

    for (let index = 0; index < MOBILE_ASSET_ENTRY_LIMIT + 8; index++) {
      await cache.write("asset:room:body:" + index, { name: "f" + index, kind: "text", content: "x" });
      db.prepare("UPDATE cache SET at=? WHERE k=?").run(index + 1, "asset:room:body:" + index);
    }
    await cache.pruneAssetCache();
    const assets = db.prepare("SELECT k FROM cache WHERE k LIKE 'asset:%'").all() as { k: string }[];
    assert.equal(assets.length, MOBILE_ASSET_ENTRY_LIMIT);
    assert.equal(assets.some((row) => row.k === "asset:room:body:0"), false);
    assert.equal((await cache.read("overview")).rooms.value[0]?.roomId, "listed");

    const chunk = "y".repeat(2 * 1024 * 1024);
    for (let index = 0; index < 16; index++) {
      await cache.write("asset:bytes:" + index, { content: chunk });
    }
    await cache.pruneAssetCache();
    const bytes = db.prepare("SELECT sum(length(CAST(v AS BLOB))) AS total FROM cache WHERE k LIKE 'asset:%'").get() as { total: number };
    assert.equal(bytes.total <= MOBILE_ASSET_BYTE_LIMIT, true);
    assert.equal((db.prepare("SELECT count(*) AS n FROM cache WHERE k LIKE 'asset:%'").get() as { n: number }).n > 0, true);
    assert.equal((await cache.read("overview")).rooms.value[0]?.roomId, "listed");
  });
});
