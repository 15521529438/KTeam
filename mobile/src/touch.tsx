import React, { createContext, useContext, useEffect, useMemo, useState } from "react";
import { Animated, Easing, Pressable, useAnimatedValue, type PressableProps, type StyleProp, type ViewStyle } from "react-native";
import { touchTiming } from "./gestures";

export const TouchMotion = createContext(false);
export const BotResponse = createContext<{ press: Animated.Value; blink: Animated.Value } | undefined>(undefined);
const Target = Animated.createAnimatedComponent(Pressable);
type Props = Omit<PressableProps, "style" | "children"> & {
  style?: StyleProp<ViewStyle>; children: React.ReactNode; respond?: boolean;
};

export function TouchButton({ respond, disabled, children, style, onPressIn, onPressOut, ...props }: Props) {
  const motion = useContext(TouchMotion);
  const press = useAnimatedValue(0);
  const [blink] = useState(() => respond ? new Animated.Value(0) : undefined);
  const response = useMemo(() => motion && !disabled && blink ? { press, blink } : undefined, [motion, disabled, press, blink]);
  useEffect(() => () => {
    press.setValue(0);
    blink?.setValue(0);
  }, [press, blink, disabled, motion]);

  const feedback = useMemo(() => ({
    opacity: press.interpolate({ inputRange: [0, 1], outputRange: [1, respond ? 0.93 : 0.77], extrapolate: "clamp" }),
    ...(motion && { transform: [{ scale: press.interpolate({ inputRange: [0, 1], outputRange: [1, touchTiming.scale] }) }] }),
    ...(respond && { backgroundColor: press.interpolate({
      inputRange: [0, 1], outputRange: ["rgba(55, 186, 153, 0)", "rgba(55, 186, 153, 0.14)"], extrapolate: "clamp",
    }) }),
  }), [press, motion, respond]);

  const change = (down: boolean) => {
    if (disabled) return;
    if (!motion) { press.setValue(down ? 1 : 0); return; }
    Animated.timing(press, {
      toValue: down ? 1 : 0, duration: down ? touchTiming.down : touchTiming.up,
      easing: Easing.out(down ? Easing.quad : Easing.back(1.45)), isInteraction: false, useNativeDriver: true,
    }).start();
    if (down && blink) {
      blink.setValue(0);
      Animated.timing(blink, {
        toValue: 1, duration: touchTiming.blink, easing: Easing.linear, isInteraction: false, useNativeDriver: true,
      }).start();
    }
  };

  return <Target {...props} disabled={disabled} style={[style, !disabled && feedback]}
    onPressIn={event => { change(true); onPressIn?.(event); }}
    onPressOut={event => { change(false); onPressOut?.(event); }}>
    {respond ? <BotResponse.Provider value={response}>{children}</BotResponse.Provider> : children}
  </Target>;
}
