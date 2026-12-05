const {
  withAndroidManifest,
  withDangerousMod,
  withMainApplication,
} = require("expo/config-plugins");
const fs = require("fs");
const path = require("path");

function writeFileEnsured(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content.split("\r\n").join("\n"), "utf8");
}

function getWidgetBridgeModuleKt(androidPackage) {
  return `package ${androidPackage}.widgets

import android.content.Context
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class WidgetBridgeModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "WidgetBridge"

    @ReactMethod
    fun updateWidgetData(payloadJson: String) {
        val context = reactApplicationContext
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_PAYLOAD, payloadJson)
            .apply()

        TodayTasksWidgetProvider.updateAllWidgets(context)
        TodayHabitsWidgetProvider.updateAllWidgets(context)
        WeeklyScoreWidgetProvider.updateAllWidgets(context)
    }

    @ReactMethod
    fun consumePendingTaskToggles(promise: Promise) {
        val prefs = reactApplicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val pending = prefs.getString(KEY_PENDING_TOGGLES, "{}") ?: "{}"
        prefs.edit().remove(KEY_PENDING_TOGGLES).apply()
        promise.resolve(pending)
    }

    @ReactMethod
    fun consumePendingHabitToggles(promise: Promise) {
        val prefs = reactApplicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val pending = prefs.getString(KEY_PENDING_HABIT_TOGGLES, "{}") ?: "{}"
        prefs.edit().remove(KEY_PENDING_HABIT_TOGGLES).apply()
        promise.resolve(pending)
    }

    companion object {
        const val PREFS_NAME = "twelv_widget_prefs"
        const val KEY_PAYLOAD = "widget_payload"
        const val KEY_PENDING_TOGGLES = "pending_task_toggles"
        const val KEY_PENDING_HABIT_TOGGLES = "pending_habit_toggles"
    }
}
`;
}

function getWidgetBridgePackageKt(androidPackage) {
  return `package ${androidPackage}.widgets

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class WidgetBridgePackage : ReactPackage {
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
        listOf(WidgetBridgeModule(reactContext))

    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
        emptyList()
}
`;
}

function getTodayTasksWidgetProviderKt(androidPackage) {
  return `package ${androidPackage}.widgets

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Paint
import android.view.View
import android.widget.RemoteViews
import ${androidPackage}.R
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class TodayTasksWidgetProvider : AppWidgetProvider() {

    private data class WidgetTaskItem(
        val id: Int,
        val title: String,
        val completed: Boolean
    )

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        val action = intent.action
        val toggleAction = context.packageName + ".widgets.ACTION_TOGGLE_TASK"

        if (action == toggleAction) {
            val taskId = intent.getIntExtra(EXTRA_TASK_ID, -1)
            val nextCompleted = intent.getBooleanExtra(EXTRA_NEXT_COMPLETED, false)
            if (taskId != -1) {
                handleToggleTaskFromWidget(context, taskId, nextCompleted)
            }
        } else if (
            action == Intent.ACTION_DATE_CHANGED ||
            action == Intent.ACTION_TIME_CHANGED ||
            action == Intent.ACTION_TIMEZONE_CHANGED
        ) {
            updateAllWidgets(context)
        }
    }

    private fun handleToggleTaskFromWidget(
        context: Context,
        taskId: Int,
        nextCompleted: Boolean
    ) {
        val prefs = context.getSharedPreferences(
            WidgetBridgeModule.PREFS_NAME,
            Context.MODE_PRIVATE
        )
        val raw = prefs.getString(WidgetBridgeModule.KEY_PAYLOAD, null) ?: return
        val data = try {
            JSONObject(raw)
        } catch (_: Exception) {
            return
        }

        val todayYmd = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
        val syncedDate = data.optString("syncedDate", "")
        if (syncedDate.isNotEmpty() && syncedDate != todayYmd) {
            updateAllWidgets(context)
            return
        }

        val tasksArray = data.optJSONArray("todayTasks") ?: return
        val uncompletedList = mutableListOf<JSONObject>()
        val completedList = mutableListOf<JSONObject>()
        var didChange = false
        var deltaCompleted = 0

        for (i in 0 until tasksArray.length()) {
            val obj = tasksArray.optJSONObject(i) ?: continue
            val id = obj.optInt("id", -1)
            val prevCompleted = obj.optBoolean("completed", false)
            val finalCompleted = if (id == taskId) {
                if (prevCompleted != nextCompleted) {
                    didChange = true
                    deltaCompleted = if (nextCompleted) 1 else -1
                }
                nextCompleted
            } else {
                prevCompleted
            }
            obj.put("completed", finalCompleted)
            if (finalCompleted) {
                completedList.add(obj)
            } else {
                uncompletedList.add(obj)
            }
        }

        if (!didChange) {
            return
        }

        val sortedArray = JSONArray()
        for (item in uncompletedList) {
            sortedArray.put(item)
        }
        for (item in completedList) {
            sortedArray.put(item)
        }
        data.put("todayTasks", sortedArray)

        val totalToday = data.optInt("totalTodayCount", sortedArray.length())
        val prevCompletedCount = data.optInt("completedTodayCount", 0)
        val newCompletedCount = (prevCompletedCount + deltaCompleted).coerceIn(0, totalToday)
        val newRemainingCount = (totalToday - newCompletedCount).coerceAtLeast(0)

        data.put("completedTodayCount", newCompletedCount)
        data.put("remainingCount", newRemainingCount)

        val weekTaskTotal = data.optInt("taskTotal", 0)
        val weekHabitTotal = data.optInt("habitTotal", 0)
        val weekHabitCompleted = data.optInt("habitCompleted", 0)
        var newWeekTaskCompleted = data.optInt("taskCompleted", 0)

        if (weekTaskTotal > 0) {
            newWeekTaskCompleted = (newWeekTaskCompleted + deltaCompleted).coerceIn(0, weekTaskTotal)
            val newWeekPct = Math.round((newWeekTaskCompleted * 100.0) / weekTaskTotal).toInt()
            data.put("taskCompleted", newWeekTaskCompleted)
            data.put("taskPct", newWeekPct)
        }

        val hasAnyItems = weekTaskTotal > 0 || weekHabitTotal > 0
        val tasksPassing = weekTaskTotal == 0 || (newWeekTaskCompleted * 100 >= weekTaskTotal * 85)
        val habitsPassing = weekHabitTotal == 0 || (weekHabitCompleted * 100 >= weekHabitTotal * 85)
        val overallMet = hasAnyItems && tasksPassing && habitsPassing
        data.put("statusTone", if (!hasAnyItems) "neutral" else if (overallMet) "success" else "warning")
        data.put("statusLabel", if (!hasAnyItems) "85% Goal" else if (overallMet) "85%+ Hit" else "Below 85%")

        val pendingRaw = prefs.getString(WidgetBridgeModule.KEY_PENDING_TOGGLES, "{}") ?: "{}"
        val pendingJson = try {
            JSONObject(pendingRaw)
        } catch (_: Exception) {
            JSONObject()
        }
        pendingJson.put(taskId.toString(), nextCompleted)

        prefs.edit()
            .putString(WidgetBridgeModule.KEY_PAYLOAD, data.toString())
            .putString(WidgetBridgeModule.KEY_PENDING_TOGGLES, pendingJson.toString())
            .apply()

        updateAllWidgets(context)
        WeeklyScoreWidgetProvider.updateAllWidgets(context)
    }

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray
    ) {
        val prefs = context.getSharedPreferences(
            WidgetBridgeModule.PREFS_NAME,
            Context.MODE_PRIVATE
        )
        val raw = prefs.getString(WidgetBridgeModule.KEY_PAYLOAD, null)
        val data = try {
            if (raw != null) JSONObject(raw) else null
        } catch (_: Exception) {
            null
        }

        val todayYmd = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
        val syncedDate = data?.optString("syncedDate", "") ?: ""
        val isStaleDay = syncedDate.isNotEmpty() && syncedDate != todayYmd

        val hasChallenge = data?.optBoolean("hasChallenge", false) ?: false
        val remainingCount = if (isStaleDay) 0 else (data?.optInt("remainingCount", 0) ?: 0)
        val completedToday = if (isStaleDay) 0 else (data?.optInt("completedTodayCount", 0) ?: 0)
        val totalToday = if (isStaleDay) 0 else (data?.optInt("totalTodayCount", 0) ?: 0)
        val tasksArray = if (isStaleDay) null else data?.optJSONArray("todayTasks")

        val uncompletedItems = mutableListOf<WidgetTaskItem>()
        val completedItems = mutableListOf<WidgetTaskItem>()
        if (tasksArray != null) {
            for (i in 0 until tasksArray.length()) {
                val obj = tasksArray.optJSONObject(i)
                if (obj != null) {
                    val id = obj.optInt("id", -1)
                    val title = obj.optString("title", "").trim()
                    val done = obj.optBoolean("completed", false)
                    if (title.isNotEmpty()) {
                        val entry = WidgetTaskItem(id, title, done)
                        if (done) {
                            completedItems.add(entry)
                        } else {
                            uncompletedItems.add(entry)
                        }
                    }
                }
            }
        }
        val items = uncompletedItems + completedItems

        val dateFormatter = SimpleDateFormat("EEEE, d MMM", Locale.ENGLISH)
        val headerDate = "TWELV \u00B7 " + dateFormatter.format(Date()).uppercase(Locale.ENGLISH)

        val rowContainers = intArrayOf(
            R.id.widget_task_row_1,
            R.id.widget_task_row_2,
            R.id.widget_task_row_3,
            R.id.widget_task_row_4,
            R.id.widget_task_row_5
        )
        val rowIcons = intArrayOf(
            R.id.widget_task_icon_1,
            R.id.widget_task_icon_2,
            R.id.widget_task_icon_3,
            R.id.widget_task_icon_4,
            R.id.widget_task_icon_5
        )
        val rowTexts = intArrayOf(
            R.id.widget_task_text_1,
            R.id.widget_task_text_2,
            R.id.widget_task_text_3,
            R.id.widget_task_text_4,
            R.id.widget_task_text_5
        )

        val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)
        val openAppPendingIntent = if (launchIntent != null) {
            PendingIntent.getActivity(
                context,
                101,
                launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        } else {
            null
        }

        val toggleAction = context.packageName + ".widgets.ACTION_TOGGLE_TASK"

        for (appWidgetId in appWidgetIds) {
            val views = RemoteViews(context.packageName, R.layout.widget_today_tasks)

            if (openAppPendingIntent != null) {
                views.setOnClickPendingIntent(R.id.widget_tasks_header, openAppPendingIntent)
                views.setOnClickPendingIntent(R.id.widget_tasks_footer, openAppPendingIntent)
                views.setOnClickPendingIntent(R.id.widget_tasks_empty, openAppPendingIntent)
            }

            views.setTextViewText(R.id.widget_tasks_date_header, headerDate)

            val badgeText = when {
                !hasChallenge -> "Setup"
                isStaleDay -> "Today"
                remainingCount == 0 && totalToday > 0 -> "Done"
                else -> "" + remainingCount + " left"
            }
            views.setTextViewText(R.id.widget_tasks_badge, badgeText)

            val safeMax = if (totalToday > 0) totalToday else 1
            val safeProgress = if (totalToday > 0) completedToday else 0
            views.setProgressBar(R.id.widget_focus_progress, safeMax, safeProgress, false)
            views.setTextViewText(
                R.id.widget_focus_ratio,
                "" + completedToday + "/" + totalToday
            )

            if (items.isEmpty()) {
                for (rowId in rowContainers) {
                    views.setViewVisibility(rowId, View.GONE)
                }
                views.setViewVisibility(R.id.widget_tasks_empty, View.VISIBLE)
                val emptyMsg = when {
                    !hasChallenge -> "Open Twelv to start your 12-week cycle."
                    isStaleDay -> "New day! Tap to load today's focus."
                    else -> "No tasks scheduled for today. Tap to add."
                }
                views.setTextViewText(R.id.widget_tasks_empty, emptyMsg)
            } else {
                views.setViewVisibility(R.id.widget_tasks_empty, View.GONE)
                for (idx in rowContainers.indices) {
                    if (idx < items.size) {
                        val item = items[idx]
                        views.setViewVisibility(rowContainers[idx], View.VISIBLE)
                        views.setTextViewText(rowTexts[idx], item.title)

                        if (item.completed) {
                            views.setImageViewResource(rowIcons[idx], R.drawable.ic_widget_check)
                            views.setTextColor(rowTexts[idx], Color.parseColor("#8A99AD"))
                            views.setInt(
                                rowTexts[idx],
                                "setPaintFlags",
                                Paint.STRIKE_THRU_TEXT_FLAG or Paint.ANTI_ALIAS_FLAG
                            )
                        } else {
                            views.setImageViewResource(rowIcons[idx], R.drawable.ic_widget_circle)
                            views.setTextColor(rowTexts[idx], Color.parseColor("#F1F5F9"))
                            views.setInt(
                                rowTexts[idx],
                                "setPaintFlags",
                                Paint.ANTI_ALIAS_FLAG
                            )
                        }

                        if (item.id != -1) {
                            val toggleIntent = Intent(toggleAction).apply {
                                component = ComponentName(context, TodayTasksWidgetProvider::class.java)
                                putExtra(EXTRA_TASK_ID, item.id)
                                putExtra(EXTRA_NEXT_COMPLETED, !item.completed)
                            }
                            val togglePendingIntent = PendingIntent.getBroadcast(
                                context,
                                200 + idx,
                                toggleIntent,
                                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                            )
                            views.setOnClickPendingIntent(rowContainers[idx], togglePendingIntent)
                        } else if (openAppPendingIntent != null) {
                            views.setOnClickPendingIntent(rowContainers[idx], openAppPendingIntent)
                        }
                    } else {
                        views.setViewVisibility(rowContainers[idx], View.GONE)
                    }
                }
            }

            appWidgetManager.updateAppWidget(appWidgetId, views)
        }
    }

    companion object {
        const val EXTRA_TASK_ID = "extra_task_id"
        const val EXTRA_NEXT_COMPLETED = "extra_next_completed"

        fun updateAllWidgets(context: Context) {
            val manager = AppWidgetManager.getInstance(context)
            val component = ComponentName(context, TodayTasksWidgetProvider::class.java)
            val ids = manager.getAppWidgetIds(component)
            if (ids.isNotEmpty()) {
                TodayTasksWidgetProvider().onUpdate(context, manager, ids)
            }
        }
    }
}
`;
}

