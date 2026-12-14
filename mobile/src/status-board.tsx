import { TouchButton } from "./touch";
import React, { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { Animated, Easing, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { ArrowUpRight, ChevronLeft, ChevronRight, Inbox, Layers, MessagesSquare, MoveRight, Pause, Play, Radar, RefreshCw } from "lucide-react-native";
import Svg, { Circle, Defs, G, Line, Path, RadialGradient, Stop } from "react-native-svg";
import { commandKinds, commandRooms, commandRoutes, entryTime, orderedWork, routeStations, stationsFor, type CommandEntry, type CommandRoom, type CommandKind, type CommandRoute, type Station } from "../../src/protocol/command-map";
import { mobileGroupMemberIds } from "../../src/protocol/mobile-sync";
import type { PeerExchange } from "../../src/protocol/peer-exchange";
import type { StatusBoardSnapshot } from "../../src/protocol/status-board";
import { MobileAvatar } from "./avatar";

type BoardColors = { bg: string; user: string; text: string; muted: string; green: string; panel: string; line: string };
type DirectoryRoom = { roomId: string; title: string; kind: string; revision?: number; memberAgentIds?: string[] };
type BoardProps = {
  colors: BoardColors;
  dark: boolean;
  call(method: "statusBoard.view" | "statusBoard.refresh"): Promise<StatusBoardSnapshot | { neverRan: true }>;
  call(method: "group.members", input: { roomId: string }): Promise<{ members: Parameters<typeof mobileGroupMemberIds>[0] }>;
  call(method: "peerExchanges.list", input: { roomId: string; originIds: string[] }): Promise<{ exchanges: PeerExchange[] }>;
  directory: DirectoryRoom[];
  bots: { name: string; id: string }[];
  button(label: string, onPress: () => void, icon?: React.ReactNode, disabled?: boolean): React.ReactNode;
  offline: boolean;
  motion: boolean;
  onInbox(): void;
  onOpenRoom(id: string): void;
};

function boardTheme(colors: BoardColors, dark: boolean) {
  const kinds = {
    inProgress: { label: "进行中", color: dark ? "#70e1ce" : "#087268" },
    completed: { label: "已交付", color: dark ? "#91baff" : "#245fb2" },
    blocked: { label: "受阻或待核", color: dark ? "#ff948a" : "#b13c36" },
    needsYou: { label: "待处理", color: dark ? "#ffda92" : "#8d5708" },
    inactive: { label: "其他状态", color: dark ? "#b4b7cd" : "#575e78" },
  } satisfies Record<CommandKind, { label: string; color: string }>;
  const map = dark ? "#081b20" : "#eff8f6";
  return {
    colors, kinds, map,
    glow: dark ? "#64ede4" : "#6dcbb8",
    dust: dark ? "#84e7df" : "#297e78",
    disabled: dark ? "#607b77" : "#9dafab",
    transferColor: { request: kinds.needsYou.color, result: kinds.inProgress.color },
    styles: boardStyles(colors, map, dark),
  };
}

const BoardTheme = React.createContext<ReturnType<typeof boardTheme> | null>(null);
function useBoardTheme() {
  const theme = React.useContext(BoardTheme);
  if (!theme) throw Error("missing_board_theme");
  return theme;
}

function workTime(entry: CommandEntry) {
  const stamp = entryTime(entry);
  if (!stamp || !Number.isFinite(Date.parse(stamp))) return undefined;
  return new Date(stamp).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

const pageSize = 6;
const transferDuration = 1850;
const center = { x: 160, y: 120 };
const anchor = ({ x, y }: typeof center) => ({ left: `${x / 320 * 100}%`, top: `${y / 260 * 100}%` } as const);

function usePhase(duration: number) {
  const phase = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const animation = Animated.timing(phase, {
      toValue: 1, duration, easing: Easing.linear, isInteraction: false, useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [phase, duration]);
  return phase;
}

function NodeVisual({ active, related, motion, children }: {
  active: boolean; related: boolean; motion?: boolean; children: React.ReactNode;
}) {
  const { styles } = useBoardTheme();
  const target = active ? 1 : related ? 0.85 : 0;
  const focus = useRef(new Animated.Value(target)).current;
  useEffect(() => {
    if (!motion) { focus.setValue(target); return; }
    const shift = Animated.timing(focus, {
      toValue: target, duration: 240, easing: Easing.out(Easing.cubic), useNativeDriver: true, isInteraction: false,
    });
    shift.start();
    return () => shift.stop();
  }, [focus, target, motion]);
  return <Animated.View style={[styles.visual, {
    opacity: focus.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1] }),
    transform: [{ scale: focus.interpolate({ inputRange: [0, 1], outputRange: [0.9, 1] }) }],
  }]}>{children}</Animated.View>;
}

type Point = typeof center;
const positions: [number, number][][] = [
  [], [[230,120]], [[58,95],[262,146]], [[64,57],[254,49],[159,202]],
  [[68,48],[252,48],[252,191],[68,191]], [[160,32],[267,89],[223,201],[96,201],[53,89]],
  [[104,35],[216,35],[270,120],[216,203],[104,203],[50,120]],
];

// Three static paths keep the decorative star field independent of work counts and render cycles.
const nebula = [[44,150],[89,58],[174,182],[226,104],[287,52],[284,205]];
const dust = [560, 260, 52].map((count, layer) => Array.from({ length: count }, (_, i) => {
  const [cx, cy] = nebula[i % nebula.length];
  const angle = i * 2.4 + layer, radius = 65 * ((i * 0.75488) % 1) ** 1.5;
  const x = cx + radius * Math.sin(angle), y = cy + radius * Math.cos(angle) * 0.72;
  return `M${x.toFixed(1)} ${y.toFixed(1)}h0.1`;
}).join(""));

function trajectory(start: Point, end: Point, nodes: Point[]) {
  const dx = end.x - start.x, dy = end.y - start.y, length = Math.hypot(dx, dy);
  const distance = ((start.x - center.x) * dy - (start.y - center.y) * dx) / length;
  const bend = (Math.sign(distance) || 1) * Math.max(9, 58 - Math.abs(distance));
  const mid = { x: start.x + dx / 2 + dy * bend / length, y: start.y + dy / 2 - dx * bend / length };
  const path = `M${start.x} ${start.y} Q${mid.x + dy * bend / length} ${mid.y - dx * bend / length} ${end.x} ${end.y}`;
  const at = (t: number) => ({
    x: start.x + dx * t + 4 * t * (1 - t) * dy * bend / length,
    y: start.y + dy * t - 4 * t * (1 - t) * dx * bend / length,
  });
  const step = [0.5, 0.6, 0.4, 0.7, 0.3, 0.75, 0.25].find(t => {
    const { x, y } = at(t);
    return nodes.every(node => Math.abs(x - node.x) > 48 || y < node.y - 27 || y > node.y + 54);
  }) ?? 0.5;
  const arrow = at(step), tangent = at(step + 0.001);
  return { at, arrow, path, angle: Math.atan2(tangent.y - arrow.y, tangent.x - arrow.x) * 180 / Math.PI };
}

// The beam, its tail and both terminal pulses share one native clock for a single receipt.
const Signal = React.memo(function Signal({ arc, size, color }: {
  arc: ReturnType<typeof trajectory>; size: { width: number; height: number }; color: string;
}) {
  const { styles, colors } = useBoardTheme();
  const phase = usePhase(transferDuration);
  const samples = Array.from({ length: 17 }, (_, i) => arc.at(i / 16));
  return <View pointerEvents="none" style={StyleSheet.absoluteFill}>
    {[0, 1].map(endpoint => {
      const start = endpoint ? 0.67 : 0;
      return <Animated.View key={endpoint} style={[styles.pulse, anchor(arc.at(endpoint)), {
        borderColor: color, shadowColor: color,
        opacity: phase.interpolate({ inputRange: [start, start + 0.08, start + 0.32], outputRange: [0, 1, 0], extrapolate: "clamp" }),
        transform: [{ scale: phase.interpolate({
          inputRange: [start, start + 0.32], outputRange: [1, 1.9], extrapolate: "clamp",
        }) }],
      }]} />;
    })}
    {Array.from({ length: 12 }, (_, i) => {
      const start = 0.07 + 0.009 * i;
      const inputRange = samples.map((_, j) => start + 0.65 * j / (samples.length - 1));
      const axis = (key: keyof Point, scale: number) => phase.interpolate({
        inputRange, outputRange: samples.map(p => scale * p[key]), extrapolate: "clamp",
      });
      return <Animated.View key={i} style={[styles.signal, {
        backgroundColor: i ? color : colors.text, shadowColor: color,
        opacity: phase.interpolate({
          inputRange: [start, start + 0.1, start + 0.55, start + 0.65],
          outputRange: [0, 1 - i * 0.07, 1 - i * 0.07, 0], extrapolate: "clamp",
        }),
        transform: [
          { translateX: axis("x", size.width / 320) }, { translateY: axis("y", size.height / 260) }, { scale: 1 - i * 0.07 },
        ],
      }]} />;
    })}
  </View>;
}, (a, b) => a.arc.path === b.arc.path && a.color === b.color &&
  a.size.width === b.size.width && a.size.height === b.size.height);

function WorkMap({ entries, room, selected, selectedKind, motion, onSelect, empty, route, pass, paused }: {
  entries: Station[]; room?: string; selected?: number; selectedKind?: CommandKind; motion?: boolean; onSelect?(index: number): void;
  empty?: string; route?: CommandRoute; pass?: number; paused?: boolean;
}) {
  const { styles, colors, kinds, transferColor, glow, map, dust: stars } = useBoardTheme();
  const [size, setSize] = useState({ width: 0, height: 0 });
  const hub = entries.length === 1 && room ? { x: 90, y: center.y } : center;
  const points = entries.map(({ entries: work }, index) => {
    const [x, y] = positions[entries.length][index];
    const point = room || entries.length > 1 ? { x, y } : center;
    const primary = index === selected && selectedKind ? selectedKind : work[0]?.kind;
    return { ...point, color: primary ? kinds[primary].color : colors.muted };
  });
  const start = route && points[entries.findIndex(node => node.botId === route.from)];
  const end = route && points[entries.findIndex(node => node.botId === route.to)];
  const arc = start && end && start !== end ? trajectory(start, end, [hub, ...points]) : undefined;
  const beam = route && transferColor[route.kind];
  return <View style={styles.map} onLayout={event => setSize(event.nativeEvent.layout)}>
    <Svg width="100%" height="100%" viewBox="0 0 320 260" preserveAspectRatio="none" pointerEvents="none">
      <Defs>
        <RadialGradient id="glow">
          <Stop offset="0" stopColor={glow} stopOpacity={0.65} />
          <Stop offset="0.4" stopColor={stars} stopOpacity={0.2} />
          <Stop offset="1" stopColor={map} stopOpacity={0} />
        </RadialGradient>
      </Defs>
      {nebula.map(([cx, cy]) => <Circle key={cx} cx={cx} cy={cy} r={58} fill="url(#glow)" opacity={0.48} />)}
      {dust.map((d, i) => <Path key={i} d={d} stroke={stars} strokeWidth={0.7 + i * 0.6}
        opacity={0.3 + i * 0.22} strokeLinecap="round" fill="none" />)}
      <Circle cx={hub.x} cy={hub.y} r="78" fill="url(#glow)" />
      <Circle cx={hub.x} cy={hub.y} r="35" fill="none" stroke={colors.green} strokeOpacity={0.36} strokeDasharray="2 5" />
      {!!room && points.map(({ x, y, color }, index) =>
        <G key={entries[index].key} opacity={index === selected ? 1 : 0.56}>
          <Line x1={hub.x} y1={hub.y} x2={x} y2={y} stroke={color} strokeWidth={1} strokeDasharray="2 3" />
          <Circle cx={x} cy={y} r="42" fill="url(#glow)" />
          <Circle cx={x} cy={y} r="26" stroke={color} strokeOpacity={0.4} fill="none" />
        </G>)}
      {arc && beam && <G>
        <Path d={arc.path} fill="none" stroke={beam} strokeWidth="11" opacity={0.08} />
        <Path d={arc.path} fill="none" stroke={beam} strokeWidth="5" opacity={0.17} />
        <Path d={arc.path} fill="none" stroke={beam} strokeWidth="1.6" />
        <Path d="M-6 -5L6 0L-6 5L-3 0Z" fill={beam}
          transform={`translate(${arc.arrow.x} ${arc.arrow.y}) rotate(${arc.angle})`} />
      </G>}
    </Svg>
    {motion && !paused && arc && beam && size.width > 0 &&
      <Signal key={route?.messageId + ":" + pass} arc={arc} size={size} color={beam} />}
    {!!room && <View style={[styles.node, anchor(hub)]}>
      <View style={[styles.disc, { borderColor: colors.green }]}><MessagesSquare size={20} color={colors.green} /></View>
      <Text style={styles.nodeLabel} maxFontSizeMultiplier={1.2} numberOfLines={1}>{room}</Text>
    </View>}
    {entries.map(({ botId, name, key, entries: work }, index) => {
      const active = index === selected;
      const { color } = points[index];
      const parts = [...new Set(work.map(row => row.kind))];
      return <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected: active }}
        accessibilityLabel={[name, `${work.length} 项工作`, ...parts.map(kind => kinds[kind].label)].join("，")}
        onPress={() => onSelect?.(index)} style={[styles.node, anchor(points[index])]}>
        <NodeVisual active={active} related={points[index] === start || points[index] === end} motion={motion}>
          <View style={[styles.disc, { borderColor: color, backgroundColor: active ? colors.user : colors.panel }]}>
            {botId || work[0]?.item.memberName ? <MobileAvatar id={botId} name={name} size={34} /> :
              <Layers size={19} color={color} />}
            {parts.length > 1 && <View style={styles.markers}>
              {parts.map(kind => <View key={kind} style={[styles.marker, { backgroundColor: kinds[kind].color }]} />)}
            </View>}
          </View>
          <Text style={[styles.nodeLabel, { color: active ? colors.panel : color, backgroundColor: active ? color : colors.panel }]}
            numberOfLines={1} maxFontSizeMultiplier={1.2}>{name}</Text>
        </NodeVisual>
      </Pressable>;
    })}
    {empty && <View style={styles.empty}>
      <Radar size={36} color={colors.green} />
      <Text style={[styles.mapTitle, { marginRight: 0, textAlign: "center" }]}>{empty}</Text>
    </View>}
  </View>;
}

