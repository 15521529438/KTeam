import {DatabaseSync} from 'node:sqlite';
import {closeSync, constants, lstatSync, openSync, realpathSync} from 'node:fs';
import {basename, dirname, join} from 'node:path';
import {KTeamError} from '../../errors.js';
import {messageTextFromAttributedBody} from './attributed-body.js';
import {appleDateToIso, type ChatMessage, type Conversation} from './contract.js';

const textLimit = 4000;

function openError(error: unknown, database?: string): KTeamError {
  const {code, errcode} = error as NodeJS.ErrnoException & {errcode?: number};
  if (code === 'ENOENT') return new KTeamError('imessage_database_missing');
  if (code === 'EACCES' || code === 'EPERM') return new KTeamError('imessage_permission_required');
  // SQLITE_CANTOPEN can also mean a missing sidecar or an I/O issue. Check the
  // file itself without reading messages before directing someone to grant access.
  if (database && typeof errcode === 'number' && (errcode & 255) === 14) {
    try {
      closeSync(openSync(database, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK));
    } catch (cause) {return openError(cause);}
  }
  return new KTeamError('imessage_unavailable');
}

export function openMessagesDatabase(path: string): DatabaseSync {
  let stat;
  try {stat = lstatSync(path);} catch (error) {throw openError(error);}
  if (!stat.isFile() || stat.isSymbolicLink()) throw new KTeamError('imessage_unavailable');
  let resolvedFile: string;
  let resolvedParent: string;
  try {
    resolvedFile = realpathSync(path);
    resolvedParent = realpathSync(dirname(path));
  } catch (error) {throw openError(error);}
  // Parent directories may be symlinks (macOS /var). The database file itself may not.
  if (resolvedFile !== join(resolvedParent, basename(path))) throw new KTeamError('imessage_unavailable');
  try {
    const db = new DatabaseSync(path, {readOnly: true});
    try {db.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = 2000');}
    catch (error) {db.close(); throw error;}
    return db;
  } catch (error) {throw openError(error, path);}
}

function textCell(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.replaceAll('\0', '');
  return cleaned.trim() ? cleaned : null;
}

function clip(text: string): {text: string; truncated: boolean} {
  const chars = [...text];
  if (chars.length <= textLimit) return {text, truncated: false};
  return {text: chars.slice(0, textLimit).join(''), truncated: true};
}

function bodyText(value: unknown): string | undefined {
  if (!value) return;
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return messageTextFromAttributedBody(value);
}

function titleFor(displayName: string, handles: string[], identifier: string) {
  if (displayName.trim()) return displayName.trim().slice(0, 256);
  if (handles.length === 1) return handles[0]!;
  if (handles.length > 1) return '群聊';
  return identifier.slice(0, 256);
}

export function queryConversations(db: DatabaseSync, limit: number): Conversation[] {
  const rows = db.prepare(`SELECT c.guid AS guid, c.chat_identifier AS identifier, c.display_name AS displayName,
    CAST(max(m.date) AS TEXT) AS lastDate
    FROM chat c
    JOIN chat_message_join cmj ON cmj.chat_id = c.ROWID
    JOIN message m ON m.ROWID = cmj.message_id
    WHERE c.service_name = 'iMessage' AND c.guid IS NOT NULL
    GROUP BY c.ROWID
    ORDER BY lastDate DESC
    LIMIT ?`).all(limit) as {guid?: unknown; identifier?: unknown; displayName?: unknown; lastDate?: unknown}[];
  const handles = db.prepare(`SELECT h.id AS id FROM handle h
    JOIN chat_handle_join chj ON chj.handle_id = h.ROWID
    JOIN chat c ON c.ROWID = chj.chat_id
    WHERE c.guid = ? AND h.id IS NOT NULL LIMIT 32`);
  const conversations: Conversation[] = [];
  for (const row of rows) {
    if (typeof row.guid !== 'string' || !row.guid || row.guid.length > 300 || /[\u0000-\u001f\u007f]/.test(row.guid)) continue;
    const participants = (handles.all(row.guid) as {id?: unknown}[])
      .flatMap(item => typeof item.id === 'string' && item.id && item.id.length <= 256 ? [item.id] : []);
    const lastAt = appleDateToIso(row.lastDate);
    conversations.push({
      chatId: row.guid,
      title: titleFor(typeof row.displayName === 'string' ? row.displayName : '', participants, typeof row.identifier === 'string' ? row.identifier : row.guid),
      handles: participants,
      service: 'iMessage',
      ...(lastAt ? {lastAt} : {}),
    });
  }
  return conversations;
}

export function queryMessages(db: DatabaseSync, chatId: string, limit: number): ChatMessage[] {
  const rows = db.prepare(`SELECT m.guid AS guid, m.text AS text, m.attributedBody AS body, CAST(m.date AS TEXT) AS date,
    m.is_from_me AS fromMe, h.id AS handle
    FROM message m
    JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
    JOIN chat c ON c.ROWID = cmj.chat_id
    LEFT JOIN handle h ON h.ROWID = m.handle_id
    WHERE c.guid = ? AND c.service_name = 'iMessage'
    ORDER BY m.date DESC
    LIMIT ?`).all(chatId, limit) as {guid?: unknown; text?: unknown; body?: unknown; date?: unknown; fromMe?: unknown; handle?: unknown}[];
  return rows.flatMap((row, index) => {
    const plain = textCell(row.text) ?? bodyText(row.body) ?? null;
    const clipped = plain ? clip(plain) : undefined;
    const id = typeof row.guid === 'string' && row.guid ? row.guid : chatId + ':' + index;
    const fromMe = row.fromMe === 1 || row.fromMe === true;
    return [{
      id,
      text: clipped?.text ?? null,
      textUnavailable: !clipped,
      truncated: clipped?.truncated ?? false,
      at: appleDateToIso(row.date) ?? null,
      fromMe,
      sender: fromMe ? '我' : typeof row.handle === 'string' && row.handle ? row.handle : '对方',
    }];
  }).reverse();
}

export function queryRecipient(db: DatabaseSync, handle: string): boolean {
  const row = db.prepare(`SELECT h.id AS id FROM handle h
    JOIN chat_handle_join chj ON chj.handle_id = h.ROWID
    JOIN chat c ON c.ROWID = chj.chat_id
    WHERE c.service_name = 'iMessage' AND h.id = ?
    LIMIT 1`).get(handle) as {id?: unknown} | undefined;
  return row?.id === handle;
}

function read<T>(path: string, query: (db: DatabaseSync) => T): T {
  const db = openMessagesDatabase(path);
  try {return query(db);} catch (error) {
    if (error instanceof KTeamError) throw error;
    throw openError(error, path);
  } finally {db.close();}
}

export function readConversations(path: string, limit: number) {
  return read(path, db => queryConversations(db, limit));
}
export function readChatMessages(path: string, chatId: string, limit: number) {
  return read(path, db => queryMessages(db, chatId, limit));
}
export function recipientExists(path: string, handle: string) {
  return read(path, db => queryRecipient(db, handle));
}