function getTodayHabitsWidgetProviderKt(androidPackage) {
  return `package ${androidPackage}.widgets

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Paint
import android.view.View
import android.widget.RemoteViews
import ${androidPackage}.R
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class TodayHabitsWidgetProvider : AppWidgetProvider() {

    private data class WidgetHabitItem(
        val id: Int,
        val title: String,
        val completed: Boolean
    )

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        val action = intent.action
        val toggleAction = context.packageName + ".widgets.ACTION_TOGGLE_HABIT"

        if (action == toggleAction) {
            val habitId = intent.getIntExtra(EXTRA_HABIT_ID, -1)
            val nextCompleted = intent.getBooleanExtra(EXTRA_NEXT_COMPLETED, false)
            if (habitId != -1) {
                handleToggleHabitFromWidget(context, habitId, nextCompleted)
            }
        } else if (
            action == Intent.ACTION_DATE_CHANGED ||
            action == Intent.ACTION_TIME_CHANGED ||
            action == Intent.ACTION_TIMEZONE_CHANGED
        ) {
            updateAllWidgets(context)
        }
    }

    private fun handleToggleHabitFromWidget(
        context: Context,
        habitId: Int,
        nextCompleted: Boolean
    ) {
        val prefs = context.getSharedPreferences(
            WidgetBridgeModule.PREFS_NAME,
            Context.MODE_PRIVATE
        )
        val raw = prefs.getString(WidgetBridgeModule.KEY_PAYLOAD, null) ?: return
        val data = try {
            JSONObject(raw)
        } catch (_: Exception) {
            return
        }

        val todayYmd = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
        val syncedDate = data.optString("syncedDate", "")
        if (syncedDate.isNotEmpty() && syncedDate != todayYmd) {
            updateAllWidgets(context)
            return
        }

        val habitsArray = data.optJSONArray("todayHabits") ?: return
        val uncompletedList = mutableListOf<JSONObject>()
        val completedList = mutableListOf<JSONObject>()
        var didChange = false
        var deltaCompleted = 0

        for (i in 0 until habitsArray.length()) {
            val obj = habitsArray.optJSONObject(i) ?: continue
            val id = obj.optInt("id", -1)
            val prevCompleted = obj.optBoolean("completed", false)
            val finalCompleted = if (id == habitId) {
                if (prevCompleted != nextCompleted) {
                    didChange = true
                    deltaCompleted = if (nextCompleted) 1 else -1
                }
                nextCompleted
            } else {
                prevCompleted
            }
            obj.put("completed", finalCompleted)
            if (finalCompleted) {
                completedList.add(obj)
            } else {
                uncompletedList.add(obj)
            }
        }

        if (!didChange) {
            return
        }

        val sortedArray = JSONArray()
        for (item in uncompletedList) {
            sortedArray.put(item)
        }
        for (item in completedList) {
            sortedArray.put(item)
        }
        data.put("todayHabits", sortedArray)

        val totalToday = data.optInt("totalTodayHabitsCount", sortedArray.length())
        val prevCompletedCount = data.optInt("completedTodayHabitsCount", 0)
        val newCompletedCount = (prevCompletedCount + deltaCompleted).coerceIn(0, totalToday)
        val newRemainingCount = (totalToday - newCompletedCount).coerceAtLeast(0)

        data.put("completedTodayHabitsCount", newCompletedCount)
        data.put("remainingHabitsCount", newRemainingCount)

        val weekTaskTotal = data.optInt("taskTotal", 0)
        val weekTaskCompleted = data.optInt("taskCompleted", 0)
        val weekHabitTotal = data.optInt("habitTotal", 0)
        var newWeekHabitCompleted = data.optInt("habitCompleted", 0)

        if (weekHabitTotal > 0) {
            newWeekHabitCompleted = (newWeekHabitCompleted + deltaCompleted).coerceIn(0, weekHabitTotal)
            val newWeekPct = Math.round((newWeekHabitCompleted * 100.0) / weekHabitTotal).toInt()
            data.put("habitCompleted", newWeekHabitCompleted)
            data.put("habitPct", newWeekPct)
        }

        val hasAnyItems = weekTaskTotal > 0 || weekHabitTotal > 0
        val tasksPassing = weekTaskTotal == 0 || (weekTaskCompleted * 100 >= weekTaskTotal * 85)
        val habitsPassing = weekHabitTotal == 0 || (newWeekHabitCompleted * 100 >= weekHabitTotal * 85)
        val overallMet = hasAnyItems && tasksPassing && habitsPassing
        data.put("statusTone", if (!hasAnyItems) "neutral" else if (overallMet) "success" else "warning")
        data.put("statusLabel", if (!hasAnyItems) "85% Goal" else if (overallMet) "85%+ Hit" else "Below 85%")

        val pendingRaw = prefs.getString(WidgetBridgeModule.KEY_PENDING_HABIT_TOGGLES, "{}") ?: "{}"
        val pendingJson = try {
            JSONObject(pendingRaw)
        } catch (_: Exception) {
            JSONObject()
        }
        val effectiveDate = if (syncedDate.isNotEmpty()) syncedDate else todayYmd
        pendingJson.put("" + habitId + ":" + effectiveDate, nextCompleted)

        prefs.edit()
            .putString(WidgetBridgeModule.KEY_PAYLOAD, data.toString())
            .putString(WidgetBridgeModule.KEY_PENDING_HABIT_TOGGLES, pendingJson.toString())
            .apply()

        updateAllWidgets(context)
        WeeklyScoreWidgetProvider.updateAllWidgets(context)
    }

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray
    ) {
        val prefs = context.getSharedPreferences(
            WidgetBridgeModule.PREFS_NAME,
            Context.MODE_PRIVATE
        )
        val raw = prefs.getString(WidgetBridgeModule.KEY_PAYLOAD, null)
        val data = try {
            if (raw != null) JSONObject(raw) else null
        } catch (_: Exception) {
            null
        }

        val todayYmd = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
        val syncedDate = data?.optString("syncedDate", "") ?: ""
        val isStaleDay = syncedDate.isNotEmpty() && syncedDate != todayYmd

        val hasChallenge = data?.optBoolean("hasChallenge", false) ?: false
        val remainingCount = if (isStaleDay) 0 else (data?.optInt("remainingHabitsCount", 0) ?: 0)
        val completedToday = if (isStaleDay) 0 else (data?.optInt("completedTodayHabitsCount", 0) ?: 0)
        val totalToday = if (isStaleDay) 0 else (data?.optInt("totalTodayHabitsCount", 0) ?: 0)
        val habitsArray = if (isStaleDay) null else data?.optJSONArray("todayHabits")

        val uncompletedItems = mutableListOf<WidgetHabitItem>()
        val completedItems = mutableListOf<WidgetHabitItem>()
        if (habitsArray != null) {
            for (i in 0 until habitsArray.length()) {
                val obj = habitsArray.optJSONObject(i)
                if (obj != null) {
                    val id = obj.optInt("id", -1)
                    val title = obj.optString("title", "").trim()
                    val done = obj.optBoolean("completed", false)
                    if (title.isNotEmpty()) {
                        val entry = WidgetHabitItem(id, title, done)
                        if (done) {
                            completedItems.add(entry)
                        } else {
                            uncompletedItems.add(entry)
                        }
                    }
                }
            }
        }
        val items = uncompletedItems + completedItems

        val dateFormatter = SimpleDateFormat("EEEE, d MMM", Locale.ENGLISH)
        val headerDate = "TWELV \u00B7 " + dateFormatter.format(Date()).uppercase(Locale.ENGLISH)

        val rowContainers = intArrayOf(
            R.id.widget_habit_row_1,
            R.id.widget_habit_row_2,
            R.id.widget_habit_row_3,
            R.id.widget_habit_row_4,
            R.id.widget_habit_row_5
        )
        val rowIcons = intArrayOf(
            R.id.widget_habit_icon_1,
            R.id.widget_habit_icon_2,
            R.id.widget_habit_icon_3,
            R.id.widget_habit_icon_4,
            R.id.widget_habit_icon_5
        )
        val rowTexts = intArrayOf(
            R.id.widget_habit_text_1,
            R.id.widget_habit_text_2,
            R.id.widget_habit_text_3,
            R.id.widget_habit_text_4,
            R.id.widget_habit_text_5
        )

        val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)
        val openAppPendingIntent = if (launchIntent != null) {
            PendingIntent.getActivity(
                context,
                103,
                launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        } else {
            null
        }

        val toggleAction = context.packageName + ".widgets.ACTION_TOGGLE_HABIT"

        for (appWidgetId in appWidgetIds) {
            val views = RemoteViews(context.packageName, R.layout.widget_today_habits)

            if (openAppPendingIntent != null) {
                views.setOnClickPendingIntent(R.id.widget_habits_header, openAppPendingIntent)
                views.setOnClickPendingIntent(R.id.widget_habits_footer, openAppPendingIntent)
                views.setOnClickPendingIntent(R.id.widget_habits_empty, openAppPendingIntent)
            }

            views.setTextViewText(R.id.widget_habits_date_header, headerDate)

            val allDoneToday = remainingCount == 0 && totalToday > 0
            val badgeText = when {
                !hasChallenge -> "Setup"
                isStaleDay -> "Today"
                allDoneToday -> "Done"
                else -> "" + remainingCount + " left"
            }
            views.setTextViewText(R.id.widget_habits_badge, badgeText)
            views.setInt(
                R.id.widget_habits_badge,
                "setBackgroundResource",
                if (allDoneToday) R.drawable.widget_badge_success else R.drawable.widget_habit_pill
            )
            views.setTextColor(
                R.id.widget_habits_badge,
                if (allDoneToday) Color.parseColor("#34D399") else Color.parseColor("#A78BFA")
            )

            val safeMax = if (totalToday > 0) totalToday else 1
            val safeProgress = if (totalToday > 0) completedToday else 0
            views.setProgressBar(R.id.widget_habits_progress, safeMax, safeProgress, false)
            views.setTextViewText(
                R.id.widget_habits_ratio,
                "" + completedToday + "/" + totalToday
            )

            if (items.isEmpty()) {
                for (rowId in rowContainers) {
                    views.setViewVisibility(rowId, View.GONE)
                }
                views.setViewVisibility(R.id.widget_habits_empty, View.VISIBLE)
                val emptyMsg = when {
                    !hasChallenge -> "Open Twelv to start your 12-week cycle."
                    isStaleDay -> "New day! Tap to load today's habits."
                    else -> "No habits scheduled for today. Tap to add."
                }
                views.setTextViewText(R.id.widget_habits_empty, emptyMsg)
            } else {
                views.setViewVisibility(R.id.widget_habits_empty, View.GONE)
                for (idx in rowContainers.indices) {
                    if (idx < items.size) {
                        val item = items[idx]
                        views.setViewVisibility(rowContainers[idx], View.VISIBLE)
                        views.setTextViewText(rowTexts[idx], item.title)

                        if (item.completed) {
                            views.setImageViewResource(rowIcons[idx], R.drawable.ic_widget_habit_check)
                            views.setTextColor(rowTexts[idx], Color.parseColor("#8A99AD"))
                            views.setInt(
                                rowTexts[idx],
                                "setPaintFlags",
                                Paint.STRIKE_THRU_TEXT_FLAG or Paint.ANTI_ALIAS_FLAG
                            )
                        } else {
                            views.setImageViewResource(rowIcons[idx], R.drawable.ic_widget_habit_circle)
                            views.setTextColor(rowTexts[idx], Color.parseColor("#F1F5F9"))
                            views.setInt(
                                rowTexts[idx],
                                "setPaintFlags",
                                Paint.ANTI_ALIAS_FLAG
                            )
                        }

                        if (item.id != -1) {
                            val toggleIntent = Intent(toggleAction).apply {
                                component = ComponentName(context, TodayHabitsWidgetProvider::class.java)
                                putExtra(EXTRA_HABIT_ID, item.id)
                                putExtra(EXTRA_NEXT_COMPLETED, !item.completed)
                            }
                            val togglePendingIntent = PendingIntent.getBroadcast(
                                context,
                                300 + idx,
                                toggleIntent,
                                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                            )
                            views.setOnClickPendingIntent(rowContainers[idx], togglePendingIntent)
                        } else if (openAppPendingIntent != null) {
                            views.setOnClickPendingIntent(rowContainers[idx], openAppPendingIntent)
                        }
                    } else {
                        views.setViewVisibility(rowContainers[idx], View.GONE)
                    }
                }
            }

            appWidgetManager.updateAppWidget(appWidgetId, views)
        }
    }

    companion object {
        const val EXTRA_HABIT_ID = "extra_habit_id"
        const val EXTRA_NEXT_COMPLETED = "extra_next_completed"

        fun updateAllWidgets(context: Context) {
            val manager = AppWidgetManager.getInstance(context)
            val component = ComponentName(context, TodayHabitsWidgetProvider::class.java)
            val ids = manager.getAppWidgetIds(component)
            if (ids.isNotEmpty()) {
                TodayHabitsWidgetProvider().onUpdate(context, manager, ids)
            }
        }
    }
}
`;
}