function PageButtons({ index, total, label, change }: {
  index: number; total: number; label: string; change(index: number): void;
}) {
  const { styles, colors, disabled } = useBoardTheme();
  return <View style={styles.row}>
    <TouchButton accessibilityRole="button" accessibilityLabel={`上一${label}`} disabled={!index}
      style={styles.arrow} onPress={() => change(index - 1)}>
      <ChevronLeft color={index ? colors.text : disabled} size={19} />
    </TouchButton>
    <Text style={styles.counter}>{index + 1} / {total}</Text>
    <TouchButton accessibilityRole="button" accessibilityLabel={`下一${label}`} disabled={index + 1 === total}
      style={styles.arrow} onPress={() => change(index + 1)}>
      <ChevronRight color={index + 1 < total ? colors.text : disabled} size={19} />
    </TouchButton>
  </View>;
}

type RoomContext = Pick<BoardProps, "call" | "bots" | "motion" | "onInbox">;
type Contacts = { members: string[]; routes: CommandRoute[] };

type Selection = { roomKey: string; entryKey?: string; revision: number };

function RoomScene({ room, call, bots, motion, onInbox, originIds, memberAgentIds, selection, filter }: RoomContext & {
  room: CommandRoom; originIds?: string[]; memberAgentIds?: string[]; selection?: Selection; filter?: CommandKind;
}) {
  const [contacts, setContacts] = useState<Contacts | null>();
  const pending = useRef<Promise<Contacts> | null>(null);
  const roomId = room.roomId;
  useEffect(() => {
    if (!originIds?.length) return;
    let current = true;
    pending.current ??= Promise.all([
      call("group.members", { roomId }),
      call("peerExchanges.list", { roomId, originIds }),
    ]).then(([membership, data]) => {
      const members = mobileGroupMemberIds(membership.members).filter(id => !memberAgentIds || memberAgentIds.includes(id));
      return { members, routes: commandRoutes(data.exchanges, originIds, members) };
    });
    void pending.current.then(result => { if (current) setContacts(result); }, () => { if (current) setContacts(null); });
    return () => { current = false; };
  }, [call, roomId, originIds, memberAgentIds]);

  return <Stations key={selection?.revision ?? filter} room={room} initialEntry={selection?.entryKey}
    memberAgentIds={originIds?.length ? contacts?.members : filter ? undefined : memberAgentIds}
    contacts={contacts} loading={!!originIds?.length && contacts === undefined}
    bots={bots} motion={motion} onInbox={onInbox} />;
}

