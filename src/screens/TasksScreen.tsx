import { Ionicons } from "@expo/vector-icons";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { ActiveWeekQuoteBanner } from "../components/ActiveWeekQuoteBanner";
import { Card } from "../components/Card";
import { ConfirmModal } from "../components/ConfirmModal";
import { EmptyState } from "../components/EmptyState";
import { ProgressBar } from "../components/ProgressBar";
import { ScreenContainer } from "../components/ScreenContainer";
import { StatusBadge } from "../components/StatusBadge";
import { TaskFormModal } from "../components/TaskFormModal";
import { TaskItemRow } from "../components/TaskItemRow";
import { useAppData } from "../context/AppDataContext";
import { colors, radius, spacing, typography } from "../theme/tokens";
import { DateString, Task } from "../types";
import {
  addDays,
  formatDateWithWeekday,
  formatShortDate,
  getWeekNumberForDate,
  getWeekday,
} from "../utils/date";
import { triggerSelectionHaptic } from "../utils/haptics";
import { buildCategoryScore, TARGET_PERCENTAGE } from "../utils/scoring";
import { compareTasksByTimeOnDay } from "../utils/time";

type TaskFilter = "today" | "pending" | "upcoming" | "completed";
type TaskSort = "time" | "newest" | "alpha";

const FILTER_TABS: Array<{ key: TaskFilter; label: string }> = [
  { key: "today", label: "Today" },
  { key: "pending", label: "Pending" },
  { key: "upcoming", label: "Upcoming" },
  { key: "completed", label: "Completed" },
];

const SORT_OPTIONS: Array<{ key: TaskSort; label: string }> = [
  { key: "time", label: "Time" },
  { key: "newest", label: "Newest" },
  { key: "alpha", label: "A–Z" },
];

const MON_SUN_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function getMondayOfWeek(dateStr: DateString): DateString {
  const weekday = getWeekday(dateStr); // 0=Sun, 1=Mon..6=Sat
  const offsetToMonday = weekday === 0 ? -6 : 1 - weekday;
  return addDays(dateStr, offsetToMonday);
}

