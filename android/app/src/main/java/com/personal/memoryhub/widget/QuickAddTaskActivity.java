package com.personal.memoryhub.widget;

import android.app.DatePickerDialog;
import android.app.TimePickerDialog;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.activity.OnBackPressedCallback;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.view.WindowCompat;

import com.personal.memoryhub.R;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.Calendar;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;

/**
 * Dedicated half-transparent bottom-sheet Activity launched from the Android home-screen widget
 * "+" button (Google Tasks quick-add style).
 *
 * - Keeps the home screen & widget visible behind a dimmed translucent backdrop.
 * - Shows only the essential controls: task title, optional details toggle, date/time picker,
 *   star/priority toggle, and Save.
 * - Immediately closes on Android Back press/gesture or tapping the transparent backdrop.
 * - Saves immediately into CapacitorStorage so the widget refreshes right away and the main app
 *   reconciles & syncs the task to IndexedDB and Firestore on next open/resume.
 */
public class QuickAddTaskActivity extends AppCompatActivity {

    private QuickAddEditText editTitle;
    private QuickAddEditText editDetails;
    private LinearLayout quickAddSheet;
    private LinearLayout rowSelectedChips;
    private LinearLayout chipDueDate;
    private TextView txtDueDateChip;
    private TextView btnClearDueDate;
    private ImageButton btnToggleDetails;
    private ImageButton btnPickDatetime;
    private ImageButton btnTogglePriority;
    private TextView btnSave;

    private boolean isHebrew = false;
    private boolean isDarkTheme = true;
    private boolean isDetailsVisible = false;
    private boolean isHighPriority = false;
    private String selectedDueDate = null; // YYYY-MM-DD
    private String selectedDueTime = null; // HH:mm

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        if (window != null) {
            window.setSoftInputMode(
                WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
                    | WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE
            );
            window.setStatusBarColor(Color.TRANSPARENT);
        }

        setContentView(R.layout.activity_quick_add_task);