function getWeeklyScoreWidgetProviderKt(androidPackage) {
  return `package ${androidPackage}.widgets

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.widget.RemoteViews
import ${androidPackage}.R
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class WeeklyScoreWidgetProvider : AppWidgetProvider() {

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        val action = intent.action
        if (
            action == Intent.ACTION_DATE_CHANGED ||
            action == Intent.ACTION_TIME_CHANGED ||
            action == Intent.ACTION_TIMEZONE_CHANGED
        ) {
            updateAllWidgets(context)
        }
    }

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray
    ) {
        val prefs = context.getSharedPreferences(
            WidgetBridgeModule.PREFS_NAME,
            Context.MODE_PRIVATE
        )
        val raw = prefs.getString(WidgetBridgeModule.KEY_PAYLOAD, null)
        val data = try {
            if (raw != null) JSONObject(raw) else null
        } catch (_: Exception) {
            null
        }

        val todayYmd = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
        val syncedDate = data?.optString("syncedDate", "") ?: ""
        val isStaleDay = syncedDate.isNotEmpty() && syncedDate != todayYmd

        val weekLabel = data?.optString("weekLabel", "Week 1 of 12") ?: "Week 1 of 12"
        val taskPct = (data?.optInt("taskPct", 0) ?: 0).coerceIn(0, 100)
        val taskCompleted = data?.optInt("taskCompleted", 0) ?: 0
        val taskTotal = data?.optInt("taskTotal", 0) ?: 0
        val habitPct = (data?.optInt("habitPct", 0) ?: 0).coerceIn(0, 100)
        val habitCompleted = data?.optInt("habitCompleted", 0) ?: 0
        val habitTotal = data?.optInt("habitTotal", 0) ?: 0
        val statusTone = data?.optString("statusTone", "neutral") ?: "neutral"
        val statusLabel = data?.optString("statusLabel", "85% Goal") ?: "85% Goal"

        val todayTasksDone = if (isStaleDay) 0 else (data?.optInt("completedTodayCount", 0) ?: 0)
        val todayTasksTotal = if (isStaleDay) 0 else (data?.optInt("totalTodayCount", 0) ?: 0)
        val todayHabitsDone = if (isStaleDay) 0 else (data?.optInt("completedTodayHabitsCount", 0) ?: 0)
        val todayHabitsTotal = if (isStaleDay) 0 else (data?.optInt("totalTodayHabitsCount", 0) ?: 0)

        val badgeBg = when (statusTone) {
            "success" -> R.drawable.widget_badge_success
            "warning" -> R.drawable.widget_badge_warning
            else -> R.drawable.widget_badge_neutral
        }
        val badgeTextColor = when (statusTone) {
            "success" -> Color.parseColor("#34D399")
            "warning" -> Color.parseColor("#FBBF24")
            else -> Color.parseColor("#94A3B8")
        }

        val taskGoalMet = taskTotal > 0 && (taskCompleted * 100 >= taskTotal * 85)
        val habitGoalMet = habitTotal > 0 && (habitCompleted * 100 >= habitTotal * 85)

        val taskColor = if (taskGoalMet) Color.parseColor("#34D399") else Color.parseColor("#38BDF8")
        val habitColor = if (habitGoalMet) Color.parseColor("#34D399") else Color.parseColor("#A78BFA")

        val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)
        val pendingIntent = if (launchIntent != null) {
            PendingIntent.getActivity(
                context,
                102,
                launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        } else {
            null
        }

        for (appWidgetId in appWidgetIds) {
            val views = RemoteViews(context.packageName, R.layout.widget_weekly_score)

            if (pendingIntent != null) {
                views.setOnClickPendingIntent(R.id.widget_score_root, pendingIntent)
            }

            views.setTextViewText(R.id.widget_score_title, weekLabel)
            views.setTextViewText(R.id.widget_score_status, statusLabel)
            views.setInt(R.id.widget_score_status, "setBackgroundResource", badgeBg)
            views.setTextColor(R.id.widget_score_status, badgeTextColor)

            views.setTextViewText(R.id.widget_score_tasks_pct, "" + taskPct + "%")
            views.setTextColor(R.id.widget_score_tasks_pct, taskColor)
            views.setProgressBar(R.id.widget_score_tasks_progress, 100, taskPct, false)
            views.setTextViewText(
                R.id.widget_score_tasks_sub,
                "" + taskCompleted + "/" + taskTotal + " done"
            )

            views.setTextViewText(R.id.widget_score_habits_pct, "" + habitPct + "%")
            views.setTextColor(R.id.widget_score_habits_pct, habitColor)
            views.setProgressBar(R.id.widget_score_habits_progress, 100, habitPct, false)
            views.setTextViewText(
                R.id.widget_score_habits_sub,
                "" + habitCompleted + "/" + habitTotal + " done"
            )

            views.setTextViewText(
                R.id.widget_score_today_summary,
                "Today: " + todayTasksDone + "/" + todayTasksTotal + " tasks \u00B7 " +
                    todayHabitsDone + "/" + todayHabitsTotal + " habits"
            )

            appWidgetManager.updateAppWidget(appWidgetId, views)
        }
    }

    companion object {
        fun updateAllWidgets(context: Context) {
            val manager = AppWidgetManager.getInstance(context)
            val component = ComponentName(context, WeeklyScoreWidgetProvider::class.java)
            val ids = manager.getAppWidgetIds(component)
            if (ids.isNotEmpty()) {
                WeeklyScoreWidgetProvider().onUpdate(context, manager, ids)
            }
        }
    }
}
`;
}

