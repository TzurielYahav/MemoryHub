package com.personal.memoryhub.widget;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.widget.RemoteViews;
import android.widget.RemoteViewsService;

import com.personal.memoryhub.R;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Feeds pending task titles from CapacitorStorage into the Android home-screen widget ListView.
 * Separate click targets: checkbox toggles completion; task title opens the task in Memory Hub.
 */
public class MemoryHubWidgetRemoteViewsService extends RemoteViewsService {

    @Override
    public RemoteViewsFactory onGetViewFactory(Intent intent) {
        return new TaskListFactory(getApplicationContext());
    }

    private static class WidgetTaskItem {
        final String id;
        final String title;

        WidgetTaskItem(String id, String title) {
            this.id = id;
            this.title = title;
        }
    }

    private static class TaskListFactory implements RemoteViewsFactory {
        private final Context context;
        private final List<WidgetTaskItem> items = new ArrayList<>();

        TaskListFactory(Context context) {
            this.context = context;
        }

        @Override
        public void onCreate() {
            loadTasks();
        }

        @Override
        public void onDataSetChanged() {
            loadTasks();
        }

        private void loadTasks() {
            items.clear();
            SharedPreferences prefs = context.getSharedPreferences(
                MemoryHubTaskWidgetProvider.PREFS_NAME,
                Context.MODE_PRIVATE
            );
            String rawJson = prefs.getString(MemoryHubTaskWidgetProvider.SNAPSHOT_KEY, null);
            if (rawJson == null) return;
            try {
                JSONObject root = new JSONObject(rawJson);
                JSONArray arr = root.optJSONArray("tasks");
                if (arr == null) return;
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject obj = arr.optJSONObject(i);
                    if (obj == null || obj.optBoolean("completed", false)) continue;
                    items.add(new WidgetTaskItem(
                        obj.optString("id", ""),
                        obj.optString("title", "Untitled Task")
                    ));
                }
            } catch (Exception ignored) {
                // Ignore invalid JSON
            }
        }

        @Override
        public void onDestroy() {
            items.clear();
        }

        @Override
        public int getCount() {
            return items.size();
        }

        @Override
        public RemoteViews getViewAt(int position) {
            if (position < 0 || position >= items.size()) return null;
            WidgetTaskItem item = items.get(position);
            RemoteViews rv = new RemoteViews(
                context.getPackageName(),
                R.layout.widget_memory_hub_task_row
            );
            rv.setTextViewText(R.id.txt_task_title, item.title);

            // Checkbox click -> complete task
            Intent toggleIntent = new Intent();
            toggleIntent.putExtra(MemoryHubTaskWidgetProvider.EXTRA_TASK_ID, item.id);
            toggleIntent.putExtra(
                MemoryHubTaskWidgetProvider.EXTRA_ROW_ACTION,
                MemoryHubTaskWidgetProvider.ROW_ACTION_TOGGLE
            );
            rv.setOnClickFillInIntent(R.id.btn_task_check, toggleIntent);

            // Task body click -> open task in app
            Intent openIntent = new Intent();
            openIntent.putExtra(MemoryHubTaskWidgetProvider.EXTRA_TASK_ID, item.id);
            openIntent.putExtra(
                MemoryHubTaskWidgetProvider.EXTRA_ROW_ACTION,
                MemoryHubTaskWidgetProvider.ROW_ACTION_OPEN
            );
            rv.setOnClickFillInIntent(R.id.widget_task_body, openIntent);

            return rv;
        }

        @Override
        public RemoteViews getLoadingView() {
            return null;
        }

        @Override
        public int getViewTypeCount() {
            return 1;
        }

        @Override
        public long getItemId(int position) {
            return position;
        }

        @Override
        public boolean hasStableIds() {
            return false;
        }
    }
}