export function TasksScreen() {
  const {
    challenge,
    todayStr,
    activeWeekNumber,
    tasks,
    weeklySummaries,
    addTask,
    addTasksBatch,
    editTask,
    toggleTask,
    removeTask,
  } = useAppData();

  const [filter, setFilter] = useState<TaskFilter>("today");
  const [sortBy, setSortBy] = useState<TaskSort>("time");
  const [upcomingWeekOffset, setUpcomingWeekOffset] = useState<number>(0);
  const [selectedUpcomingDate, setSelectedUpcomingDate] =
    useState<DateString | null>(null);
  const [formVisible, setFormVisible] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [deletingTask, setDeletingTask] = useState<Task | null>(null);

  useEffect(() => {
    setUpcomingWeekOffset(0);
    setSelectedUpcomingDate(null);
  }, [todayStr]);

  const todayStats = useMemo(() => {
    const todayTasks = tasks.filter((t) => t.scheduledDate === todayStr);
    const completedCount = todayTasks.filter((t) => t.completed).length;
    return buildCategoryScore(completedCount, todayTasks.length);
  }, [tasks, todayStr]);

  const currentWeekSummary = useMemo(() => {
    if (weeklySummaries.length === 0) {
      return null;
    }
    if (activeWeekNumber !== null) {
      return weeklySummaries[activeWeekNumber - 1] ?? null;
    }
    if (challenge && todayStr < challenge.startDate) {
      return weeklySummaries[0];
    }
    return weeklySummaries[weeklySummaries.length - 1];
  }, [weeklySummaries, activeWeekNumber, challenge, todayStr]);

  const upcomingCountByDate = useMemo(() => {
    const map = new Map<DateString, number>();
    for (const t of tasks) {
      if (!t.completed && t.scheduledDate > todayStr) {
        map.set(t.scheduledDate, (map.get(t.scheduledDate) ?? 0) + 1);
      }
    }
    return map;
  }, [tasks, todayStr]);

  const upcomingWeekStrip = useMemo(() => {
    const tomorrowStr = addDays(todayStr, 1);
    const baseMonday = getMondayOfWeek(tomorrowStr);
    const weekMonday = addDays(baseMonday, upcomingWeekOffset * 7);
    const weekSunday = addDays(weekMonday, 6);

    const days = MON_SUN_LABELS.map((label, idx) => {
      const dateStr = addDays(weekMonday, idx);
      const count = upcomingCountByDate.get(dateStr) ?? 0;
      const inChallenge = challenge
        ? dateStr >= challenge.startDate && dateStr <= challenge.endDate
        : true;
      const isUpcomingDay = dateStr > todayStr && inChallenge;

      return {
        label,
        dateStr,
        dayNumber: dateStr.slice(8, 10),
        count,
        isUpcomingDay,
        isToday: dateStr === todayStr,
      };
    });

    const canPrevWeek = upcomingWeekOffset > 0;
    const canNextWeek = challenge
      ? addDays(weekSunday, 1) <= challenge.endDate
      : true;

    return {
      weekMonday,
      weekSunday,
      days,
      canPrevWeek,
      canNextWeek,
    };
  }, [todayStr, upcomingWeekOffset, upcomingCountByDate, challenge]);

  const sortTasksList = useCallback(
    (items: Task[], activeFilter: TaskFilter): Task[] => {
      const copy = [...items];
      if (sortBy === "alpha") {
        return copy.sort(
          (a, b) =>
            a.title.localeCompare(b.title, undefined, { sensitivity: "base" }) ||
            compareTasksByTimeOnDay(a, b),
        );
      }
      if (sortBy === "newest") {
        return copy.sort((a, b) => b.id - a.id);
      }
      if (activeFilter === "completed") {
        return copy.sort(
          (a, b) =>
            (b.completedAt ?? b.scheduledDate).localeCompare(
              a.completedAt ?? a.scheduledDate,
            ) || compareTasksByTimeOnDay(a, b),
        );
      }
      if (activeFilter === "today") {
        return copy.sort(compareTasksByTimeOnDay);
      }
      return copy.sort(
        (a, b) =>
          a.scheduledDate.localeCompare(b.scheduledDate) ||
          compareTasksByTimeOnDay(a, b),
      );
    },
    [sortBy],
  );

  const filteredTasks = useMemo(() => {
    if (filter === "today") {
      return sortTasksList(
        tasks.filter((t) => !t.completed && t.scheduledDate === todayStr),
        "today",
      );
    }
    if (filter === "pending") {
      return sortTasksList(
        tasks.filter((t) => !t.completed && t.scheduledDate >= todayStr),
        "pending",
      );
    }
    if (filter === "upcoming") {
      const baseUpcoming = tasks.filter(
        (t) => !t.completed && t.scheduledDate > todayStr,
      );
      const dayScoped = selectedUpcomingDate
        ? baseUpcoming.filter((t) => t.scheduledDate === selectedUpcomingDate)
        : baseUpcoming;
      return sortTasksList(dayScoped, "upcoming");
    }
    return sortTasksList(
      tasks.filter((t) => t.completed),
      "completed",
    );
  }, [tasks, filter, todayStr, selectedUpcomingDate, sortTasksList]);

  const filterCounts = useMemo(
    () => ({
      today: tasks.filter((t) => !t.completed && t.scheduledDate === todayStr)
        .length,
      pending: tasks.filter((t) => !t.completed && t.scheduledDate >= todayStr)
        .length,
      upcoming: tasks.filter((t) => !t.completed && t.scheduledDate > todayStr)
        .length,
      completed: tasks.filter((t) => t.completed).length,
    }),
    [tasks, todayStr],
  );

  const openCreateModal = useCallback(() => {
    setEditingTask(null);
    setFormVisible(true);
  }, []);

  const openEditModal = useCallback((task: Task) => {
    setEditingTask(task);
    setFormVisible(true);
  }, []);

  const handleToggleTask = useCallback(
    (taskId: number, nextCompleted: boolean) => {
      void toggleTask(taskId, nextCompleted);
    },
    [toggleTask],
  );

  const handleRequestDelete = useCallback((task: Task) => {
    setDeletingTask(task);
  }, []);

  const handleInstantDelete = useCallback(
    (taskId: number) => {
      void removeTask(taskId);
    },
    [removeTask],
  );

  if (!challenge) {
    return null;
  }

  async function handleSaveTask(
    title: string,
    description: string,
    scheduledDates: DateString[],
    scheduledTime: string | null,
  ) {
    if (editingTask) {
      await editTask(editingTask.id, {
        title,
        description,
        scheduledDate: scheduledDates[0] ?? editingTask.scheduledDate,
        scheduledTime,
      });
    } else if (scheduledDates.length > 1) {
      await addTasksBatch(
        scheduledDates.map((d) => ({
          title,
          description,
          scheduledDate: d,
          scheduledTime,
        })),
      );
    } else {
      await addTask({
        title,
        description,
        scheduledDate: scheduledDates[0] ?? todayStr,
        scheduledTime,
      });
    }
  }

  async function handleConfirmDelete() {
    if (!deletingTask) {
      return;
    }
    const targetId = deletingTask.id;
    setDeletingTask(null);
    await removeTask(targetId);
  }

  const weekTaskScore = currentWeekSummary?.tasks;
  const weekPct = weekTaskScore?.percentage ?? 0;
  const weekMet = weekTaskScore?.targetMet ?? false;

  return (
    <ScreenContainer>
      <View style={styles.headerRow}>
        <View style={styles.headerTitleGroup}>
          <Text style={styles.screenTitle}>Tasks</Text>
          <Text numberOfLines={1} style={styles.dateSubtitle}>
            {formatDateWithWeekday(todayStr)}
            {activeWeekNumber !== null
              ? " · Week " + activeWeekNumber + " of 12"
              : ""}
          </Text>
        </View>
        <Pressable style={styles.addButton} onPress={openCreateModal}>
          <Ionicons name="add" size={20} color={colors.background} />
          <Text style={styles.addButtonText}>Task</Text>
        </Pressable>
      </View>

      <ActiveWeekQuoteBanner />
      <Card style={styles.statsCard}>
        <View style={styles.statsTopRow}>
          <View style={styles.statColumn}>
            <Text style={styles.statLabel}>TODAY</Text>
            <Text numberOfLines={1} style={styles.statPrimary}>
              {todayStats.completed}/{todayStats.total}
              <Text style={styles.statPct}> ({todayStats.percentage}%)</Text>
            </Text>
          </View>

          <View style={styles.statDivider} />

          <View style={styles.statColumn}>
            <Text style={styles.statLabel}>
              {currentWeekSummary
                ? "WEEK " + currentWeekSummary.weekNumber
                : "WEEK"}
            </Text>
            <Text numberOfLines={1} style={styles.statPrimary}>
              {weekTaskScore
                ? weekTaskScore.completed + "/" + weekTaskScore.total
                : "0/0"}
              <Text style={[styles.statPct, weekMet && styles.statPctSuccess]}>
                {" "}
                ({weekPct}%)
              </Text>
            </Text>
          </View>

          <StatusBadge
            label={
              (weekTaskScore?.total ?? 0) === 0
                ? TARGET_PERCENTAGE + "% Goal"
                : weekMet
                  ? "85%+ Hit"
                  : "Below 85%"
            }
            tone={
              (weekTaskScore?.total ?? 0) === 0
                ? "neutral"
                : weekMet
                  ? "success"
                  : "warning"
            }
          />
        </View>

        <ProgressBar
          percentage={weekPct}
          accentColor={weekMet ? colors.success : colors.primary}
          height={6}
        />
      </Card>

      <View style={styles.filterBar}>
        {FILTER_TABS.map((tab) => {
          const active = filter === tab.key;
          return (
            <Pressable
              key={tab.key}
              onPress={() => {
                setFilter(tab.key);
                if (tab.key !== "upcoming") {
                  setSelectedUpcomingDate(null);
                }
              }}
              style={[styles.filterPill, active && styles.filterPillActive]}
            >
              <Text
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.8}
                style={[styles.filterText, active && styles.filterTextActive]}
              >
                {tab.label} ({filterCounts[tab.key]})
              </Text>
            </Pressable>
          );
        })}
      </View>

      {filter === "upcoming" ? (
        <View style={styles.upcomingStripCard}>
          <View style={styles.upcomingStripHeader}>
            <View style={styles.upcomingWeekNav}>
              <Pressable
                disabled={!upcomingWeekStrip.canPrevWeek}
                onPress={() => {
                  triggerSelectionHaptic();
                  setUpcomingWeekOffset((w) => Math.max(0, w - 1));
                  setSelectedUpcomingDate(null);
                }}
                hitSlop={8}
                style={[
                  styles.weekArrowBtn,
                  !upcomingWeekStrip.canPrevWeek && styles.weekArrowBtnDisabled,
                ]}
              >
                <Ionicons
                  name="chevron-back"
                  size={14}
                  color={colors.textPrimary}
                />
              </Pressable>
              <Text style={styles.upcomingRangeText}>
                {formatShortDate(upcomingWeekStrip.weekMonday)}
                {" – "}
                {formatShortDate(upcomingWeekStrip.weekSunday)}
              </Text>
              <Pressable
                disabled={!upcomingWeekStrip.canNextWeek}
                onPress={() => {
                  triggerSelectionHaptic();
                  setUpcomingWeekOffset((w) => w + 1);
                  setSelectedUpcomingDate(null);
                }}
                hitSlop={8}
                style={[
                  styles.weekArrowBtn,
                  !upcomingWeekStrip.canNextWeek && styles.weekArrowBtnDisabled,
                ]}
              >
                <Ionicons
                  name="chevron-forward"
                  size={14}
                  color={colors.textPrimary}
                />
              </Pressable>
            </View>

            {selectedUpcomingDate ? (
              <Pressable
                onPress={() => {
                  triggerSelectionHaptic();
                  setSelectedUpcomingDate(null);
                }}
                hitSlop={6}
                style={styles.allUpcomingChip}
              >
                <Text style={styles.allUpcomingChipText}>
                  All ({filterCounts.upcoming})
                </Text>
              </Pressable>
            ) : (
              <Text style={styles.upcomingHintText}>Tap day to filter</Text>
            )}
          </View>

          <View style={styles.upcomingDaysRow}>
            {upcomingWeekStrip.days.map((day) => {
              const selected = selectedUpcomingDate === day.dateStr;
              return (
                <Pressable
                  key={day.dateStr}
                  disabled={!day.isUpcomingDay}
                  onPress={() => {
                    triggerSelectionHaptic();
                    setSelectedUpcomingDate((prev) =>
                      prev === day.dateStr ? null : day.dateStr,
                    );
                  }}
                  style={[
                    styles.upcomingDayCell,
                    selected && styles.upcomingDayCellSelected,
                    day.isToday && !selected && styles.upcomingDayCellToday,
                    !day.isUpcomingDay && styles.upcomingDayCellDisabled,
                  ]}
                >
                  <Text
                    style={[
                      styles.upcomingDayLabel,
                      selected && styles.upcomingDayTextSelected,
                    ]}
                  >
                    {day.label}
                  </Text>
                  <Text
                    style={[
                      styles.upcomingDayNum,
                      selected && styles.upcomingDayTextSelected,
                    ]}
                  >
                    {day.dayNumber}
                  </Text>
                  {day.count > 0 ? (
                    <View
                      style={[
                        styles.upcomingCountBadge,
                        selected && styles.upcomingCountBadgeSelected,
                      ]}
                    >
                      <Text
                        style={[
                          styles.upcomingCountText,
                          selected && styles.upcomingCountTextSelected,
                        ]}
                      >
                        {day.count}
                      </Text>
                    </View>
                  ) : (
                    <View
                      style={[
                        styles.upcomingEmptyDot,
                        selected && styles.upcomingEmptyDotSelected,
                      ]}
                    />
                  )}
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}

      <View style={styles.sortBar}>
        <View style={styles.sortLabelGroup}>
          <Ionicons name="swap-vertical-outline" size={13} color={colors.textMuted} />
          <Text style={styles.sortLabelText}>Sort</Text>
        </View>
        <View style={styles.sortChipsGroup}>
          {SORT_OPTIONS.map((option) => {
            const active = sortBy === option.key;
            return (
              <Pressable
                key={option.key}
                onPress={() => setSortBy(option.key)}
                style={[styles.sortChip, active && styles.sortChipActive]}
              >
                <Text
                  style={[
                    styles.sortChipText,
                    active && styles.sortChipTextActive,
                  ]}
                >
                  {option.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <FlatList
        data={filteredTasks}
        keyExtractor={(item) => String(item.id)}
        showsVerticalScrollIndicator={false}
        removeClippedSubviews
        contentContainerStyle={styles.listContent}
        renderItem={({ item }) => (
          <TaskItemRow
            task={item}
            todayStr={todayStr}
            weekNumber={getWeekNumberForDate(
              challenge.startDate,
              item.scheduledDate,
            )}
            onToggle={handleToggleTask}
            onEdit={openEditModal}
            onDelete={handleRequestDelete}
            onInstantDelete={handleInstantDelete}
          />
        )}
        ListEmptyComponent={
          <EmptyState
            icon="checkmark-done-outline"
            title={
              filter === "today"
                ? todayStats.total > 0
                  ? "All today's tasks completed"
                  : "No tasks scheduled for today"
                : filter === "pending"
                  ? "All caught up"
                  : filter === "upcoming"
                    ? selectedUpcomingDate
                      ? "No tasks on " + formatDateWithWeekday(selectedUpcomingDate)
                      : "No upcoming tasks"
                    : "No completed tasks yet"
            }
            description={
              filter === "today"
                ? todayStats.total > 0
                  ? "Completed tasks are shown in the Completed tab."
                  : "Plan your highest-leverage tasks for today to stay above 85% this week."
                : filter === "upcoming" && selectedUpcomingDate
                  ? "Tap the day again or tap All to view all upcoming tasks."
                  : "Tap + Task above to schedule work inside your 12-week cycle."
            }
            actionLabel={filter === "today" ? "Add Today Task" : undefined}
            onAction={filter === "today" ? openCreateModal : undefined}
          />
        }
      />

      <TaskFormModal
        visible={formVisible}
        editingTask={editingTask}
        existingTasks={tasks}
        challengeStartDate={challenge.startDate}
        challengeEndDate={challenge.endDate}
        todayStr={todayStr}
        onSave={handleSaveTask}
        onClose={() => setFormVisible(false)}
      />

      <ConfirmModal
        visible={deletingTask !== null}
        title="Delete Task?"
        message={
          deletingTask
            ? 'Remove "' + deletingTask.title + '"? ' + "This will also update that week's task completion total."
            : ""
        }
        confirmLabel="Delete"
        destructive
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeletingTask(null)}
      />
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: spacing.sm,
    marginBottom: spacing.md,
  },
  headerTitleGroup: {
    flex: 1,
  },
  screenTitle: {
    ...typography.title,
    color: colors.textPrimary,
  },
  dateSubtitle: {
    ...typography.caption,
    color: colors.textSecondary,
    marginTop: 2,
  },
  addButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: colors.primary,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    borderRadius: radius.full,
  },
  addButtonText: {
    ...typography.caption,
    fontWeight: "700",
    color: colors.background,
  },
  statsCard: {
    gap: spacing.md,
    marginBottom: spacing.md,
  },
  statsTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.xs,
  },
  statColumn: {
    flexShrink: 1,
    gap: 2,
  },
  statDivider: {
    width: 1,
    height: 28,
    backgroundColor: colors.border,
  },
  statLabel: {
    ...typography.micro,
    color: colors.textMuted,
  },
  statPrimary: {
    ...typography.bodyMedium,
    fontWeight: "700",
    color: colors.textPrimary,
  },
  statPct: {
    ...typography.caption,
    color: colors.textSecondary,
  },
  statPctSuccess: {
    color: colors.success,
  },
  filterBar: {
    flexDirection: "row",
    gap: 6,
    marginBottom: spacing.sm,
  },
  filterPill: {
    flex: 1,
    paddingVertical: 8,
    paddingHorizontal: 4,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    alignItems: "center",
  },
  filterPillActive: {
    backgroundColor: colors.primaryMuted,
    borderColor: colors.primaryBorder,
  },
  filterText: {
    ...typography.micro,
    color: colors.textSecondary,
  },
  filterTextActive: {
    color: colors.primary,
  },
  upcomingStripCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.sm,
    gap: 8,
    marginBottom: spacing.sm,
  },
  upcomingStripHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 2,
  },
  upcomingWeekNav: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  weekArrowBtn: {
    width: 24,
    height: 24,
    borderRadius: radius.full,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    alignItems: "center",
    justifyContent: "center",
  },
  weekArrowBtnDisabled: {
    opacity: 0.3,
  },
  upcomingRangeText: {
    ...typography.micro,
    color: colors.textPrimary,
    fontWeight: "700",
  },
  upcomingHintText: {
    ...typography.micro,
    color: colors.textMuted,
  },
  allUpcomingChip: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.full,
    backgroundColor: colors.primaryMuted,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
  },
  allUpcomingChipText: {
    ...typography.micro,
    color: colors.primary,
    fontWeight: "700",
  },
  upcomingDaysRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 5,
  },
  upcomingDayCell: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
  },
  upcomingDayCellSelected: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  upcomingDayCellToday: {
    borderColor: colors.primaryBorder,
  },
  upcomingDayCellDisabled: {
    opacity: 0.32,
  },
  upcomingDayLabel: {
    ...typography.micro,
    color: colors.textSecondary,
  },
  upcomingDayNum: {
    ...typography.caption,
    fontWeight: "700",
    color: colors.textPrimary,
  },
  upcomingDayTextSelected: {
    color: colors.background,
    fontWeight: "700",
  },
  upcomingCountBadge: {
    minWidth: 16,
    height: 16,
    paddingHorizontal: 4,
    borderRadius: radius.full,
    backgroundColor: colors.primaryMuted,
    alignItems: "center",
    justifyContent: "center",
  },
  upcomingCountBadgeSelected: {
    backgroundColor: colors.background,
  },
  upcomingCountText: {
    fontSize: 10,
    fontWeight: "700",
    color: colors.primary,
  },
  upcomingCountTextSelected: {
    color: colors.primary,
  },
  upcomingEmptyDot: {
    width: 5,
    height: 5,
    borderRadius: radius.full,
    backgroundColor: colors.border,
    marginVertical: 5.5,
  },
  upcomingEmptyDotSelected: {
    backgroundColor: colors.background,
  },
  sortBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: spacing.md,
  },
  sortLabelGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  sortLabelText: {
    ...typography.micro,
    color: colors.textMuted,
  },
  sortChipsGroup: {
    flexDirection: "row",
    gap: 6,
  },
  sortChip: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.full,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  sortChipActive: {
    backgroundColor: colors.primaryMuted,
    borderColor: colors.primaryBorder,
  },
  sortChipText: {
    ...typography.micro,
    color: colors.textSecondary,
  },
  sortChipTextActive: {
    color: colors.primary,
  },
  listContent: {
    gap: spacing.sm,
    paddingBottom: spacing.xxl,
  },
});