const WIDGET_BG_XML = `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
    <solid android:color="#0F172A" />
    <stroke android:width="1dp" android:color="#1E293B" />
    <corners android:radius="22dp" />
</shape>
`;

const WIDGET_METRIC_CARD_XML = `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
    <solid android:color="#162033" />
    <stroke android:width="1dp" android:color="#24324A" />
    <corners android:radius="14dp" />
</shape>
`;

const WIDGET_FOOTER_STRIP_XML = `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
    <solid android:color="#131C2E" />
    <corners android:radius="10dp" />
</shape>
`;

const WIDGET_PILL_LEFT_XML = `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
    <solid android:color="#162C42" />
    <corners android:radius="12dp" />
</shape>
`;

const WIDGET_HABIT_PILL_XML = `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
    <solid android:color="#251F42" />
    <corners android:radius="12dp" />
</shape>
`;

const WIDGET_PROGRESS_DRAWABLE_XML = `<?xml version="1.0" encoding="utf-8"?>
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
    <item android:id="@android:id/background">
        <shape android:shape="rectangle">
            <solid android:color="#233044" />
            <corners android:radius="999dp" />
        </shape>
    </item>
    <item android:id="@android:id/progress">
        <clip>
            <shape android:shape="rectangle">
                <solid android:color="#38BDF8" />
                <corners android:radius="999dp" />
            </shape>
        </clip>
    </item>
</layer-list>
`;

