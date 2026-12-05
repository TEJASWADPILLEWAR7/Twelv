import { NativeModules, Platform } from "react-native";
import {
  Challenge,
  DateString,
  Habit,
  HabitLog,
  HabitSchedule,
  Task,
  WeeklySummary,
} from "../types";
import {
  buildCategoryScore,
  computeHabitStats,
  isHabitScheduledOnDate,
} from "./scoring";
import { compareTasksByTimeOnDay, formatTime12h } from "./time";

interface WidgetBridgeInterface {
  updateWidgetData: (payloadJson: string) => void;
  consumePendingTaskToggles?: () => Promise<string>;
  consumePendingHabitToggles?: () => Promise<string>;
}

const WidgetBridge: WidgetBridgeInterface | undefined =
  NativeModules.WidgetBridge;

function formatWidgetTaskTitle(task: Task): string {
  const timeLabel = formatTime12h(task.scheduledTime);
  return timeLabel ? timeLabel + " \u00B7 " + task.title : task.title;
}

export async function consumePendingWidgetTaskToggles(): Promise<
  Record<number, boolean>
> {
  if (Platform.OS !== "android" || !WidgetBridge?.consumePendingTaskToggles) {
    return {};
  }
  try {
    const rawJson = await WidgetBridge.consumePendingTaskToggles();
    if (!rawJson) {
      return {};
    }
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    const result: Record<number, boolean> = {};
    for (const [key, val] of Object.entries(parsed)) {
      const id = Number(key);
      if (Number.isFinite(id) && typeof val === "boolean") {
        result[id] = val;
      }
    }
    return result;
  } catch {
    return {};
  }
}

export async function consumePendingWidgetHabitToggles(): Promise<
  Array<{ habitId: number; logDate: DateString; nextCompleted: boolean }>
> {
  if (Platform.OS !== "android" || !WidgetBridge?.consumePendingHabitToggles) {
    return [];
  }
  try {
    const rawJson = await WidgetBridge.consumePendingHabitToggles();
    if (!rawJson) {
      return [];
    }
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    const result: Array<{
      habitId: number;
      logDate: DateString;
      nextCompleted: boolean;
    }> = [];
    for (const [key, val] of Object.entries(parsed)) {
      if (typeof val !== "boolean") {
        continue;
      }
      const sepIdx = key.indexOf(":");
      if (sepIdx <= 0) {
        continue;
      }
      const habitId = Number(key.slice(0, sepIdx));
      const logDate = key.slice(sepIdx + 1) as DateString;
      if (Number.isFinite(habitId) && /^\d{4}-\d{2}-\d{2}$/.test(logDate)) {
        result.push({ habitId, logDate, nextCompleted: val });
      }
    }
    return result;
  } catch {
    return [];
  }
}

