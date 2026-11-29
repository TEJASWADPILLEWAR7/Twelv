import { Platform } from "react-native";
import { Task } from "../types";
import { formatTime12h } from "./time";

type NotificationsModule = typeof import("expo-notifications");

const CHANNEL_ID = "twelv-task-reminders";
const TASK_PREFIX = "twelv-task-";

let cachedNotifications: NotificationsModule | null | undefined;
let handlerConfigured = false;

function hasNativeNotificationsModule(): boolean {
  const expoObj = (
    globalThis as { expo?: { modules?: Record<string, unknown> } }
  ).expo;
  return Boolean(expoObj?.modules?.ExpoNotifications);
}

function getNotifications(): NotificationsModule | null {
  if (cachedNotifications !== undefined) {
    return cachedNotifications;
  }
  if (!hasNativeNotificationsModule()) {
    cachedNotifications = null;
    return null;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    cachedNotifications = require("expo-notifications") as NotificationsModule;
  } catch {
    cachedNotifications = null;
  }
  return cachedNotifications;
}

function ensureConfigured(): NotificationsModule | null {
  const notifications = getNotifications();
  if (!notifications) {
    return null;
  }
  if (!handlerConfigured && notifications.setNotificationHandler) {
    handlerConfigured = true;
    notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowAlert: true,
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
      }),
    });
  }
  return notifications;
}

async function ensureAndroidChannel(
  notifications: NotificationsModule,
): Promise<void> {
  if (Platform.OS !== "android" || !notifications.setNotificationChannelAsync) {
    return;
  }
  await notifications.setNotificationChannelAsync(CHANNEL_ID, {
    name: "Task Reminders",
    importance: notifications.AndroidImportance?.HIGH ?? 4,
    vibrationPattern: [0, 200, 120, 200],
    sound: "default",
  });
}

export async function requestNotificationPermissionsAsync(): Promise<boolean> {
  const notifications = ensureConfigured();
  if (!notifications) {
    return false;
  }
  try {
    await ensureAndroidChannel(notifications);
    const existing = await notifications.getPermissionsAsync();
    if (existing.granted) {
      return true;
    }
    const requested = await notifications.requestPermissionsAsync();
    return Boolean(requested.granted);
  } catch {
    return false;
  }
}

function parseTaskTriggerDate(task: Task): Date | null {
  if (!task.scheduledTime) {
    return null;
  }
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(task.scheduledDate);
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(task.scheduledTime.trim());
  if (!dateMatch || !timeMatch) {
    return null;
  }
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]) - 1;
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  const trigger = new Date(year, month, day, hour, minute, 0, 0);
  if (Number.isNaN(trigger.getTime())) {
    return null;
  }
  return trigger;
}

export async function syncTaskNotifications(tasks: Task[]): Promise<void> {
  const notifications = ensureConfigured();
  if (!notifications) {
    return;
  }
  try {
    const permissions = await notifications.getPermissionsAsync();
    if (!permissions.granted) {
      return;
    }

    await ensureAndroidChannel(notifications);

    const nowMs = Date.now();
    const desiredById = new Map<string, { task: Task; triggerDate: Date }>();

    for (const task of tasks) {
      if (task.completed || !task.scheduledTime) {
        continue;
      }
      const triggerDate = parseTaskTriggerDate(task);
      if (!triggerDate || triggerDate.getTime() <= nowMs + 5000) {
        continue;
      }
      desiredById.set(TASK_PREFIX + task.id, { task, triggerDate });
    }

    const scheduled = await notifications.getAllScheduledNotificationsAsync();
    for (const item of scheduled) {
      if (!item.identifier.startsWith(TASK_PREFIX)) {
        continue;
      }
      await notifications.cancelScheduledNotificationAsync(item.identifier);
    }

    for (const [identifier, entry] of desiredById.entries()) {
      const formattedTime = formatTime12h(entry.task.scheduledTime);
      const bodyText = entry.task.description?.trim()
        ? entry.task.description.trim()
        : formattedTime
          ? "Scheduled for " + formattedTime + " · Stay on track for 85%+"
          : "Scheduled task reminder";

      await notifications.scheduleNotificationAsync({
        identifier,
        content: {
          title: entry.task.title,
          body: bodyText,
          sound: true,
          data: {
            taskId: entry.task.id,
            scheduledDate: entry.task.scheduledDate,
          },
        },
        trigger: {
          type: notifications.SchedulableTriggerInputTypes.DATE,
          date: entry.triggerDate,
          channelId: CHANNEL_ID,
        },
      });
    }
  } catch {
    // Stay silent on older APK binaries or offline environments
  }
}