const WIDGET_HABIT_PROGRESS_DRAWABLE_XML = `<?xml version="1.0" encoding="utf-8"?>
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
    <item android:id="@android:id/background">
        <shape android:shape="rectangle">
            <solid android:color="#26243D" />
            <corners android:radius="999dp" />
        </shape>
    </item>
    <item android:id="@android:id/progress">
        <clip>
            <shape android:shape="rectangle">
                <solid android:color="#A78BFA" />
                <corners android:radius="999dp" />
            </shape>
        </clip>
    </item>
</layer-list>
`;

const IC_WIDGET_CHECK_XML = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="22dp"
    android:height="22dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#16324A"
        android:pathData="M12,2.5A9.5,9.5 0,1 1,2.5 12A9.5,9.5 0,0 1,12 2.5Z"
        android:strokeWidth="2.0"
        android:strokeColor="#38BDF8" />
    <path
        android:fillColor="#00000000"
        android:pathData="M8.0,12.2L10.8,15.0L16.2,9.2"
        android:strokeWidth="2.2"
        android:strokeColor="#38BDF8"
        android:strokeLineCap="round"
        android:strokeLineJoin="round" />
</vector>
`;

const IC_WIDGET_CIRCLE_XML = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="22dp"
    android:height="22dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#00000000"
        android:pathData="M12,2.8A9.2,9.2 0,1 1,2.8 12A9.2,9.2 0,0 1,12 2.8Z"
        android:strokeWidth="2.0"
        android:strokeColor="#64748B" />
</vector>
`;

const IC_WIDGET_HABIT_CHECK_XML = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="22dp"
    android:height="22dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#272047"
        android:pathData="M12,2.5A9.5,9.5 0,1 1,2.5 12A9.5,9.5 0,0 1,12 2.5Z"
        android:strokeWidth="2.0"
        android:strokeColor="#A78BFA" />
    <path
        android:fillColor="#00000000"
        android:pathData="M8.0,12.2L10.8,15.0L16.2,9.2"
        android:strokeWidth="2.2"
        android:strokeColor="#A78BFA"
        android:strokeLineCap="round"
        android:strokeLineJoin="round" />
</vector>
`;

const IC_WIDGET_HABIT_CIRCLE_XML = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="22dp"
    android:height="22dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#00000000"
        android:pathData="M12,2.8A9.2,9.2 0,1 1,2.8 12A9.2,9.2 0,0 1,12 2.8Z"
        android:strokeWidth="2.0"
        android:strokeColor="#6E6694" />
</vector>
`;

const WIDGET_BADGE_NEUTRAL_XML = `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
    <solid android:color="#1E293B" />
    <corners android:radius="999dp" />
</shape>
`;

const WIDGET_BADGE_SUCCESS_XML = `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
    <solid android:color="#12382B" />
    <corners android:radius="999dp" />
</shape>
`;

const WIDGET_BADGE_WARNING_XML = `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
    <solid android:color="#3A2A12" />
    <corners android:radius="999dp" />
</shape>
`;

const WIDGET_TODAY_TASKS_LAYOUT_XML = `<?xml version="1.0" encoding="utf-8"?>
<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:id="@+id/widget_tasks_root"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:background="@drawable/widget_bg"
    android:orientation="vertical"
    android:padding="16dp">

    <LinearLayout
        android:id="@+id/widget_tasks_header"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:gravity="center_vertical"
        android:orientation="horizontal">

        <LinearLayout
            android:layout_width="0dp"
            android:layout_height="wrap_content"
            android:layout_weight="1"
            android:orientation="vertical">

            <TextView
                android:id="@+id/widget_tasks_date_header"
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:ellipsize="end"
                android:letterSpacing="0.05"
                android:maxLines="1"
                android:text="TWELV &#183; TODAY"
                android:textColor="#94A3B8"
                android:textSize="11sp"
                android:textStyle="bold" />

            <TextView
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:layout_marginTop="2dp"
                android:ellipsize="end"
                android:maxLines="1"
                android:text="Today&apos;s focus"
                android:textColor="#F8FAFC"
                android:textSize="20sp"
                android:textStyle="bold" />
        </LinearLayout>

        <TextView
            android:id="@+id/widget_tasks_badge"
            android:layout_width="wrap_content"
            android:layout_height="wrap_content"
            android:background="@drawable/widget_pill_left"
            android:paddingLeft="13dp"
            android:paddingTop="8dp"
            android:paddingRight="13dp"
            android:paddingBottom="8dp"
            android:text="0 left"
            android:textColor="#38BDF8"
            android:textSize="14sp"
            android:textStyle="bold" />
    </LinearLayout>

    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_marginTop="12dp"
        android:gravity="center_vertical"
        android:orientation="horizontal">

        <ProgressBar
            android:id="@+id/widget_focus_progress"
            style="?android:attr/progressBarStyleHorizontal"
            android:layout_width="0dp"
            android:layout_height="5dp"
            android:layout_weight="1"
            android:max="5"
            android:progress="0"
            android:progressDrawable="@drawable/widget_progress_drawable" />

        <TextView
            android:id="@+id/widget_focus_ratio"
            android:layout_width="wrap_content"
            android:layout_height="wrap_content"
            android:layout_marginLeft="10dp"
            android:text="0/0"
            android:textColor="#94A3B8"
            android:textSize="12sp"
            android:textStyle="bold" />
    </LinearLayout>

    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="0dp"
        android:layout_marginTop="12dp"
        android:layout_weight="1"
        android:orientation="vertical">

        <TextView
            android:id="@+id/widget_tasks_empty"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:layout_marginTop="6dp"
            android:text="No tasks scheduled for today. Tap to add."
            android:textColor="#94A3B8"
            android:textSize="15sp"
            android:visibility="gone" />

        <LinearLayout
            android:id="@+id/widget_task_row_1"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:gravity="center_vertical"
            android:orientation="horizontal"
            android:paddingTop="5dp"
            android:paddingBottom="5dp">

            <ImageView
                android:id="@+id/widget_task_icon_1"
                android:layout_width="22dp"
                android:layout_height="22dp"
                android:src="@drawable/ic_widget_circle" />

            <TextView
                android:id="@+id/widget_task_text_1"
                android:layout_width="0dp"
                android:layout_height="wrap_content"
                android:layout_marginLeft="12dp"
                android:layout_weight="1"
                android:ellipsize="end"
                android:maxLines="1"
                android:text="Morning workout"
                android:textColor="#F1F5F9"
                android:textSize="17sp" />
        </LinearLayout>

        <LinearLayout
            android:id="@+id/widget_task_row_2"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:layout_marginTop="4dp"
            android:gravity="center_vertical"
            android:orientation="horizontal"
            android:paddingTop="5dp"
            android:paddingBottom="5dp">

            <ImageView
                android:id="@+id/widget_task_icon_2"
                android:layout_width="22dp"
                android:layout_height="22dp"
                android:src="@drawable/ic_widget_circle" />

            <TextView
                android:id="@+id/widget_task_text_2"
                android:layout_width="0dp"
                android:layout_height="wrap_content"
                android:layout_marginLeft="12dp"
                android:layout_weight="1"
                android:ellipsize="end"
                android:maxLines="1"
                android:text="Read 20 pages"
                android:textColor="#F1F5F9"
                android:textSize="17sp" />
        </LinearLayout>

        <LinearLayout
            android:id="@+id/widget_task_row_3"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:layout_marginTop="4dp"
            android:gravity="center_vertical"
            android:orientation="horizontal"
            android:paddingTop="5dp"
            android:paddingBottom="5dp">

            <ImageView
                android:id="@+id/widget_task_icon_3"
                android:layout_width="22dp"
                android:layout_height="22dp"
                android:src="@drawable/ic_widget_circle" />

            <TextView
                android:id="@+id/widget_task_text_3"
                android:layout_width="0dp"
                android:layout_height="wrap_content"
                android:layout_marginLeft="12dp"
                android:layout_weight="1"
                android:ellipsize="end"
                android:maxLines="1"
                android:text="Review weekly priorities"
                android:textColor="#F1F5F9"
                android:textSize="17sp" />
        </LinearLayout>

        <LinearLayout
            android:id="@+id/widget_task_row_4"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:layout_marginTop="4dp"
            android:gravity="center_vertical"
            android:orientation="horizontal"
            android:paddingTop="5dp"
            android:paddingBottom="5dp">

            <ImageView
                android:id="@+id/widget_task_icon_4"
                android:layout_width="22dp"
                android:layout_height="22dp"
                android:src="@drawable/ic_widget_circle" />

            <TextView
                android:id="@+id/widget_task_text_4"
                android:layout_width="0dp"
                android:layout_height="wrap_content"
                android:layout_marginLeft="12dp"
                android:layout_weight="1"
                android:ellipsize="end"
                android:maxLines="1"
                android:textColor="#F1F5F9"
                android:textSize="17sp" />
        </LinearLayout>

        <LinearLayout
            android:id="@+id/widget_task_row_5"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:layout_marginTop="4dp"
            android:gravity="center_vertical"
            android:orientation="horizontal"
            android:paddingTop="5dp"
            android:paddingBottom="5dp">

            <ImageView
                android:id="@+id/widget_task_icon_5"
                android:layout_width="22dp"
                android:layout_height="22dp"
                android:src="@drawable/ic_widget_circle" />

            <TextView
                android:id="@+id/widget_task_text_5"
                android:layout_width="0dp"
                android:layout_height="wrap_content"
                android:layout_marginLeft="12dp"
                android:layout_weight="1"
                android:ellipsize="end"
                android:maxLines="1"
                android:textColor="#F1F5F9"
                android:textSize="17sp" />
        </LinearLayout>
    </LinearLayout>

    <LinearLayout
        android:id="@+id/widget_tasks_footer"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_marginTop="8dp"
        android:gravity="end|center_vertical"
        android:orientation="horizontal">

        <TextView
            android:layout_width="wrap_content"
            android:layout_height="wrap_content"
            android:text="View all tasks &#8599;"
            android:textColor="#38BDF8"
            android:textSize="13sp"
            android:textStyle="bold" />
    </LinearLayout>
</LinearLayout>
`;

