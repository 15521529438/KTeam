import type { MobileRoomUpdate } from "./mobile-sync.js";

/** A connection-local reference to read parameters only. Never store it in the offline room view. */
export type MobileRoomWindow = {
  roomId: string;
  cursor: string;
  messageIds: string[];
  dailyCardIds?: string[];
  windowRef: string;
};

type WindowInput = Omit<MobileRoomWindow, "cursor" | "windowRef"> & { cursor?: string };
type WindowRequest = WindowInput | Pick<MobileRoomWindow, "roomId" | "windowRef">;
type WindowReply = Omit<MobileRoomUpdate, "cursor"> & {
  messages: { toSequence?: number | null; hasMoreAfter?: boolean };
  errors?: { section: string }[];
  cursor?: string;
  previousCursor?: string | null;
  cursorUnchanged?: true;
  windowRef?: string;
};

function sameIds(a: string[] | undefined, b: string[] | undefined) {
  return a === b || (a !== undefined && b !== undefined && a.length === b.length && a.every((id, i) => b[i] === id));
}

export async function readMobileRoomWindow(
  input: WindowInput,
  previous: MobileRoomWindow | undefined,
  read: (request: WindowRequest) => Promise<WindowReply>,
  canRetry: () => boolean,
) {
  const reuse = previous && previous.roomId === input.roomId && previous.cursor === input.cursor &&
    sameIds(previous.messageIds, input.messageIds) && sameIds(previous.dailyCardIds, input.dailyCardIds);
  let compact = false;
  let reply: WindowReply;
  if (reuse) {
    try {
      reply = await read({ roomId: input.roomId, windowRef: previous.windowRef });
      compact = true;
    } catch (error) {
      // Only the read can be repeated, and only while the same room and connection are current.
      if (!(error instanceof Error) || !["mobile_window_expired", "unknown_field"].includes(error.message) || !canRetry())
        throw error;
      reply = await read(input);
    }
  } else {
    reply = await read(input);
  }
  if (reply.cursorUnchanged && (!compact || reply.reset || reply.cursor !== undefined))
    throw Error("mobile_window_invalid");
  const cursor = reply.cursorUnchanged ? input.cursor : reply.cursor;
  if (typeof cursor !== "string" || !cursor) throw Error("mobile_window_invalid");
  const update = { ...reply, cursor, previousCursor: compact ? input.cursor : reply.previousCursor };
  const window = typeof reply.windowRef === "string" && reply.windowRef.length === 36
    ? { ...input, cursor, windowRef: reply.windowRef } : undefined;
  return { update, window };
}