function Stations({ room, initialEntry, memberAgentIds, contacts, loading, bots, motion, onInbox }: Pick<RoomContext, "bots" | "motion" | "onInbox"> & {
  room: CommandRoom; initialEntry?: string; memberAgentIds?: string[]; contacts?: Contacts | null; loading: boolean;
}) {
  const { styles, kinds } = useBoardTheme();
  const [handoff, setHandoff] = useState(0);
  const [pass, setPass] = useState(0);
  const [playback, setPlayback] = useState<"single" | "sequence" | "paused">("single");
  const [pinned, setPinned] = useState<CommandRoute>();
  const routes = contacts?.routes ?? [];
  const people = useMemo(() => new Map(bots.map(bot => [bot.id, bot])), [bots]);
  const stations = routeStations(stationsFor({ ...room, room: { memberAgentIds } }, people), pinned);
  const initialKey = initialEntry ?? room.entries.find(row => row.kind === "inProgress")?.key;
  const [focus, setFocus] = useState(() => Math.max(0, stations.findIndex(node =>
    node.entries.some(row => row.key === initialKey))));
  const current = stations[focus] ? focus : 0;
  const selected = stations[current];
  const [index, setIndex] = useState(() => Math.max(0, selected?.entries.findIndex(row => row.key === initialKey) ?? -1));
  const entry = selected?.entries[index];
  const first = current - current % pageSize;
  const item = entry?.item;
  const pick = (next: number) => { setFocus(next); setIndex(0); };
  const endpoints = ({ from, to }: CommandRoute) => [from, to].map(id => stations.findIndex(node => node.botId === id));
  const locate = (next: number) => {
    setHandoff(next);
    const route = routes[next];
    const [from, to] = endpoints(route);
    if (from < 0 || to < 0) return;
    if (Math.floor(from / pageSize) !== Math.floor(to / pageSize)) {
      setPinned(route);
      if (current === from || current === to) setFocus(current === from ? 0 : 1);
      else pick(0);
    } else if (from < first || from >= first + pageSize) pick(from);
  };
  const targets = routes[handoff] ? endpoints(routes[handoff]) : [];
  const canLocate = targets.every(i => i >= 0) && targets.some(i => i < first || i >= first + pageSize);
  const pause = () => setPlayback("paused");
  const show = (next: number, sequence = false) => {
    locate(next);
    setPass(value => value + 1);
    setPlayback(sequence ? "sequence" : "single");
  };
  const playing = playback === "sequence";
  const advance = useEffectEvent(() => {
    if (handoff > 0) locate(handoff - 1);
    else setPlayback("single");
  });
  useEffect(() => {
    if (!motion) { setPlayback("paused"); return; }
    if (!playing) return;
    const timer = setTimeout(advance, transferDuration + 320);
    return () => clearTimeout(timer);
  }, [motion, playing, handoff]);
  return <>
    <WorkMap room={room.roomId ? room.title : undefined} entries={stations.slice(first, first + pageSize)}
      selected={current - first} selectedKind={entry?.kind} onSelect={i => { pause(); pick(first + i); }} motion={motion}
      route={routes[handoff]} pass={pass} paused={playback === "paused"} />
    {stations.length > pageSize && <View style={styles.bar}>
      <Text style={styles.mapTitle}>节点</Text>
      <PageButtons index={first / pageSize} total={Math.ceil(stations.length / pageSize)} label="页" change={page => { pause(); pick(page * pageSize); }} />
    </View>}
    {selected && <View style={styles.detail}>
      <View style={styles.bar}>
        <Text style={[styles.mapTitle, entry && { color: kinds[entry.kind].color }]}>{item?.label ?? "群成员"}</Text>
        {selected.entries.length > 1 && <PageButtons index={index} total={selected.entries.length} label="项" change={value => { pause(); setIndex(value); }} />}
      </View>
      <Text style={styles.context}>{[...new Set([item ? item.memberName : selected.name, room.title, item?.activity,
        entry ? workTime(entry) : "快照中暂无工作"].filter(Boolean))].join(" · ")}</Text>
      {item && "title" in item && !!item.title && <Text style={styles.subject}>{item.title}</Text>}
      {item && "kind" in item && (item.kind === "approval" || item.kind === "question") &&
        <TouchButton style={styles.inbox} accessibilityRole="button" onPress={onInbox}>
          <Inbox color={kinds.needsYou.color} size={16} />
          <Text style={{ color: kinds.needsYou.color }}>前往收件箱</Text>
        </TouchButton>}
    </View>}
    {!stations.length && !loading && contacts !== null && <Text style={styles.notice}>本次快照中该会话暂无工作记录。</Text>}
    {contacts === null && <Text style={styles.notice}>群内交接记录暂不可用，可手动刷新后重试。</Text>}
    {loading && <Text style={styles.notice}>正在读取群内交接…</Text>}
    {contacts && !routes.length && <Text style={styles.notice}>近期工作暂无可显示的交接记录。</Text>}
    {!!routes.length && <Handoffs routes={routes} people={people} index={handoff} locate={show} canLocate={canLocate}
      playing={playing} toggle={motion ? () => {
        if (playing) pause();
        else show(playback === "paused" && handoff > 0 ? handoff : routes.length - 1, true);
      } : undefined} />}
  </>;
}