const WIDGET_TODAY_HABITS_LAYOUT_XML = `<?xml version="1.0" encoding="utf-8"?>
<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:id="@+id/widget_habits_root"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:background="@drawable/widget_bg"
    android:orientation="vertical"
    android:padding="16dp">

    <LinearLayout
        android:id="@+id/widget_habits_header"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:gravity="center_vertical"
        android:orientation="horizontal">

        <LinearLayout
            android:layout_width="0dp"
            android:layout_height="wrap_content"
            android:layout_weight="1"
            android:orientation="vertical">

            <TextView
                android:id="@+id/widget_habits_date_header"
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:ellipsize="end"
                android:letterSpacing="0.05"
                android:maxLines="1"
                android:text="TWELV &#183; TODAY"
                android:textColor="#94A3B8"
                android:textSize="11sp"
                android:textStyle="bold" />

            <TextView
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:layout_marginTop="2dp"
                android:ellipsize="end"
                android:maxLines="1"
                android:text="Today&apos;s habits"
                android:textColor="#F8FAFC"
                android:textSize="20sp"
                android:textStyle="bold" />
        </LinearLayout>

        <TextView
            android:id="@+id/widget_habits_badge"
            android:layout_width="wrap_content"
            android:layout_height="wrap_content"
            android:background="@drawable/widget_habit_pill"
            android:paddingLeft="13dp"
            android:paddingTop="8dp"
            android:paddingRight="13dp"
            android:paddingBottom="8dp"
            android:text="0 left"
            android:textColor="#A78BFA"
            android:textSize="14sp"
            android:textStyle="bold" />
    </LinearLayout>

    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_marginTop="12dp"
        android:gravity="center_vertical"
        android:orientation="horizontal">

        <ProgressBar
            android:id="@+id/widget_habits_progress"
            style="?android:attr/progressBarStyleHorizontal"
            android:layout_width="0dp"
            android:layout_height="5dp"
            android:layout_weight="1"
            android:max="5"
            android:progress="0"
            android:progressDrawable="@drawable/widget_habit_progress_drawable" />

        <TextView
            android:id="@+id/widget_habits_ratio"
            android:layout_width="wrap_content"
            android:layout_height="wrap_content"
            android:layout_marginLeft="10dp"
            android:text="0/0"
            android:textColor="#94A3B8"
            android:textSize="12sp"
            android:textStyle="bold" />
    </LinearLayout>

    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="0dp"
        android:layout_marginTop="12dp"
        android:layout_weight="1"
        android:orientation="vertical">

        <TextView
            android:id="@+id/widget_habits_empty"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:layout_marginTop="6dp"
            android:text="No habits scheduled for today. Tap to add."
            android:textColor="#94A3B8"
            android:textSize="15sp"
            android:visibility="gone" />

        <LinearLayout
            android:id="@+id/widget_habit_row_1"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:gravity="center_vertical"
            android:orientation="horizontal"
            android:paddingTop="5dp"
            android:paddingBottom="5dp">

            <ImageView
                android:id="@+id/widget_habit_icon_1"
                android:layout_width="22dp"
                android:layout_height="22dp"
                android:src="@drawable/ic_widget_habit_circle" />

            <TextView
                android:id="@+id/widget_habit_text_1"
                android:layout_width="0dp"
                android:layout_height="wrap_content"
                android:layout_marginLeft="12dp"
                android:layout_weight="1"
                android:ellipsize="end"
                android:maxLines="1"
                android:text="Daily DSA practice"
                android:textColor="#F1F5F9"
                android:textSize="17sp" />
        </LinearLayout>

        <LinearLayout
            android:id="@+id/widget_habit_row_2"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:layout_marginTop="4dp"
            android:gravity="center_vertical"
            android:orientation="horizontal"
            android:paddingTop="5dp"
            android:paddingBottom="5dp">

            <ImageView
                android:id="@+id/widget_habit_icon_2"
                android:layout_width="22dp"
                android:layout_height="22dp"
                android:src="@drawable/ic_widget_habit_circle" />

            <TextView
                android:id="@+id/widget_habit_text_2"
                android:layout_width="0dp"
                android:layout_height="wrap_content"
                android:layout_marginLeft="12dp"
                android:layout_weight="1"
                android:ellipsize="end"
                android:maxLines="1"
                android:text="Zero distraction block"
                android:textColor="#F1F5F9"
                android:textSize="17sp" />
        </LinearLayout>

        <LinearLayout
            android:id="@+id/widget_habit_row_3"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:layout_marginTop="4dp"
            android:gravity="center_vertical"
            android:orientation="horizontal"
            android:paddingTop="5dp"
            android:paddingBottom="5dp">

            <ImageView
                android:id="@+id/widget_habit_icon_3"
                android:layout_width="22dp"
                android:layout_height="22dp"
                android:src="@drawable/ic_widget_habit_circle" />

            <TextView
                android:id="@+id/widget_habit_text_3"
                android:layout_width="0dp"
                android:layout_height="wrap_content"
                android:layout_marginLeft="12dp"
                android:layout_weight="1"
                android:ellipsize="end"
                android:maxLines="1"
                android:text="Evening review"
                android:textColor="#F1F5F9"
                android:textSize="17sp" />
        </LinearLayout>

        <LinearLayout
            android:id="@+id/widget_habit_row_4"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:layout_marginTop="4dp"
            android:gravity="center_vertical"
            android:orientation="horizontal"
            android:paddingTop="5dp"
            android:paddingBottom="5dp">

            <ImageView
                android:id="@+id/widget_habit_icon_4"
                android:layout_width="22dp"
                android:layout_height="22dp"
                android:src="@drawable/ic_widget_habit_circle" />

            <TextView
                android:id="@+id/widget_habit_text_4"
                android:layout_width="0dp"
                android:layout_height="wrap_content"
                android:layout_marginLeft="12dp"
                android:layout_weight="1"
                android:ellipsize="end"
                android:maxLines="1"
                android:textColor="#F1F5F9"
                android:textSize="17sp" />
        </LinearLayout>

        <LinearLayout
            android:id="@+id/widget_habit_row_5"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:layout_marginTop="4dp"
            android:gravity="center_vertical"
            android:orientation="horizontal"
            android:paddingTop="5dp"
            android:paddingBottom="5dp">

            <ImageView
                android:id="@+id/widget_habit_icon_5"
                android:layout_width="22dp"
                android:layout_height="22dp"
                android:src="@drawable/ic_widget_habit_circle" />

            <TextView
                android:id="@+id/widget_habit_text_5"
                android:layout_width="0dp"
                android:layout_height="wrap_content"
                android:layout_marginLeft="12dp"
                android:layout_weight="1"
                android:ellipsize="end"
                android:maxLines="1"
                android:textColor="#F1F5F9"
                android:textSize="17sp" />
        </LinearLayout>
    </LinearLayout>

    <LinearLayout
        android:id="@+id/widget_habits_footer"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_marginTop="8dp"
        android:gravity="end|center_vertical"
        android:orientation="horizontal">

        <TextView
            android:layout_width="wrap_content"
            android:layout_height="wrap_content"
            android:text="View all habits &#8599;"
            android:textColor="#A78BFA"
            android:textSize="13sp"
            android:textStyle="bold" />
    </LinearLayout>
</LinearLayout>
`;

