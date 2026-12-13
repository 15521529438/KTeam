import { memo, useContext, useEffect } from "react";
import { Animated, Easing, View, StyleSheet, useAnimatedValue } from "react-native";
import { UserRound, UsersRound } from "lucide-react-native";
import { parse, SvgAst, type JsxAST } from "react-native-svg";
import { BotResponse } from "./touch";
import { eyeLayers, workMotion } from "./gestures";
import { portraitAngle, botFamily, type BotAngle, type BotAppearanceIdentity, type BotFamily } from "../../src/bot-appearance";
import { activityCues, type ActivityCue } from "../../src/protocol/group-activity";

const art: Record<BotFamily, Record<BotAngle, string>> = {
  k: {
    front: require("../../desktop/renderer/public/brand/bot-v3/k-front.svg"),
    left34: require("../../desktop/renderer/public/brand/bot-v3/k-left34.svg"),
    right34: require("../../desktop/renderer/public/brand/bot-v3/k-right34.svg"),
    left: require("../../desktop/renderer/public/brand/bot-v3/k-left.svg"),
    right: require("../../desktop/renderer/public/brand/bot-v3/k-right.svg"),
    up: require("../../desktop/renderer/public/brand/bot-v3/k-up.svg"),
    down: require("../../desktop/renderer/public/brand/bot-v3/k-down.svg"),
  },
  dev: {
    front: require("../../desktop/renderer/public/brand/bot-v3/dev-front.svg"),
    left34: require("../../desktop/renderer/public/brand/bot-v3/dev-left34.svg"),
    right34: require("../../desktop/renderer/public/brand/bot-v3/dev-right34.svg"),
    left: require("../../desktop/renderer/public/brand/bot-v3/dev-left.svg"),
    right: require("../../desktop/renderer/public/brand/bot-v3/dev-right.svg"),
    up: require("../../desktop/renderer/public/brand/bot-v3/dev-up.svg"),
    down: require("../../desktop/renderer/public/brand/bot-v3/dev-down.svg"),
  },
  design: {
    front: require("../../desktop/renderer/public/brand/bot-v3/design-front.svg"),
    left34: require("../../desktop/renderer/public/brand/bot-v3/design-left34.svg"),
    right34: require("../../desktop/renderer/public/brand/bot-v3/design-right34.svg"),
    left: require("../../desktop/renderer/public/brand/bot-v3/design-left.svg"),
    right: require("../../desktop/renderer/public/brand/bot-v3/design-right.svg"),
    up: require("../../desktop/renderer/public/brand/bot-v3/design-up.svg"),
    down: require("../../desktop/renderer/public/brand/bot-v3/design-down.svg"),
  },
  pm: {
    front: require("../../desktop/renderer/public/brand/bot-v3/pm-front.svg"),
    left34: require("../../desktop/renderer/public/brand/bot-v3/pm-left34.svg"),
    right34: require("../../desktop/renderer/public/brand/bot-v3/pm-right34.svg"),
    left: require("../../desktop/renderer/public/brand/bot-v3/pm-left.svg"),
    right: require("../../desktop/renderer/public/brand/bot-v3/pm-right.svg"),
    up: require("../../desktop/renderer/public/brand/bot-v3/pm-up.svg"),
    down: require("../../desktop/renderer/public/brand/bot-v3/pm-down.svg"),
  },
  data: {
    front: require("../../desktop/renderer/public/brand/bot-v3/data-front.svg"),
    left34: require("../../desktop/renderer/public/brand/bot-v3/data-left34.svg"),
    right34: require("../../desktop/renderer/public/brand/bot-v3/data-right34.svg"),
    left: require("../../desktop/renderer/public/brand/bot-v3/data-left.svg"),
    right: require("../../desktop/renderer/public/brand/bot-v3/data-right.svg"),
    up: require("../../desktop/renderer/public/brand/bot-v3/data-up.svg"),
    down: require("../../desktop/renderer/public/brand/bot-v3/data-down.svg"),
  },
  qa: {
    front: require("../../desktop/renderer/public/brand/bot-v3/qa-front.svg"),
    left34: require("../../desktop/renderer/public/brand/bot-v3/qa-left34.svg"),
    right34: require("../../desktop/renderer/public/brand/bot-v3/qa-right34.svg"),
    left: require("../../desktop/renderer/public/brand/bot-v3/qa-left.svg"),
    right: require("../../desktop/renderer/public/brand/bot-v3/qa-right.svg"),
    up: require("../../desktop/renderer/public/brand/bot-v3/qa-up.svg"),
    down: require("../../desktop/renderer/public/brand/bot-v3/qa-down.svg"),
  },
};

// Keys come exclusively from the finite set of bundled poses above.
const images = new Map<string, JsxAST | null>();
const layers = new Map<string, ReturnType<typeof eyeLayers>>();
function image(xml: string, size: number) {
  if (!images.has(xml)) images.set(xml, parse(xml));
  return <SvgAst ast={images.get(xml) ?? null} override={{ width: size, height: size }} />;
}