function Handoffs({ routes, people, index, locate, canLocate, playing, toggle }: {
  routes: CommandRoute[]; people: ReadonlyMap<string, { name: string }>; index: number; locate(index: number): void;
  canLocate: boolean; playing: boolean; toggle?: () => void;
}) {
  const { styles, colors, transferColor } = useBoardTheme();
  const route = routes[index];
  const actor = (id: string) => {
    const name = people.get(id)?.name.replace(/ · KTeam .+$/, "") || "成员";
    return <View style={styles.actor}>
      <MobileAvatar id={id} name={name} size={32} />
      <Text style={styles.actorName}>{name}</Text>
    </View>;
  };
  const color = transferColor[route.kind];
  const Icon = playing ? Pause : Play;
  return <View style={styles.handoffs}>
    <View style={[styles.bar, { flexWrap: "wrap" }]}>
      <Text style={styles.mapTitle}>交接记录</Text>
      {toggle && <TouchButton style={styles.play} accessibilityRole="button"
        accessibilityLabel={playing ? "暂停交接回放" : "回放交接记录"} onPress={toggle}>
        <Icon size={15} color={colors.green} />
        <Text style={{ color: colors.green }}>{playing ? "暂停" : "回放"}</Text>
      </TouchButton>}
      {routes.length > 1 && <PageButtons index={index} total={routes.length} label="条交接" change={locate} />}
    </View>
    <TouchButton style={styles.row} accessibilityRole={canLocate || toggle ? "button" : "text"}
      accessibilityHint={canLocate ? "在地图上定位交接双方" : toggle ? "重放这一条交接" : undefined}
      disabled={!canLocate && !toggle} onPress={() => locate(index)}>
      {actor(route.from)}
      <View style={{ alignItems: "center" }}>
        <Text style={{ color }}>{route.kind === "request" ? "派发" : "回传"}</Text>
        <MoveRight size={26} color={color} />
        {canLocate && <Text style={{ color: colors.green, fontSize: 12 }}>定位到地图</Text>}
      </View>
      {actor(route.to)}
    </TouchButton>
  </View>;
}