const WIDGET_WEEKLY_SCORE_LAYOUT_XML = `<?xml version="1.0" encoding="utf-8"?>
<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:id="@+id/widget_score_root"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:background="@drawable/widget_bg"
    android:orientation="vertical"
    android:padding="15dp">

    <!-- Top Header Row -->
    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:gravity="center_vertical"
        android:orientation="horizontal">

        <LinearLayout
            android:layout_width="0dp"
            android:layout_height="wrap_content"
            android:layout_weight="1"
            android:orientation="vertical">

            <TextView
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:letterSpacing="0.06"
                android:text="TWELV &#183; EXECUTION"
                android:textColor="#64748B"
                android:textSize="10sp"
                android:textStyle="bold" />

            <TextView
                android:id="@+id/widget_score_title"
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:layout_marginTop="1dp"
                android:ellipsize="end"
                android:maxLines="1"
                android:text="Week 2 of 12"
                android:textColor="#F8FAFC"
                android:textSize="17sp"
                android:textStyle="bold" />
        </LinearLayout>

        <TextView
            android:id="@+id/widget_score_status"
            android:layout_width="wrap_content"
            android:layout_height="wrap_content"
            android:background="@drawable/widget_badge_warning"
            android:paddingLeft="11dp"
            android:paddingTop="5dp"
            android:paddingRight="11dp"
            android:paddingBottom="5dp"
            android:text="Below 85%"
            android:textColor="#FBBF24"
            android:textSize="11sp"
            android:textStyle="bold" />
    </LinearLayout>

    <!-- Twin Execution Cards -->
    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="0dp"
        android:layout_marginTop="12dp"
        android:layout_weight="1"
        android:orientation="horizontal">

        <!-- Tasks Metric Card -->
        <LinearLayout
            android:layout_width="0dp"
            android:layout_height="match_parent"
            android:layout_marginRight="6dp"
            android:layout_weight="1"
            android:background="@drawable/widget_metric_card"
            android:gravity="center_vertical"
            android:orientation="vertical"
            android:paddingLeft="12dp"
            android:paddingTop="10dp"
            android:paddingRight="12dp"
            android:paddingBottom="10dp">

            <TextView
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:letterSpacing="0.05"
                android:text="TASKS"
                android:textColor="#94A3B8"
                android:textSize="10sp"
                android:textStyle="bold" />

            <TextView
                android:id="@+id/widget_score_tasks_pct"
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:layout_marginTop="2dp"
                android:text="65%"
                android:textColor="#38BDF8"
                android:textSize="26sp"
                android:textStyle="bold" />

            <ProgressBar
                android:id="@+id/widget_score_tasks_progress"
                style="?android:attr/progressBarStyleHorizontal"
                android:layout_width="match_parent"
                android:layout_height="5dp"
                android:layout_marginTop="6dp"
                android:max="100"
                android:progress="65"
                android:progressDrawable="@drawable/widget_progress_drawable" />

            <TextView
                android:id="@+id/widget_score_tasks_sub"
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:layout_marginTop="6dp"
                android:text="15/23 done"
                android:textColor="#94A3B8"
                android:textSize="12sp"
                android:textStyle="bold" />
        </LinearLayout>

        <!-- Habits Metric Card -->
        <LinearLayout
            android:layout_width="0dp"
            android:layout_height="match_parent"
            android:layout_marginLeft="6dp"
            android:layout_weight="1"
            android:background="@drawable/widget_metric_card"
            android:gravity="center_vertical"
            android:orientation="vertical"
            android:paddingLeft="12dp"
            android:paddingTop="10dp"
            android:paddingRight="12dp"
            android:paddingBottom="10dp">

            <TextView
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:letterSpacing="0.05"
                android:text="HABITS"
                android:textColor="#94A3B8"
                android:textSize="10sp"
                android:textStyle="bold" />

            <TextView
                android:id="@+id/widget_score_habits_pct"
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:layout_marginTop="2dp"
                android:text="32%"
                android:textColor="#A78BFA"
                android:textSize="26sp"
                android:textStyle="bold" />

            <ProgressBar
                android:id="@+id/widget_score_habits_progress"
                style="?android:attr/progressBarStyleHorizontal"
                android:layout_width="match_parent"
                android:layout_height="5dp"
                android:layout_marginTop="6dp"
                android:max="100"
                android:progress="32"
                android:progressDrawable="@drawable/widget_habit_progress_drawable" />

            <TextView
                android:id="@+id/widget_score_habits_sub"
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:layout_marginTop="6dp"
                android:text="10/31 done"
                android:textColor="#94A3B8"
                android:textSize="12sp"
                android:textStyle="bold" />
        </LinearLayout>
    </LinearLayout>

    <!-- Compact Today Snapshot Footer -->
    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_marginTop="10dp"
        android:background="@drawable/widget_footer_strip"
        android:gravity="center_vertical"
        android:orientation="horizontal"
        android:paddingLeft="11dp"
        android:paddingTop="7dp"
        android:paddingRight="11dp"
        android:paddingBottom="7dp">

        <TextView
            android:id="@+id/widget_score_today_summary"
            android:layout_width="0dp"
            android:layout_height="wrap_content"
            android:layout_weight="1"
            android:ellipsize="end"
            android:maxLines="1"
            android:text="Today: 0/0 tasks &#183; 0/0 habits"
            android:textColor="#CBD5E1"
            android:textSize="11sp"
            android:textStyle="bold" />

        <TextView
            android:layout_width="wrap_content"
            android:layout_height="wrap_content"
            android:layout_marginLeft="8dp"
            android:text="85% Goal &#8599;"
            android:textColor="#38BDF8"
            android:textSize="11sp"
            android:textStyle="bold" />
    </LinearLayout>
</LinearLayout>
`;

const WIDGET_TODAY_TASKS_INFO_XML = `<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
    android:description="@string/widget_today_tasks_desc"
    android:initialLayout="@layout/widget_today_tasks"
    android:previewLayout="@layout/widget_today_tasks"
    android:minWidth="250dp"
    android:minHeight="210dp"
    android:minResizeHeight="120dp"
    android:resizeMode="horizontal|vertical"
    android:updatePeriodMillis="1800000"
    android:widgetCategory="home_screen" />
`;

const WIDGET_TODAY_HABITS_INFO_XML = `<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
    android:description="@string/widget_today_habits_desc"
    android:initialLayout="@layout/widget_today_habits"
    android:previewLayout="@layout/widget_today_habits"
    android:minWidth="250dp"
    android:minHeight="210dp"
    android:minResizeHeight="120dp"
    android:resizeMode="horizontal|vertical"
    android:updatePeriodMillis="1800000"
    android:widgetCategory="home_screen" />
`;

const WIDGET_WEEKLY_SCORE_INFO_XML = `<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
    android:description="@string/widget_weekly_score_desc"
    android:initialLayout="@layout/widget_weekly_score"
    android:previewLayout="@layout/widget_weekly_score"
    android:minWidth="250dp"
    android:minHeight="160dp"
    android:minResizeHeight="130dp"
    android:resizeMode="horizontal|vertical"
    android:updatePeriodMillis="1800000"
    android:widgetCategory="home_screen" />
`;

const WIDGET_STRINGS_XML = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="widget_today_tasks_label">Twelv &#183; Today&apos;s Focus</string>
    <string name="widget_today_habits_label">Twelv &#183; Today&apos;s Habits</string>
    <string name="widget_weekly_score_label">Twelv &#183; Execution Score</string>
    <string name="widget_today_tasks_desc">Shows today&apos;s focus progress, completed tasks, and remaining tasks.</string>
    <string name="widget_today_habits_desc">Shows today&apos;s scheduled habits with one-tap check-ins and streaks.</string>
    <string name="widget_weekly_score_desc">Shows your current 12-week Task and Habit execution percentages and today&apos;s summary.</string>
