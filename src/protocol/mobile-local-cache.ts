import { assetRoomPrefix } from "./mobile-offline-asset.js";
import type { MobileOverview } from "./mobile-sync.js";

/** Local history stays until revoke, lost room access, user wipe, or these capacity limits. */
export const MOBILE_ROOM_VIEW_LIMIT = 32;
export const MOBILE_ASSET_ENTRY_LIMIT = 240;
export const MOBILE_ASSET_BYTE_LIMIT = 24 * 1024 * 1024;

export const MOBILE_CACHE_SCHEMA =
  "CREATE TABLE IF NOT EXISTS cache(k TEXT PRIMARY KEY,v TEXT NOT NULL,at INTEGER NOT NULL); DROP TABLE IF EXISTS messages";

export type MobileCacheRow = { v: string; at: number };

export type MobileCacheDatabase = {
  getFirst<T>(sql: string, params?: readonly unknown[]): Promise<T | undefined>;
  getAll<T>(sql: string, params?: readonly unknown[]): Promise<T[]>;
  run(sql: string, params?: readonly unknown[]): Promise<unknown>;
  exec(sql: string): Promise<unknown>;
};

export function mobileCacheScope(computer: { installationId: string; credentialId: string }) {
  return computer.installationId + "-" + computer.credentialId;
}

export function mobileCacheDatabaseName(computer: { installationId: string; credentialId: string }) {
  return "kteam-" + mobileCacheScope(computer) + ".db";
}

export function parseMobileCacheValue(row: MobileCacheRow | undefined) {
  return row ? JSON.parse(row.v) : undefined;
}

export function restoreMobileOverview(
  cached: MobileOverview | undefined,
  rooms: unknown,
  bots: unknown,
): MobileOverview {
  if (cached && typeof cached === "object") return cached;
  return {
    ...(Array.isArray(rooms) ? { rooms: { value: rooms } } : {}),
    ...(Array.isArray(bots) ? { bots: { value: bots } } : {}),
  };
}

export function mobileDirectoryPlaceholder(overviewReady: boolean, roomCount: number) {
  return !overviewReady && roomCount === 0 ? "正在读取已保存的会话…" : undefined;
}

export function mobileHistoryPlaceholder(input: {
  cacheReady: boolean;
  offline: boolean;
  historyState: "loading" | "ready" | "failed";
  availableHistory: boolean;
}) {
  if (!input.cacheReady) return "正在读取已保存的消息…";
  if (input.offline) return "没有已缓存的消息";
  if (input.historyState === "loading") return "正在读取消息…";
  if (input.historyState === "failed") return "暂时无法读取消息";
  return input.availableHistory ? "当前页没有可显示的消息" : "还没有消息";
}

export function mobileFilesPlaceholder(input: {
  overviewReady: boolean;
  filesReady: boolean;
  offline: boolean;
}) {
  if (!input.overviewReady || !input.filesReady) return "正在读取已保存的产物…";
  return input.offline
    ? "手机还没有保存产物。连接电脑后可同步最近的文件。"
    : "生成的报告、文档和图片会显示在这里。";
}

const PRUNE_ROOM_VIEWS_SQL = `
  DELETE FROM cache WHERE k LIKE 'room-view:%' AND k NOT IN (
    SELECT k FROM (
      SELECT k FROM cache WHERE k LIKE 'room-view:%' ORDER BY at DESC, k LIMIT ?
    )
  )
`;

const PRUNE_ASSET_CACHE_SQL = `
  DELETE FROM cache WHERE k IN (
    SELECT k FROM (
      SELECT k,
        row_number() OVER (ORDER BY at DESC, k) AS entry_count,
        sum(length(CAST(v AS BLOB))) OVER (ORDER BY at DESC, k) AS total_bytes
      FROM cache WHERE k LIKE 'asset:%'
    ) WHERE entry_count > ? OR total_bytes > ?
  )
`;

export class MobileLocalCache {
  constructor(private readonly db: MobileCacheDatabase, private readonly now = () => Date.now()) {}

  async ensureSchema() {
    await this.db.exec(MOBILE_CACHE_SCHEMA);
  }

  async read(key: string) {
    const row = await this.db.getFirst<MobileCacheRow>("SELECT v,at FROM cache WHERE k=?", [key]);
    if (!row) return undefined;
    const value = parseMobileCacheValue(row);
    await this.db.run("UPDATE cache SET at=? WHERE k=?", [this.now(), key]);
    return value;
  }

  async write(key: string, value: unknown, current = () => true) {
    if (!current()) return;
    await this.db.run(
      "INSERT INTO cache(k,v,at) VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v,at=excluded.at",
      [key, JSON.stringify(value), this.now()],
    );
  }

  async clearEntry(key: string, current = () => true) {
    if (current()) await this.db.run("DELETE FROM cache WHERE k=?", [key]);
  }

  async clearRoomContent(roomId: string) {
    const prefix = assetRoomPrefix(roomId);
    await this.db.run(
      "DELETE FROM cache WHERE k IN (?, ?) OR substr(k,1,?) = ?",
      ["room-view:" + roomId, "draft:" + roomId, prefix.length, prefix],
    );
  }

  async pruneRoomViews(current = () => true) {
    if (!current()) return;
    await this.db.run(PRUNE_ROOM_VIEWS_SQL, [MOBILE_ROOM_VIEW_LIMIT]);
  }

  async pruneAssetCache(current = () => true) {
    if (!current()) return;
    await this.db.run(PRUNE_ASSET_CACHE_SQL, [MOBILE_ASSET_ENTRY_LIMIT, MOBILE_ASSET_BYTE_LIMIT]);
  }

  async pending() {
    return (
      await this.db.getAll<{ k: string; v: string }>(
        "SELECT k,v FROM cache WHERE k LIKE 'pending:%' ORDER BY at",
      )
    ).map((row) => ({ key: row.k, ...JSON.parse(row.v) }));
  }

  async savePending(id: string, value: unknown) {
    await this.db.run(
      "INSERT OR REPLACE INTO cache(k,v,at) VALUES(?,?,?)",
      ["pending:" + id, JSON.stringify(value), this.now()],
    );
  }

  async clearPending(id: string) {
    await this.db.run("DELETE FROM cache WHERE k=?", ["pending:" + id]);
  }

  async clearReadCache() {
    await this.db.exec(
      "DELETE FROM cache WHERE k NOT LIKE 'pending:%' AND k NOT LIKE 'tool-intent:%';",
    );
  }
}