        loadPreferencesFromSnapshot();
        bindViews();
        applyThemeAndLocale();
        setupListeners();

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                dismissOverlay();
            }
        });

        // Auto-focus title and raise the soft keyboard right away
        editTitle.post(() -> {
            editTitle.requestFocus();
            InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) {
                imm.showSoftInput(editTitle, InputMethodManager.SHOW_IMPLICIT);
            }
        });
    }

    private void loadPreferencesFromSnapshot() {
        SharedPreferences prefs = getSharedPreferences(
            MemoryHubTaskWidgetProvider.PREFS_NAME,
            Context.MODE_PRIVATE
        );
        String rawJson = prefs.getString(MemoryHubTaskWidgetProvider.SNAPSHOT_KEY, null);
        String language = null;
        String theme = "system";

        if (rawJson != null) {
            try {
                JSONObject root = new JSONObject(rawJson);
                language = root.optString("language", "");
                theme = root.optString("theme", "system");
            } catch (Exception ignored) {
                // Fall back to system defaults
            }
        }

        if (language != null && !language.isEmpty()) {
            isHebrew = "he".equalsIgnoreCase(language) || "iw".equalsIgnoreCase(language);
        } else {
            String sysLang = Locale.getDefault().getLanguage();
            isHebrew = "he".equalsIgnoreCase(sysLang) || "iw".equalsIgnoreCase(sysLang);
        }

        if ("light".equalsIgnoreCase(theme)) {
            isDarkTheme = false;
        } else if ("dark".equalsIgnoreCase(theme)) {
            isDarkTheme = true;
        } else {
            int uiMode = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
            isDarkTheme = uiMode == Configuration.UI_MODE_NIGHT_YES;
        }
    }

    private void bindViews() {
        View scrimDismissArea = findViewById(R.id.scrim_dismiss_area);
        quickAddSheet = findViewById(R.id.quick_add_sheet);
        editTitle = findViewById(R.id.edit_quick_task_title);
        editDetails = findViewById(R.id.edit_quick_task_details);
        rowSelectedChips = findViewById(R.id.row_selected_chips);
        chipDueDate = findViewById(R.id.chip_due_date);
        txtDueDateChip = findViewById(R.id.txt_due_date_chip);
        btnClearDueDate = findViewById(R.id.btn_clear_due_date);
        btnToggleDetails = findViewById(R.id.btn_toggle_details);
        btnPickDatetime = findViewById(R.id.btn_pick_datetime);
        btnTogglePriority = findViewById(R.id.btn_toggle_priority);
        btnSave = findViewById(R.id.btn_save_quick_task);

        scrimDismissArea.setOnClickListener(v -> dismissOverlay());
    }

    private void applyThemeAndLocale() {
        int layoutDir = isHebrew ? View.LAYOUT_DIRECTION_RTL : View.LAYOUT_DIRECTION_LTR;
        quickAddSheet.setLayoutDirection(layoutDir);
        editTitle.setTextDirection(isHebrew ? View.TEXT_DIRECTION_RTL : View.TEXT_DIRECTION_FIRST_STRONG);
        editDetails.setTextDirection(isHebrew ? View.TEXT_DIRECTION_RTL : View.TEXT_DIRECTION_FIRST_STRONG);

        editTitle.setHint(isHebrew ? "משימה חדשה" : "New task");
        editDetails.setHint(isHebrew ? "הוסף פרטים" : "Add details");
        btnSave.setText(isHebrew ? "שמירה" : "Save");

        if (isDarkTheme) {
            quickAddSheet.setBackgroundResource(R.drawable.bg_quick_add_sheet_dark);
            chipDueDate.setBackgroundResource(R.drawable.bg_quick_add_chip_dark);
            editTitle.setTextColor(Color.parseColor("#E8EAED"));
            editTitle.setHintTextColor(Color.parseColor("#9AA0A6"));
            editDetails.setTextColor(Color.parseColor("#BDC1C6"));
            editDetails.setHintTextColor(Color.parseColor("#80868B"));
            txtDueDateChip.setTextColor(Color.parseColor("#8AB4F8"));
            if (getWindow() != null) {
                getWindow().setNavigationBarColor(Color.parseColor("#202124"));
            }
        } else {
            quickAddSheet.setBackgroundResource(R.drawable.bg_quick_add_sheet_light);
            chipDueDate.setBackgroundResource(R.drawable.bg_quick_add_chip_light);
            editTitle.setTextColor(Color.parseColor("#0F172A"));
            editTitle.setHintTextColor(Color.parseColor("#64748B"));
            editDetails.setTextColor(Color.parseColor("#334155"));
            editDetails.setHintTextColor(Color.parseColor("#94A3B8"));
            txtDueDateChip.setTextColor(Color.parseColor("#4F46E5"));
            if (getWindow() != null) {
                getWindow().setNavigationBarColor(Color.WHITE);
                WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView())
                    .setAppearanceLightNavigationBars(true);
            }
        }

        refreshActionIconTints();
        refreshSaveButtonState();
    }

    private void setupListeners() {
        Runnable backDismiss = this::dismissOverlay;
        editTitle.setOnBackPreImeListener(backDismiss);
        editDetails.setOnBackPreImeListener(backDismiss);

        editTitle.addTextChangedListener(new TextWatcher() {
            @Override
            public void beforeTextChanged(CharSequence s, int start, int count, int after) {}

            @Override
            public void onTextChanged(CharSequence s, int start, int before, int count) {
                refreshSaveButtonState();
            }

            @Override
            public void afterTextChanged(Editable s) {}
        });

        editTitle.setOnEditorActionListener((v, actionId, event) -> {
            if (actionId == EditorInfo.IME_ACTION_DONE) {
                if (hasValidTitle()) {
                    saveTaskAndClose();
                } else {
                    dismissOverlay();
                }
                return true;
            }
            return false;
        });

        btnToggleDetails.setOnClickListener(v -> {
            isDetailsVisible = !isDetailsVisible;
            editDetails.setVisibility(isDetailsVisible ? View.VISIBLE : View.GONE);
            refreshActionIconTints();
            if (isDetailsVisible) {
                editDetails.requestFocus();
                InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
                if (imm != null) {
                    imm.showSoftInput(editDetails, InputMethodManager.SHOW_IMPLICIT);
                }
            } else {
                editTitle.requestFocus();
            }
        });

        btnPickDatetime.setOnClickListener(v -> openDatePicker());

        chipDueDate.setOnClickListener(v -> openTimePicker());

        btnClearDueDate.setOnClickListener(v -> {
            selectedDueDate = null;
            selectedDueTime = null;
            updateDueDateChip();
            refreshActionIconTints();
        });

        btnTogglePriority.setOnClickListener(v -> {
            isHighPriority = !isHighPriority;
            refreshActionIconTints();
        });

        btnSave.setOnClickListener(v -> {
            if (hasValidTitle()) {
                saveTaskAndClose();
            }
        });
    }

    private void openDatePicker() {
        Calendar cal = Calendar.getInstance();
        if (selectedDueDate != null) {
            try {
                String[] parts = selectedDueDate.split("-");
                if (parts.length == 3) {
                    cal.set(
                        Integer.parseInt(parts[0]),
                        Integer.parseInt(parts[1]) - 1,
                        Integer.parseInt(parts[2])
                    );
                }
            } catch (Exception ignored) {
                // Keep today
            }
        }

        DatePickerDialog dialog = new DatePickerDialog(
            this,
            (view, year, month, dayOfMonth) -> {
                selectedDueDate = String.format(Locale.US, "%04d-%02d-%02d", year, month + 1, dayOfMonth);
                updateDueDateChip();
                refreshActionIconTints();
                refocusTitleKeyboard();
            },
            cal.get(Calendar.YEAR),
            cal.get(Calendar.MONTH),
            cal.get(Calendar.DAY_OF_MONTH)
        );
        dialog.setButton(
            DatePickerDialog.BUTTON_NEUTRAL,
            isHebrew ? "הוסף שעה" : "Set time",
            (d, which) -> {
                if (selectedDueDate == null) {
                    selectedDueDate = String.format(
                        Locale.US,
                        "%04d-%02d-%02d",
                        cal.get(Calendar.YEAR),
                        cal.get(Calendar.MONTH) + 1,
                        cal.get(Calendar.DAY_OF_MONTH)
                    );
                }
                openTimePicker();
            }
        );
        dialog.setOnCancelListener(d -> refocusTitleKeyboard());
        dialog.show();
    }

    private void openTimePicker() {
        Calendar cal = Calendar.getInstance();
        int hour = cal.get(Calendar.HOUR_OF_DAY);
        int minute = 0;
        if (selectedDueTime != null) {
            try {
                String[] parts = selectedDueTime.split(":");
                if (parts.length == 2) {
                    hour = Integer.parseInt(parts[0]);
                    minute = Integer.parseInt(parts[1]);
                }
            } catch (Exception ignored) {
                // Keep current hour
            }
        }

        TimePickerDialog timeDialog = new TimePickerDialog(
            this,
            (view, hourOfDay, min) -> {
                if (selectedDueDate == null) {
                    selectedDueDate = String.format(
                        Locale.US,
                        "%04d-%02d-%02d",
                        cal.get(Calendar.YEAR),
                        cal.get(Calendar.MONTH) + 1,
                        cal.get(Calendar.DAY_OF_MONTH)
                    );
                }
                selectedDueTime = String.format(Locale.US, "%02d:%02d", hourOfDay, min);
                updateDueDateChip();
                refreshActionIconTints();
                refocusTitleKeyboard();
            },
            hour,
            minute,
            true
        );
        timeDialog.setOnCancelListener(d -> refocusTitleKeyboard());
        timeDialog.show();
    }

    private void updateDueDateChip() {
        if (selectedDueDate == null) {
            rowSelectedChips.setVisibility(View.GONE);
            return;
        }
        String label = selectedDueDate;
        if (selectedDueTime != null) {
            label = selectedDueDate + " • " + selectedDueTime;
        }
        txtDueDateChip.setText(label);
        rowSelectedChips.setVisibility(View.VISIBLE);
    }

    private void refreshActionIconTints() {
        int inactiveTint = isDarkTheme ? Color.parseColor("#E8EAED") : Color.parseColor("#475569");
        int activeTint = isDarkTheme ? Color.parseColor("#8AB4F8") : Color.parseColor("#4F46E5");

        btnToggleDetails.setColorFilter(isDetailsVisible ? activeTint : inactiveTint);
        btnPickDatetime.setColorFilter(selectedDueDate != null ? activeTint : inactiveTint);

        if (isHighPriority) {
            btnTogglePriority.setImageResource(R.drawable.ic_quick_star_filled);
            btnTogglePriority.setColorFilter(activeTint);
        } else {
            btnTogglePriority.setImageResource(R.drawable.ic_quick_star_outline);
            btnTogglePriority.setColorFilter(inactiveTint);
        }
    }

    private boolean hasValidTitle() {
        Editable text = editTitle.getText();
        return text != null && !text.toString().trim().isEmpty();
    }

    private void refreshSaveButtonState() {
        boolean enabled = hasValidTitle();
        btnSave.setEnabled(enabled);
        if (enabled) {
            btnSave.setTextColor(isDarkTheme ? Color.parseColor("#8AB4F8") : Color.parseColor("#4F46E5"));
        } else {
            btnSave.setTextColor(isDarkTheme ? Color.parseColor("#6E7278") : Color.parseColor("#94A3B8"));
        }
    }

    private void refocusTitleKeyboard() {
        editTitle.post(() -> {
            editTitle.requestFocus();
            InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) {
                imm.showSoftInput(editTitle, InputMethodManager.SHOW_IMPLICIT);
            }
        });
    }

    private void saveTaskAndClose() {
        String title = editTitle.getText() != null ? editTitle.getText().toString().trim() : "";
        if (title.isEmpty()) {
            dismissOverlay();
            return;
        }
        String description = editDetails.getText() != null ? editDetails.getText().toString().trim() : "";
        String priority = isHighPriority ? "high" : "none";

        long nowMs = System.currentTimeMillis();
        String taskId = "task-" + nowMs + "-" + Integer.toString((int) (Math.random() * 10000), 36);
        SimpleDateFormat isoFormat = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        isoFormat.setTimeZone(TimeZone.getTimeZone("UTC"));
        String nowIso = isoFormat.format(new Date(nowMs));

        SharedPreferences prefs = getSharedPreferences(
            MemoryHubTaskWidgetProvider.PREFS_NAME,
            Context.MODE_PRIVATE
        );

        // 1. Append to pending widget-created tasks queue so React reconciles into IndexedDB & Firestore
        try {
            String existingPending = prefs.getString(MemoryHubTaskWidgetProvider.PENDING_TASKS_KEY, "[]");
            JSONArray pendingArr = new JSONArray(existingPending);
            JSONObject pendingTask = new JSONObject();
            pendingTask.put("id", taskId);
            pendingTask.put("title", title);
            pendingTask.put("description", description);
            if (selectedDueDate != null) pendingTask.put("dueDate", selectedDueDate);
            if (selectedDueTime != null) pendingTask.put("dueTime", selectedDueTime);
            pendingTask.put("priority", priority);
            pendingTask.put("createdAt", nowIso);
            pendingArr.put(pendingTask);
            prefs.edit().putString(MemoryHubTaskWidgetProvider.PENDING_TASKS_KEY, pendingArr.toString()).apply();
        } catch (Exception ignored) {
            // Keep going so snapshot still updates
        }

        // 2. Immediately prepend to the widget snapshot so the home-screen widget updates right away
        try {
            String rawSnapshot = prefs.getString(MemoryHubTaskWidgetProvider.SNAPSHOT_KEY, null);
            JSONObject root = rawSnapshot != null ? new JSONObject(rawSnapshot) : new JSONObject();
            JSONArray existingTasks = root.optJSONArray("tasks");
            JSONArray updatedTasks = new JSONArray();

            JSONObject widgetItem = new JSONObject();
            widgetItem.put("id", taskId);
            widgetItem.put("title", title);
            widgetItem.put("dueDate", selectedDueDate != null ? selectedDueDate : "");
            widgetItem.put("priority", priority);
            widgetItem.put("completed", false);
            updatedTasks.put(widgetItem);

            if (existingTasks != null) {
                for (int i = 0; i < existingTasks.length(); i++) {
                    updatedTasks.put(existingTasks.get(i));
                }
            }

            root.put("updatedAt", nowIso);
            root.put("tasks", updatedTasks);
            prefs.edit().putString(MemoryHubTaskWidgetProvider.SNAPSHOT_KEY, root.toString()).apply();
        } catch (Exception ignored) {
            // Ignore malformed snapshot
        }

        // 3. Refresh all home-screen widgets immediately
        MemoryHubTaskWidgetProvider.refreshAllWidgets(getApplicationContext());

        dismissOverlay();
    }

    private void dismissOverlay() {
        View focus = getCurrentFocus();
        if (focus == null) focus = editTitle;
        if (focus != null) {
            InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) {
                imm.hideSoftInputFromWindow(focus.getWindowToken(), 0);
            }
        }
        finish();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            overrideActivityTransition(OVERRIDE_TRANSITION_CLOSE, 0, android.R.anim.fade_out);
        } else {
            overridePendingTransition(0, android.R.anim.fade_out);
        }
    }
}