function WorkList({ rooms, inspect }: { rooms: CommandRoom[]; inspect(room: CommandRoom, entry: CommandEntry): void }) {
  const { styles, colors, kinds } = useBoardTheme();
  const rows = useMemo(() => orderedWork(rooms), [rooms]);
  const [page, setPage] = useState(0);
  if (!rows.length) return null;
  const start = page * pageSize;
  return <View style={styles.workList}>
    <View style={styles.bar}>
      <Text style={styles.mapTitle}>工作记录 · {rows.length}</Text>
      {rows.length > pageSize && <PageButtons index={page} total={Math.ceil(rows.length / pageSize)}
        label="页记录" change={setPage} />}
    </View>
    {rows.slice(start, start + pageSize).map(({ sector, entry }) => {
      const { item, kind } = entry;
      const { color } = kinds[kind];
      return <TouchButton key={entry.key} style={styles.workRow} accessibilityRole="button"
        accessibilityHint="在地图中定位这项工作" onPress={() => inspect(sector, entry)}>
        <View style={[styles.marker, { backgroundColor: color }]} />
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={styles.workTitle} numberOfLines={1}>
            {[...new Set([item.memberName, sector.title].filter(Boolean))].join(" · ")}
          </Text>
          <View style={[styles.row, { gap: 8 }]}>
            <Text style={{ flex: 1, color, fontSize: 13 }} numberOfLines={2}>{[item.label, item.activity].filter(Boolean).join(" · ")}</Text>
            <Text style={styles.counter}>{workTime(entry)}</Text>
          </View>
        </View>
        <ChevronRight color={colors.muted} size={16} />
      </TouchButton>;
    })}
  </View>;
}

