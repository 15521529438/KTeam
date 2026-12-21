import * as SecureStore from "expo-secure-store";
import * as Crypto from "expo-crypto";
import * as SQLite from "expo-sqlite";
import type { Computer } from "./transport";
import {
  MobileLocalCache,
  mobileCacheDatabaseName,
  mobileCacheScope,
  type MobileCacheDatabase,
} from "../../src/protocol/mobile-local-cache";
import { mobileB64, mobileBytes, newMobileKeypair, type MobileKeypair } from "../../src/protocol/mobile-wire";
let identityTask: Promise<MobileKeypair> | undefined;
export function deviceIdentity(): Promise<MobileKeypair> {
  return identityTask ??= (async () => {
    const name = "kteam-mobile-device-key-v1";
    const saved = await SecureStore.getItemAsync(name);
    // Adopt an existing pairing identity on upgrade, so it is not another phone.
    const previous = saved ? JSON.parse(saved) : (await computers())[0]?.key;
    const key = previous ? { publicKey: mobileBytes(previous.publicKey, 32), secretKey: mobileBytes(previous.secretKey, 32) } : newMobileKeypair();
    if (!saved) await SecureStore.setItemAsync(name, JSON.stringify({ publicKey: mobileB64(key.publicKey), secretKey: mobileB64(key.secretKey) }), { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
    return key;
  })().catch(e => { identityTask = undefined; throw e; });
}
const INDEX = "kteam-computers-v1";
export async function computers(): Promise<Computer[]> {
  const ids: string[] = JSON.parse(
    (await SecureStore.getItemAsync(INDEX)) ?? "[]",
  );
  const rows = await Promise.all(
    ids.map((id) => SecureStore.getItemAsync("kteam-pc-" + id)),
  );
  return rows.filter(Boolean).map((v) => JSON.parse(v!));
}
export async function saveComputer(c: Computer) {
  const all = await computers();
  const ids = [
    ...new Set([c.installationId, ...all.map((v) => v.installationId)]),
  ];
  if (ids.length > 8) throw Error("最多连接 8 台电脑");
  await SecureStore.setItemAsync(
    "kteam-pc-" + c.installationId,
    JSON.stringify(c),
    { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY },
  );
  await SecureStore.setItemAsync(INDEX, JSON.stringify(ids));
}
export async function forgetComputer(c: Computer) {
  await SecureStore.deleteItemAsync("kteam-pc-" + c.installationId);
  const all = await computers();
  await SecureStore.setItemAsync(
    INDEX,
    JSON.stringify(
      all
        .filter((v) => v.installationId !== c.installationId)
        .map((v) => v.installationId),
    ),
  );
  const scope = mobileCacheScope(c);
  const open = databases.get(scope);
  if (open) {
    await (await open).closeAsync();
    databases.delete(scope);
  }
  await SQLite.deleteDatabaseAsync(mobileCacheDatabaseName(c));
  await SecureStore.deleteItemAsync("kteam-cache-key-" + c.installationId);
}
const databases = new Map<string, Promise<SQLite.SQLiteDatabase>>();
function cacheStore(d: SQLite.SQLiteDatabase) {
  const adapter: MobileCacheDatabase = {
    getFirst: async (sql, params = []) => (await d.getFirstAsync(sql, params as never)) ?? undefined,
    getAll: (sql, params = []) => d.getAllAsync(sql, params as never),
    run: (sql, params = []) => d.runAsync(sql, params as never),
    exec: (sql) => d.execAsync(sql),
  };
  return new MobileLocalCache(adapter);
}
export async function cache(c: Computer) {
  const scope = mobileCacheScope(c);
  let task = databases.get(scope);
  if (!task) {
    task = (async () => {
      let key = await SecureStore.getItemAsync(
        "kteam-cache-key-" + c.installationId,
      );
      if (!key) {
        key = Array.from(Crypto.getRandomBytes(32), (b) =>
          b.toString(16).padStart(2, "0"),
        ).join("");
        await SecureStore.setItemAsync(
          "kteam-cache-key-" + c.installationId,
          key,
          { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY },
        );
      }
      const d = await SQLite.openDatabaseAsync(mobileCacheDatabaseName(c));
      await d.execAsync(`PRAGMA key = "x'${key}'";`);
      const cipher = await d.getFirstAsync("PRAGMA cipher_version");
      if (!cipher) {
        await d.closeAsync();
        throw Error("加密缓存不可用");
      }
      await cacheStore(d).ensureSchema();
      return d;
    })();
    databases.set(scope, task);
    task.catch(() => databases.delete(scope));
  }
  return task;
}
async function store(c: Computer) {
  return cacheStore(await cache(c));
}
export async function readCache(c: Computer, k: string) {
  return (await store(c)).read(k);
}
export async function writeCache(c: Computer, k: string, v: any, current = () => true) {
  const cacheDb = await store(c);
  await cacheDb.write(k, v, current);
  if (!current()) return;
  if (k.startsWith("room-view:")) await cacheDb.pruneRoomViews(current);
  if (k.startsWith("asset:")) await cacheDb.pruneAssetCache(current);
}
export async function pruneRoomViews(c: Computer, current: () => boolean) {
  await (await store(c)).pruneRoomViews(current);
}
export async function clearCacheEntry(c: Computer, key: string, current = () => true) {
  await (await store(c)).clearEntry(key, current);
}
export async function clearRoomContent(c: Computer, roomId: string) {
  await (await store(c)).clearRoomContent(roomId);
}

export async function pruneAssetCache(c: Computer, current: () => boolean) {
  await (await store(c)).pruneAssetCache(current);
}
export async function savePending(c: Computer, id: string, value: any) {
  await (await store(c)).savePending(id, value);
}
export async function pending(c: Computer) {
  return (await store(c)).pending();
}
export async function clearPending(c: Computer, id: string) {
  await (await store(c)).clearPending(id);
}

export async function clearReadCache(c: Computer) {
  await (await store(c)).clearReadCache();
}

export async function selectComputer(c: Computer) {
  const all = await computers();
  await SecureStore.setItemAsync(
    INDEX,
    JSON.stringify([
      c.installationId,
      ...all
        .filter((v) => v.installationId !== c.installationId)
        .map((v) => v.installationId),
    ]),
  );
}
