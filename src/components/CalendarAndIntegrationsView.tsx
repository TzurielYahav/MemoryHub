import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  Calendar as CalendarIcon,
  Mail,
  ShieldCheck,
  Plus,
  Play,
  Clock,
  Laptop,
  Smartphone,
  CheckCircle2,
  AlertTriangle,
  ExternalLink,
  RefreshCw,
  Lock,
  Sparkles,
  Trash2,
  ChevronLeft,
  ChevronRight,
  MapPin,
  X,
  RotateCcw,
  Check,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { CalendarEvent, Task } from '../types/domain';
import { useWorkspace } from '../context/WorkspaceContext';
import { detectTextDirection, useTranslations } from '../i18n/translations';
import { isEmailAllowedByPolicy } from '../services/searchEngine';
import {
  DEFAULT_EVENT_COLOR_ID,
  GOOGLE_CALENDAR_EVENT_COLORS,
} from '../services/googleWorkspaceService';

interface CalendarAndIntegrationsViewProps {
  section: 'calendar' | 'gmail' | 'routines';
}

// ============================================================================
// CALENDAR DATE HELPERS
// ============================================================================

function toDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseDateKey(key: string): Date {
  const [y, m, d] = key.split('-').map((n) => parseInt(n, 10));
  return new Date(y, (m || 1) - 1, d || 1);
}

function addDays(d: Date, days: number): Date {
  const next = new Date(d);
  next.setDate(next.getDate() + days);
  return next;
}

function startOfWeekSun(d: Date): Date {
  const next = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  next.setDate(next.getDate() - next.getDay());
  return next;
}

function getMonthGridDays(year: number, month: number): Date[] {
  const firstOfMonth = new Date(year, month, 1);
  const gridStart = startOfWeekSun(firstOfMonth);
  const lastOfMonth = new Date(year, month + 1, 0);
  const totalCells = firstOfMonth.getDay() + lastOfMonth.getDate() > 35 ? 42 : 35;
  const days: Date[] = [];
  for (let i = 0; i < totalCells; i++) {
    days.push(addDays(gridStart, i));
  }
  return days;
}

function getEventDateKeys(ev: CalendarEvent): string[] {
  if (!ev.startIso) return [];
  const startKey = ev.startIso.slice(0, 10);
  if (!ev.allDay || !ev.endIso) {
    return [startKey];
  }
  // Google Calendar all-day events use an exclusive end date (e.g. start 2026-12-02, end 2026-12-03 = 1 day)
  const endKey = ev.endIso.slice(0, 10);
  const startD = parseDateKey(startKey);
  const endD = parseDateKey(endKey);
  const keys: string[] = [];
  let cursor = new Date(startD);
  let guard = 0;
  while (cursor < endD && guard < 31) {
    keys.push(toDateKey(cursor));
    cursor = addDays(cursor, 1);
    guard++;
  }
  return keys.length > 0 ? keys : [startKey];
}

function getEventMinutesRange(ev: CalendarEvent): { startMin: number; endMin: number } {
  const startDate = new Date(ev.startIso);
  const endDate = ev.endIso ? new Date(ev.endIso) : new Date(startDate.getTime() + 60 * 60 * 1000);
  const startMin = isNaN(startDate.getTime())
    ? 9 * 60
    : startDate.getHours() * 60 + startDate.getMinutes();
  let endMin = isNaN(endDate.getTime())
    ? startMin + 60
    : endDate.getHours() * 60 + endDate.getMinutes();
  if (endMin <= startMin) {
    endMin = Math.min(24 * 60, startMin + 45);
  }
  return { startMin, endMin };
}

function formatEventTimeLabel(ev: CalendarEvent): string {
  if (ev.allDay || ev.startIso.length <= 10) return 'All day';
  const start = new Date(ev.startIso);
  const end = ev.endIso ? new Date(ev.endIso) : null;
  if (isNaN(start.getTime())) return ev.startIso.slice(11, 16) || 'All day';
  const fmt = (dt: Date) =>
    dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  if (end && !isNaN(end.getTime()) && end.getTime() > start.getTime()) {
    return `${fmt(start)} – ${fmt(end)}`;
  }
  return fmt(start);
}

const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const HOURS_24 = Array.from({ length: 24 }, (_, i) => i);
const HOUR_ROW_HEIGHT = 52; // px per hour in weekly view

