import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppState } from "react-native";
import { getDatabase } from "../database/client";
import {
  fetchWeeklyQuotesForChallenge,
  rolloverTasksToDateRecord,
  runExtensionMigrations,
  upsertWeeklyQuoteRecord,
  WeeklyQuote,
} from "../database/extensions";
import { runMigrations } from "../database/migrations";
import {
  createChallengeRecord,
  createHabitRecord,
  createTaskRecord,
  createTasksBatchRecord,
  deleteActiveChallengeRecord,
  deleteHabitRecord,
  deleteTaskRecord,
  fetchActiveChallenge,
  fetchHabitsData,
  fetchTasksForChallenge,
  toggleHabitLogRecord,
  toggleTaskCompletedRecord,
  updateHabitRecord,
  updateTaskRecord,
} from "../database/repositories";
import {
  Challenge,
  DateString,
  Habit,
  HabitLog,
  HabitSchedule,
  NewHabitInput,
  NewTaskInput,
  Task,
  UpdateTaskInput,
  Weekday,
  WeeklySummary,
} from "../types";
import {
  exportBackupToFile,
  pickAndParseBackupFile,
  restoreBackupPayload,
} from "../utils/backupService";
import {
  getActiveWeekNumber,
  getNowIsoLocal,
  getTodayDateString,
} from "../utils/date";
import {
  triggerGoalReachedHaptic,
  triggerTaskCompleteHaptic,
} from "../utils/haptics";
import {
  requestNotificationPermissionsAsync,
  syncTaskNotifications,
} from "../utils/notifications";
import { computeWeeklySummaries } from "../utils/scoring";
import {
  consumePendingWidgetHabitToggles,
  consumePendingWidgetTaskToggles,
  syncAndroidWidgets,
} from "../utils/widgetSync";

export type { WeeklyQuote };

interface AppDataContextValue {
  isReady: boolean;
  error: string | null;
  todayStr: DateString;
  challenge: Challenge | null;
  activeWeekNumber: number | null;
  tasks: Task[];
  unfinishedPastTasks: Task[];
  habits: Habit[];
  schedules: HabitSchedule[];
  logs: HabitLog[];
  weeklySummaries: WeeklySummary[];
  weeklyQuotes: WeeklyQuote[];
  refreshAll: () => Promise<void>;
  createChallenge: (name: string, startDate: DateString) => Promise<void>;
  resetChallenge: () => Promise<void>;
  addTask: (input: NewTaskInput) => Promise<void>;
  addTasksBatch: (inputs: NewTaskInput[]) => Promise<void>;
  editTask: (taskId: number, input: UpdateTaskInput) => Promise<void>;
  toggleTask: (taskId: number, nextCompleted: boolean) => Promise<void>;
  removeTask: (taskId: number) => Promise<void>;
  rolloverUnfinishedTasks: (taskIds?: number[]) => Promise<number>;
  addHabit: (input: NewHabitInput) => Promise<void>;
  editHabit: (
    habitId: number,
    title: string,
    daysOfWeek: Weekday[],
  ) => Promise<void>;
  removeHabit: (habit: Habit) => Promise<void>;
  toggleHabitLog: (
    habitId: number,
    logDate: DateString,
    nextCompleted: boolean,
  ) => Promise<void>;
  saveWeeklyQuote: (
    weekNumber: number,
    quoteText: string,
    author?: string,
  ) => Promise<void>;
  exportBackup: () => Promise<void>;
  importBackup: () => Promise<boolean>;
}

const AppDataContext = createContext<AppDataContextValue | null>(null);

