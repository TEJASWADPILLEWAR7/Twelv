import { Platform, Vibration } from "react-native";

type HapticsModule = typeof import("expo-haptics");

let cachedHaptics: HapticsModule | null | undefined;

function hasNativeHapticsModule(): boolean {
  const expoObj = (
    globalThis as { expo?: { modules?: Record<string, unknown> } }
  ).expo;
  return Boolean(expoObj?.modules?.ExpoHaptics);
}

function getHaptics(): HapticsModule | null {
  if (cachedHaptics !== undefined) {
    return cachedHaptics;
  }
  if (!hasNativeHapticsModule()) {
    cachedHaptics = null;
    return null;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    cachedHaptics = require("expo-haptics") as HapticsModule;
  } catch {
    cachedHaptics = null;
  }
  return cachedHaptics;
}

export function triggerSelectionHaptic(): void {
  const haptics = getHaptics();
  if (haptics?.selectionAsync) {
    void haptics.selectionAsync().catch(() => {});
    return;
  }
  if (Platform.OS === "android") {
    Vibration.vibrate(10);
  }
}

export function triggerTaskCompleteHaptic(): void {
  const haptics = getHaptics();
  if (haptics?.impactAsync && haptics?.ImpactFeedbackStyle) {
    void haptics
      .impactAsync(haptics.ImpactFeedbackStyle.Light)
      .catch(() => {});
    return;
  }
  if (Platform.OS === "android") {
    Vibration.vibrate(22);
  }
}

export function triggerGoalReachedHaptic(): void {
  const haptics = getHaptics();
  if (haptics?.notificationAsync && haptics?.NotificationFeedbackType) {
    void haptics
      .notificationAsync(haptics.NotificationFeedbackType.Success)
      .catch(() => {});
    return;
  }
  if (Platform.OS === "android") {
    Vibration.vibrate([0, 25, 60, 35]);
  }
}
