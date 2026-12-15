import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  Smartphone,
  Plus,
  Mic,
  MessageSquare,
  Check,
  X,
  Volume2,
  Send,
  AlignLeft,
  Clock,
  Star,
} from 'lucide-react';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { useWorkspace } from '../context/WorkspaceContext';
import { detectTextDirection, useTranslations } from '../i18n/translations';
import { PriorityLevel } from '../types/domain';

export const AndroidWidgetPreviewView: React.FC = () => {
  const {
    state,
    toggleTaskCompletion,
    toggleTaskListWidgetVisibility,
    setQuickCaptureMode,
  } = useWorkspace();
  const t = useTranslations(state.settings.language);

  const visibleListIds = useMemo(
    () => state.taskLists.filter((l) => l.showInAndroidWidget).map((l) => l.id),
    [state.taskLists]
  );

  const widgetTasks = useMemo(
    () =>
      state.tasks.filter(
        (tk) =>
          !tk.isDeleted &&
          !tk.completed &&
          (visibleListIds.length === 0 || visibleListIds.includes(tk.taskListId))
      ),
    [state.tasks, visibleListIds]
  );

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Left: Widget Configuration & Native Bridge Details */}
      <div className="lg:col-span-6 space-y-5">
        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3 shadow-2xs">
          <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Smartphone className="w-5 h-5 text-indigo-600" />
            Android Home-Screen Widget & Quick-Entry
          </h2>
          <p className="text-xs text-slate-500 leading-relaxed">
            The native Android <code className="px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800">MemoryHubTaskWidgetProvider.kt</code> reads your selected task lists from shared offline storage. You can check off tasks directly on your Android home screen, or tap the quick-action buttons to open the lightweight overlay for adding a task or speaking to the AI Agent (ChatGPT-style).
          </p>

          <div className="pt-2 space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
              Select Task Lists to Display in Widget
            </h3>
            {state.taskLists.map((list) => {
              const proj = state.projects.find((p) => p.id === list.projectId);
              return (
                <label
                  key={list.id}
                  className="flex items-center justify-between p-3 rounded-xl border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer"
                >
                  <div>
                    <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                      {list.name}
                    </p>
                    <p className="text-xs text-slate-500">
                      Project: {proj ? proj.name : list.projectId}
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={list.showInAndroidWidget}
                    onChange={() => toggleTaskListWidgetVisibility(list.id)}
                    className="w-4 h-4 rounded text-indigo-600"
                  />
                </label>
              );
            })}
          </div>
        </div>

        {/* Test Quick-Entry Overlays Directly */}
        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
            Test Widget Quick-Entry Overlays
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <button
              onClick={() => setQuickCaptureMode('task')}
              className="p-3 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/70 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 text-xs font-semibold flex flex-col items-center gap-1.5 hover:bg-indigo-100 transition"
            >
              <Plus className="w-5 h-5" />
              <span>Quick Add Task</span>
            </button>
            <button
              onClick={() => setQuickCaptureMode('text-agent')}
              className="p-3 rounded-xl border border-violet-200 dark:border-violet-800 bg-violet-50/70 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300 text-xs font-semibold flex flex-col items-center gap-1.5 hover:bg-violet-100 transition"
            >
              <MessageSquare className="w-5 h-5" />
              <span>Quick Text to Agent</span>
            </button>
            <button
              onClick={() => setQuickCaptureMode('voice-agent')}
              className="p-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50/70 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 text-xs font-semibold flex flex-col items-center gap-1.5 hover:bg-rose-100 transition"
            >
              <Mic className="w-5 h-5" />
              <span>Instant Voice Mode</span>
            </button>
          </div>
        </div>
      </div>

      {/* Right: Interactive Live Android Home Screen Widget Simulator */}
      <div className="lg:col-span-6 flex justify-center">
        <div className="w-full max-w-sm rounded-[38px] p-4 bg-gradient-to-b from-slate-800 via-slate-900 to-black border-4 border-slate-700 shadow-2xl text-white space-y-4">
          {/* Android Status Bar */}
          <div className="flex items-center justify-between px-3 pt-1 text-[11px] text-slate-300 font-mono">
            <span>09:41</span>
            <div className="w-16 h-4 rounded-full bg-black" />
            <span>5G • 98%</span>
          </div>

          {/* Home Screen Widget Card (FR-12.1 - FR-12.7) */}
          <div className="rounded-3xl bg-slate-900/95 border border-slate-700/80 p-4 shadow-lg space-y-3">
            {/* Widget Top Bar */}
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-xl bg-indigo-600 flex items-center justify-center font-bold text-xs">
                  M
                </div>
                <div>
                  <h4 className="text-xs font-bold text-white leading-tight">
                    Memory Hub Tasks
                  </h4>
                  <p className="text-[10px] text-slate-400">
                    {widgetTasks.length} pending • Offline Synced
                  </p>
                </div>
              </div>

              {/* Widget Quick Action Buttons (FR-12.3, FR-12.5, FR-12.6) */}
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => setQuickCaptureMode('task')}
                  className="p-2 rounded-xl bg-slate-800 hover:bg-indigo-600 text-white transition"
                  title="Quick Add Task"
                >
                  <Plus className="w-4 h-4" />
                </button>
                <button
                  onClick={() => setQuickCaptureMode('text-agent')}
                  className="p-2 rounded-xl bg-slate-800 hover:bg-violet-600 text-white transition"
                  title="Quick Text to Agent"
                >
                  <MessageSquare className="w-4 h-4" />
                </button>
                <button
                  onClick={() => setQuickCaptureMode('voice-agent')}
                  className="p-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white transition shadow-sm"
                  title="Instant Voice to Agent"
                >
                  <Mic className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Widget Checklist Items (FR-12.2: Directly check off from widget) */}
            <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
              {widgetTasks.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-400">
                  All tasks completed! Tap + to add a task.
                </div>
              ) : (
                widgetTasks.map((tk) => (
                  <div
                    key={tk.id}
                    onClick={() => toggleTaskCompletion(tk.id)}
                    className="flex items-center justify-between gap-2.5 p-2.5 rounded-2xl bg-slate-800/90 hover:bg-slate-800 border border-slate-700/60 cursor-pointer group transition"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-4 h-4 rounded-md border-2 border-indigo-400 group-hover:bg-indigo-600 flex items-center justify-center shrink-0">
                        <Check className="w-3 h-3 opacity-0 group-hover:opacity-100 text-white" />
                      </div>
                      <span
                        dir={detectTextDirection(tk.title)}
                        className="text-xs font-medium text-slate-100 truncate"
                      >
                        {tk.title}
                      </span>
                    </div>

                    {tk.dueDate && (
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-700 text-slate-300 shrink-0">
                        {tk.dueDate.slice(5)}
                      </span>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>

          <p className="text-center text-[11px] text-slate-400 px-3 pb-2">
            Interactive Android Home-Screen Widget Preview — click any checkbox or action button above!
          </p>
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// QUICK CAPTURE & INSTANT VOICE MODAL (FR-12.3, FR-12.5, FR-12.6 & FR-13.2)
// ============================================================================
export const QuickCaptureModal: React.FC = () => {
  const {
    state,
    quickCaptureMode,
    setQuickCaptureMode,
    quickCaptureLaunchedFromWidget,
    setQuickCaptureLaunchedFromWidget,
    createTask,
    sendAgentPrompt,
    setActiveNav,
  } = useWorkspace();

  const [taskTitle, setTaskTitle] = useState('');
  const [taskDescription, setTaskDescription] = useState('');
  const [showTaskDetails, setShowTaskDetails] = useState(false);
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [taskDueDate, setTaskDueDate] = useState('');
  const [taskDueTime, setTaskDueTime] = useState('');
  const [taskStarred, setTaskStarred] = useState(false);
  const [agentText, setAgentText] = useState('');
  const [voiceActive, setVoiceActive] = useState(true);
  const [voiceReply, setVoiceReply] = useState<string | null>(null);
  const dateInputRef = useRef<HTMLInputElement | null>(null);

  const isHebrew = state.settings.language === 'he';

  const closeModal = () => {
    const shouldCloseApp = quickCaptureLaunchedFromWidget;
    setVoiceReply(null);
    setTaskTitle('');
    setTaskDescription('');
    setShowTaskDetails(false);
    setShowDatePicker(false);
    setTaskDueDate('');
    setTaskDueTime('');
    setTaskStarred(false);
    setQuickCaptureMode('none');
    setQuickCaptureLaunchedFromWidget(false);

    if (shouldCloseApp && Capacitor.isNativePlatform()) {
      const win = window as unknown as {
        MemoryHubAndroidBridge?: { closeApp?: () => void };
      };
      if (win.MemoryHubAndroidBridge?.closeApp) {
        win.MemoryHubAndroidBridge.closeApp();
      } else {
        void CapacitorApp.minimizeApp().catch(() => {});
      }
    }
  };

  useEffect(() => {
    if (quickCaptureMode === 'none') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [quickCaptureMode, quickCaptureLaunchedFromWidget]);

  if (quickCaptureMode === 'none') return null;

  const handleQuickAddTask = (e: React.FormEvent) => {
    e.preventDefault();
    if (!taskTitle.trim()) return;
    const shouldCloseApp = quickCaptureLaunchedFromWidget;

    createTask({
      projectId: '',
      folderId: null,
      title: taskTitle.trim(),
      description: taskDescription.trim() || undefined,
      dueDate: taskDueDate || undefined,
      dueTime: taskDueTime || undefined,
      priority: taskStarred ? 'high' : 'none',
      reminderMinutesBefore: null,
    });

    setTaskTitle('');
    setTaskDescription('');
    setShowTaskDetails(false);
    setShowDatePicker(false);
    setTaskDueDate('');
    setTaskDueTime('');
    setTaskStarred(false);
    setQuickCaptureMode('none');
    setQuickCaptureLaunchedFromWidget(false);

    if (shouldCloseApp && Capacitor.isNativePlatform()) {
      window.setTimeout(() => {
        const win = window as unknown as {
          MemoryHubAndroidBridge?: { closeApp?: () => void };
        };
        if (win.MemoryHubAndroidBridge?.closeApp) {
          win.MemoryHubAndroidBridge.closeApp();
        } else {
          void CapacitorApp.minimizeApp().catch(() => {});
        }
      }, 220);
    }
  };

  const handleQuickAgentSend = async (promptToUse: string) => {
    const clean = promptToUse.trim();
    if (!clean) return;
    const convId = `conv-${Date.now()}`;
    await sendAgentPrompt(clean, convId, null);
    if (quickCaptureMode === 'voice-agent') {
      setVoiceReply(
        'בוצע! עיבדתי את הבקשה שלך מול בסיס הידע ושמרתי את התשובה בצ׳אט הסוכן. / Done! Processed against your workspace.'
      );
    } else {
      setAgentText('');
      closeModal();
      setActiveNav('agent');
    }
  };

  if (quickCaptureMode === 'task') {
    const canSave = taskTitle.trim().length > 0;
    return (
      <div
        onClick={closeModal}
        className="fixed inset-0 z-50 bg-black/50 flex flex-col justify-end"
      >
        <form
          onSubmit={handleQuickAddTask}
          onClick={(e) => e.stopPropagation()}
          dir={isHebrew ? 'rtl' : 'ltr'}
          className="w-full max-w-lg mx-auto rounded-t-3xl bg-white dark:bg-[#202124] px-5 pt-5 pb-3 shadow-2xl border-t border-slate-200 dark:border-slate-800 space-y-2"
        >
          <input
            type="text"
            autoFocus
            dir={detectTextDirection(taskTitle || (isHebrew ? 'משימה חדשה' : 'New task'))}
            value={taskTitle}
            onChange={(e) => setTaskTitle(e.target.value)}
            placeholder={isHebrew ? 'משימה חדשה' : 'New task'}
            className="w-full bg-transparent text-lg text-slate-900 dark:text-[#E8EAED] placeholder:text-slate-400 dark:placeholder:text-[#9AA0A6] focus:outline-none py-1"
          />

          {showTaskDetails && (
            <input
              type="text"
              dir={detectTextDirection(taskDescription || (isHebrew ? 'הוסף פרטים' : 'Add details'))}
              value={taskDescription}
              onChange={(e) => setTaskDescription(e.target.value)}
              placeholder={isHebrew ? 'הוסף פרטים' : 'Add details'}
              className="w-full bg-transparent text-sm text-slate-600 dark:text-[#BDC1C6] placeholder:text-slate-400 dark:placeholder:text-[#80868B] focus:outline-none py-1"
            />
          )}

          {(showDatePicker || taskDueDate) && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <input
                ref={dateInputRef}
                type="date"
                value={taskDueDate}
                onChange={(e) => setTaskDueDate(e.target.value)}
                className="px-2.5 py-1 text-xs rounded-full border border-slate-300 dark:border-[#3C4043] bg-slate-100 dark:bg-[#2D2E33] text-indigo-600 dark:text-[#8AB4F8] focus:outline-none"
              />
              {taskDueDate && (
                <input
                  type="time"
                  value={taskDueTime}
                  onChange={(e) => setTaskDueTime(e.target.value)}
                  className="px-2.5 py-1 text-xs rounded-full border border-slate-300 dark:border-[#3C4043] bg-slate-100 dark:bg-[#2D2E33] text-indigo-600 dark:text-[#8AB4F8] focus:outline-none"
                />
              )}
              {taskDueDate && (
                <button
                  type="button"
                  onClick={() => {
                    setTaskDueDate('');
                    setTaskDueTime('');
                    setShowDatePicker(false);
                  }}
                  className="p-1 text-slate-400 hover:text-slate-200"
                  title={isHebrew ? 'נקה תאריך' : 'Clear date'}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}

          <div className="flex items-center justify-between pt-2">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setShowTaskDetails((prev) => !prev)}
                className={`p-2.5 rounded-full transition ${
                  showTaskDetails || taskDescription
                    ? 'text-indigo-600 dark:text-[#8AB4F8] bg-indigo-50 dark:bg-white/10'
                    : 'text-slate-600 dark:text-[#E8EAED] hover:bg-slate-100 dark:hover:bg-white/10'
                }`}
                title={isHebrew ? 'הוסף פרטים' : 'Add details'}
              >
                <AlignLeft className="w-5 h-5" />
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowDatePicker((prev) => !prev);
                  if (!taskDueDate) {
                    setTaskDueDate(new Date().toISOString().slice(0, 10));
                  }
                }}
                className={`p-2.5 rounded-full transition ${
                  taskDueDate
                    ? 'text-indigo-600 dark:text-[#8AB4F8] bg-indigo-50 dark:bg-white/10'
                    : 'text-slate-600 dark:text-[#E8EAED] hover:bg-slate-100 dark:hover:bg-white/10'
                }`}
                title={isHebrew ? 'תאריך ושעה' : 'Date & time'}
              >
                <Clock className="w-5 h-5" />
              </button>

              <button
                type="button"
                onClick={() => setTaskStarred((prev) => !prev)}
                className={`p-2.5 rounded-full transition ${
                  taskStarred
                    ? 'text-indigo-600 dark:text-[#8AB4F8] bg-indigo-50 dark:bg-white/10'
                    : 'text-slate-600 dark:text-[#E8EAED] hover:bg-slate-100 dark:hover:bg-white/10'
                }`}
                title={isHebrew ? 'עדיפות גבוהה' : 'High priority'}
              >
                <Star className={`w-5 h-5 ${taskStarred ? 'fill-current' : ''}`} />
              </button>
            </div>

            <button
              type="submit"
              disabled={!canSave}
              className={`px-3 py-2 text-sm font-semibold rounded-lg transition ${
                canSave
                  ? 'text-indigo-600 dark:text-[#8AB4F8] hover:bg-indigo-50 dark:hover:bg-white/10'
                  : 'text-slate-400 dark:text-[#6E7278] cursor-not-allowed'
              }`}
            >
              {isHebrew ? 'שמירה' : 'Save'}
            </button>
          </div>
        </form>
      </div>
    );
  }

  return (
    <div
      onClick={closeModal}
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-white dark:bg-slate-900 rounded-3xl max-w-md w-full p-5 border border-slate-200 dark:border-slate-800 shadow-2xl space-y-4"
      >
        <div className="flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
            <Plus className="w-4 h-4" />
            {quickCaptureMode === 'voice-agent'
              ? 'Instant Voice to Agent'
              : 'Quick Text to Agent'}
          </span>
          <button
            onClick={closeModal}
            className="p-1.5 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {quickCaptureMode === 'text-agent' && (
          <div className="space-y-3">
            <textarea
              autoFocus
              dir={detectTextDirection(agentText)}
              value={agentText}
              onChange={(e) => setAgentText(e.target.value)}
              rows={3}
              placeholder="Ask the AI Agent or give an instruction (Hebrew or English)..."
              className="w-full p-3 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
            />
            <button
              onClick={() => handleQuickAgentSend(agentText)}
              className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold text-sm flex items-center justify-center gap-2"
            >
              <Send className="w-4 h-4" /> Send to Agent
            </button>
          </div>
        )}

        {quickCaptureMode === 'voice-agent' && (
          <div className="py-4 text-center space-y-4">
            <div className="relative mx-auto w-20 h-20 rounded-full bg-rose-600 text-white flex items-center justify-center shadow-lg">
              {voiceActive && (
                <span className="absolute inset-0 rounded-full bg-rose-500 animate-ping opacity-40" />
              )}
              <Mic className="w-8 h-8 relative z-10" />
            </div>

            <div>
              <p className="font-bold text-base text-slate-900 dark:text-white">
                {voiceActive
                  ? 'Listening (Hebrew & English)...'
                  : 'Voice Command Captured'}
              </p>
              <p className="text-xs text-slate-500 mt-1">
                Speak naturally or tap a sample voice command below:
              </p>
            </div>

            <div className="space-y-2">
              {[
                'תוסיף משימה חדשה למחר בבוקר לעבור על סיכום הפגישה',
                'Summarize what we decided in our bilingual sync meeting',
              ].map((cmd, idx) => (
                <button
                  key={idx}
                  onClick={() => {
                    setVoiceActive(false);
                    handleQuickAgentSend(cmd);
                  }}
                  dir={detectTextDirection(cmd)}
                  className="w-full px-3 py-2 rounded-xl text-xs bg-slate-100 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 text-slate-700 dark:text-slate-200 font-medium"
                >
                  🎙️ "{cmd}"
                </button>
              ))}
            </div>

            {voiceReply && (
              <div className="p-3 rounded-2xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-800 dark:text-emerald-200 flex items-center gap-2">
                <Volume2 className="w-4 h-4 shrink-0" />
                <span>{voiceReply}</span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
