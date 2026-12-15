package com.personal.memoryhub.widget;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.widget.RemoteViews;

import com.personal.memoryhub.R;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Memory Hub — Native Android Home-Screen Task & Quick-Entry Widget.
 * - Top row: 3 large icon-only buttons (New Task, New Agent Chat, Voice Chat)
 * - Task list: tapping the checkbox completes the task; tapping the task title opens it in the app
 */
public class MemoryHubTaskWidgetProvider extends AppWidgetProvider {

    public static final String PREFS_NAME = "CapacitorStorage";
    public static final String SNAPSHOT_KEY = "memoryhub_android_widget_snapshot";
    public static final String COMPLETED_IDS_KEY = "memoryhub_widget_completed_ids";
    public static final String PENDING_TASKS_KEY = "memoryhub_widget_pending_tasks";
    public static final String ACTION_WIDGET_ROW_CLICK = "com.personal.memoryhub.widget.ACTION_WIDGET_ROW_CLICK";
    public static final String EXTRA_TASK_ID = "extra_task_id";
    public static final String EXTRA_ROW_ACTION = "extra_row_action";
    public static final String ROW_ACTION_TOGGLE = "toggle";
    public static final String ROW_ACTION_OPEN = "open";

    public static void refreshAllWidgets(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        int[] ids = manager.getAppWidgetIds(
            new ComponentName(context, MemoryHubTaskWidgetProvider.class)
        );
        if (ids != null && ids.length > 0) {
            manager.notifyAppWidgetViewDataChanged(ids, R.id.list_widget_tasks);
            Intent updateIntent = new Intent(context, MemoryHubTaskWidgetProvider.class);
            updateIntent.setAction(AppWidgetManager.ACTION_APPWIDGET_UPDATE);
            updateIntent.putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, ids);
            context.sendBroadcast(updateIntent);
        }
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        for (int appWidgetId : appWidgetIds) {
            updateAppWidget(context, appWidgetManager, appWidgetId);
        }
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        super.onReceive(context, intent);
        if (ACTION_WIDGET_ROW_CLICK.equals(intent.getAction())) {
            String taskId = intent.getStringExtra(EXTRA_TASK_ID);
            String rowAction = intent.getStringExtra(EXTRA_ROW_ACTION);
            if (taskId == null || taskId.isEmpty()) return;

            if (ROW_ACTION_TOGGLE.equals(rowAction)) {
                markTaskCompletedInLocalSnapshot(context, taskId);
                refreshAllWidgets(context);
            } else {
                Intent openIntent = new Intent(
                    Intent.ACTION_VIEW,
                    Uri.parse("memoryhub://open-task?taskId=" + Uri.encode(taskId))
                );
                openIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                context.startActivity(openIntent);
            }
        }
    }

    private void updateAppWidget(
        Context context,
        AppWidgetManager appWidgetManager,
        int appWidgetId
    ) {
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_memory_hub_tasks);

        // 3 Top Icon Buttons
        views.setOnClickPendingIntent(
            R.id.btn_quick_add_task,
            buildQuickAddTaskPendingIntent(context, 101)
        );
        views.setOnClickPendingIntent(
            R.id.btn_quick_text_agent,
            buildDeepLinkPendingIntent(context, "memoryhub://quick-capture?mode=quick-agent", 102)
        );
        views.setOnClickPendingIntent(
            R.id.btn_quick_voice_agent,
            buildDeepLinkPendingIntent(context, "memoryhub://quick-capture?mode=quick-voice", 103)
        );

        // Bind RemoteViewsService for the live task checklist
        Intent serviceIntent = new Intent(context, MemoryHubWidgetRemoteViewsService.class);
        serviceIntent.putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId);
        serviceIntent.setData(Uri.parse(serviceIntent.toUri(Intent.URI_INTENT_SCHEME)));
        views.setRemoteAdapter(R.id.list_widget_tasks, serviceIntent);
        views.setEmptyView(R.id.list_widget_tasks, R.id.txt_widget_empty);

        // Template PendingIntent handling separate checkbox ("toggle") vs body ("open") row clicks
        Intent rowClickTemplate = new Intent(context, MemoryHubTaskWidgetProvider.class);
        rowClickTemplate.setAction(ACTION_WIDGET_ROW_CLICK);
        int templateFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            templateFlags |= PendingIntent.FLAG_MUTABLE;
        }
        PendingIntent rowPendingIntent = PendingIntent.getBroadcast(
            context,
            200,
            rowClickTemplate,
            templateFlags
        );
        views.setPendingIntentTemplate(R.id.list_widget_tasks, rowPendingIntent);

        appWidgetManager.updateAppWidget(appWidgetId, views);
    }

    private PendingIntent buildQuickAddTaskPendingIntent(Context context, int requestCode) {
        Intent intent = new Intent(context, QuickAddTaskActivity.class);
        intent.setFlags(
            Intent.FLAG_ACTIVITY_NEW_TASK
                | Intent.FLAG_ACTIVITY_CLEAR_TASK
                | Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS
        );
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getActivity(context, requestCode, intent, flags);
    }

    private PendingIntent buildDeepLinkPendingIntent(
        Context context,
        String uriString,
        int requestCode
    ) {
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(uriString));
        intent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getActivity(context, requestCode, intent, flags);
    }

    private void markTaskCompletedInLocalSnapshot(Context context, String taskId) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String rawJson = prefs.getString(SNAPSHOT_KEY, null);
        if (rawJson != null) {
            try {
                JSONObject root = new JSONObject(rawJson);
                JSONArray tasks = root.optJSONArray("tasks");
                if (tasks != null) {
                    for (int i = 0; i < tasks.length(); i++) {
                        JSONObject item = tasks.optJSONObject(i);
                        if (item != null && taskId.equals(item.optString("id"))) {
                            item.put("completed", true);
                            break;
                        }
                    }
                    prefs.edit().putString(SNAPSHOT_KEY, root.toString()).apply();
                }
            } catch (Exception ignored) {
                // Keep snapshot intact if malformed
            }
        }

        // Queue completed task ID so the React app reconciles & syncs completion on next open/resume
        try {
            String existingRaw = prefs.getString(COMPLETED_IDS_KEY, "[]");
            JSONArray completedArr = new JSONArray(existingRaw);
            boolean alreadyQueued = false;
            for (int i = 0; i < completedArr.length(); i++) {
                if (taskId.equals(completedArr.optString(i))) {
                    alreadyQueued = true;
                    break;
                }
            }
            if (!alreadyQueued) {
                completedArr.put(taskId);
                prefs.edit().putString(COMPLETED_IDS_KEY, completedArr.toString()).apply();
            }
        } catch (Exception ignored) {
            // Ignore malformed queue
        }
    }
}
