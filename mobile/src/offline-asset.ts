import {
  assetContentKey, resolveMobileAsset, type AssetOptions, type AssetPreview, type AssetTarget,
} from "../../src/protocol/mobile-offline-asset";
import { clearCacheEntry, pruneAssetCache, readCache, writeCache } from "./storage";
import type { Computer } from "./transport";

export function readMobileAsset(
  computer: Computer,
  target: AssetTarget,
  call: (method: string, input: Record<string, unknown>, timeoutMs?: number) => Promise<any>,
  current: () => boolean,
  online: () => boolean,
  options?: AssetOptions,
) {
  const key = assetContentKey(target);
  const { roomId } = target;
  const remote = async (): Promise<AssetPreview> => {
    if ("toolCallId" in target) {
      const value = await call("artifacts.preview", { roomId, toolCallId: target.toolCallId }, 12000);
      return { name: value.name, kind: value.kind, content: value.content, mediaType: value.mediaType,
        sha256: value.sha256 ?? target.sha256 };
    }
    const value = await call("attachments.preview", { roomId, messageId: target.messageId, fileId: target.fileId }, 12000);
    const meta = { name: target.name, sha256: value.file?.sha256 ?? target.sha256 };
    if (value.image) return { ...meta, kind: "image", content: value.image.base64, mediaType: value.image.mediaType };
    if (typeof value.download === "string") return { ...meta, kind: "download", content: value.download };
    if (typeof value.preview === "string") return { ...meta,
      kind: target.extension === "md" ? "markdown" : target.extension === "html" ? "html" : "text",
      content: value.preview, truncated: value.truncated === true };
    return { ...meta, kind: "unsupported", content: "" };
  };
  return resolveMobileAsset(target, {
    read: () => readCache(computer, key),
    remote,
    write: preview => writeCache(computer, key, preview, current).then(() => pruneAssetCache(computer, current)),
    remove: () => clearCacheEntry(computer, key, current),
    current,
    online,
  }, options);
}
