import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { activityCues, activityForBot, groupMessageImpulses, groupWorkActivity, type ActivityImpulse, type GroupWork } from "../../src/protocol/group-activity";
import { animatedMembers, latestSpeaker } from "./gestures";
import { MobileAvatar } from "./avatar";

type Member = { id: string; name: string; isAssistant?: boolean };

export const MobileGroupActivity = memo(function MobileGroupActivity({ roomId, members, messages, work, online, fresh, motion, muted, accent, panel }:{
  roomId: string; members: Member[]; messages: Parameters<typeof groupMessageImpulses>[2];
  work?: GroupWork; online: boolean; fresh: boolean; motion: boolean; muted: string; accent: string; panel: string;
}) {
  const ids = useMemo(() => new Set(members.map(member => member.id)), [members]);
  const [scrolling, setScrolling] = useState(false);
  const [pulse, setPulse] = useState<ActivityImpulse>();
  const [, setClock] = useState(0);
  const cursor = useRef({ seen: new Set<string>() });
  const ready = online && fresh && !!work;
  const animate = motion && ready && !scrolling;
  useEffect(() => {
    const latest = latestSpeaker(cursor.current, roomId, ids, messages, animate, Date.now());
    if (!animate || latest) setPulse(latest);
  }, [animate, ids, messages, roomId]);
  useEffect(() => {
    if (!pulse) return;
    const timer = setTimeout(() => setPulse(undefined), 800);
    return () => clearTimeout(timer);
  }, [pulse]);

  const now = Date.now();
  const activity = useMemo(() => ready ? groupWorkActivity(roomId, ids, work ?? {}, Date.now()) : new Map(), [ids, ready, roomId, work]);
  const nextExpiry = [...activity.values()].reduce((next, item) => item.until > now ? Math.min(next, item.until) : next, Infinity);
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const timer = setTimeout(() => setClock(value => value + 1), Math.max(0, nextExpiry - Date.now()));
    return () => clearTimeout(timer);
  }, [nextExpiry]);
  if (!members.length) return null;

  const frame = { members: [...ids], work: activity, ready, complete: ready && !work?.activeLimited, impulses: [] };
  const visible = members.slice(0, 8).map(member => {
    const kind = activityForBot(frame, member.id, online ? "online" : "offline", now);
    const speaking = animate && pulse?.bots[0] === member.id && kind !== "attention";
    return { member, id: member.id, cue: speaking ? "group" as const : kind };
  });
  const animated = animatedMembers(visible, animate);
  const spare = members.length - visible.length;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} accessibilityLabel="群成员动态"
      onScrollBeginDrag={() => setScrolling(true)} onScrollEndDrag={() => setScrolling(false)}
      onMomentumScrollBegin={() => setScrolling(true)} onMomentumScrollEnd={() => setScrolling(false)}
      style={styles.scroll} contentContainerStyle={styles.rail}>
      {visible.map(({ member, cue }) => {
        return <View key={member.id} style={styles.actor}>
          <MobileAvatar {...member} size={39} cue={cue} motion={animated.has(member.id)}
            motionKey={cue === "group" ? pulse?.id : undefined} />
          {!['idle','unknown','offline'].includes(cue) && (
            <View pointerEvents="none" style={[styles.badge, {backgroundColor: panel, borderColor: accent + "40"}]}>
              <Text accessibilityElementsHidden importantForAccessibility="no" maxFontSizeMultiplier={1.2}
                style={[styles.cue, {color: accent}]}>{activityCues[cue].symbol}</Text>
            </View>
          )}
          <Text numberOfLines={1} style={[styles.name, {color: muted}]}>{member.name}</Text>
        </View>;
      })}
      {spare > 0 && <Text style={[styles.more, {color: muted}]} accessibilityLabel={`另有 ${spare} 位成员`}>+{spare}</Text>}
    </ScrollView>
  );
});

const styles = StyleSheet.create({
  scroll: { flexGrow: 0, flexShrink: 0 },
  rail: { flexGrow: 1, justifyContent: "center", alignItems: "center", gap: 5, paddingHorizontal: 16, paddingBottom: 8 },
  actor: { width: 59, gap: 2, alignItems: "center" },
  badge: { position: "absolute", top: 0, right: 1, minWidth: 17, minHeight: 17, paddingHorizontal: 2,
    alignItems: "center", justifyContent: "center", borderWidth: 1, borderRadius: 10 },
  cue: { fontSize: 11, fontWeight: "600" },
  name: { fontSize: 11, maxWidth: "100%" },
  more: { fontSize: 12, paddingHorizontal: 7 },
});
