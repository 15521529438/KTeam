import React, { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { RefreshCw } from "lucide-react-native";
import type { StatusBoardSnapshot } from "../../src/protocol/status-board";

type BoardItem = StatusBoardSnapshot["blocks"][keyof StatusBoardSnapshot["blocks"]][number];
type BoardColors = { text: string; muted: string; green: string; panel: string; line: string };
type BoardProps = {
  colors: BoardColors;
  call(method: "statusBoard.view" | "statusBoard.refresh"): Promise<StatusBoardSnapshot | { neverRan: true }>;
  button(label: string, onPress: () => void, icon?: React.ReactNode, disabled?: boolean): React.ReactNode;
  offline: boolean;
  onInbox(): void;
};

function BoardList({ title, items, colors, action }: {
  title: string;
  items: BoardItem[];
  colors: BoardColors;
  action?: React.ReactNode;
}) {
  return <View style={[styles.card, { backgroundColor: colors.panel, borderColor: colors.line }]}>
    <Text accessibilityRole="header" style={[styles.heading, { color: colors.text }]}>{title}</Text>
    {!items.length && <Text style={{ color: colors.muted }}>暂无记录</Text>}
    {items.map((item, index) => {
      const context = [item.roomTitle, item.memberName].filter(Boolean).join(" · ");
      return <View key={"jobId" in item ? item.jobId : index} style={styles.item}>
        <Text style={{ color: colors.text }}>{item.label}</Text>
        {!!context && <Text style={{ color: colors.muted }}>{context}</Text>}
        {"title" in item && !!item.title && <Text style={{ color: colors.text }}>{item.title}</Text>}
      </View>;
    })}
    {action && <View style={styles.action}>{action}</View>}
  </View>;
}

export function MobileStatusBoard({ colors, call, button, offline, onInbox }: BoardProps) {
  const [snapshot, setSnapshot] = useState<StatusBoardSnapshot>();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const refreshPending = useRef(false);

  useEffect(() => {
    let active = true;
    void call("statusBoard.view").then(view => {
      if (active && "ranAt" in view) setSnapshot(view);
    }).catch(() => {
      if (active) setError("读取状态板失败");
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
      if ("ranAt" in view) setSnapshot(view);
    } catch {
      setError("刷新状态板失败");
    } finally {
      refreshPending.current = false;
      setRefreshing(false);
    }
  };

  return <ScrollView contentContainerStyle={styles.page}>
    <View style={styles.action}>
      {button(refreshing ? "正在刷新…" : "手动刷新", () => void refresh(),
        <RefreshCw size={16} color={colors.green}/>, offline || loading || refreshing)}
    </View>
    {loading && <Text style={{ color: colors.muted }}>正在读取上次结果…</Text>}
    {offline && <Text style={{ color: colors.muted }}>离线，连接电脑后可刷新。</Text>}
    {!!error && <Text accessibilityRole="alert" style={{ color: colors.text }}>
      {error}{snapshot ? "，仍显示上次保存的结果。" : "。"}
    </Text>}
    {!loading && !snapshot && !error && <Text style={{ color: colors.muted }}>
      {refreshing ? "正在生成快照…" : "点击「手动刷新」生成第一份快照。"}
    </Text>}
    {snapshot && <>
      <Text style={{ color: colors.muted }}>上次刷新 {new Date(snapshot.ranAt).toLocaleString("zh-CN")}</Text>
      {!snapshot.run.ok && <Text accessibilityRole="alert" style={{ color: colors.text }}>
        刷新未完成，{snapshot.run.failures.map(failure => failure.source === "teams" ? "团队" : "成员").join("、")}读取失败。以下为本次可用结果。
      </Text>}
      <BoardList title="等你批准" items={snapshot.blocks.needsYou} colors={colors}
        action={snapshot.blocks.needsYou.some(item => item.kind === "approval" || item.kind === "question")
          && button("前往收件箱", onInbox)}/>
      <BoardList title="进行中" items={snapshot.blocks.inProgress} colors={colors}/>
      <BoardList title="受阻" items={snapshot.blocks.blocked} colors={colors}/>
      <View style={[styles.card, { backgroundColor: colors.panel, borderColor: colors.line }]}>
        <Text accessibilityRole="header" style={[styles.heading, { color: colors.text }]}>关键数字</Text>
        {([
          ["进行中", snapshot.numbers.inProgress], ["受阻", snapshot.numbers.blocked],
          ["等你批准", snapshot.numbers.needsYou], ["正在工作的成员", snapshot.numbers.workingMembers],
          ["团队", snapshot.numbers.teams ?? "—"],
        ] as const).map(([label, value]) => <View key={label} style={styles.numberRow}>
          <Text style={{ color: colors.muted }}>{label}</Text>
          <Text style={{ color: colors.text }}>{value}</Text>
        </View>)}
      </View>
      {snapshot.limited && <Text style={{ color: colors.muted }}>工作记录读取有上限，每组最多展示 50 条。</Text>}
    </>}
  </ScrollView>;
}

const styles = StyleSheet.create({
  page: { padding: 20, paddingBottom: 36, gap: 12 },
  card: { padding: 16, borderWidth: StyleSheet.hairlineWidth, borderRadius: 18, gap: 8 },
  heading: { fontSize: 17, fontWeight: "600" },
  item: { gap: 4, paddingVertical: 4 },
  action: { alignSelf: "flex-start" },
  numberRow: { flexDirection: "row", justifyContent: "space-between", gap: 12 },
});