function CommandMap({ snapshot, motion, onInbox, onOpenRoom, call, bots, directory, offline, revealMap }: Omit<BoardProps, "button" | "colors" | "dark"> & {
  snapshot: StatusBoardSnapshot; revealMap(): void;
}) {
  const { styles, colors, kinds } = useBoardTheme();
  const [filter, setFilter] = useState<CommandKind>();
  const [selection, setSelection] = useState<Selection>();
  const select = (room: CommandRoom, entry?: CommandEntry) => {
    setSelection(previous => ({ roomKey: room.key, entryKey: entry?.key, revision: (previous?.revision ?? 0) + 1 }));
    if (entry) revealMap();
  };
  const rooms = useMemo(() => {
    const result = commandRooms(snapshot, filter);
    const active = result.findIndex(room => room.entries.some(row => row.kind === "inProgress"));
    if (active > 0) result.unshift(...result.splice(active, 1));
    if (!filter && !offline) {
      const included = new Set(result.map(room => room.roomId));
      for (const group of directory) {
        const { roomId } = group;
        if (group.kind !== "group" || !roomId || included.has(roomId)) continue;
        included.add(roomId);
        result.push({ key: "room:" + roomId, roomId, title: group.title || "群聊", entries: [] });
      }
    }
    return result;
  }, [snapshot, filter, offline, directory]);
  const roomIndex = Math.max(0, rooms.findIndex(room => room.key === selection?.roomKey));
  const room = rooms[roomIndex];
  const visible = directory.find(row => row.kind !== "peer" && row.roomId && row.roomId === room?.roomId);
  const group = visible?.kind === "group" ? visible : undefined;
  const originIds = !offline && group ? snapshot.origins?.find(origin => origin.roomId === group.roomId)?.originIds : undefined;
  return <View style={styles.board}>
    <View style={styles.filters}>
      {[undefined, ...commandKinds].map(kind => {
        const active = filter === kind;
        const color = kind ? kinds[kind].color : colors.text;
        const count = kind ? snapshot.numbers[kind] :
          commandKinds.reduce((total, key) => total + (snapshot.numbers[key] ?? 0), 0);
        const label = kind ? kinds[kind].label : "全部";
        return <TouchButton key={kind ?? "all"} accessibilityRole="button" accessibilityState={{ selected: active }}
          accessibilityLabel={`${label}，${count == null ? "请刷新快照" : count + " 项"}`} disabled={count == null}
          onPress={() => { setFilter(active ? undefined : kind); setSelection(undefined); }}
          style={[styles.filter, active && { backgroundColor: colors.user, borderColor: color }]}>
          <Text style={[styles.number, { color }]}>{count ?? "—"}</Text>
          <Text style={{ fontSize: 13, color }}>{label}</Text>
        </TouchButton>;
      })}
    </View>
    {room && <View style={styles.bar}>
      {visible ? <TouchButton style={[styles.row, { flex: 1, minHeight: 44, gap: 6 }]}
        accessibilityRole="button" accessibilityLabel={`打开会话，${visible.title}`} onPress={() => onOpenRoom(visible.roomId)}>
        <Text numberOfLines={1} style={[styles.mapTitle, { marginRight: 0 }]}>{visible.title}</Text>
        <ArrowUpRight size={16} color={colors.green} />
      </TouchButton> : <Text numberOfLines={1} style={styles.mapTitle}>{room.title}</Text>}
      {rooms.length > 1 && <PageButtons index={roomIndex} total={rooms.length} label="个会话"
        change={next => select(rooms[next])} />}
    </View>}
    {room ? <RoomScene
      key={JSON.stringify([room.key, group?.revision, group?.memberAgentIds, originIds])} selection={selection}
      room={room} filter={filter} memberAgentIds={offline ? undefined : group?.memberAgentIds}
      originIds={originIds} call={call} bots={bots} motion={motion} onInbox={onInbox} /> :
      <WorkMap entries={[]}
        empty={filter ? `暂无${kinds[filter].label}事项` : "本次快照暂无工作记录"} />}
    <WorkList key={filter} rooms={rooms} inspect={select} />
  </View>;
}

