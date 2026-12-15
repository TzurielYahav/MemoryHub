import React, { useEffect, useMemo, useState } from 'react';
import {
  Bell,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  Clock,
  ExternalLink,
  FolderInput,
  Paperclip,
  Plus,
  RefreshCw,
  Repeat,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Trash2,
  Mic,
  Mail,
  Bot,
  X,
  PanelLeftOpen,
} from 'lucide-react';
import { PriorityLevel, RecurrenceRule, Task } from '../types/domain';
import { useWorkspace } from '../context/WorkspaceContext';
import { detectTextDirection, useTranslations } from '../i18n/translations';

interface TaskManagerViewProps {
  projectId?: string | null;
  folderId?: string | null;
  isGlobalView?: boolean;
  isMainSidebarCollapsed?: boolean;
  onShowMainSidebar?: () => void;
}

export const TaskManagerView: React.FC<TaskManagerViewProps> = ({
  projectId = null,
  folderId = null,
  isGlobalView = false,
  isMainSidebarCollapsed,
  onShowMainSidebar,
}) => {
  const {
    state,
    createTask,
    toggleTaskCompletion,
    deleteTaskToTrash,
    createTag,
    deleteTag,
    uploadWorkspaceFile,
    moveItemToLocation,
    navigateToItem,
    focusedTaskId,
    setFocusedTaskId,
    connectAndSyncFirestore,
    setActiveNav,
  } = useWorkspace();
  const t = useTranslations(state.settings.language);

  // Filters & sorting (FR-2.6, FR-2.7)
  const [viewBucket, setViewBucket] = useState<'all' | 'today' | 'upcoming' | 'overdue' | 'completed'>('all');
  const [priorityFilter, setPriorityFilter] = useState<PriorityLevel | 'all'>('all');
  const [projectFilter, setProjectFilter] = useState<string>('all');
  const [tagFilter, setTagFilter] = useState<string>('all');
  const [sortBy, setSortBy] = useState<'dueDate' | 'priority' | 'createdAt'>('dueDate');
  const [showFilters, setShowFilters] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true
  );
  const [isComposerOpen, setIsComposerOpen] = useState(false);
  const [isSyncingFirebase, setIsSyncingFirebase] = useState(false);

  const handleSyncFirebase = async () => {
    const cfg = state.settings.firebaseConfig;
    if (!cfg.projectId?.trim() || !cfg.apiKey?.trim()) {
      setActiveNav('settings');
      return;
    }
    setIsSyncingFirebase(true);
    try {
      await connectAndSyncFirestore();
    } finally {
      setIsSyncingFirebase(false);
    }
  };

  const activeFilterCount =
    (projectFilter !== 'all' ? 1 : 0) +
    (priorityFilter !== 'all' ? 1 : 0) +
    (tagFilter !== 'all' ? 1 : 0);

  // New task creation state
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [dueDate, setDueDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [dueTime, setDueTime] = useState('');
  const [priority, setPriority] = useState<PriorityLevel>('medium');
  const [reminderMinutes, setReminderMinutes] = useState<number | null>(null);
  const [recurrenceFreq, setRecurrenceFreq] = useState<RecurrenceRule['frequency']>('none');
  const [customIntervalDays, setCustomIntervalDays] = useState<number>(3);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [targetProjectForNew, setTargetProjectForNew] = useState<string>(
    projectId || ''
  );

  // New tag creation inline & right-click context menu to delete tags
  const [showNewTagForm, setShowNewTagForm] = useState(false);
  const [newTagName, setNewTagName] = useState('');
  const [newTagColor, setNewTagColor] = useState('#6366F1');
  const [tagContextMenu, setTagContextMenu] = useState<{
    tagId: string;
    tagName: string;
    x: number;
    y: number;
  } | null>(null);

  // Expanded task details (supports expanding multiple tasks independently) & inline move selector
  const [expandedTaskIds, setExpandedTaskIds] = useState<Record<string, boolean>>({});
  const [movingTaskId, setMovingTaskId] = useState<string | null>(null);

  // Auto-expand and scroll to a task opened directly from the Android home-screen widget
  useEffect(() => {
    if (!focusedTaskId) return;
    const target = state.tasks.find((task) => task.id === focusedTaskId && !task.isDeleted);
    if (target) {
      setViewBucket(target.completed ? 'completed' : 'all');
      setProjectFilter('all');
      setPriorityFilter('all');
      setTagFilter('all');
      setExpandedTaskIds((prev) => ({ ...prev, [focusedTaskId]: true }));
      window.setTimeout(() => {
        const el = document.querySelector(`[data-task-id="${focusedTaskId}"]`);
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 80);
    }
    setFocusedTaskId(null);
  }, [focusedTaskId, state.tasks, setFocusedTaskId]);

  useEffect(() => {
    if (!tagContextMenu) return;
    const closeMenu = () => setTagContextMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTagContextMenu(null);
    };
    window.addEventListener('click', closeMenu);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('click', closeMenu);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [tagContextMenu]);

  const handleOpenTagContextMenu = (
    e: React.MouseEvent,
    tagId: string,
    tagName: string
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setTagContextMenu({
      tagId,
      tagName,
      x: e.clientX,
      y: e.clientY,
    });
  };

  const handleConfirmDeleteTag = (tagId: string) => {
    deleteTag(tagId);
    setSelectedTags((prev) => prev.filter((id) => id !== tagId));
    if (tagFilter === tagId) setTagFilter('all');
    setTagContextMenu(null);
  };

  const toggleTaskExpanded = (taskId: string) => {
    setExpandedTaskIds((prev) => ({ ...prev, [taskId]: !prev[taskId] }));
  };

  const todayStr = new Date().toISOString().slice(0, 10);

  const filteredTasks = useMemo(() => {
    const priorityRank: Record<PriorityLevel, number> = {
      high: 3,
      medium: 2,
      low: 1,
      none: 0,
    };

    return state.tasks
      .filter((task) => {
        if (task.isDeleted) return false;
        if (!isGlobalView && projectId && task.projectId !== projectId) return false;
        if (!isGlobalView && folderId && task.folderId !== folderId) return false;
        if (isGlobalView && projectFilter === 'none' && task.projectId) return false;
        if (isGlobalView && projectFilter !== 'all' && projectFilter !== 'none' && task.projectId !== projectFilter) return false;
        if (priorityFilter !== 'all' && task.priority !== priorityFilter) return false;
        if (tagFilter !== 'all' && !task.tagIds.includes(tagFilter)) return false;

        if (viewBucket === 'completed') return task.completed;
        if (viewBucket === 'today') return !task.completed && task.dueDate === todayStr;
        if (viewBucket === 'overdue')
          return !task.completed && !!task.dueDate && task.dueDate < todayStr;
        if (viewBucket === 'upcoming')
          return !task.completed && !!task.dueDate && task.dueDate > todayStr;
        return true;
      })
      .sort((a, b) => {
        if (a.completed !== b.completed) return a.completed ? 1 : -1;
        if (sortBy === 'priority') {
          return priorityRank[b.priority] - priorityRank[a.priority];
        }
        if (sortBy === 'dueDate') {
          const da = a.dueDate || '9999-12-31';
          const db = b.dueDate || '9999-12-31';
          return da.localeCompare(db);
        }
        return b.createdAt.localeCompare(a.createdAt);
      });
  }, [
    state.tasks,
    isGlobalView,
    projectId,
    folderId,
    projectFilter,
    priorityFilter,
    tagFilter,
    viewBucket,
    sortBy,
    todayStr,
  ]);

  const handleAddTask = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    const effectiveProjectId = projectId || targetProjectForNew;

    if (reminderMinutes !== null && 'Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }

    createTask({
      projectId: effectiveProjectId,
      folderId: null,
      title,
      description,
      dueDate: dueDate || undefined,
      dueTime: dueTime || undefined,
      priority,
      reminderMinutesBefore: reminderMinutes,
      recurrence: {
        frequency: recurrenceFreq,
        intervalDays: recurrenceFreq === 'custom' ? customIntervalDays : undefined,
      },
      tagIds: selectedTags,
    });

    setTitle('');
    setDescription('');
    setIsComposerOpen(false);
  };

  const handleCreateNewTag = () => {
    if (!newTagName.trim()) return;
    const created = createTag(newTagName, newTagColor);
    setSelectedTags((prev) => [...prev, created.id]);
    setNewTagName('');
    setShowNewTagForm(false);
  };

  const handleAttachFileToTask = async (task: Task, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await uploadWorkspaceFile(file, task.projectId, task.folderId, task.id);
    e.target.value = '';
  };

  const priorityBadge = (p: PriorityLevel) => {
    switch (p) {
      case 'high':
        return 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300 border-rose-200 dark:border-rose-800';
      case 'medium':
        return 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300 border-amber-200 dark:border-amber-800';
      case 'low':
        return 'bg-sky-100 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300 border-sky-200 dark:border-sky-800';
      default:
        return 'bg-gray-100 text-gray-600 dark:bg-neutral-800 dark:text-gray-400 border-gray-200 dark:border-neutral-700';
    }
  };

  const isHe = state.settings.language === 'he';

  const filterBarContent = (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-1.5 flex-nowrap">
        {isGlobalView && isMainSidebarCollapsed && onShowMainSidebar && (
          <button
            type="button"
            onClick={onShowMainSidebar}
            className="hidden md:inline-flex p-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition shrink-0"
            title="Show Main Navigation Sidebar"
          >
            <PanelLeftOpen className="w-4 h-4 text-indigo-600" />
          </button>
        )}

        <div className="flex items-center gap-1 sm:gap-1.5 flex-nowrap overflow-x-auto no-scrollbar min-w-0 flex-1">
          {(
            [
              { id: 'all', label: t.tasks.all, shortLabel: isHe ? 'הכל' : 'All' },
              { id: 'today', label: t.tasks.today, shortLabel: t.tasks.today },
              { id: 'upcoming', label: t.tasks.upcoming, shortLabel: t.tasks.upcoming },
              { id: 'overdue', label: t.tasks.overdue, shortLabel: t.tasks.overdue },
              { id: 'completed', label: t.tasks.completed, shortLabel: isHe ? 'הושלמו' : 'Done' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              onClick={() => setViewBucket(tab.id)}
              className={`px-2 py-1.5 sm:px-3 rounded-lg text-[11px] sm:text-xs font-medium whitespace-nowrap shrink-0 transition ${
                viewBucket === tab.id
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200/80 dark:hover:bg-slate-700'
              }`}
            >
              <span className="sm:hidden">{tab.shortLabel}</span>
              <span className="hidden sm:inline">{tab.label}</span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isGlobalView && (
            <button
              type="button"
              onClick={handleSyncFirebase}
              disabled={isSyncingFirebase}
              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 transition disabled:opacity-50 shrink-0"
              title={
                isSyncingFirebase
                  ? 'Syncing with Firebase...'
                  : state.settings.firebaseConfig.projectId
                  ? state.usageStats.lastSyncedAt
                    ? `Sync with Firebase (Last sync: ${new Date(
                        state.usageStats.lastSyncedAt
                      ).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`
                    : 'Sync with Firebase'
                  : 'Connect Firebase in Settings'
              }
              aria-label="Sync with Firebase"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${isSyncingFirebase ? 'animate-spin' : ''}`}
              />
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowFilters((v) => !v)}
            className={`inline-flex items-center gap-1 sm:gap-1.5 px-2 py-1.5 sm:px-2.5 rounded-lg text-[11px] sm:text-xs font-medium border whitespace-nowrap shrink-0 transition ${
              showFilters || activeFilterCount > 0
                ? 'border-indigo-300 dark:border-indigo-700 bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300'
                : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
            title={showFilters ? 'Hide filters' : 'Show filters'}
          >
            <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline">Filters</span>
            {activeFilterCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-indigo-600 text-white text-[10px] font-bold">
                {activeFilterCount}
              </span>
            )}
            {showFilters ? (
              <ChevronUp className="w-3.5 h-3.5 shrink-0 hidden sm:inline" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 shrink-0 hidden sm:inline" />
            )}
          </button>
        </div>
      </div>

      {/* Collapsible Sort & Filter Controls */}
      {showFilters && (
        <div className="flex flex-wrap items-center gap-2 text-xs pt-0.5">
          {isGlobalView && (
            <select
              value={projectFilter}
              onChange={(e) => setProjectFilter(e.target.value)}
              className="max-w-full min-w-0 rounded-lg border border-notion-border dark:border-notion-darkBorder bg-white dark:bg-notion-darkCard px-2.5 py-1.5"
            >
              <option value="all">All Projects</option>
              <option value="none">No Project</option>
              {state.projects
                .filter((p) => !p.isDeleted)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </select>
          )}

          <select
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value as PriorityLevel | 'all')}
            className="rounded-lg border border-notion-border dark:border-notion-darkBorder bg-white dark:bg-notion-darkCard px-2.5 py-1.5"
          >
            <option value="all">All Priorities</option>
            <option value="high">High Priority</option>
            <option value="medium">Medium Priority</option>
            <option value="low">Low Priority</option>
            <option value="none">No Priority</option>
          </select>

          <select
            value={tagFilter}
            onChange={(e) => setTagFilter(e.target.value)}
            className="rounded-lg border border-notion-border dark:border-notion-darkBorder bg-white dark:bg-notion-darkCard px-2.5 py-1.5"
          >
            <option value="all">All Tags</option>
            {state.tags.map((tg) => (
              <option key={tg.id} value={tg.id}>
                {tg.name}
              </option>
            ))}
          </select>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as 'dueDate' | 'priority' | 'createdAt')}
            className="rounded-lg border border-notion-border dark:border-notion-darkBorder bg-white dark:bg-notion-darkCard px-2.5 py-1.5"
          >
            <option value="dueDate">Sort: Due Date</option>
            <option value="priority">Sort: Priority</option>
            <option value="createdAt">Sort: Newest</option>
          </select>
        </div>
      )}
    </div>
  );

  return (
    <div className={isGlobalView ? 'flex flex-col w-full h-full' : 'space-y-5'}>
      {/* Global / Bucket Filter Tabs & Collapsible Filter Controls */}
      {isGlobalView ? (
        <header className="pt-safe md:pt-0 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 shrink-0 sticky top-0 z-20">
          <div className="max-w-6xl mx-auto px-3.5 sm:px-6 py-2.5 sm:py-3">
            {filterBarContent}
          </div>
        </header>
      ) : (
        <div className="border-b border-notion-border dark:border-notion-darkBorder pb-3">
          {filterBarContent}
        </div>
      )}

      <div className={isGlobalView ? 'flex-1 min-h-0 overflow-y-auto p-3.5 sm:p-6' : ''}>
        <div className={isGlobalView ? 'max-w-6xl mx-auto space-y-4 sm:space-y-5' : 'space-y-5'}>

      {/* Collapsible Task Composer (only expands options when clicking to add a task) */}
      {!isComposerOpen ? (
        <button
          type="button"
          onClick={() => setIsComposerOpen(true)}
          className="w-full flex items-center gap-2 px-4 py-2.5 rounded-xl border border-dashed border-notion-border dark:border-notion-darkBorder bg-white dark:bg-notion-darkCard hover:border-indigo-400 dark:hover:border-indigo-600 text-sm text-notion-muted hover:text-indigo-600 dark:hover:text-indigo-400 transition shadow-2xs"
        >
          <Plus className="w-4 h-4 text-indigo-600" />
          <span>{t.tasks.addTask}</span>
        </button>
      ) : (
      <form
        onSubmit={handleAddTask}
        className="rounded-xl border border-notion-border dark:border-notion-darkBorder bg-white dark:bg-notion-darkCard p-3.5 sm:p-4 shadow-sm space-y-3 overflow-hidden"
      >
        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            autoFocus
            dir={detectTextDirection(title, state.settings.language === 'he' ? 'rtl' : 'ltr')}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t.tasks.addTask}
            className="flex-1 min-w-0 rounded-lg border border-notion-border dark:border-notion-darkBorder bg-notion-sidebar/50 dark:bg-notion-darkBg px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
          <div className="flex items-center gap-2">
            <button
              type="submit"
              className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium shadow-sm transition"
            >
              <Plus className="w-4 h-4" />
              Add Task
            </button>
            <button
              type="button"
              onClick={() => setIsComposerOpen(false)}
              className="p-2 rounded-lg border border-notion-border dark:border-notion-darkBorder text-notion-muted hover:text-notion-text dark:hover:text-notion-darkText transition"
              title="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <input
          type="text"
          dir={detectTextDirection(description, state.settings.language === 'he' ? 'rtl' : 'ltr')}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Optional description or context notes..."
          className="w-full rounded-lg border border-notion-border/70 dark:border-notion-darkBorder bg-transparent px-3 py-1.5 text-xs text-notion-muted dark:text-notion-darkMuted focus:outline-none focus:ring-1 focus:ring-indigo-500"
        />

        <div className="flex flex-wrap items-center gap-2 pt-1 text-xs min-w-0">
          {isGlobalView && (
            <label className="flex items-center gap-1.5 w-full sm:w-auto min-w-0 max-w-full bg-notion-sidebar dark:bg-notion-darkBg px-2.5 py-1.5 rounded-lg border border-notion-border dark:border-notion-darkBorder">
              <span className="text-notion-muted shrink-0">Project:</span>
              <select
                value={targetProjectForNew}
                onChange={(e) => setTargetProjectForNew(e.target.value)}
                className="bg-transparent font-medium focus:outline-none min-w-0 flex-1 max-w-full truncate"
              >
                <option value="" className="dark:bg-notion-darkCard">
                  No Project
                </option>
                {state.projects
                  .filter((p) => !p.isDeleted)
                  .map((p) => (
                    <option key={p.id} value={p.id} className="dark:bg-notion-darkCard">
                      {p.name}
                    </option>
                  ))}
              </select>
            </label>
          )}

          {/* Due Date & Time */}
          <label className="flex items-center gap-1.5 min-w-0 max-w-full bg-notion-sidebar dark:bg-notion-darkBg px-2.5 py-1.5 rounded-lg border border-notion-border dark:border-notion-darkBorder">
            <Calendar className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
            <input
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="bg-transparent focus:outline-none min-w-0"
            />
          </label>

          <label className="flex items-center gap-1.5 min-w-0 max-w-full bg-notion-sidebar dark:bg-notion-darkBg px-2.5 py-1.5 rounded-lg border border-notion-border dark:border-notion-darkBorder">
            <Clock className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
            <input
              type="time"
              value={dueTime}
              onChange={(e) => setDueTime(e.target.value)}
              className="bg-transparent focus:outline-none min-w-0"
            />
          </label>

          {/* Priority */}
          <label className="flex items-center gap-1.5 min-w-0 max-w-full bg-notion-sidebar dark:bg-notion-darkBg px-2.5 py-1.5 rounded-lg border border-notion-border dark:border-notion-darkBorder">
            <span className="text-notion-muted shrink-0">{t.tasks.priority}:</span>
            <select
              value={priority}
              onChange={(e) => setPriority(e.target.value as PriorityLevel)}
              className="bg-transparent font-medium focus:outline-none min-w-0"
            >
              <option value="none" className="dark:bg-notion-darkCard">{t.tasks.priorityNone}</option>
              <option value="low" className="dark:bg-notion-darkCard">{t.tasks.priorityLow}</option>
              <option value="medium" className="dark:bg-notion-darkCard">{t.tasks.priorityMedium}</option>
              <option value="high" className="dark:bg-notion-darkCard">{t.tasks.priorityHigh}</option>
            </select>
          </label>

          {/* Reminder */}
          <label className="flex items-center gap-1.5 min-w-0 max-w-full bg-notion-sidebar dark:bg-notion-darkBg px-2.5 py-1.5 rounded-lg border border-notion-border dark:border-notion-darkBorder">
            <Bell className="w-3.5 h-3.5 text-amber-500 shrink-0" />
            <select
              value={reminderMinutes === null ? 'none' : String(reminderMinutes)}
              onChange={(e) =>
                setReminderMinutes(e.target.value === 'none' ? null : Number(e.target.value))
              }
              className="bg-transparent focus:outline-none min-w-0"
            >
              <option value="none" className="dark:bg-notion-darkCard">No Reminder</option>
              <option value="0" className="dark:bg-notion-darkCard">At due time</option>
              <option value="15" className="dark:bg-notion-darkCard">15 min before</option>
              <option value="30" className="dark:bg-notion-darkCard">30 min before</option>
              <option value="60" className="dark:bg-notion-darkCard">1 hour before</option>
              <option value="1440" className="dark:bg-notion-darkCard">1 day before</option>
            </select>
          </label>

          {/* Recurrence */}
          <label className="flex items-center gap-1.5 min-w-0 max-w-full bg-notion-sidebar dark:bg-notion-darkBg px-2.5 py-1.5 rounded-lg border border-notion-border dark:border-notion-darkBorder">
            <Repeat className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
            <select
              value={recurrenceFreq}
              onChange={(e) =>
                setRecurrenceFreq(e.target.value as RecurrenceRule['frequency'])
              }
              className="bg-transparent focus:outline-none min-w-0"
            >
              <option value="none" className="dark:bg-notion-darkCard">{t.tasks.repeatNone}</option>
              <option value="daily" className="dark:bg-notion-darkCard">{t.tasks.repeatDaily}</option>
              <option value="weekly" className="dark:bg-notion-darkCard">{t.tasks.repeatWeekly}</option>
              <option value="monthly" className="dark:bg-notion-darkCard">{t.tasks.repeatMonthly}</option>
              <option value="custom" className="dark:bg-notion-darkCard">{t.tasks.repeatCustom}</option>
            </select>
            {recurrenceFreq === 'custom' && (
              <span className="inline-flex items-center gap-1 ps-1 border-s border-notion-border dark:border-notion-darkBorder">
                <span className="text-notion-muted">Every</span>
                <input
                  type="number"
                  min={1}
                  max={365}
                  value={customIntervalDays}
                  onChange={(e) => setCustomIntervalDays(Math.max(1, Number(e.target.value) || 1))}
                  className="w-12 px-1 py-0.5 rounded border border-notion-border dark:border-notion-darkBorder bg-white dark:bg-notion-darkCard text-center font-mono"
                  title="Repeat interval in days"
                />
                <span className="text-notion-muted">
                  {customIntervalDays === 1 ? 'day' : 'days'}
                </span>
              </span>
            )}
          </label>
        </div>

        {/* Color-Coded Tags Selector */}
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <span className="text-xs text-notion-muted flex items-center gap-1 mr-1">
            <Tag className="w-3.5 h-3.5" /> {t.tasks.tags}:
          </span>
          {state.tags.map((tg) => {
            const active = selectedTags.includes(tg.id);
            return (
              <button
                type="button"
                key={tg.id}
                onClick={() =>
                  setSelectedTags((prev) =>
                    prev.includes(tg.id) ? prev.filter((x) => x !== tg.id) : [...prev, tg.id]
                  )
                }
                onContextMenu={(e) => handleOpenTagContextMenu(e, tg.id, tg.name)}
                title="Click to select · Right-click to delete tag"
                style={{
                  borderColor: tg.color,
                  backgroundColor: active ? tg.color : 'transparent',
                  color: active ? '#FFFFFF' : tg.color,
                }}
                className="px-2 py-0.5 rounded-full text-[11px] font-medium border transition"
              >
                {tg.name}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setShowNewTagForm((v) => !v)}
            className="px-2 py-0.5 rounded-full text-[11px] border border-dashed border-notion-border dark:border-notion-darkBorder hover:border-indigo-500 text-notion-muted"
          >
            + New Tag
          </button>

          {showNewTagForm && (
            <div className="flex items-center gap-1.5 ml-2 bg-notion-sidebar dark:bg-notion-darkBg px-2 py-1 rounded-lg border border-notion-border dark:border-notion-darkBorder">
              <input
                type="text"
                value={newTagName}
                onChange={(e) => setNewTagName(e.target.value)}
                placeholder="Tag name..."
                className="text-xs bg-transparent w-24 focus:outline-none"
              />
              <input
                type="color"
                value={newTagColor}
                onChange={(e) => setNewTagColor(e.target.value)}
                className="w-5 h-5 rounded cursor-pointer border-0"
              />
              <button
                type="button"
                onClick={handleCreateNewTag}
                className="px-2 py-0.5 rounded bg-indigo-600 text-white text-[11px]"
              >
                Save
              </button>
            </div>
          )}
        </div>
      </form>
      )}

      {/* Task List Items */}
      <div className="space-y-2">
        {filteredTasks.length === 0 ? (
          <div className="text-center py-10 rounded-xl border border-dashed border-notion-border dark:border-notion-darkBorder text-notion-muted dark:text-notion-darkMuted text-sm">
            No tasks match the selected filters. Add a task above or ask the AI Agent to extract tasks from your notes or meetings!
          </div>
        ) : (
          filteredTasks.map((task) => {
            const proj = state.projects.find((p) => p.id === task.projectId);
            const taskTags = state.tags.filter((tg) => task.tagIds.includes(tg.id));
            const taskAttachments = state.files.filter(
              (f) => !f.isDeleted && (task.attachmentFileIds.includes(f.id) || f.taskId === task.id)
            );
            const isOverdue = !task.completed && !!task.dueDate && task.dueDate < todayStr;
            const isExpanded = Boolean(expandedTaskIds[task.id]);
            const isMoving = movingTaskId === task.id;
            const hasSecondaryDetails =
              Boolean(task.description) ||
              task.recurrence.frequency !== 'none' ||
              task.reminderMinutesBefore != null ||
              task.sourceType !== 'user' ||
              taskTags.length > 0 ||
              taskAttachments.length > 0 ||
              isGlobalView;

            return (
              <div
                key={task.id}
                data-task-id={task.id}
                onClick={() => toggleTaskExpanded(task.id)}
                className={`rounded-xl border transition p-3.5 cursor-pointer ${
                  task.completed
                    ? 'bg-notion-sidebar/50 dark:bg-notion-darkCard/40 border-notion-border/60 dark:border-notion-darkBorder/60 opacity-75'
                    : 'bg-white dark:bg-notion-darkCard border-notion-border dark:border-notion-darkBorder hover:border-indigo-300 dark:hover:border-indigo-800 shadow-sm'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3 flex-1 min-w-0">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleTaskCompletion(task.id);
                      }}
                      className="mt-0.5 text-notion-muted hover:text-indigo-600 transition flex-shrink-0"
                      title={
                        task.recurrence.frequency !== 'none'
                          ? 'Completing this recurring task will automatically create the next occurrence!'
                          : 'Toggle completion'
                      }
                    >
                      {task.completed ? (
                        <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                      ) : (
                        <Circle className="w-5 h-5" />
                      )}
                    </button>

                    <div className="flex-1 min-w-0">
                      {/* Top Line: Task Name Only */}
                      <div className="flex items-center gap-2">
                        <span
                          dir={detectTextDirection(task.title)}
                          className={`text-sm font-medium ${
                            task.completed ? 'line-through text-notion-muted' : ''
                          }`}
                        >
                          {task.title}
                        </span>
                      </div>

                      {/* Expanded Description */}
                      {isExpanded && task.description && (
                        <p
                          dir={detectTextDirection(task.description)}
                          className="text-xs text-notion-muted dark:text-notion-darkMuted mt-1.5 leading-relaxed whitespace-pre-wrap"
                        >
                          {task.description}
                        </p>
                      )}

                      {/* Bottom Properties Row: Unexpanded = Priority + Date/Time ONLY; Expanded = all properties next to Date */}
                      {(task.dueDate ||
                        task.dueTime ||
                        task.priority !== 'none' ||
                        (isExpanded && hasSecondaryDetails)) && (
                        <div className="flex flex-wrap items-center gap-2 mt-2 text-xs">
                          {/* Priority Badge (displayed before the date) */}
                          {task.priority !== 'none' && (
                            <span
                              className={`text-[10px] font-semibold uppercase px-2 py-0.5 rounded border ${priorityBadge(
                                task.priority
                              )}`}
                            >
                              {task.priority}
                            </span>
                          )}

                          {/* Date & Time */}
                          {(task.dueDate || task.dueTime) && (
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded ${
                                isOverdue
                                  ? 'bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 font-semibold'
                                  : 'bg-notion-sidebar dark:bg-notion-darkBg text-notion-muted dark:text-notion-darkMuted'
                              }`}
                            >
                              <Calendar className="w-3 h-3" />
                              {task.dueDate || 'No date'}
                              {task.dueTime ? ` • ${task.dueTime}` : ''}
                              {isOverdue ? ' (Overdue)' : ''}
                            </span>
                          )}

                          {/* Secondary Properties (shown only when expanded) */}
                          {isExpanded && (
                            <>
                              {proj ? (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    navigateToItem('project', proj.id);
                                  }}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-notion-sidebar dark:bg-notion-darkBg text-notion-text dark:text-notion-darkText hover:underline"
                                >
                                  <span>{proj.name}</span>
                                </button>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                  No Project
                                </span>
                              )}

                              {/* Recurrence Badge (FR-2.5) */}
                              {task.recurrence.frequency !== 'none' && (
                                <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60">
                                  <Repeat className="w-3 h-3" />
                                  {task.recurrence.frequency === 'custom'
                                    ? `Every ${task.recurrence.intervalDays} ${
                                        task.recurrence.intervalDays === 1 ? 'day' : 'days'
                                      }`
                                    : task.recurrence.frequency}
                                </span>
                              )}

                              {/* Reminder Badge */}
                              {task.reminderMinutesBefore != null && (
                                <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200/70 dark:border-amber-800/60">
                                  <Bell className="w-3 h-3" />
                                  {task.reminderMinutesBefore === 0
                                    ? 'At due time'
                                    : task.reminderMinutesBefore === 1440
                                    ? '1 day before'
                                    : task.reminderMinutesBefore === 60
                                    ? '1 hour before'
                                    : `${task.reminderMinutesBefore}m before`}
                                </span>
                              )}

                              {/* Source Attribution & Backlink Badge (FR-2.9) */}
                              {task.sourceType !== 'user' && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (task.sourceType === 'meeting' && task.sourceId) {
                                      navigateToItem('meeting', task.sourceId, task.projectId);
                                    } else if (task.sourceType === 'email') {
                                      navigateToItem('email', task.sourceId || '');
                                    } else if (task.sourceType === 'agent') {
                                      navigateToItem('agent', '');
                                    }
                                  }}
                                  className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-violet-50 dark:bg-violet-950/60 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-800 hover:underline"
                                  title="Click to jump to source"
                                >
                                  {task.sourceType === 'agent' && <Sparkles className="w-3 h-3" />}
                                  {task.sourceType === 'meeting' && <Mic className="w-3 h-3" />}
                                  {task.sourceType === 'email' && <Mail className="w-3 h-3" />}
                                  {task.sourceType === 'routine' && <Bot className="w-3 h-3" />}
                                  <span>
                                    {task.sourceType === 'agent' && t.tasks.sourceAgent}
                                    {task.sourceType === 'meeting' &&
                                      `${t.tasks.sourceMeeting}: ${task.sourceTitle || ''}`}
                                    {task.sourceType === 'email' &&
                                      `${t.tasks.sourceEmail}: ${task.sourceTitle || ''}`}
                                    {task.sourceType === 'routine' &&
                                      `${t.tasks.sourceRoutine}: ${task.sourceTitle || ''}`}
                                  </span>
                                  <ExternalLink className="w-2.5 h-2.5" />
                                </button>
                              )}

                              {/* Color-coded Tags (right-click to delete) */}
                              {taskTags.map((tg) => (
                                <span
                                  key={tg.id}
                                  onContextMenu={(e) => handleOpenTagContextMenu(e, tg.id, tg.name)}
                                  title="Right-click to delete tag"
                                  style={{
                                    backgroundColor: `${tg.color}18`,
                                    color: tg.color,
                                    borderColor: `${tg.color}50`,
                                  }}
                                  className="px-2 py-0.5 rounded-full text-[11px] font-medium border cursor-context-menu"
                                >
                                  #{tg.name}
                                </span>
                              ))}

                              {/* Direct Task File Attachments */}
                              {taskAttachments.map((att) => (
                                <button
                                  type="button"
                                  key={att.id}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    navigateToItem('file', att.id, task.projectId);
                                  }}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 text-[11px] hover:underline"
                                >
                                  <Paperclip className="w-3 h-3" />
                                  {att.name}
                                </button>
                              ))}
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Quick Actions: on mobile only show compact expand chevron so task properties get full width; full action row on sm+ */}
                  <div
                    className="flex items-center gap-1 flex-shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => toggleTaskExpanded(task.id)}
                      className={`p-1.5 rounded-lg transition ${
                        isExpanded
                          ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400'
                          : 'hover:bg-notion-hover dark:hover:bg-notion-darkHover text-notion-muted'
                      }`}
                      title={isExpanded ? 'Collapse task details' : 'Expand task details'}
                    >
                      {isExpanded ? (
                        <ChevronUp className="w-4 h-4" />
                      ) : (
                        <ChevronDown className="w-4 h-4" />
                      )}
                    </button>
                    <div className="hidden sm:flex items-center gap-1">
                      <label
                        className="p-1.5 rounded-lg hover:bg-notion-hover dark:hover:bg-notion-darkHover text-notion-muted cursor-pointer"
                        title="Attach file directly to this task"
                      >
                        <Paperclip className="w-4 h-4" />
                        <input
                          type="file"
                          onChange={(e) => handleAttachFileToTask(task, e)}
                          className="hidden"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() => setMovingTaskId(isMoving ? null : task.id)}
                        className={`p-1.5 rounded-lg transition ${
                          isMoving
                            ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400'
                            : 'hover:bg-notion-hover dark:hover:bg-notion-darkHover text-notion-muted'
                        }`}
                        title="Move task to another project"
                      >
                        <FolderInput className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteTaskToTrash(task.id)}
                        className="p-1.5 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/50 text-notion-muted hover:text-rose-600"
                        title="Move task to Trash"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>

                {/* Mobile Action Row (shown below properties when expanded so narrow screens stay spacious) */}
                {isExpanded && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="sm:hidden mt-3 pt-2.5 border-t border-notion-border/70 dark:border-notion-darkBorder/70 flex items-center gap-2 text-xs"
                  >
                    <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-notion-sidebar dark:bg-notion-darkBg text-notion-muted hover:text-notion-text cursor-pointer">
                      <Paperclip className="w-3.5 h-3.5" />
                      <span>Attach</span>
                      <input
                        type="file"
                        onChange={(e) => handleAttachFileToTask(task, e)}
                        className="hidden"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => setMovingTaskId(isMoving ? null : task.id)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg transition ${
                        isMoving
                          ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400'
                          : 'bg-notion-sidebar dark:bg-notion-darkBg text-notion-muted'
                      }`}
                    >
                      <FolderInput className="w-3.5 h-3.5" />
                      <span>Move</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteTaskToTrash(task.id)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 ms-auto"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete</span>
                    </button>
                  </div>
                )}

                {/* Move Task Between Projects Drawer (Project root only — no subfolder option) */}
                {isMoving && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="mt-3 pt-3 border-t border-notion-border dark:border-notion-darkBorder flex flex-wrap items-center justify-between gap-3 text-xs cursor-default"
                  >
                    <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto min-w-0">
                      <span className="font-medium text-notion-muted shrink-0">Move to Project:</span>
                      <select
                        value={task.projectId || ''}
                        onChange={(e) => {
                          moveItemToLocation('task', task.id, e.target.value, null);
                          setMovingTaskId(null);
                        }}
                        className="max-w-full min-w-0 flex-1 sm:flex-initial rounded-lg border border-notion-border dark:border-notion-darkBorder bg-notion-sidebar dark:bg-notion-darkBg px-2.5 py-1.5"
                      >
                        <option value="">No Project</option>
                        {state.projects
                          .filter((p) => !p.isDeleted)
                          .map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                      </select>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Right-Click Context Menu for Deleting Tags */}
      {tagContextMenu && (
        <div
          style={{ top: tagContextMenu.y, left: tagContextMenu.x }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 min-w-[160px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl p-1"
        >
          <button
            type="button"
            onClick={() => handleConfirmDeleteTag(tagContextMenu.tagId)}
            className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition text-left"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Delete tag &quot;{tagContextMenu.tagName}&quot;</span>
          </button>
        </div>
      )}
        </div>
      </div>
    </div>
  );
};
