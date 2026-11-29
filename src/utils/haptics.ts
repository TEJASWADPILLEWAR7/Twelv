type HapticsModule = typeof import("expo-haptics");

let cachedHaptics: HapticsModule | null | undefined;

function getHaptics(): HapticsModule | null {
  if (cachedHaptics !== undefined) {
    return cachedHaptics;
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
  if (!haptics?.selectionAsync) {
    return;
  }
  void haptics.selectionAsync().catch(() => {});
}

export function triggerTaskCompleteHaptic(): void {
  const haptics = getHaptics();
  if (!haptics?.impactAsync || !haptics?.ImpactFeedbackStyle) {
    return;
  }
  void haptics
    .impactAsync(haptics.ImpactFeedbackStyle.Light)
    .catch(() => {});
}

export function triggerGoalReachedHaptic(): void {
  const haptics = getHaptics();
  if (!haptics?.notificationAsync || !haptics?.NotificationFeedbackType) {
    return;
  }
  void haptics
    .notificationAsync(haptics.NotificationFeedbackType.Success)
    .catch(() => {});
}