export function MobileStatusBoard({ colors, dark, call, button, offline, motion, onInbox, onOpenRoom, directory, bots }: BoardProps) {
  const theme = useMemo(() => boardTheme(colors, dark), [colors, dark]);
  const { styles } = theme;
  const [snapshot, setSnapshot] = useState<StatusBoardSnapshot>();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const refreshPending = useRef(false);
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);

  useEffect(() => {
    let active = true;
    void call("statusBoard.view").then(view => {
      if (active && "ranAt" in view) setSnapshot(view);
    }).catch(() => {
      if (active) setError("读取指挥室失败");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [call]);

  const refresh = async () => {
    if (offline || loading || refreshPending.current) return;
    refreshPending.current = true;
    setRefreshing(true);
    setError("");
    try {
      const view = await call("statusBoard.refresh");
      if (!("ranAt" in view)) throw new Error("missing_snapshot");
      setSnapshot(view);
    } catch {
      setError("刷新指挥室失败");
    } finally {
      refreshPending.current = false;
      setRefreshing(false);
    }
  };

  return <BoardTheme.Provider value={theme}><ScrollView ref={scroll} contentContainerStyle={styles.page}>
    <View style={styles.toolbar}>
      <View style={{ flex: 1 }}>
        {snapshot && <>
          <Text style={{ color: colors.text }}>工作中成员 {snapshot.numbers.workingMembers} · 团队 {snapshot.numbers.teams ?? "—"}</Text>
          <Text style={{ color: colors.muted, fontSize: 12 }}>上次刷新 {new Date(snapshot.ranAt).toLocaleString("zh-CN")}</Text>
        </>}
      </View>
      {button(refreshing ? "正在刷新…" : "手动刷新", () => void refresh(),
        <RefreshCw size={16} color={colors.green} />, offline || loading || refreshing)}
    </View>
    {offline && <Text style={{ color: colors.muted }}>离线，连接电脑后可刷新。</Text>}
    {!!error && <Text accessibilityRole="alert" style={{ color: colors.text }}>
      {error}{snapshot ? "，仍显示上次保存的结果。" : "。"}
    </Text>}
    {snapshot ? <>
      {!snapshot.run.ok && <Text accessibilityRole="alert" style={{ color: colors.text }}>
        刷新未完成，{snapshot.run.failures.map(failure => failure.source === "teams" ? "团队" : "成员").join("、")}读取失败。以下为本次可用结果。
      </Text>}
      {commandKinds.some(kind => snapshot.numbers[kind] == null || !snapshot.blocks[kind]) &&
        <Text style={{ color: colors.muted }}>旧快照未统计全部状态，请手动刷新查看完整分类。</Text>}
      {snapshot.limited && <Text style={{ color: colors.muted }}>工作记录读取有上限，每类最多展示 50 条。</Text>}
      <CommandMap key={snapshot.ranAt} snapshot={snapshot} motion={motion} onInbox={onInbox}
        directory={directory} bots={bots} call={call} offline={offline} onOpenRoom={onOpenRoom}
        revealMap={() => scroll.current?.scrollTo({ y: 0, animated: motion })} />
    </> : <View style={styles.board}>
      <WorkMap entries={[]}
        empty={loading ? "正在读取上次结果…" : refreshing ? "正在生成快照…" : "点击「手动刷新」生成团队快照"} />
    </View>}
  </ScrollView></BoardTheme.Provider>;
}

const boardStyles = (colors: BoardColors, map: string, dark: boolean) => StyleSheet.create({
  page: { padding: 14, paddingBottom: 36, gap: 12, maxWidth: 560, alignSelf: "center", width: "100%" },
  toolbar: { flexDirection: "row", alignItems: "center", gap: 8 },
  board: { borderRadius: 22, overflow: "hidden", backgroundColor: colors.panel, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line },
  filters: { padding: 10, gap: 4, flexDirection: "row", flexWrap: "wrap" },
  filter: { flexBasis: "30%", flexGrow: 1, paddingVertical: 6, gap: 1, alignItems: "center", borderRadius: 14, borderWidth: 1, borderColor: "transparent" },
  markers: { position: "absolute", bottom: -3, flexDirection: "row", gap: 2, borderRadius: 8, padding: 3, backgroundColor: colors.panel },
  marker: { width: 6, height: 6, borderRadius: 3 },
  workList: { paddingBottom: 8, borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.line },
  workTitle: { color: colors.text, fontWeight: "500", fontSize: 15 },
  workRow: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 58, paddingVertical: 10,
    marginHorizontal: 16, borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.line },
  number: { fontSize: 21, fontWeight: "700", fontVariant: ["tabular-nums"] },
  bar: { flexDirection: "row", alignItems: "center", minHeight: 44, paddingLeft: 16, paddingRight: 6, gap: 6 },
  mapTitle: { color: colors.text, fontWeight: "600", fontSize: 16, flexShrink: 1, marginRight: "auto" },
  row: { flexDirection: "row", alignItems: "center" },
  arrow: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  counter: { fontSize: 13, color: colors.muted, fontVariant: ["tabular-nums"] },
  signal: { position: "absolute", width: 8, height: 8, left: -4, top: -4, borderRadius: 4, shadowOpacity: 1, shadowRadius: 6 },
  pulse: { position: "absolute", width: 40, height: 40, borderRadius: 20, marginTop: -20, marginLeft: -20,
    borderWidth: 1.5, shadowOpacity: 0.85, shadowRadius: 5 },
  visual: { width: "100%", gap: 3, alignItems: "center" },
  play: { flexDirection: "row", alignItems: "center", gap: 5, minHeight: 44, paddingHorizontal: 4 },
  map: { backgroundColor: map, width: "100%", aspectRatio: 320 / 260, minHeight: 256 },
  empty: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", gap: 14, padding: 16 },
  node: { position: "absolute", width: 80, marginLeft: -40, marginTop: -20, gap: 3, alignItems: "center" },
  disc: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center",
    backgroundColor: colors.panel, borderWidth: 1.5 },
  nodeLabel: { paddingHorizontal: 5, paddingVertical: 2, fontSize: 12, borderRadius: 5, overflow: "hidden",
    backgroundColor: colors.panel, color: colors.green, maxWidth: "100%" },
  handoffs: { paddingBottom: 16 },
  actor: { flex: 1, paddingHorizontal: 12, alignItems: "center", gap: 6 },
  actorName: { color: colors.text, textAlign: "center", fontSize: 13 },
  notice: { color: colors.muted, padding: 16 },
  detail: { backgroundColor: colors.bg, paddingBottom: 14 },
  context: { color: colors.muted, paddingHorizontal: 16, fontSize: 13 },
  subject: { color: colors.text, paddingHorizontal: 16, marginTop: 10, fontSize: 15, lineHeight: 23 },
  inbox: { flexDirection: "row", alignSelf: "flex-start", alignItems: "center", minHeight: 44,
    marginTop: 10, marginLeft: 16, paddingHorizontal: 14, borderRadius: 14, gap: 6, backgroundColor: dark ? "#403427" : "#fff2d8" },
});