export function syncAndroidWidgets(params: {
  challenge: Challenge | null;
  todayStr: DateString;
  activeWeekNumber: number | null;
  tasks: Task[];
  habits: Habit[];
  schedules: HabitSchedule[];
  logs: HabitLog[];
  weeklySummaries: WeeklySummary[];
}): void {
  if (Platform.OS !== "android" || !WidgetBridge) {
    return;
  }

  const {
    challenge,
    todayStr,
    activeWeekNumber,
    tasks,
    habits,
    schedules,
    logs,
    weeklySummaries,
  } = params;

  if (!challenge) {
    WidgetBridge.updateWidgetData(
      JSON.stringify({
        syncedDate: todayStr,
        hasChallenge: false,
        weekLabel: "Twelv \u00B7 Setup",
        remainingCount: 0,
        completedTodayCount: 0,
        totalTodayCount: 0,
        todayTasks: [],
        remainingHabitsCount: 0,
        completedTodayHabitsCount: 0,
        totalTodayHabitsCount: 0,
        todayHabits: [],
        taskPct: 0,
        taskCompleted: 0,
        taskTotal: 0,
        habitPct: 0,
        habitCompleted: 0,
        habitTotal: 0,
        statusTone: "neutral",
        statusLabel: "Start Cycle",
      }),
    );
    return;
  }

  // 1. Today's Tasks
  const todayAllTasks = tasks.filter((t) => t.scheduledDate === todayStr);
  const remainingToday = todayAllTasks
    .filter((t) => !t.completed)
    .sort(compareTasksByTimeOnDay);
  const completedToday = todayAllTasks
    .filter((t) => t.completed)
    .sort(compareTasksByTimeOnDay);

  const todayTaskScore = buildCategoryScore(
    completedToday.length,
    todayAllTasks.length,
  );

  const maxRows = 5;
  const remainingSlice = remainingToday.slice(0, maxRows);
  const completedSlice = completedToday.slice(
    0,
    Math.max(0, maxRows - remainingSlice.length),
  );

  const widgetTaskItems = [
    ...remainingSlice.map((t) => ({
      id: t.id,
      title: formatWidgetTaskTitle(t),
      completed: false,
    })),
    ...completedSlice.map((t) => ({
      id: t.id,
      title: formatWidgetTaskTitle(t),
      completed: true,
    })),
  ];

  // 2. Today's Habits
  const todayLogHabitIds = new Set<number>();
  for (const log of logs) {
    if (log.logDate === todayStr) {
      todayLogHabitIds.add(log.habitId);
    }
  }

  const activeTodayHabits = habits.filter(
    (h) =>
      (h.endedOn === null || h.endedOn >= todayStr) &&
      isHabitScheduledOnDate(h, schedules, todayStr),
  );

  const remainingHabitsToday = activeTodayHabits.filter(
    (h) => !todayLogHabitIds.has(h.id),
  );
  const completedHabitsToday = activeTodayHabits.filter((h) =>
    todayLogHabitIds.has(h.id),
  );

  const todayHabitScore = buildCategoryScore(
    completedHabitsToday.length,
    activeTodayHabits.length,
  );

  const formatHabitWidgetTitle = (habit: Habit): string => {
    const stats = computeHabitStats(
      habit,
      schedules,
      logs,
      challenge.startDate,
      challenge.endDate,
      todayStr,
    );
    return stats.currentStreak > 0
      ? habit.title + " \u00B7 " + stats.currentStreak + "d"
      : habit.title;
  };

  const remainingHabitsSlice = remainingHabitsToday.slice(0, maxRows);
  const completedHabitsSlice = completedHabitsToday.slice(
    0,
    Math.max(0, maxRows - remainingHabitsSlice.length),
  );

  const widgetHabitItems = [
    ...remainingHabitsSlice.map((h) => ({
      id: h.id,
      title: formatHabitWidgetTitle(h),
      completed: false,
    })),
    ...completedHabitsSlice.map((h) => ({
      id: h.id,
      title: formatHabitWidgetTitle(h),
      completed: true,
    })),
  ];

  // 3. Weekly Execution Summary
  let currentSummary: WeeklySummary | null = null;
  if (weeklySummaries.length > 0) {
    if (activeWeekNumber !== null) {
      currentSummary = weeklySummaries[activeWeekNumber - 1] ?? null;
    } else if (todayStr < challenge.startDate) {
      currentSummary = weeklySummaries[0];
    } else {
      currentSummary = weeklySummaries[weeklySummaries.length - 1];
    }
  }

  const taskScore = currentSummary?.tasks ?? {
    completed: 0,
    total: 0,
    percentage: 0,
    targetMet: false,
  };
  const habitScore = currentSummary?.habits ?? {
    completed: 0,
    total: 0,
    percentage: 0,
    targetMet: false,
  };

  const hasAnyItems = taskScore.total > 0 || habitScore.total > 0;
  const tasksPassing = taskScore.total === 0 || taskScore.targetMet;
  const habitsPassing = habitScore.total === 0 || habitScore.targetMet;
  const overallMet = hasAnyItems && tasksPassing && habitsPassing;

  const statusTone = !hasAnyItems
    ? "neutral"
    : overallMet
      ? "success"
      : "warning";
  const statusLabel = !hasAnyItems
    ? "85% Goal"
    : overallMet
      ? "85%+ Hit"
      : "Below 85%";

  WidgetBridge.updateWidgetData(
    JSON.stringify({
      syncedDate: todayStr,
      hasChallenge: true,
      weekLabel: currentSummary
        ? "Week " + currentSummary.weekNumber + " of 12"
        : "12 Week Cycle",
      remainingCount: remainingToday.length,
      completedTodayCount: todayTaskScore.completed,
      totalTodayCount: todayTaskScore.total,
      todayTasks: widgetTaskItems,
      remainingHabitsCount: remainingHabitsToday.length,
      completedTodayHabitsCount: todayHabitScore.completed,
      totalTodayHabitsCount: todayHabitScore.total,
      todayHabits: widgetHabitItems,
      taskPct: Math.round(taskScore.percentage),
      taskCompleted: taskScore.completed,
      taskTotal: taskScore.total,
      habitPct: Math.round(habitScore.percentage),
      habitCompleted: habitScore.completed,
      habitTotal: habitScore.total,
      statusTone,
      statusLabel,
    }),
  );
}