export const CalendarAndIntegrationsView: React.FC<CalendarAndIntegrationsViewProps> = ({
  section,
}) => {
  const {
    state,
    setActiveNav,
    toggleTaskCompletion,
    deleteTaskToTrash,
    extractTaskFromGmailMessage,
    deleteGmailMessage,
    restoreDismissedGmailMessages,
    syncGmailMessages,
    syncGoogleCalendarEvents,
    createCalendarEvent,
    deleteCalendarEvent,
    createRoutine,
    updateRoutine,
    deleteRoutine,
    executeRoutineNow,
    updateSettings,
    navigateToItem,
    signInWithGoogle,
  } = useWorkspace();
  const t = useTranslations(state.settings.language);

  const todayKey = useMemo(() => toDateKey(new Date()), []);

  // --- Calendar State ---
  const [calendarViewMode, setCalendarViewMode] = useState<'month' | 'week'>('month');
  const [cursorDate, setCursorDate] = useState<Date>(() => new Date());
  const [selectedDate, setSelectedDate] = useState<string>(() => toDateKey(new Date()));
  const [selectedEvent, setSelectedEvent] = useState<CalendarEvent | null>(null);
  const [newEventTitle, setNewEventTitle] = useState('');
  const [newEventStartTime, setNewEventStartTime] = useState('10:00');
  const [newEventEndTime, setNewEventEndTime] = useState('11:00');
  const [newEventColorId, setNewEventColorId] = useState<string>(DEFAULT_EVENT_COLOR_ID);
  const [isCreatingEvent, setIsCreatingEvent] = useState(false);
  const [isSyncingCalendar, setIsSyncingCalendar] = useState(false);
  const [isReconnectingGoogle, setIsReconnectingGoogle] = useState(false);
  const [calendarSyncStatus, setCalendarSyncStatus] = useState<{
    success: boolean;
    message: string;
  } | null>(null);

  const handleQuickReconnectGoogle = async (target: 'calendar' | 'gmail') => {
    setIsReconnectingGoogle(true);
    try {
      const res = await signInWithGoogle();
      if (!isMountedRef.current) return;
      if (res.success) {
        if (target === 'calendar') {
          lastFetchedCalendarMonthRef.current = '';
          setCalendarSyncStatus({
            success: true,
            message: 'Reconnected Google account and synced Calendar.',
          });
        } else {
          didInitialGmailSyncRef.current = false;
          setGmailSyncStatus({
            success: true,
            message: 'Reconnected Google account and synced Gmail.',
          });
        }
      } else if (res.error) {
        if (target === 'calendar') {
          setCalendarSyncStatus({ success: false, message: res.error });
        } else {
          setGmailSyncStatus({ success: false, message: res.error });
        }
      }
    } finally {
      if (isMountedRef.current) {
        setIsReconnectingGoogle(false);
      }
    }
  };
  const weekScrollRef = useRef<HTMLDivElement | null>(null);
  const lastFetchedCalendarMonthRef = useRef<string>('');
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // --- Gmail State ---
  const [newAllowedLabel, setNewAllowedLabel] = useState('');
  const [newAllowedSender, setNewAllowedSender] = useState('');
  const [availableGmailLabels, setAvailableGmailLabels] = useState<string[]>([]);
  const [isSyncingGmail, setIsSyncingGmail] = useState(false);
  const [gmailSyncStatus, setGmailSyncStatus] = useState<{
    success: boolean;
    message: string;
  } | null>(null);
  const [expandedEmailIds, setExpandedEmailIds] = useState<Record<string, boolean>>({});
  const [extractedToastId, setExtractedToastId] = useState<string | null>(null);
  const [targetExtractProjectId, setTargetExtractProjectId] = useState<string>(
    state.projects.find((p) => !p.isDeleted)?.id || 'proj-product-2026'
  );
  const didInitialGmailSyncRef = useRef(false);

  // --- Routines State ---
  const [showNewRoutineModal, setShowNewRoutineModal] = useState(false);
  const [routineName, setRoutineName] = useState('');
  const [routineInstruction, setRoutineInstruction] = useState('');
  const [routineTime, setRoutineTime] = useState('08:30');
  const [routineTrigger, setRoutineTrigger] = useState<'schedule' | 'email_event' | 'both'>(
    'schedule'
  );
  const [routineProjectId, setRoutineProjectId] = useState<string>(
    state.projects.find((p) => !p.isDeleted && !p.excludeFromAgent)?.id || 'proj-product-2026'
  );

  // Auto-scroll Weekly view to ~07:30 on switch to week mode
  useEffect(() => {
    if (section === 'calendar' && calendarViewMode === 'week' && weekScrollRef.current) {
      weekScrollRef.current.scrollTop = 7.5 * HOUR_ROW_HEIGHT;
    }
  }, [section, calendarViewMode]);

  // Auto-sync Google Calendar when opening Calendar view or navigating to a different month
  useEffect(() => {
    if (section !== 'calendar') return;
    if (!state.settings.googleAccount.connected || !state.settings.googleAccount.accessToken) return;
    const monthKey = `${cursorDate.getFullYear()}-${cursorDate.getMonth()}`;
    if (lastFetchedCalendarMonthRef.current === monthKey) return;
    lastFetchedCalendarMonthRef.current = monthKey;

    setIsSyncingCalendar(true);
    syncGoogleCalendarEvents({ centerDate: cursorDate })
      .then((res) => {
        if (!isMountedRef.current) return;
        if (res.success) {
          setCalendarSyncStatus({
            success: true,
            message: `Synced ${res.count} events from ${res.calendarsCount} Google Calendar${res.calendarsCount === 1 ? '' : 's'}.`,
          });
        } else if (res.error) {
          setCalendarSyncStatus({ success: false, message: res.error });
        }
      })
      .finally(() => {
        if (isMountedRef.current) {
          setIsSyncingCalendar(false);
        }
      });
  }, [
    section,
    cursorDate,
    state.settings.googleAccount.connected,
    state.settings.googleAccount.accessToken,
    syncGoogleCalendarEvents,
  ]);

  // Auto-sync Gmail once when opening Gmail view while connected
  useEffect(() => {
    if (section !== 'gmail') return;
    if (!state.settings.googleAccount.connected || !state.settings.googleAccount.accessToken) return;
    if (didInitialGmailSyncRef.current) return;
    didInitialGmailSyncRef.current = true;

    setIsSyncingGmail(true);
    syncGmailMessages()
      .then((res) => {
        if (!isMountedRef.current) return;
        if (res.availableLabels.length > 0) {
          setAvailableGmailLabels(res.availableLabels);
        }
        if (res.success) {
          setGmailSyncStatus({
            success: true,
            message: `Synced ${res.count} matching email${res.count === 1 ? '' : 's'} from Gmail.`,
          });
        } else if (res.error) {
          setGmailSyncStatus({ success: false, message: res.error });
        }
      })
      .finally(() => {
        if (isMountedRef.current) {
          setIsSyncingGmail(false);
        }
      });
  }, [
    section,
    state.settings.googleAccount.connected,
    state.settings.googleAccount.accessToken,
    syncGmailMessages,
  ]);

  // ============================================================================
  // 1. GOOGLE-CALENDAR-STYLE MONTHLY & WEEKLY CALENDAR VIEW (FR-2.8 & FR-8.1–8.4)
  // ============================================================================
  if (section === 'calendar') {
    const activeTasksWithDates = state.tasks.filter((tk) => !tk.isDeleted && tk.dueDate);

    // Index events & tasks by YYYY-MM-DD for fast cell rendering
    const eventsByDay = new Map<string, CalendarEvent[]>();
    for (const ev of state.calendarEvents) {
      for (const dk of getEventDateKeys(ev)) {
        const list = eventsByDay.get(dk) || [];
        list.push(ev);
        eventsByDay.set(dk, list);
      }
    }

    const tasksByDay = new Map<string, Task[]>();
    for (const tk of activeTasksWithDates) {
      const dk = tk.dueDate!;
      const list = tasksByDay.get(dk) || [];
      list.push(tk);
      tasksByDay.set(dk, list);
    }

    const monthDays = getMonthGridDays(cursorDate.getFullYear(), cursorDate.getMonth());
    const weekStart = startOfWeekSun(cursorDate);
    const weekDays = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));

    const headerTitle =
      calendarViewMode === 'month'
        ? cursorDate.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
        : (() => {
            const first = weekDays[0];
            const last = weekDays[6];
            const sameMonth = first.getMonth() === last.getMonth();
            if (sameMonth) {
              return `${first.toLocaleDateString(undefined, {
                month: 'short',
              })} ${first.getDate()} – ${last.getDate()}, ${last.getFullYear()}`;
            }
            return `${first.toLocaleDateString(undefined, {
              month: 'short',
              day: 'numeric',
            })} – ${last.toLocaleDateString(undefined, {
              month: 'short',
              day: 'numeric',
              year: 'numeric',
            })}`;
          })();

    const navigateCalendar = (direction: -1 | 1) => {
      const next = new Date(cursorDate);
      if (calendarViewMode === 'month') {
        next.setMonth(next.getMonth() + direction);
      } else {
        next.setDate(next.getDate() + direction * 7);
      }
      setCursorDate(next);
      setSelectedDate(toDateKey(next));
    };

    const jumpToToday = () => {
      const now = new Date();
      setCursorDate(now);
      setSelectedDate(toDateKey(now));
    };

    const handleManualCalendarSync = async () => {
      setIsSyncingCalendar(true);
      setCalendarSyncStatus(null);
      const res = await syncGoogleCalendarEvents({ centerDate: cursorDate });
      setIsSyncingCalendar(false);
      setCalendarSyncStatus({
        success: res.success,
        message: res.success
          ? `Synced ${res.count} events from ${res.calendarsCount} Google Calendar${res.calendarsCount === 1 ? '' : 's'}.`
          : res.error || 'Failed to sync Google Calendar.',
      });
    };

    const tasksForSelectedDate = tasksByDay.get(selectedDate) || [];
    const eventsForSelectedDate = eventsByDay.get(selectedDate) || [];

    const nowDate = new Date();
    const currentMinutesOfDay = nowDate.getHours() * 60 + nowDate.getMinutes();

    return (
      <div className="space-y-4">
        {/* Top Google Calendar Style Header Bar */}
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 shadow-2xs">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-2 me-2">
              <CalendarIcon className="w-5 h-5 text-indigo-600" />
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                {t.nav.calendar}
              </h2>
            </div>

            <button
              type="button"
              onClick={jumpToToday}
              className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 transition"
            >
              Today
            </button>

            <div className="inline-flex items-center rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
              <button
                type="button"
                onClick={() => navigateCalendar(-1)}
                className="p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 transition"
                title={calendarViewMode === 'month' ? 'Previous Month' : 'Previous Week'}
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => navigateCalendar(1)}
                className="p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 transition border-s border-slate-200 dark:border-slate-700"
                title={calendarViewMode === 'month' ? 'Next Month' : 'Next Week'}
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            <h3 className="text-base font-extrabold text-slate-900 dark:text-white ms-1">
              {headerTitle}
            </h3>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Month / Week View Switcher */}
            <div className="inline-flex rounded-xl bg-slate-100 dark:bg-slate-800 p-1 text-xs font-semibold">
              <button
                type="button"
                onClick={() => setCalendarViewMode('month')}
                className={`px-3 py-1 rounded-lg transition ${
                  calendarViewMode === 'month'
                    ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-2xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Month
              </button>
              <button
                type="button"
                onClick={() => setCalendarViewMode('week')}
                className={`px-3 py-1 rounded-lg transition ${
                  calendarViewMode === 'week'
                    ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-2xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Week
              </button>
            </div>

            {state.settings.googleAccount.connected ? (
              <button
                type="button"
                disabled={isSyncingCalendar}
                onClick={handleManualCalendarSync}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isSyncingCalendar ? 'animate-spin' : ''}`} />
                {isSyncingCalendar ? 'Syncing...' : 'Sync Google Calendar'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setActiveNav('settings')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-xs font-semibold hover:bg-amber-100 transition"
              >
                Connect Google Account in Settings
              </button>
            )}
          </div>
        </div>

        {/* Sync Status / Error Banner */}
        {calendarSyncStatus && (
          <div
            className={`px-3.5 py-2 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2 ${
              calendarSyncStatus.success
                ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
            }`}
          >
            <span>{calendarSyncStatus.message}</span>
            <div className="flex items-center gap-2">
              {!calendarSyncStatus.success &&
                /401|expired|reconnect/i.test(calendarSyncStatus.message) && (
                  <button
                    type="button"
                    disabled={isReconnectingGoogle}
                    onClick={() => handleQuickReconnectGoogle('calendar')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold transition disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${isReconnectingGoogle ? 'animate-spin' : ''}`}
                    />
                    {isReconnectingGoogle ? 'Reconnecting...' : 'Reconnect Google'}
                  </button>
                )}
              <button
                type="button"
                onClick={() => setCalendarSyncStatus(null)}
                className="opacity-60 hover:opacity-100"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* ================================================================= */}
        {/* MONTHLY VIEW (7-column Sun-Sat Grid like Google Calendar)         */}
        {/* ================================================================= */}
        {calendarViewMode === 'month' && (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden shadow-2xs">
            {/* Weekday Header */}
            <div className="grid grid-cols-7 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40">
              {WEEKDAY_LABELS.map((dayName) => (
                <div
                  key={dayName}
                  className="py-2 text-center text-[11px] font-bold uppercase tracking-wider text-slate-500"
                >
                  {dayName}
                </div>
              ))}
            </div>

            {/* Month Grid Cells */}
            <div className="grid grid-cols-7 divide-x divide-y divide-slate-200/80 dark:divide-slate-800">
              {monthDays.map((dayDate) => {
                const dk = toDateKey(dayDate);
                const isCurrentMonth = dayDate.getMonth() === cursorDate.getMonth();
                const isToday = dk === todayKey;
                const isSelected = dk === selectedDate;
                const dayEvents = eventsByDay.get(dk) || [];
                const dayTasksRaw = tasksByDay.get(dk) || [];
                // Don't show a duplicate task pill in the month cell if it's already shown as a synced calendar event
                const dayTasks = dayTasksRaw.filter(
                  (tk) =>
                    !dayEvents.some(
                      (ev) =>
                        ev.linkedTaskId === tk.id ||
                        (tk.googleCalendarEventId && ev.googleEventId === tk.googleCalendarEventId) ||
                        (tk.syncToGoogleCalendar &&
                          ev.title.trim().toLowerCase() === tk.title.trim().toLowerCase())
                    )
                );
                const totalCount = dayEvents.length + dayTasks.length;

                return (
                  <div
                    key={dk}
                    onClick={() => setSelectedDate(dk)}
                    className={`min-h-[118px] p-1.5 flex flex-col gap-1 cursor-pointer transition ${
                      !isCurrentMonth
                        ? 'bg-slate-50/60 dark:bg-slate-950/40 text-slate-400'
                        : 'bg-white dark:bg-slate-900'
                    } ${
                      isSelected
                        ? 'ring-2 ring-inset ring-indigo-500/80 bg-indigo-50/20 dark:bg-indigo-950/20'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="flex items-center justify-between px-0.5">
                      <span
                        className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-semibold ${
                          isToday
                            ? 'bg-indigo-600 text-white shadow-2xs'
                            : isCurrentMonth
                            ? 'text-slate-700 dark:text-slate-200'
                            : 'text-slate-400 dark:text-slate-600'
                        }`}
                      >
                        {dayDate.getDate()}
                      </span>
                      {totalCount > 0 && (
                        <span className="text-[10px] text-slate-400 font-mono">{totalCount}</span>
                      )}
                    </div>

                    <div className="space-y-1 overflow-hidden">
                      {dayEvents.slice(0, 3).map((ev) => {
                        const bgColor = ev.color || (ev.source === 'memory_hub_task' ? '#4f46e5' : '#059669');
                        return (
                          <button
                            key={ev.id}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedDate(dk);
                              setSelectedEvent(ev);
                            }}
                            style={{
                              backgroundColor: ev.allDay ? bgColor : `${bgColor}1f`,
                              borderInlineStartColor: bgColor,
                              color: ev.allDay ? '#ffffff' : undefined,
                            }}
                            className={`w-full text-start px-1.5 py-0.5 rounded text-[11px] leading-tight truncate border-s-2 transition hover:brightness-95 ${
                              ev.allDay
                                ? 'font-semibold'
                                : 'text-slate-800 dark:text-slate-100 font-medium'
                            }`}
                            title={`${ev.title} (${formatEventTimeLabel(ev)})`}
                          >
                            {!ev.allDay && (
                              <span className="text-[10px] opacity-75 me-1 font-mono">
                                {ev.startIso.slice(11, 16)}
                              </span>
                            )}
                            <span dir={detectTextDirection(ev.title)}>{ev.title}</span>
                          </button>
                        );
                      })}

                      {dayTasks
                        .slice(0, Math.max(0, 3 - dayEvents.length))
                        .map((tk) => (
                          <div
                            key={tk.id}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedDate(dk);
                            }}
                            className={`px-1.5 py-0.5 rounded text-[11px] leading-tight truncate border-s-2 border-indigo-500 bg-indigo-50 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-200 ${
                              tk.completed ? 'line-through opacity-55' : 'font-medium'
                            }`}
                            title={`Task: ${tk.title}`}
                          >
                            ✓ <span dir={detectTextDirection(tk.title)}>{tk.title}</span>
                          </div>
                        ))}

                      {totalCount > 3 && (
                        <div className="px-1.5 text-[10px] font-semibold text-indigo-600 dark:text-indigo-400">
                          +{totalCount - 3} more
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ================================================================= */}
        {/* WEEKLY VIEW (Google Calendar 24-Hour Time Grid)                   */}
        {/* ================================================================= */}
        {calendarViewMode === 'week' && (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden shadow-2xs">
            {/* Day Column Headers */}
            <div className="grid grid-cols-[56px_repeat(7,minmax(0,1fr))] border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40">
              <div className="py-2 text-center text-[10px] font-mono text-slate-400 flex items-end justify-center pb-1">
                GMT
              </div>
              {weekDays.map((dayDate) => {
                const dk = toDateKey(dayDate);
                const isToday = dk === todayKey;
                const isSelected = dk === selectedDate;
                return (
                  <button
                    key={dk}
                    type="button"
                    onClick={() => setSelectedDate(dk)}
                    className={`py-2 flex flex-col items-center gap-0.5 border-s border-slate-200/80 dark:border-slate-800 transition ${
                      isSelected ? 'bg-indigo-50/50 dark:bg-indigo-950/30' : ''
                    }`}
                  >
                    <span
                      className={`text-[10px] font-bold uppercase tracking-wider ${
                        isToday ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-500'
                      }`}
                    >
                      {WEEKDAY_LABELS[dayDate.getDay()]}
                    </span>
                    <span
                      className={`w-7 h-7 rounded-full flex items-center justify-center text-sm font-bold ${
                        isToday
                          ? 'bg-indigo-600 text-white shadow-2xs'
                          : 'text-slate-800 dark:text-slate-200'
                      }`}
                    >
                      {dayDate.getDate()}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* All-Day Events & Date-Only Tasks Row */}
            <div className="grid grid-cols-[56px_repeat(7,minmax(0,1fr))] border-b border-slate-200 dark:border-slate-800 bg-slate-50/30 dark:bg-slate-900/60">
              <div className="p-1.5 text-[10px] text-slate-400 font-medium text-center flex items-center justify-center">
                All day
              </div>
              {weekDays.map((dayDate) => {
                const dk = toDateKey(dayDate);
                const allDayEvents = (eventsByDay.get(dk) || []).filter(
                  (ev) => ev.allDay || ev.startIso.length <= 10
                );
                const untimedTasks = (tasksByDay.get(dk) || []).filter((tk) => !tk.dueTime);

                return (
                  <div
                    key={dk}
                    onClick={() => setSelectedDate(dk)}
                    className="p-1 space-y-1 min-h-[34px] border-s border-slate-200/80 dark:border-slate-800"
                  >
                    {allDayEvents.map((ev) => {
                      const bg = ev.color || '#059669';
                      return (
                        <button
                          key={ev.id}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedDate(dk);
                            setSelectedEvent(ev);
                          }}
                          style={{ backgroundColor: bg }}
                          className="w-full text-start px-1.5 py-0.5 rounded text-[10px] font-semibold text-white truncate hover:brightness-95"
                        >
                          <span dir={detectTextDirection(ev.title)}>{ev.title}</span>
                        </button>
                      );
                    })}
                    {untimedTasks.map((tk) => (
                      <div
                        key={tk.id}
                        className={`px-1.5 py-0.5 rounded text-[10px] bg-indigo-100 dark:bg-indigo-950 text-indigo-800 dark:text-indigo-200 truncate ${
                          tk.completed ? 'line-through opacity-55' : 'font-medium'
                        }`}
                      >
                        ✓ {tk.title}
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>

            {/* Scrollable 24-Hour Time Grid */}
            <div
              ref={weekScrollRef}
              className="max-h-[560px] overflow-y-auto relative"
            >
              <div
                className="grid grid-cols-[56px_repeat(7,minmax(0,1fr))] relative"
                style={{ height: `${24 * HOUR_ROW_HEIGHT}px` }}
              >
                {/* Left Time Gutter */}
                <div className="relative border-e border-slate-200/80 dark:border-slate-800 select-none">
                  {HOURS_24.map((hr) => (
                    <div
                      key={hr}
                      style={{ height: `${HOUR_ROW_HEIGHT}px` }}
                      className="pr-2 text-right text-[10px] font-mono text-slate-400 -translate-y-1.5"
                    >
                      {hr > 0 ? `${String(hr).padStart(2, '0')}:00` : ''}
                    </div>
                  ))}
                </div>

                {/* 7 Day Columns */}
                {weekDays.map((dayDate) => {
                  const dk = toDateKey(dayDate);
                  const isToday = dk === todayKey;
                  const timedEvents = (eventsByDay.get(dk) || []).filter(
                    (ev) => !ev.allDay && ev.startIso.length > 10
                  );
                  const timedTasks = (tasksByDay.get(dk) || []).filter((tk) => Boolean(tk.dueTime));

                  return (
                    <div
                      key={dk}
                      className={`relative border-s border-slate-200/80 dark:border-slate-800 ${
                        dk === selectedDate ? 'bg-indigo-50/15 dark:bg-indigo-950/10' : ''
                      }`}
                    >
                      {/* Clickable Hour Slots */}
                      {HOURS_24.map((hr) => (
                        <div
                          key={hr}
                          onClick={() => {
                            setSelectedDate(dk);
                            const startH = String(hr).padStart(2, '0');
                            const endH = String(Math.min(23, hr + 1)).padStart(2, '0');
                            setNewEventStartTime(`${startH}:00`);
                            setNewEventEndTime(`${endH}:00`);
                          }}
                          style={{ height: `${HOUR_ROW_HEIGHT}px` }}
                          className="border-b border-slate-100 dark:border-slate-800/70 hover:bg-indigo-50/30 dark:hover:bg-indigo-950/20 cursor-pointer transition"
                        />
                      ))}

                      {/* Current Time Indicator Line on Today */}
                      {isToday && (
                        <div
                          style={{ top: `${(currentMinutesOfDay / 60) * HOUR_ROW_HEIGHT}px` }}
                          className="absolute inset-x-0 z-20 pointer-events-none flex items-center"
                        >
                          <span className="w-2 h-2 rounded-full bg-rose-500 -ms-1" />
                          <div className="flex-1 h-0.5 bg-rose-500" />
                        </div>
                      )}

                      {/* Timed Google Calendar Events */}
                      {timedEvents.map((ev, idx) => {
                        const { startMin, endMin } = getEventMinutesRange(ev);
                        const topPx = (startMin / 60) * HOUR_ROW_HEIGHT;
                        const heightPx = Math.max(24, ((endMin - startMin) / 60) * HOUR_ROW_HEIGHT);
                        const bg = ev.color || (ev.source === 'memory_hub_task' ? '#4f46e5' : '#059669');
                        const overlapOffset = (idx % 2) * 4;

                        return (
                          <button
                            key={ev.id}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedDate(dk);
                              setSelectedEvent(ev);
                            }}
                            style={{
                              top: `${topPx}px`,
                              height: `${heightPx}px`,
                              left: `${3 + overlapOffset}px`,
                              right: '3px',
                              backgroundColor: bg,
                            }}
                            className="absolute z-10 rounded-lg px-1.5 py-1 text-start text-white shadow-xs overflow-hidden hover:brightness-95 transition border border-white/20"
                            title={`${ev.title} (${formatEventTimeLabel(ev)})`}
                          >
                            <div
                              dir={detectTextDirection(ev.title)}
                              className="text-[11px] font-semibold leading-tight truncate"
                            >
                              {ev.title}
                            </div>
                            {heightPx >= 36 && (
                              <div className="text-[10px] opacity-85 font-mono truncate">
                                {formatEventTimeLabel(ev)}
                              </div>
                            )}
                          </button>
                        );
                      })}

                      {/* Timed Memory Hub Tasks (not already represented as a GCal event) */}
                      {timedTasks
                        .filter(
                          (tk) =>
                            !timedEvents.some((ev) => ev.linkedTaskId === tk.id)
                        )
                        .map((tk) => {
                          const [hh, mm] = (tk.dueTime || '09:00')
                            .split(':')
                            .map((n) => parseInt(n, 10) || 0);
                          const topPx = ((hh * 60 + mm) / 60) * HOUR_ROW_HEIGHT;
                          return (
                            <div
                              key={tk.id}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedDate(dk);
                              }}
                              style={{ top: `${topPx}px`, height: '26px', left: '3px', right: '3px' }}
                              className={`absolute z-10 rounded-md px-1.5 py-0.5 bg-indigo-600/90 text-white text-[10px] font-medium truncate shadow-2xs ${
                                tk.completed ? 'line-through opacity-55' : ''
                              }`}
                            >
                              ✓ {tk.dueTime} {tk.title}
                            </div>
                          );
                        })}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* Selected Day Agenda & Standalone Event Creator */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-4 shadow-2xs">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
            <div>
              <h3 className="font-bold text-sm text-slate-900 dark:text-white">
                Agenda for{' '}
                {parseDateKey(selectedDate).toLocaleDateString(undefined, {
                  weekday: 'long',
                  month: 'long',
                  day: 'numeric',
                  year: 'numeric',
                })}
              </h3>
              <p className="text-[11px] text-slate-500">
                {eventsForSelectedDate.length} calendar event
                {eventsForSelectedDate.length === 1 ? '' : 's'} &bull;{' '}
                {tasksForSelectedDate.length} task{tasksForSelectedDate.length === 1 ? '' : 's'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                dir={detectTextDirection(newEventTitle)}
                value={newEventTitle}
                onChange={(e) => setNewEventTitle(e.target.value)}
                onKeyDown={async (e) => {
                  if (e.key === 'Enter' && newEventTitle.trim() && !isCreatingEvent) {
                    setIsCreatingEvent(true);
                    const res = await createCalendarEvent({
                      title: newEventTitle.trim(),
                      date: selectedDate,
                      startTime: newEventStartTime,
                      endTime: newEventEndTime,
                      colorId: newEventColorId,
                    });
                    setIsCreatingEvent(false);
                    setNewEventTitle('');
                    if (!res.success && res.error) {
                      setCalendarSyncStatus({ success: false, message: res.error });
                    }
                  }
                }}
                placeholder="Add calendar event on this date..."
                className="px-3 py-1.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 min-w-[200px]"
              />
              <div className="inline-flex items-center gap-1 text-xs text-slate-500">
                <input
                  type="time"
                  value={newEventStartTime}
                  onChange={(e) => {
                    const nextStart = e.target.value;
                    setNewEventStartTime(nextStart);
                    if (nextStart && (!newEventEndTime || newEventEndTime <= nextStart)) {
                      const [hh, mm] = nextStart.split(':').map((n) => parseInt(n, 10) || 0);
                      const nextEnd = `${String(Math.min(23, hh + 1)).padStart(2, '0')}:${String(
                        mm
                      ).padStart(2, '0')}`;
                      setNewEventEndTime(nextEnd);
                    }
                  }}
                  title="Start time"
                  className="px-2 py-1.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono text-slate-800 dark:text-slate-100"
                />
                <span>–</span>
                <input
                  type="time"
                  value={newEventEndTime}
                  onChange={(e) => setNewEventEndTime(e.target.value)}
                  title="End time"
                  className="px-2 py-1.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono text-slate-800 dark:text-slate-100"
                />
              </div>

              {/* Event Color Picker */}
              <div
                className="inline-flex items-center gap-1 px-2 py-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                title="Event color"
              >
                {GOOGLE_CALENDAR_EVENT_COLORS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setNewEventColorId(c.id)}
                    style={{ backgroundColor: c.hex }}
                    className={`w-4 h-4 rounded-full transition ${
                      newEventColorId === c.id
                        ? 'ring-2 ring-offset-1 ring-slate-900 dark:ring-white dark:ring-offset-slate-800 scale-110'
                        : 'opacity-70 hover:opacity-100'
                    }`}
                    title={c.name}
                  />
                ))}
              </div>

              <button
                type="button"
                disabled={isCreatingEvent || !newEventTitle.trim()}
                onClick={async () => {
                  if (!newEventTitle.trim()) return;
                  setIsCreatingEvent(true);
                  const res = await createCalendarEvent({
                    title: newEventTitle.trim(),
                    date: selectedDate,
                    startTime: newEventStartTime,
                    endTime: newEventEndTime,
                    colorId: newEventColorId,
                  });
                  setIsCreatingEvent(false);
                  setNewEventTitle('');
                  if (!res.success && res.error) {
                    setCalendarSyncStatus({ success: false, message: res.error });
                  }
                }}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 transition disabled:opacity-40"
              >
                <Plus className="w-3.5 h-3.5" />
                {isCreatingEvent ? 'Adding...' : 'Add Event'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Events on Selected Day */}
            <div className="space-y-2">
              <h4 className="text-[11px] font-bold uppercase tracking-wider text-emerald-600">
                Google Calendar Events ({eventsForSelectedDate.length})
              </h4>
              {eventsForSelectedDate.length === 0 ? (
                <p className="text-xs text-slate-400">No Google Calendar events on this day.</p>
              ) : (
                eventsForSelectedDate.map((ev) => (
                  <button
                    key={ev.id}
                    type="button"
                    onClick={() => setSelectedEvent(ev)}
                    className="w-full text-start p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2 transition"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: ev.color || '#059669' }}
                      />
                      <div className="min-w-0">
                        <p
                          dir={detectTextDirection(ev.title)}
                          className="text-xs font-semibold text-slate-900 dark:text-white truncate"
                        >
                          {ev.title}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {formatEventTimeLabel(ev)}
                          {ev.calendarName ? ` • ${ev.calendarName}` : ''}
                        </p>
                      </div>
                    </div>
                    {ev.htmlLink && <ExternalLink className="w-3.5 h-3.5 text-slate-400 shrink-0" />}
                  </button>
                ))
              )}
            </div>

            {/* Tasks Due on Selected Day */}
            <div className="space-y-2">
              <h4 className="text-[11px] font-bold uppercase tracking-wider text-indigo-600">
                Tasks Due ({tasksForSelectedDate.length})
              </h4>
              {tasksForSelectedDate.length === 0 ? (
                <p className="text-xs text-slate-400">No tasks due on this day.</p>
              ) : (
                tasksForSelectedDate.map((tk) => (
                  <div
                    key={tk.id}
                    className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2"
                  >
                    <label className="flex items-center gap-2.5 cursor-pointer min-w-0">
                      <input
                        type="checkbox"
                        checked={tk.completed}
                        onChange={() => toggleTaskCompletion(tk.id)}
                        className="w-4 h-4 rounded text-indigo-600 shrink-0"
                      />
                      <span
                        dir={detectTextDirection(tk.title)}
                        className={`text-xs font-medium truncate ${
                          tk.completed ? 'line-through text-slate-400' : ''
                        }`}
                      >
                        {tk.title}
                      </span>
                    </label>
                    <div className="flex items-center gap-1.5 text-[11px] text-slate-500 shrink-0">
                      {tk.dueTime && <span className="font-mono">{tk.dueTime}</span>}
                      <button
                        type="button"
                        onClick={() => deleteTaskToTrash(tk.id)}
                        className="p-1 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition"
                        title="Delete task"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Event Detail Modal */}
        {selectedEvent && (
          <div
            onClick={() => setSelectedEvent(null)}
            className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="bg-white dark:bg-slate-900 rounded-2xl max-w-md w-full p-5 border border-slate-200 dark:border-slate-800 shadow-xl space-y-3"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <span
                    className="w-3.5 h-3.5 rounded-md mt-1 shrink-0"
                    style={{ backgroundColor: selectedEvent.color || '#059669' }}
                  />
                  <div className="min-w-0">
                    <h3
                      dir={detectTextDirection(selectedEvent.title)}
                      className="font-bold text-base text-slate-900 dark:text-white"
                    >
                      {selectedEvent.title}
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {parseDateKey(selectedEvent.startIso.slice(0, 10)).toLocaleDateString(
                        undefined,
                        { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' }
                      )}{' '}
                      &bull; {formatEventTimeLabel(selectedEvent)}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedEvent(null)}
                  className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {selectedEvent.calendarName && (
                <div className="text-xs text-slate-500 flex items-center gap-1.5">
                  <CalendarIcon className="w-3.5 h-3.5 text-slate-400" />
                  <span>{selectedEvent.calendarName}</span>
                </div>
              )}

              {selectedEvent.location && (
                <div className="text-xs text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span dir={detectTextDirection(selectedEvent.location)}>
                    {selectedEvent.location}
                  </span>
                </div>
              )}

              {selectedEvent.description && (
                <div
                  dir={detectTextDirection(selectedEvent.description)}
                  className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 text-xs text-slate-700 dark:text-slate-300 whitespace-pre-wrap max-h-48 overflow-y-auto"
                >
                  {selectedEvent.description}
                </div>
              )}

              <div className="pt-2 flex items-center justify-between gap-2">
                {selectedEvent.createdInApp ? (
                  <button
                    type="button"
                    onClick={async () => {
                      const evToDelete = selectedEvent;
                      setSelectedEvent(null);
                      const res = await deleteCalendarEvent(evToDelete.id);
                      if (!res.success && res.error) {
                        setCalendarSyncStatus({ success: false, message: res.error });
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 text-rose-700 dark:text-rose-300 text-xs font-semibold transition"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Delete Event
                  </button>
                ) : (
                  <span className="text-[11px] text-slate-400 inline-flex items-center gap-1">
                    <Lock className="w-3 h-3" /> External Google Calendar event
                  </span>
                )}

                <div className="flex items-center gap-2">
                  {selectedEvent.htmlLink && (
                    <a
                      href={selectedEvent.htmlLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition"
                    >
                      <ExternalLink className="w-3.5 h-3.5" /> Open in Google Calendar
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => setSelectedEvent(null)}
                    className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium"
                  >
                    Close
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ============================================================================
  // 2. CONNECTED FILTERED GMAIL VIEW (FR-9.1 - FR-9.4)
  // ============================================================================
  if (section === 'gmail') {
    const allowedEmails = state.gmailMessages.filter((em) =>
      isEmailAllowedByPolicy(
        em,
        state.settings.gmailAllowlist.allowedLabels,
        state.settings.gmailAllowlist.allowedSenders
      )
    );
    const dismissedCount = (state.settings.gmailAllowlist.dismissedGmailIds || []).length;

    const triggerGmailSync = async (override?: {
      allowedLabels?: string[];
      allowedSenders?: string[];
    }) => {
      if (!state.settings.googleAccount.connected || !state.settings.googleAccount.accessToken) {
        return;
      }
      setIsSyncingGmail(true);
      setGmailSyncStatus(null);
      const res = await syncGmailMessages(override);
      setIsSyncingGmail(false);
      if (res.availableLabels.length > 0) {
        setAvailableGmailLabels(res.availableLabels);
      }
      setGmailSyncStatus({
        success: res.success,
        message: res.success
          ? `Synced ${res.count} matching email${res.count === 1 ? '' : 's'} from Gmail.`
          : res.error || 'Failed to sync Gmail.',
      });
    };

    const handleAddAllowedLabel = (rawLabel: string) => {
      const cleaned = rawLabel.trim();
      if (!cleaned) return;
      if (
        state.settings.gmailAllowlist.allowedLabels.some(
          (l) => l.toLowerCase() === cleaned.toLowerCase()
        )
      ) {
        setNewAllowedLabel('');
        return;
      }
      const nextLabels = [...state.settings.gmailAllowlist.allowedLabels, cleaned];
      updateSettings({
        gmailAllowlist: {
          ...state.settings.gmailAllowlist,
          allowedLabels: nextLabels,
        },
      });
      setNewAllowedLabel('');
      triggerGmailSync({ allowedLabels: nextLabels });
    };

    const handleRemoveAllowedLabel = (lbl: string) => {
      const nextLabels = state.settings.gmailAllowlist.allowedLabels.filter((l) => l !== lbl);
      updateSettings({
        gmailAllowlist: {
          ...state.settings.gmailAllowlist,
          allowedLabels: nextLabels,
        },
      });
      triggerGmailSync({ allowedLabels: nextLabels });
    };

    const handleAddAllowedSender = () => {
      const cleaned = newAllowedSender.trim();
      if (!cleaned) return;
      if (
        state.settings.gmailAllowlist.allowedSenders.some(
          (s) => s.toLowerCase() === cleaned.toLowerCase()
        )
      ) {
        setNewAllowedSender('');
        return;
      }
      const nextSenders = [...state.settings.gmailAllowlist.allowedSenders, cleaned];
      updateSettings({
        gmailAllowlist: {
          ...state.settings.gmailAllowlist,
          allowedSenders: nextSenders,
        },
      });
      setNewAllowedSender('');
      triggerGmailSync({ allowedSenders: nextSenders });
    };

    const handleRemoveAllowedSender = (snd: string) => {
      const nextSenders = state.settings.gmailAllowlist.allowedSenders.filter((s) => s !== snd);
      updateSettings({
        gmailAllowlist: {
          ...state.settings.gmailAllowlist,
          allowedSenders: nextSenders,
        },
      });
      triggerGmailSync({ allowedSenders: nextSenders });
    };

    const suggestedLabels = availableGmailLabels.filter(
      (lbl) =>
        !state.settings.gmailAllowlist.allowedLabels.some(
          (existing) => existing.toLowerCase() === lbl.toLowerCase()
        )
    );

    return (
      <div className="space-y-5">
        {/* Privacy & Allowlist Control Panel */}
        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4 shadow-2xs">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Mail className="w-5 h-5 text-indigo-600" />
                Emails — Allowed Senders &amp; Labels
              </h2>
              <p className="text-xs text-slate-500 mt-1">
                Only fetches Gmail messages matching your allowed labels or sender addresses below (read-only access). Deleting an email removes it from this list without modifying your Gmail inbox.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-xs font-semibold border border-emerald-200 dark:border-emerald-800">
                <ShieldCheck className="w-4 h-4" />
                {allowedEmails.length} Email{allowedEmails.length === 1 ? '' : 's'}
              </span>

              {state.settings.googleAccount.connected ? (
                <button
                  type="button"
                  disabled={isSyncingGmail}
                  onClick={() => triggerGmailSync()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isSyncingGmail ? 'animate-spin' : ''}`} />
                  {isSyncingGmail ? 'Syncing Gmail...' : 'Sync Gmail'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setActiveNav('settings')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-xs font-semibold hover:bg-amber-100 transition"
                >
                  Connect Google Account in Settings
                </button>
              )}
            </div>
          </div>

          {gmailSyncStatus && (
            <div
              className={`px-3.5 py-2 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2 ${
                gmailSyncStatus.success
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                  : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
              }`}
            >
              <span>{gmailSyncStatus.message}</span>
              <div className="flex items-center gap-2">
                {!gmailSyncStatus.success &&
                  /401|expired|reconnect/i.test(gmailSyncStatus.message) && (
                    <button
                      type="button"
                      disabled={isReconnectingGoogle}
                      onClick={() => handleQuickReconnectGoogle('gmail')}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold transition disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`w-3 h-3 ${isReconnectingGoogle ? 'animate-spin' : ''}`}
                      />
                      {isReconnectingGoogle ? 'Reconnecting...' : 'Reconnect Google'}
                    </button>
                  )}
                <button
                  type="button"
                  onClick={() => setGmailSyncStatus(null)}
                  className="opacity-60 hover:opacity-100"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Allowlist Filter Controls (FR-9.2) */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div className="space-y-2">
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500">
                Allowed Gmail Labels
              </label>
              <div className="flex flex-wrap gap-1.5">
                {state.settings.gmailAllowlist.allowedLabels.length === 0 ? (
                  <span className="text-[11px] text-slate-400">No labels added yet.</span>
                ) : (
                  state.settings.gmailAllowlist.allowedLabels.map((lbl) => (
                    <span
                      key={lbl}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 font-medium"
                    >
                      🏷️ {lbl}
                      <button
                        type="button"
                        onClick={() => handleRemoveAllowedLabel(lbl)}
                        className="ms-1 text-indigo-400 hover:text-rose-500"
                        title={`Remove label "${lbl}"`}
                      >
                        ×
                      </button>
                    </span>
                  ))
                )}
              </div>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={newAllowedLabel}
                  onChange={(e) => setNewAllowedLabel(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleAddAllowedLabel(newAllowedLabel);
                  }}
                  placeholder="Add Gmail label (e.g. INBOX, Work, MemoryHub)..."
                  className="flex-1 px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                />
                <button
                  type="button"
                  onClick={() => handleAddAllowedLabel(newAllowedLabel)}
                  className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium transition"
                >
                  Add Label
                </button>
              </div>
              {suggestedLabels.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                  <span className="text-[10px] text-slate-400 me-1">Your Gmail labels:</span>
                  {suggestedLabels.slice(0, 8).map((lbl) => (
                    <button
                      key={lbl}
                      type="button"
                      onClick={() => handleAddAllowedLabel(lbl)}
                      className="px-2 py-0.5 rounded-full text-[10px] border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 hover:border-indigo-300 transition"
                    >
                      + {lbl}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500">
                Allowed Senders / Domains
              </label>
              <div className="flex flex-wrap gap-1.5">
                {state.settings.gmailAllowlist.allowedSenders.length === 0 ? (
                  <span className="text-[11px] text-slate-400">No senders added yet.</span>
                ) : (
                  state.settings.gmailAllowlist.allowedSenders.map((snd) => (
                    <span
                      key={snd}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs bg-violet-50 dark:bg-violet-950 text-violet-700 dark:text-violet-300 font-medium"
                    >
                      ✉️ {snd}
                      <button
                        type="button"
                        onClick={() => handleRemoveAllowedSender(snd)}
                        className="ms-1 text-violet-400 hover:text-rose-500"
                        title={`Remove sender "${snd}"`}
                      >
                        ×
                      </button>
                    </span>
                  ))
                )}
              </div>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={newAllowedSender}
                  onChange={(e) => setNewAllowedSender(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleAddAllowedSender();
                  }}
                  placeholder="Add sender email or *@domain.com..."
                  className="flex-1 px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                />
                <button
                  type="button"
                  onClick={handleAddAllowedSender}
                  className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium transition"
                >
                  Add Sender
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Allowed Emails List with Delete & One-Click Task Extraction */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Matching Emails ({allowedEmails.length})
              </h3>
              {dismissedCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    restoreDismissedGmailMessages();
                    setTimeout(() => triggerGmailSync(), 50);
                  }}
                  className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-indigo-600 dark:hover:text-indigo-400 transition"
                >
                  <RotateCcw className="w-3 h-3" />
                  Restore {dismissedCount} deleted
                </button>
              )}
            </div>

            <div className="flex items-center gap-2 text-xs">
              <span className="text-slate-500">Extract tasks into:</span>
              <select
                value={targetExtractProjectId}
                onChange={(e) => setTargetExtractProjectId(e.target.value)}
                className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                {state.projects
                  .filter((p) => !p.isDeleted)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.icon} {p.name}
                    </option>
                  ))}
              </select>
            </div>
          </div>

          {allowedEmails.length === 0 ? (
            <div className="p-10 rounded-2xl bg-white dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-700 text-center space-y-2">
              <Mail className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">
                {isSyncingGmail
                  ? 'Fetching matching emails from Gmail...'
                  : 'No emails match your allowed labels or senders yet.'}
              </p>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Add a Gmail label (like <code className="font-mono">INBOX</code> or a custom label) or sender email above, then click <strong>Sync Gmail</strong>.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {allowedEmails.map((email) => {
                const isExpanded = Boolean(expandedEmailIds[email.id]);
                const justExtracted = extractedToastId === email.id;

                return (
                  <div
                    key={email.id}
                    className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2.5 shadow-2xs"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedEmailIds((prev) => ({
                            ...prev,
                            [email.id]: !prev[email.id],
                          }))
                        }
                        className="text-start flex-1 min-w-[220px] group"
                      >
                        <div className="flex items-center gap-2">
                          <h4
                            dir={detectTextDirection(email.subject)}
                            className="font-bold text-sm text-slate-900 dark:text-white group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition"
                          >
                            {email.subject}
                          </h4>
                          {isExpanded ? (
                            <ChevronUp className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          )}
                        </div>
                        <p className="text-xs text-slate-500 mt-0.5">
                          From: <strong>{email.fromName}</strong> &lt;{email.fromEmail}&gt; &bull;{' '}
                          {new Date(email.receivedAt).toLocaleString()}
                        </p>
                      </button>

                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        {email.labels.slice(0, 3).map((lbl) => (
                          <span
                            key={lbl}
                            className="px-2 py-0.5 rounded-full text-[10px] bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 font-medium"
                          >
                            {lbl}
                          </span>
                        ))}

                        {email.gmailWebUrl && (
                          <a
                            href={email.gmailWebUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="p-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-indigo-600 hover:bg-slate-50 dark:hover:bg-slate-800 transition"
                            title="Open in Gmail"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        )}

                        <button
                          type="button"
                          onClick={() => {
                            extractTaskFromGmailMessage(email.id, targetExtractProjectId);
                            setExtractedToastId(email.id);
                            window.setTimeout(() => setExtractedToastId(null), 2000);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition"
                        >
                          {justExtracted ? (
                            <>
                              <Check className="w-3.5 h-3.5" /> Task Added
                            </>
                          ) : (
                            <>
                              <Sparkles className="w-3.5 h-3.5" /> Extract Task
                            </>
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => deleteGmailMessage(email.id)}
                          className="p-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-400 hover:text-rose-600 hover:border-rose-300 dark:hover:border-rose-800 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition"
                          title="Delete email from this list"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {isExpanded ? (
                      <div
                        dir={detectTextDirection(email.bodyText)}
                        className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 text-xs text-slate-700 dark:text-slate-200 whitespace-pre-wrap leading-relaxed max-h-96 overflow-y-auto"
                      >
                        {email.bodyText || email.snippet}
                      </div>
                    ) : (
                      <p
                        dir={detectTextDirection(email.snippet || email.bodyText)}
                        className="text-xs text-slate-500 dark:text-slate-400 line-clamp-2"
                      >
                        {email.snippet || email.bodyText}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  }

  // ============================================================================
  // 3. AUTOMATED ROUTINES & MULTI-DEVICE CLAIM LOCK VIEW (FR-10.1 - FR-10.7)
  // ============================================================================
  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <RefreshCw className="w-5 h-5 text-indigo-600" />
            {t.nav.routines} — Multi-Device Claim Lock & Late-Run Recovery (FR-10.1–FR-10.7)
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            Routines run on your active Windows or Android device. Before running, the device writes a slot claim to Firestore (`routineClaims`) so a routine never runs twice across your PC and phone (FR-10.4). Any edits go straight to the Review Inbox (FR-10.6).
          </p>
        </div>

        <button
          onClick={() => setShowNewRoutineModal(true)}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-xs transition"
        >
          <Plus className="w-4 h-4" /> New Routine
        </button>
      </div>

      {/* Routines Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {state.routines.map((rt) => {
          const proj = state.projects.find((p) => p.id === rt.targetProjectId);
          return (
            <div
              key={rt.id}
              className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4 shadow-2xs"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <h3
                      dir={detectTextDirection(rt.name)}
                      className="font-bold text-base text-slate-900 dark:text-white"
                    >
                      ⚡ {rt.name}
                    </h3>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        rt.enabled
                          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                          : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      {rt.enabled ? 'ENABLED' : 'PAUSED'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Target Project: {proj ? `${proj.icon} ${proj.name}` : 'Global'} • Schedule:{' '}
                    <span className="font-mono font-semibold">{rt.scheduleTime}</span> (
                    {rt.scheduleFrequency})
                  </p>
                </div>

                <div className="flex items-center gap-1">
                  <button
                    onClick={() => updateRoutine(rt.id, { enabled: !rt.enabled })}
                    className="px-2.5 py-1 rounded-lg text-xs border border-slate-200 dark:border-slate-700"
                  >
                    {rt.enabled ? 'Pause' : 'Enable'}
                  </button>
                  <button
                    onClick={() => deleteRoutine(rt.id)}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <p
                dir={detectTextDirection(rt.instruction)}
                className="text-xs text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/60 p-3 rounded-xl leading-relaxed"
              >
                {rt.instruction}
              </p>

              {/* Interactive Execution & Multi-Device Claim Testing Controls */}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  onClick={() => executeRoutineNow(rt.id, 0)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition"
                >
                  <Play className="w-3.5 h-3.5" /> Run Now
                </button>
                <button
                  onClick={() => executeRoutineNow(rt.id, 47)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50/70 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 text-xs font-medium hover:bg-amber-100 transition"
                  title="FR-10.5: Simulate device coming online 47m after scheduled time"
                >
                  <Clock className="w-3.5 h-3.5" /> Simulate Late Run (+47m)
                </button>
                <button
                  onClick={() =>
                    executeRoutineNow(rt.id, 0, 'Pixel 9 Pro (Android Companion)')
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                  title="FR-10.4: Test multi-device claim lock when a second device attempts the same slot"
                >
                  <Smartphone className="w-3.5 h-3.5" /> Test 2nd Device Lock
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Routine Execution Log & Multi-Device Slot Claims Table (FR-10.4, FR-10.5, FR-10.7) */}
      <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
          Routine Run History & Multi-Device Claim Log (FR-10.7)
        </h3>

        <div className="space-y-2.5">
          {state.routineLogs.map((log) => (
            <div
              key={log.id}
              className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80 flex flex-wrap items-center justify-between gap-3"
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-sm text-slate-900 dark:text-white">
                    {log.routineName}
                  </span>
                  {log.status === 'success' ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 font-semibold">
                      <CheckCircle2 className="w-3 h-3" /> Executed
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-indigo-100 dark:bg-indigo-950 text-indigo-800 dark:text-indigo-300 font-semibold">
                      <ShieldCheck className="w-3 h-3" /> Skipped (Already Claimed by Other Device)
                    </span>
                  )}

                  {log.wasLate && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-amber-100 text-amber-800 font-semibold">
                      <AlertTriangle className="w-3 h-3" /> Ran Late (+{log.lateByMinutes}m after offline)
                    </span>
                  )}
                </div>

                <p className="text-xs text-slate-600 dark:text-slate-300">
                  {log.actionsSummary}
                </p>
              </div>

              <div className="text-right text-[11px] text-slate-500 space-y-0.5">
                <div className="inline-flex items-center gap-1 font-medium text-slate-700 dark:text-slate-300">
                  <Laptop className="w-3.5 h-3.5" /> {log.deviceName}
                </div>
                <div>{new Date(log.executedAt).toLocaleString()}</div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Create New Routine Modal */}
      {showNewRoutineModal && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-lg w-full p-6 border border-slate-200 dark:border-slate-800 shadow-xl space-y-4">
            <h3 className="font-bold text-base">Create Automated Routine (FR-10.1)</h3>
            <input
              type="text"
              dir={detectTextDirection(routineName)}
              value={routineName}
              onChange={(e) => setRoutineName(e.target.value)}
              placeholder="Routine Name (e.g., Morning Action Digest / סיכום בוקר)..."
              className="w-full px-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
            />
            <textarea
              dir={detectTextDirection(routineInstruction)}
              value={routineInstruction}
              onChange={(e) => setRoutineInstruction(e.target.value)}
              rows={3}
              placeholder="Instruction for the AI Agent (e.g., Check allowed Gmail messages, create follow-up tasks, and propose updates to the project roadmap page)..."
              className="w-full px-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
            />
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block text-slate-500 mb-1">Trigger Type (FR-10.2)</label>
                <select
                  value={routineTrigger}
                  onChange={(e) => setRoutineTrigger(e.target.value as any)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                >
                  <option value="schedule">Daily / Weekly Schedule</option>
                  <option value="email_event">Matching Allowed Gmail</option>
                  <option value="both">Both Schedule & Email</option>
                </select>
              </div>
              <div>
                <label className="block text-slate-500 mb-1">Scheduled Time</label>
                <input
                  type="time"
                  value={routineTime}
                  onChange={(e) => setRoutineTime(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setShowNewRoutineModal(false)}
                className="px-4 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  if (!routineName.trim()) return;
                  createRoutine({
                    name: routineName.trim(),
                    instruction:
                      routineInstruction.trim() ||
                      'Summarize new items and propose updates to Review Inbox.',
                    targetProjectId: routineProjectId,
                    enabled: true,
                    triggerType: routineTrigger,
                    scheduleTime: routineTime,
                    scheduleFrequency: 'daily',
                  });
                  setRoutineName('');
                  setRoutineInstruction('');
                  setShowNewRoutineModal(false);
                }}
                className="px-4 py-2 text-xs font-semibold rounded-xl bg-indigo-600 text-white"
              >
                Save Routine
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