</resources>
`;

function withTwelvWidgets(config) {
  const androidPackage = config.android?.package || "com.twelv.tracker";

  config = withAndroidManifest(config, (mod) => {
    const app = mod.modResults.manifest.application?.[0];
    if (!app) {
      return mod;
    }

    const existingReceivers = Array.isArray(app.receiver) ? app.receiver : [];
    const widgetNames = new Set([
      ".widgets.TodayTasksWidgetProvider",
      ".widgets.TodayHabitsWidgetProvider",
      ".widgets.WeeklyScoreWidgetProvider",
    ]);

    const filteredReceivers = existingReceivers.filter(
      (r) => !widgetNames.has(r.$?.["android:name"]),
    );

    filteredReceivers.push(
      {
        $: {
          "android:name": ".widgets.TodayTasksWidgetProvider",
          "android:exported": "true",
          "android:label": "@string/widget_today_tasks_label",
        },
        "intent-filter": [
          {
            action: [
              {
                $: {
                  "android:name": "android.appwidget.action.APPWIDGET_UPDATE",
                },
              },
              {
                $: {
                  "android:name": `${androidPackage}.widgets.ACTION_TOGGLE_TASK`,
                },
              },
              {
                $: {
                  "android:name": "android.intent.action.DATE_CHANGED",
                },
              },
              {
                $: {
                  "android:name": "android.intent.action.TIME_SET",
                },
              },
              {
                $: {
                  "android:name": "android.intent.action.TIMEZONE_CHANGED",
                },
              },
            ],
          },
        ],
        "meta-data": [
          {
            $: {
              "android:name": "android.appwidget.provider",
              "android:resource": "@xml/widget_today_tasks_info",
            },
          },
        ],
      },
      {
        $: {
          "android:name": ".widgets.TodayHabitsWidgetProvider",
          "android:exported": "true",
          "android:label": "@string/widget_today_habits_label",
        },
        "intent-filter": [
          {
            action: [
              {
                $: {
                  "android:name": "android.appwidget.action.APPWIDGET_UPDATE",
                },
              },
              {
                $: {
                  "android:name": `${androidPackage}.widgets.ACTION_TOGGLE_HABIT`,
                },
              },
              {
                $: {
                  "android:name": "android.intent.action.DATE_CHANGED",
                },
              },
              {
                $: {
                  "android:name": "android.intent.action.TIME_SET",
                },
              },
              {
                $: {
                  "android:name": "android.intent.action.TIMEZONE_CHANGED",
                },
              },
            ],
          },
        ],
        "meta-data": [
          {
            $: {
              "android:name": "android.appwidget.provider",
              "android:resource": "@xml/widget_today_habits_info",
            },
          },
        ],
      },
      {
        $: {
          "android:name": ".widgets.WeeklyScoreWidgetProvider",
          "android:exported": "true",
          "android:label": "@string/widget_weekly_score_label",
        },
        "intent-filter": [
          {
            action: [
              {
                $: {
                  "android:name": "android.appwidget.action.APPWIDGET_UPDATE",
                },
              },
              {
                $: {
                  "android:name": "android.intent.action.DATE_CHANGED",
                },
              },
              {
                $: {
                  "android:name": "android.intent.action.TIME_SET",
                },
              },
              {
                $: {
                  "android:name": "android.intent.action.TIMEZONE_CHANGED",
                },
              },
            ],
          },
        ],
        "meta-data": [
          {
            $: {
              "android:name": "android.appwidget.provider",
              "android:resource": "@xml/widget_weekly_score_info",
            },
          },
        ],
      },
    );

    app.receiver = filteredReceivers;
    return mod;
  });

  config = withMainApplication(config, (mod) => {
    let contents = mod.modResults.contents;
    const importLine = `import ${androidPackage}.widgets.WidgetBridgePackage`;
    if (!contents.includes(importLine)) {
      contents = contents.replace(
        /^package\s+[^\r\n]+/m,
        (match) => `${match}\n\n${importLine}`,
      );
    }
    if (!contents.includes("add(WidgetBridgePackage())")) {
      contents = contents.replace(
        "PackageList(this).packages.apply {",
        "PackageList(this).packages.apply {\n              add(WidgetBridgePackage())",
      );
    }
    mod.modResults.contents = contents;
    return mod;
  });

  config = withDangerousMod(config, [
    "android",
    async (mod) => {
      const mainDir = path.join(
        mod.modRequest.platformProjectRoot,
        "app",
        "src",
        "main",
      );
      const javaDir = path.join(
        mainDir,
        "java",
        ...androidPackage.split("."),
        "widgets",
      );
      const resDir = path.join(mainDir, "res");

      writeFileEnsured(
        path.join(javaDir, "WidgetBridgeModule.kt"),
        getWidgetBridgeModuleKt(androidPackage),
      );
      writeFileEnsured(
        path.join(javaDir, "WidgetBridgePackage.kt"),
        getWidgetBridgePackageKt(androidPackage),
      );
      writeFileEnsured(
        path.join(javaDir, "TodayTasksWidgetProvider.kt"),
        getTodayTasksWidgetProviderKt(androidPackage),
      );
      writeFileEnsured(
        path.join(javaDir, "TodayHabitsWidgetProvider.kt"),
        getTodayHabitsWidgetProviderKt(androidPackage),
      );
      writeFileEnsured(
        path.join(javaDir, "WeeklyScoreWidgetProvider.kt"),
        getWeeklyScoreWidgetProviderKt(androidPackage),
      );

      writeFileEnsured(
        path.join(resDir, "drawable", "widget_bg.xml"),
        WIDGET_BG_XML,
      );
      writeFileEnsured(
        path.join(resDir, "drawable", "widget_metric_card.xml"),
        WIDGET_METRIC_CARD_XML,
      );
      writeFileEnsured(
        path.join(resDir, "drawable", "widget_footer_strip.xml"),
        WIDGET_FOOTER_STRIP_XML,
      );
      writeFileEnsured(
        path.join(resDir, "drawable", "widget_pill_left.xml"),
        WIDGET_PILL_LEFT_XML,
      );
      writeFileEnsured(
        path.join(resDir, "drawable", "widget_habit_pill.xml"),
        WIDGET_HABIT_PILL_XML,
      );
      writeFileEnsured(
        path.join(resDir, "drawable", "widget_progress_drawable.xml"),
        WIDGET_PROGRESS_DRAWABLE_XML,
      );
      writeFileEnsured(
        path.join(resDir, "drawable", "widget_habit_progress_drawable.xml"),
        WIDGET_HABIT_PROGRESS_DRAWABLE_XML,
      );
      writeFileEnsured(
        path.join(resDir, "drawable", "ic_widget_check.xml"),
        IC_WIDGET_CHECK_XML,
      );
      writeFileEnsured(
        path.join(resDir, "drawable", "ic_widget_circle.xml"),
        IC_WIDGET_CIRCLE_XML,
      );
      writeFileEnsured(
        path.join(resDir, "drawable", "ic_widget_habit_check.xml"),
        IC_WIDGET_HABIT_CHECK_XML,
      );
      writeFileEnsured(
        path.join(resDir, "drawable", "ic_widget_habit_circle.xml"),
        IC_WIDGET_HABIT_CIRCLE_XML,
      );
      writeFileEnsured(
        path.join(resDir, "drawable", "widget_badge_neutral.xml"),
        WIDGET_BADGE_NEUTRAL_XML,
      );
      writeFileEnsured(
        path.join(resDir, "drawable", "widget_badge_success.xml"),
        WIDGET_BADGE_SUCCESS_XML,
      );
      writeFileEnsured(
        path.join(resDir, "drawable", "widget_badge_warning.xml"),
        WIDGET_BADGE_WARNING_XML,
      );

      writeFileEnsured(
        path.join(resDir, "layout", "widget_today_tasks.xml"),
        WIDGET_TODAY_TASKS_LAYOUT_XML,
      );
      writeFileEnsured(
        path.join(resDir, "layout", "widget_today_habits.xml"),
        WIDGET_TODAY_HABITS_LAYOUT_XML,
      );
      writeFileEnsured(
        path.join(resDir, "layout", "widget_weekly_score.xml"),
        WIDGET_WEEKLY_SCORE_LAYOUT_XML,
      );

      writeFileEnsured(
        path.join(resDir, "xml", "widget_today_tasks_info.xml"),
        WIDGET_TODAY_TASKS_INFO_XML,
      );
      writeFileEnsured(
        path.join(resDir, "xml", "widget_today_habits_info.xml"),
        WIDGET_TODAY_HABITS_INFO_XML,
      );
      writeFileEnsured(
        path.join(resDir, "xml", "widget_weekly_score_info.xml"),
        WIDGET_WEEKLY_SCORE_INFO_XML,
      );

      writeFileEnsured(
        path.join(resDir, "values", "widget_strings.xml"),
        WIDGET_STRINGS_XML,
      );

      return mod;
    },
  ]);

  return config;
}

module.exports = withTwelvWidgets;