export function AppDataProvider({ children }: { children: React.ReactNode }) {
  const [isReady, setIsReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [todayStr, setTodayStr] = useState<DateString>(() =>
    getTodayDateString(),
  );
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [habits, setHabits] = useState<Habit[]>([]);
  const [schedules, setSchedules] = useState<HabitSchedule[]>([]);
  const [logs, setLogs] = useState<HabitLog[]>([]);
  const [weeklyQuotes, setWeeklyQuotes] = useState<WeeklyQuote[]>([]);
  const appStateRef = useRef<string>(AppState.currentState ?? "active");
  const prevWeekGoalRef = useRef<{
    weekNumber: number;
    tasksMet: boolean;
    habitsMet: boolean;
  } | null>(null);

  const applyWidgetTogglesToDb = useCallback(async () => {
    const [pendingTaskToggles, pendingHabitToggles] = await Promise.all([
      consumePendingWidgetTaskToggles(),
      consumePendingWidgetHabitToggles(),
    ]);
    for (const [idStr, nextCompleted] of Object.entries(pendingTaskToggles)) {
      await toggleTaskCompletedRecord(Number(idStr), nextCompleted);
    }
    for (const item of pendingHabitToggles) {
      await toggleHabitLogRecord(item.habitId, item.logDate, item.nextCompleted);
    }
  }, []);

  const loadSnapshot = useCallback(async () => {
    await applyWidgetTogglesToDb();

    const db = await getDatabase();
    const active = await fetchActiveChallenge();
    setChallenge(active);
    setTodayStr(getTodayDateString());

    if (!active) {
      setTasks([]);
      setHabits([]);
      setSchedules([]);
      setLogs([]);
      setWeeklyQuotes([]);
      void syncTaskNotifications([]);
      return;
    }

    const [loadedTasks, habitBundle, loadedQuotes] = await Promise.all([
      fetchTasksForChallenge(active.id),
      fetchHabitsData(active.id),
      fetchWeeklyQuotesForChallenge(db, active.id),
    ]);

    setTasks(loadedTasks);
    setHabits(habitBundle.habits);
    setSchedules(habitBundle.schedules);
    setLogs(habitBundle.logs);
    setWeeklyQuotes(loadedQuotes);
    void syncTaskNotifications(loadedTasks);
  }, [applyWidgetTogglesToDb]);

  useEffect(() => {
    let mounted = true;

    async function initialize() {
      try {
        const db = await getDatabase();
        await runMigrations(db);
        await runExtensionMigrations(db);
        if (!mounted) {
          return;
        }
        await loadSnapshot();
        if (mounted) {
          setError(null);
          setIsReady(true);
        }
      } catch (err) {
        if (mounted) {
          setError(
            err instanceof Error
              ? err.message
              : "Database initialization error.",
          );
          setIsReady(true);
        }
      }
    }

    initialize();

    return () => {
      mounted = false;
    };
  }, [loadSnapshot]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      const wasBackground =
        appStateRef.current === "inactive" ||
        appStateRef.current === "background";
      appStateRef.current = nextState;

      if (wasBackground && nextState === "active") {
        void loadSnapshot();
      }
    });

    return () => {
      subscription.remove();
    };
  }, [loadSnapshot]);

  const refreshAll = useCallback(async () => {
    await loadSnapshot();
  }, [loadSnapshot]);

  const createChallenge = useCallback(
    async (name: string, startDate: DateString) => {
      await createChallengeRecord(name, startDate);
      await loadSnapshot();
    },
    [loadSnapshot],
  );

  const resetChallenge = useCallback(async () => {
    await deleteActiveChallengeRecord();
    await loadSnapshot();
  }, [loadSnapshot]);

  const addTask = useCallback(
    async (input: NewTaskInput) => {
      if (!challenge) {
        return;
      }
      if (input.scheduledTime) {
        await requestNotificationPermissionsAsync();
      }
      await createTaskRecord(challenge.id, input);
      await loadSnapshot();
    },
    [challenge, loadSnapshot],
  );

  const addTasksBatch = useCallback(
    async (inputs: NewTaskInput[]) => {
      if (!challenge || inputs.length === 0) {
        return;
      }
      if (inputs.some((item) => Boolean(item.scheduledTime))) {
        await requestNotificationPermissionsAsync();
      }
      await createTasksBatchRecord(challenge.id, inputs);
      await loadSnapshot();
    },
    [challenge, loadSnapshot],
  );

  const editTask = useCallback(
    async (taskId: number, input: UpdateTaskInput) => {
      if (input.scheduledTime) {
        await requestNotificationPermissionsAsync();
      }
      await updateTaskRecord(taskId, input);
      await loadSnapshot();
    },
    [loadSnapshot],
  );

  const toggleTask = useCallback(
    async (taskId: number, nextCompleted: boolean) => {
      if (nextCompleted) {
        triggerTaskCompleteHaptic();
      }
      const nowIso = getNowIsoLocal();
      setTasks((prev) => {
        const updated = prev.map((item) =>
          item.id === taskId
            ? {
                ...item,
                completed: nextCompleted,
                completedAt: nextCompleted ? nowIso : null,
                updatedAt: nowIso,
              }
            : item,
        );
        void syncTaskNotifications(updated);
        return updated;
      });
      try {
        await toggleTaskCompletedRecord(taskId, nextCompleted);
      } catch {
        await loadSnapshot();
      }
    },
    [loadSnapshot],
  );

  const removeTask = useCallback(
    async (taskId: number) => {
      await deleteTaskRecord(taskId);
      await loadSnapshot();
    },
    [loadSnapshot],
  );

  const unfinishedPastTasks = useMemo(() => [], []);

  const rolloverUnfinishedTasks = useCallback(
    async (_taskIds?: number[]): Promise<number> => {
      return 0;
    },
    [],
  );

  const addHabit = useCallback(
    async (input: NewHabitInput) => {
      if (!challenge) {
        return;
      }
      await createHabitRecord(challenge, input);
      await loadSnapshot();
    },
    [challenge, loadSnapshot],
  );

  const editHabit = useCallback(
    async (habitId: number, title: string, daysOfWeek: Weekday[]) => {
      if (!challenge) {
        return;
      }
      await updateHabitRecord(challenge, habitId, title, daysOfWeek);
      await loadSnapshot();
    },
    [challenge, loadSnapshot],
  );

  const removeHabit = useCallback(
    async (habit: Habit) => {
      await deleteHabitRecord(habit);
      await loadSnapshot();
    },
    [loadSnapshot],
  );

  const toggleHabitLog = useCallback(
    async (habitId: number, logDate: DateString, nextCompleted: boolean) => {
      const nowIso = getNowIsoLocal();
      setLogs((prev) => {
        if (nextCompleted) {
          const exists = prev.some(
            (item) => item.habitId === habitId && item.logDate === logDate,
          );
          if (exists) {
            return prev;
          }
          return [
            ...prev,
            {
              id: -Date.now(),
              habitId,
              logDate,
              createdAt: nowIso,
            },
          ];
        }
        return prev.filter(
          (item) => !(item.habitId === habitId && item.logDate === logDate),
        );
      });
      try {
        await toggleHabitLogRecord(habitId, logDate, nextCompleted);
      } catch {
        await loadSnapshot();
      }
    },
    [loadSnapshot],
  );

  const saveWeeklyQuote = useCallback(
    async (weekNumber: number, quoteText: string, author = "") => {
      if (!challenge) {
        return;
      }
      const db = await getDatabase();
      await upsertWeeklyQuoteRecord(
        db,
        challenge.id,
        weekNumber,
        quoteText,
        author,
      );
      await loadSnapshot();
    },
    [challenge, loadSnapshot],
  );

  const exportBackup = useCallback(async () => {
    const db = await getDatabase();
    await exportBackupToFile(db);
  }, []);

  const importBackup = useCallback(async (): Promise<boolean> => {
    const payload = await pickAndParseBackupFile();
    if (!payload) {
      return false;
    }
    const db = await getDatabase();
    await restoreBackupPayload(db, payload);
    await loadSnapshot();
    return true;
  }, [loadSnapshot]);

  const activeWeekNumber = useMemo(() => {
    if (!challenge) {
      return null;
    }
    return getActiveWeekNumber(challenge.startDate, todayStr);
  }, [challenge, todayStr]);

  const weeklySummaries = useMemo(() => {
    if (!challenge) {
      return [];
    }
    return computeWeeklySummaries(
      challenge,
      tasks,
      habits,
      schedules,
      logs,
      todayStr,
    );
  }, [challenge, tasks, habits, schedules, logs, todayStr]);

  useEffect(() => {
    if (!isReady || weeklySummaries.length === 0) {
      return;
    }
    const currentWeek =
      activeWeekNumber !== null
        ? weeklySummaries[activeWeekNumber - 1] ?? null
        : weeklySummaries[0] ?? null;

    if (!currentWeek) {
      return;
    }

    const prev = prevWeekGoalRef.current;
    if (prev && prev.weekNumber === currentWeek.weekNumber) {
      const crossedTasks = !prev.tasksMet && currentWeek.tasks.targetMet;
      const crossedHabits = !prev.habitsMet && currentWeek.habits.targetMet;
      if (crossedTasks || crossedHabits) {
        triggerGoalReachedHaptic();
      }
    }

    prevWeekGoalRef.current = {
      weekNumber: currentWeek.weekNumber,
      tasksMet: currentWeek.tasks.targetMet,
      habitsMet: currentWeek.habits.targetMet,
    };
  }, [isReady, weeklySummaries, activeWeekNumber]);

  useEffect(() => {
    if (!isReady) {
      return;
    }
    syncAndroidWidgets({
      challenge,
      todayStr,
      activeWeekNumber,
      tasks,
      habits,
      schedules,
      logs,
      weeklySummaries,
    });
  }, [
    isReady,
    challenge,
    todayStr,
    activeWeekNumber,
    tasks,
    habits,
    schedules,
    logs,
    weeklySummaries,
  ]);

  const value = useMemo<AppDataContextValue>(
    () => ({
      isReady,
      error,
      todayStr,
      challenge,
      activeWeekNumber,
      tasks,
      unfinishedPastTasks,
      habits,
      schedules,
      logs,
      weeklySummaries,
      weeklyQuotes,
      refreshAll,
      createChallenge,
      resetChallenge,
      addTask,
      addTasksBatch,
      editTask,
      toggleTask,
      removeTask,
      rolloverUnfinishedTasks,
      addHabit,
      editHabit,
      removeHabit,
      toggleHabitLog,
      saveWeeklyQuote,
      exportBackup,
      importBackup,
    }),
    [
      isReady,
      error,
      todayStr,
      challenge,
      activeWeekNumber,
      tasks,
      unfinishedPastTasks,
      habits,
      schedules,
      logs,
      weeklySummaries,
      weeklyQuotes,
      refreshAll,
      createChallenge,
      resetChallenge,
      addTask,
      addTasksBatch,
      editTask,
      toggleTask,
      removeTask,
      rolloverUnfinishedTasks,
      addHabit,
      editHabit,
      removeHabit,
      toggleHabitLog,
      saveWeeklyQuote,
      exportBackup,
      importBackup,
    ],
  );

  return (
    <AppDataContext.Provider value={value}>{children}</AppDataContext.Provider>
  );
}

export function useAppData(): AppDataContextValue {
  const ctx = useContext(AppDataContext);
  if (!ctx) {
    throw new Error("useAppData must be used inside AppDataProvider.");
  }
  return ctx;
}
