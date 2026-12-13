import type {PeerExchange} from './peer-exchange.js';
import type {StatusBoardSnapshot} from './status-board.js';

export type CommandKind = 'inProgress' | 'blocked' | 'needsYou';
export interface CommandEntry {
  key: string;
  kind: CommandKind;
  item: StatusBoardSnapshot['blocks'][CommandKind][number];
}
export interface CommandRoom {
  key: string;
  roomId: string;
  title: string;
  entries: CommandEntry[];
}

/** A name is never an identity. Unscoped requests stay separate, even when their titles match. */
export function commandRooms(snapshot: StatusBoardSnapshot, filter?: CommandKind): CommandRoom[] {
  const rooms = new Map<string, CommandRoom>();
  for (const kind of ['needsYou', 'blocked', 'inProgress'] as const) {
    if (filter && kind !== filter) continue;
    snapshot.blocks[kind].forEach((item, index) => {
      const key = kind + ':' + index;
      const roomId = item.sourceRoomId || item.roomId;
      const roomKey = roomId ? 'room:' + roomId : key;
      const room = rooms.get(roomKey) ?? {
        key: roomKey, roomId, title: (item.sourceRoomId ? item.sourceRoomTitle : item.roomTitle) || '未关联会话', entries: [],
      };
      room.entries.push({key, kind, item});
      rooms.set(roomKey, room);
    });
  }
  return [...rooms.values()];
}

export interface CommandRoute {
  from: string;
  to: string;
  kind: 'request' | 'result';
  messageId: string;
  at?: string;
}

/** Only explicit, scoped handoff receipts have direction. Participant order is not a receipt. */
export function commandRoutes(exchanges: PeerExchange[], origins: string[], members: string[]): CommandRoute[] {
  const allowed = new Set(members), scope = new Set(origins), seen = new Set<string>();
  const routes: CommandRoute[] = [];
  for (const exchange of exchanges) {
    if (!scope.has(exchange.originId) || exchange.sentTo || exchange.participantIds.length !== 2) continue;
    for (const {from, to, kind, messageId, at} of exchange.handoffs ?? []) {
      if (!messageId || seen.has(messageId) || from === to || !allowed.has(from) || !allowed.has(to)) continue;
      if (!exchange.participantIds.includes(from) || !exchange.participantIds.includes(to)) continue;
      if (kind !== 'request' && kind !== 'result') continue;
      seen.add(messageId);
      routes.push({from, to, kind, messageId, at});
    }
  }
  // Parallel exchanges share their root time. Only order them by child work
  // timestamps when all receipts are dated. Older hosts retain per-exchange order.
  if (routes.every(route => route.at && Number.isFinite(Date.parse(route.at)))) {
    routes.sort((a,b) => Date.parse(a.at!) - Date.parse(b.at!) || Number(a.kind === 'result') - Number(b.kind === 'result'));
  }
  return routes.reverse();
}

export type Station = {key:string; botId?:string; name:string; entries:CommandEntry[]};

export function stationsFor(sector:CommandRoom & {room?: {memberAgentIds?:string[];botId?:string}}, bots:ReadonlyMap<string,{name:string}>) {
 const stations = new Map<string,Station>();
 for (const entry of sector.entries) {
  const {botId,memberName,label} = entry.item;
  const key = botId ? 'bot:'+botId : entry.key;
  const station:Station = stations.get(key) ?? {key,botId,name:memberName || (botId && bots.get(botId)?.name.replace(/ · KTeam .+$/,'')) || label,entries:[]};
  station.entries.push(entry);
  stations.set(key,station);
 }
 const room = sector.room;
 const ids = room?.memberAgentIds ?? (room?.botId ? [room.botId] : []);
 for (const botId of ids) {
  const key = 'bot:'+botId;
  const bot = bots.get(botId);
  if (bot && !stations.has(key)) stations.set(key,{key,botId,name:bot.name.replace(/ · KTeam .+$/,''),entries:[]});
 }
 return [...stations.values()];
}

/** Bring a cross-page pair into view without removing other stations from the map. */
export function routeStations(stations: Station[], route?: CommandRoute): Station[] {
  if (!route) return stations;
  const from = stations.find(station => station.botId === route.from);
  const to = stations.find(station => station.botId === route.to);
  if (!from || !to || from === to) return stations;
  return [from, to, ...stations.filter(station => station !== from && station !== to)];
}