function portrait(xml: string, size: number, blink?: Animated.AnimatedInterpolation<number>) {
  if (!blink) return image(xml, size);
  if (!layers.has(xml)) layers.set(xml, eyeLayers(xml));
  const layer = layers.get(xml);
  if (!layer) return image(xml, size);
  const offset = size * (layer.centerY / 100 - 0.5);
  return <>
    {image(layer.body, size)}
    <Animated.View style={[StyleSheet.absoluteFill, { transform: [
      { translateY: offset }, { scaleY: blink }, { translateY: -offset },
    ] }]}>
      {image(layer.eyes, size)}
    </Animated.View>
  </>;
}

type AvatarProps = BotAppearanceIdentity & {
  size?: number;
  human?: boolean;
  cue?: ActivityCue;
  motion?: boolean;
  motionKey?: string;
  background?: string;
  color?: string;
};

export const MobileAvatar = memo(function MobileAvatar({ name, id, description, isAssistant,
  human = false, size = 38, cue, motion = false, motionKey, background, color }: AvatarProps) {
  const response = useContext(BotResponse);
  const pulse = useAnimatedValue(0);
  const gesture = !human && motion && cue ? workMotion[cue] : undefined;
  useEffect(() => {
    if (!gesture) return;
    const animation = Animated.timing(pulse, {
      toValue: 1, duration: gesture.duration, easing: Easing.linear, useNativeDriver: true, isInteraction: false,
    });
    const running = cue === "group" ? animation : Animated.loop(animation);
    running.start();
    return () => { running.stop(); pulse.setValue(0); };
  }, [pulse, gesture, cue, motionKey]);

  const identity = { name, id, description, isAssistant };
  const family = botFamily(identity);
  const angle = cue ? activityCues[cue].pose : portraitAngle(identity);
  const beat = gesture && pulse.interpolate({
    inputRange: [0, 0.12, 0.27, 0.39, 0.56, 0.78, 1], outputRange: [0, 0.8, 1, 0.4, 0.66, 0, 0],
  });
  const transform = response ? [
    { translateY: response.press.interpolate({ inputRange: [0, 1], outputRange: [0, -1.4] }) },
    { rotate: response.press.interpolate({ inputRange: [0, 1], outputRange: ["0deg", angle.startsWith("left") ? "8deg" : "-8deg"] }) },
  ] : beat && gesture ? [
    { translateY: beat.interpolate({ inputRange: [0, 1], outputRange: [0, gesture.y] }) },
    { rotate: beat.interpolate({ inputRange: [0, 1], outputRange: ["0deg", `${gesture.tilt}deg`] }) },
    { scale: beat.interpolate({ inputRange: [0, 1], outputRange: [1, gesture.scale] }) },
  ] : undefined;
  // Tiny faces in a multi-member portrait share the tilt without adding a second SVG per face.
  const blink = size <= 20 ? undefined : response ? response.blink.interpolate({
    inputRange: [0, 0.28, 0.45, 1], outputRange: [1, 0.13, 0.13, 1],
  }) : gesture ? pulse.interpolate({
    inputRange: cue === "group" ? [0, 0.09, 0.16, 0.28] : [0.59, 0.61, 0.625, 0.655],
    outputRange: [1, 0.13, 0.13, 1], extrapolate: "clamp",
  }) : undefined;
  const label = cue ? `${name}，${activityCues[cue].label}` : `${name}的头像`;
  return (
    <Animated.View accessible accessibilityRole="image" accessibilityLabel={label}
      style={[styles.avatar, { width: size, height: size, transform }, human && { backgroundColor: background }]}>
      {human ? <UserRound size={Math.round(size * 0.52)} color={color} /> :
        <View pointerEvents="none">{portrait(art[family][angle], size, blink)}</View>}
    </Animated.View>
  );
});

export const MobileGroupPortrait = memo(function MobileGroupPortrait({ ids, botById, color }: {
  ids: readonly string[];
  botById: ReadonlyMap<string, BotAppearanceIdentity>;
  color: string;
}) {
  const portrait = ids.slice(0, 4);
  return (
    <View style={styles.portrait} accessible accessibilityRole="image" accessibilityLabel="群成员头像">
      {!portrait.length ? <UsersRound size={24} color={color} /> :
        [portrait.slice(0, 2), portrait.slice(2)].filter(row => row.length).map(row => (
          <View key={row[0]} style={styles.portraitRow}>
            {row.map(id => {
              const bot = botById.get(id);
              return <MobileAvatar key={id} {...bot} id={id} name={bot?.name ?? "群成员"}
                size={portrait.length === 1 ? 38 : 20} />;
            })}
          </View>
        ))}
    </View>
  );
});

const styles = StyleSheet.create({
  avatar: { borderRadius: 100, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  portrait: { width: 42, height: 40, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  portraitRow: { flexDirection: "row", justifyContent: "center", gap: 2 },
});
