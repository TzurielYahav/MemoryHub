import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Bell,
  Calendar,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Cpu,
  Edit3,
  ExternalLink,
  FileText,
  Folder,
  FolderKanban,
  GitCompare,
  Globe,
  Laptop,
  LayoutGrid,
  Loader2,
  Mic,
  Pause,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wrench,
  X,
  Zap,
  PanelLeftOpen,
} from 'lucide-react';
import { useWorkspace } from '../context/WorkspaceContext';
import { detectTextDirection } from '../i18n/translations';
import {
  AIProviderId,
  Routine,
  RoutineMissedRunPolicy,
  RoutineReferencedItem,
  RoutineRunLog,
  RoutineScheduleFrequency,
} from '../types/domain';
import {
  DAY_OF_WEEK_SHORT,
  computeNextScheduledRun,
  formatLateDuration,
  formatOrdinalDay,
  formatRelativeCountdown,
  formatRoutineSchedule,
} from '../services/routineSchedulerService';
import { MarkdownMessage } from './MarkdownMessage';
import { DiffReviewCard } from './DiffReviewCard';

const PROVIDER_MODELS: Record<AIProviderId, { label: string; models: string[] }> = {
  gemini: {
    label: 'Google Gemini',
    models: [
      'gemini-4-hydrogen',
      'gemini-4-neon',
      'gemini-4-carbon',
      'gemini-3.5-flash-lite',
    ],
  },
  claude: {
    label: 'Anthropic Claude',
    models: ['claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest'],
  },
  openai: {
    label: 'OpenAI GPT',
    models: ['gpt-4o', 'gpt-4o-mini'],
  },
};

const MODEL_LABELS: Record<string, string> = {
  'gemini-4-hydrogen': 'Gemini 4 Hydrogen (Default)',
  'gemini-4-neon': 'Gemini 4 Neon',
  'gemini-4-carbon': 'Gemini 4 Carbon',
  'gemini-3.5-flash-lite': 'Gemini 3.5 Flash-Lite',
};

interface SlashCandidate extends RoutineReferencedItem {
  subtitle: string;
}

interface RoutinesViewProps {
  isMainSidebarCollapsed?: boolean;
  onShowMainSidebar?: () => void;
}

export const RoutinesView: React.FC<RoutinesViewProps> = ({
  isMainSidebarCollapsed,
  onShowMainSidebar,
}) => {
  const {
    state,
    runningRoutineIds,
    createRoutine,
    updateRoutine,
    deleteRoutine,
    executeRoutineNow,
    clearRoutineLogs,
    setActiveNav,
    goBackNav,
    navigateToItem,
  } = useWorkspace();

  const [nowTick, setNowTick] = useState<Date>(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(new Date()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  // Modal state (Create OR Edit)
  const [modalOpen, setModalOpen] = useState(false);
  const [editingRoutineId, setEditingRoutineId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [instruction, setInstruction] = useState('');
  const [scheduleFrequency, setScheduleFrequency] = useState<RoutineScheduleFrequency>('daily');
  const [scheduleTime, setScheduleTime] = useState('08:30');
  const [scheduleDayOfWeek, setScheduleDayOfWeek] = useState<number>(0);
  const [scheduleDayOfMonth, setScheduleDayOfMonth] = useState<number>(1);
  const [targetProjectId, setTargetProjectId] = useState<string>(''); // '' = All Allowed Projects
  const [missedRunPolicy, setMissedRunPolicy] = useState<RoutineMissedRunPolicy>('catch_up_once');
  const [modelId, setModelId] = useState<string>(''); // '' = Workspace Default
  const [notifyOnComplete, setNotifyOnComplete] = useState<boolean>(true);
  const [referencedItems, setReferencedItems] = useState<RoutineReferencedItem[]>([]);

  // Slash "/" reference autocomplete state inside modal
  const instructionRef = useRef<HTMLTextAreaElement | null>(null);
  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [slashStartIdx, setSlashStartIdx] = useState<number>(-1);
  const [slashSelectedIdx, setSlashSelectedIdx] = useState<number>(0);

  // Run History filter & expansion state
  const [logStatusFilter, setLogStatusFilter] = useState<
    'all' | 'success' | 'late' | 'skipped' | 'error'
  >('all');
  const [logRoutineFilter, setLogRoutineFilter] = useState<string>('all');
  const [expandedRoutineIds, setExpandedRoutineIds] = useState<Record<string, boolean>>({});
  const [expandedLogIds, setExpandedLogIds] = useState<Record<string, boolean>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const toggleRoutineExpanded = (routineId: string) => {
    setExpandedRoutineIds((prev) => ({ ...prev, [routineId]: !prev[routineId] }));
  };

  const allowedProjects = useMemo(
    () => state.projects.filter((p) => !p.isDeleted && !p.excludeFromAgent),
    [state.projects]
  );
  const allowedProjectIds = useMemo(
    () => new Set(allowedProjects.map((p) => p.id)),
    [allowedProjects]
  );

  const pendingRoutineProposals = useMemo(
    () =>
      state.editProposals.filter((p) => p.status === 'pending' && p.origin === 'routine'),
    [state.editProposals]
  );

  const activeProviderModels =
    PROVIDER_MODELS[state.settings.selectedProvider]?.models || PROVIDER_MODELS.gemini.models;

  // Build slash "/" reference candidates from allowed projects, folders, pages, canvases, meetings, files
  const slashCandidates = useMemo<SlashCandidate[]>(() => {
    const projectNameById = new Map(allowedProjects.map((p) => [p.id, p.name]));
    const items: SlashCandidate[] = [];

    for (const p of allowedProjects) {
      items.push({
        type: 'project',
        id: p.id,
        name: p.name,
        subtitle: 'Project',
      });
    }
    for (const sf of state.subfolders) {
      if (sf.isDeleted || !allowedProjectIds.has(sf.projectId)) continue;
      items.push({
        type: 'folder',
        id: sf.id,
        name: sf.name,
        projectId: sf.projectId,
        subtitle: `Folder · ${projectNameById.get(sf.projectId) || ''}`,
      });
    }
    for (const pg of state.pages) {
      if (pg.isDeleted || !allowedProjectIds.has(pg.projectId)) continue;
      items.push({
        type: 'page',
        id: pg.id,
        name: pg.title,
        projectId: pg.projectId,
        subtitle: `Page · ${projectNameById.get(pg.projectId) || ''}`,
      });
    }
    for (const cv of state.canvases) {
      if (cv.isDeleted || !allowedProjectIds.has(cv.projectId)) continue;
      items.push({
        type: 'canvas',
        id: cv.id,
        name: cv.title,
        projectId: cv.projectId,
        subtitle: `Canvas · ${projectNameById.get(cv.projectId) || ''}`,
      });
    }
    for (const mt of state.meetings) {
      if (mt.isDeleted || !allowedProjectIds.has(mt.projectId)) continue;
      items.push({
        type: 'meeting',
        id: mt.id,
        name: mt.title,
        projectId: mt.projectId,
        subtitle: `Meeting · ${projectNameById.get(mt.projectId) || ''}`,
      });
    }
    for (const fl of state.files) {
      if (fl.isDeleted || !allowedProjectIds.has(fl.projectId)) continue;
      items.push({
        type: 'file',
        id: fl.id,
        name: fl.name,
        projectId: fl.projectId,
        subtitle: `File · ${projectNameById.get(fl.projectId) || ''}`,
      });
    }
    return items;
  }, [allowedProjects, allowedProjectIds, state.subfolders, state.pages, state.canvases, state.meetings, state.files]);

  const filteredSlashCandidates = useMemo(() => {
    if (slashQuery === null) return [];
    const q = slashQuery.trim().toLowerCase();
    const list = q
      ? slashCandidates.filter(
          (c) =>
            c.name.toLowerCase().includes(q) ||
            c.type.toLowerCase().includes(q) ||
            c.subtitle.toLowerCase().includes(q)
        )
      : slashCandidates;
    return list.slice(0, 8);
  }, [slashQuery, slashCandidates]);

  const openCreateModal = () => {
    setEditingRoutineId(null);
    setName('');
    setInstruction('');
    setScheduleFrequency('daily');
    setScheduleTime('08:30');
    setScheduleDayOfWeek(new Date().getDay());
    setScheduleDayOfMonth(new Date().getDate());
    setTargetProjectId('');
    setMissedRunPolicy('catch_up_once');
    setModelId('');
    setNotifyOnComplete(true);
    setReferencedItems([]);
    setSlashQuery(null);
    setModalOpen(true);
  };

  const openEditModal = (rt: Routine) => {
    setEditingRoutineId(rt.id);
    setName(rt.name);
    setInstruction(rt.instruction);
    setScheduleFrequency(rt.scheduleFrequency || 'daily');
    setScheduleTime(rt.scheduleTime || '08:30');
    setScheduleDayOfWeek(typeof rt.scheduleDayOfWeek === 'number' ? rt.scheduleDayOfWeek : 0);
    setScheduleDayOfMonth(typeof rt.scheduleDayOfMonth === 'number' ? rt.scheduleDayOfMonth : 1);
    setTargetProjectId(rt.targetProjectId || '');
    setMissedRunPolicy(rt.missedRunPolicy || 'catch_up_once');
    setModelId(rt.modelId || '');
    setNotifyOnComplete(rt.notifyOnComplete !== false);
    setReferencedItems(rt.referencedItems || []);
    setSlashQuery(null);
    setModalOpen(true);
  };

  const handleInstructionChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    const caret = e.target.selectionStart ?? val.length;
    setInstruction(val);

    // Detect active "/query" token before caret
    const beforeCaret = val.slice(0, caret);
    const match = /(^|\s)\/([^\s/]*)$/.exec(beforeCaret);
    if (match) {
      const startPos = caret - match[2].length - 1;
      setSlashStartIdx(startPos);
      setSlashQuery(match[2]);
      setSlashSelectedIdx(0);
    } else {
      setSlashQuery(null);
      setSlashStartIdx(-1);
    }
  };

  const selectSlashCandidate = (item: SlashCandidate) => {
    const el = instructionRef.current;
    const caret = el?.selectionStart ?? instruction.length;
    if (slashStartIdx >= 0) {
      const nextText =
        instruction.slice(0, slashStartIdx) +
        `${item.name} ` +
        instruction.slice(caret);
      setInstruction(nextText);
    }
    setReferencedItems((prev) =>
      prev.some((r) => r.type === item.type && r.id === item.id)
        ? prev
        : [
            ...prev,
            {
              type: item.type,
              id: item.id,
              name: item.name,
              projectId: item.projectId,
            },
          ]
    );
    setSlashQuery(null);
    setSlashStartIdx(-1);
    setTimeout(() => instructionRef.current?.focus(), 0);
  };

  const handleInstructionKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (slashQuery !== null && filteredSlashCandidates.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSlashSelectedIdx((i) => (i + 1) % filteredSlashCandidates.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSlashSelectedIdx(
          (i) => (i - 1 + filteredSlashCandidates.length) % filteredSlashCandidates.length
        );
      } else if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        selectSlashCandidate(filteredSlashCandidates[slashSelectedIdx] || filteredSlashCandidates[0]);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        setSlashQuery(null);
      }
    }
  };

  // Live next-run preview inside the modal
  const draftNextRun = useMemo(() => {
    const draft: Routine = {
      id: 'draft',
      name: name || 'Draft',
      instruction: instruction || '',
      targetProjectId: targetProjectId || null,
      enabled: true,
      scheduleFrequency,
      scheduleTime,
      scheduleDayOfWeek: scheduleFrequency === 'weekly' ? scheduleDayOfWeek : undefined,
      scheduleDayOfMonth: scheduleFrequency === 'monthly' ? scheduleDayOfMonth : undefined,
      missedRunPolicy,
      createdAt: nowTick.toISOString(),
      updatedAt: nowTick.toISOString(),
    };
    return computeNextScheduledRun(draft, nowTick);
  }, [
    name,
    instruction,
    targetProjectId,
    scheduleFrequency,
    scheduleTime,
    scheduleDayOfWeek,
    scheduleDayOfMonth,
    missedRunPolicy,
    nowTick,
  ]);

  const handleSaveRoutine = () => {
    if (!name.trim() || !instruction.trim()) return;
    const payload = {
      name: name.trim(),
      instruction: instruction.trim(),
      targetProjectId: targetProjectId || null,
      scheduleFrequency,
      scheduleTime,
      scheduleDayOfWeek: scheduleFrequency === 'weekly' ? scheduleDayOfWeek : undefined,
      scheduleDayOfMonth: scheduleFrequency === 'monthly' ? scheduleDayOfMonth : undefined,
      missedRunPolicy,
      modelId: modelId.trim() || undefined,
      referencedItems: referencedItems.length > 0 ? referencedItems : undefined,
      notifyOnComplete,
    };

    if (editingRoutineId) {
      updateRoutine(editingRoutineId, payload);
    } else {
      createRoutine({
        ...payload,
        enabled: true,
      });
    }
    setModalOpen(false);
  };

  const filteredLogs = useMemo(() => {
    return state.routineLogs.filter((log) => {
      if (logRoutineFilter !== 'all' && log.routineId !== logRoutineFilter) return false;
      if (logStatusFilter === 'success') return log.status === 'success' && !log.wasLate;
      if (logStatusFilter === 'late') return log.status === 'success' && log.wasLate;
      if (logStatusFilter === 'skipped') {
        return (
          log.status === 'skipped_already_claimed' || log.status === 'skipped_missed_offline'
        );
      }
      if (logStatusFilter === 'error') return log.status === 'error';
      return true;
    });
  }, [state.routineLogs, logRoutineFilter, logStatusFilter]);

  const toggleLogExpanded = (logId: string) => {
    setExpandedLogIds((prev) => ({ ...prev, [logId]: !prev[logId] }));
  };

  const getRefIcon = (type: RoutineReferencedItem['type']) => {
    switch (type) {
      case 'project':
        return <FolderKanban className="w-3 h-3 text-indigo-500" />;
      case 'folder':
        return <Folder className="w-3 h-3 text-amber-500" />;
      case 'canvas':
        return <LayoutGrid className="w-3 h-3 text-emerald-500" />;
      case 'meeting':
        return <Mic className="w-3 h-3 text-rose-500" />;
      case 'page':
      case 'file':
      default:
        return <FileText className="w-3 h-3 text-sky-500" />;
    }
  };

  const activeRoutinesCount = state.routines.filter((r) => r.enabled).length;

  return (
    <div className="flex flex-col w-full h-full">
      {/* Top Routines Header Bar — matches Home, Projects & Settings headers */}
      <header className="pt-safe md:pt-0 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 shrink-0 sticky top-0 z-20">
        <div className="h-14 px-3 sm:px-5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={goBackNav}
              className="md:hidden p-1.5 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition shrink-0"
              aria-label="Go back"
              title="Back"
            >
              <ArrowLeft className="w-5 h-5 rtl:rotate-180" />
            </button>
            {isMainSidebarCollapsed && onShowMainSidebar && (
              <button
                type="button"
                onClick={onShowMainSidebar}
                className="hidden md:inline-flex p-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition shrink-0"
                title="Show Main Navigation Sidebar"
              >
                <PanelLeftOpen className="w-4 h-4 text-indigo-600" />
              </button>
            )}
            <RefreshCw className="w-4 h-4 text-indigo-600 shrink-0" />
            <h2 className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
              Routines
            </h2>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-50 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 shrink-0">
              {activeRoutinesCount} active
            </span>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {pendingRoutineProposals.length > 0 && (
              <button
                type="button"
                onClick={() => setActiveNav('review-inbox')}
                className="inline-flex items-center gap-1 px-2 py-1.5 sm:px-3 rounded-xl bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-[11px] sm:text-xs font-semibold hover:bg-amber-100 dark:hover:bg-amber-950 transition"
                title="Pending routine edits in Review Inbox"
              >
                <GitCompare className="w-3.5 h-3.5 shrink-0" />
                <span className="sm:hidden">{pendingRoutineProposals.length}</span>
                <span className="hidden sm:inline">
                  {pendingRoutineProposals.length} in Review
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 sm:px-3.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-xs transition"
            >
              <Plus className="w-3.5 h-3.5 shrink-0" />
              <span className="sm:hidden">New</span>
              <span className="hidden sm:inline">New Routine</span>
            </button>
          </div>
        </div>
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto p-3.5 sm:p-6">
        <div className="space-y-5 max-w-5xl">

      {/* Routines List (Collapsed by default like Tasks — click anywhere to expand) */}
      {state.routines.length === 0 ? (
        <div className="p-10 rounded-2xl bg-white dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-700 text-center space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 flex items-center justify-center mx-auto">
            <Zap className="w-6 h-6" />
          </div>
          <h3 className="font-bold text-slate-900 dark:text-white">No routines scheduled yet</h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Create a Daily, Weekly, or Monthly routine to let your AI Agent check emails, triage
            tasks, or propose Page &amp; Canvas updates straight to your Review Inbox.
          </p>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition"
          >
            <Plus className="w-4 h-4" /> Create Your First Routine
          </button>
        </div>
      ) : (
        <div className="space-y-2.5">
          {state.routines.map((rt) => {
            const proj = rt.targetProjectId
              ? state.projects.find((p) => p.id === rt.targetProjectId)
              : null;
            const isRunning = runningRoutineIds.includes(rt.id);
            const isExpanded = Boolean(expandedRoutineIds[rt.id]);
            const nextRun = computeNextScheduledRun(rt, nowTick);
            const pendingCountForRoutine = state.editProposals.filter(
              (p) => p.status === 'pending' && p.routineId === rt.id
            ).length;

            const freqBadgeStyle =
              rt.scheduleFrequency === 'monthly'
                ? 'bg-purple-100 dark:bg-purple-950/70 text-purple-700 dark:text-purple-300'
                : rt.scheduleFrequency === 'weekly'
                ? 'bg-sky-100 dark:bg-sky-950/70 text-sky-700 dark:text-sky-300'
                : 'bg-indigo-100 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300';

            return (
              <div
                key={rt.id}
                onClick={() => toggleRoutineExpanded(rt.id)}
                className={`p-4 rounded-2xl bg-white dark:bg-slate-900 border transition shadow-2xs cursor-pointer ${
                  isRunning
                    ? 'border-indigo-400 dark:border-indigo-500 ring-2 ring-indigo-500/20'
                    : rt.enabled
                    ? 'border-slate-200 dark:border-slate-800 hover:border-indigo-300 dark:hover:border-indigo-800'
                    : 'border-slate-200/70 dark:border-slate-800/60 opacity-75'
                }`}
              >
                {/* Collapsed Row: Name, Active/Paused Status, Next Run + Quick Controls */}
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3
                        dir={detectTextDirection(rt.name)}
                        className="font-bold text-sm text-slate-900 dark:text-white truncate"
                      >
                        {rt.name}
                      </h3>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wide ${
                          isRunning
                            ? 'bg-indigo-600 text-white animate-pulse'
                            : rt.enabled
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                            : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                        }`}
                      >
                        {isRunning ? 'Running…' : rt.enabled ? 'Active' : 'Paused'}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5" />
                        {rt.enabled ? (
                          <>
                            Next:{' '}
                            {nextRun.toLocaleDateString(undefined, {
                              weekday: 'short',
                              month: 'short',
                              day: 'numeric',
                            })}{' '}
                            {rt.scheduleTime} ({formatRelativeCountdown(nextRun, nowTick)})
                          </>
                        ) : (
                          'Schedule paused'
                        )}
                      </span>
                    </div>
                  </div>

                  {/* Quick Actions (stop propagation so clicking buttons doesn't toggle expand) */}
                  <div
                    className="flex items-center gap-1 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => toggleRoutineExpanded(rt.id)}
                      className={`p-1.5 rounded-lg transition ${
                        isExpanded
                          ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400'
                          : 'text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                      title={isExpanded ? 'Collapse routine details' : 'Expand routine details'}
                    >
                      {isExpanded ? (
                        <ChevronUp className="w-4 h-4" />
                      ) : (
                        <ChevronDown className="w-4 h-4" />
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={isRunning}
                      onClick={() => executeRoutineNow(rt.id, { triggerSource: 'manual' })}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-semibold transition"
                      title="Run routine now"
                    >
                      {isRunning ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Play className="w-3.5 h-3.5" />
                      )}
                      <span className="hidden sm:inline">{isRunning ? 'Running…' : 'Run'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditModal(rt)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 transition"
                      title="Edit routine"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => updateRoutine(rt.id, { enabled: !rt.enabled })}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-950/40 transition"
                      title={rt.enabled ? 'Pause routine' : 'Enable routine'}
                    >
                      {rt.enabled ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                    </button>
                    {confirmDeleteId === rt.id ? (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            deleteRoutine(rt.id);
                            setConfirmDeleteId(null);
                          }}
                          className="px-2 py-1 rounded-lg bg-rose-600 text-white text-[10px] font-semibold"
                        >
                          Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="p-1 rounded-lg text-slate-400 hover:text-slate-600"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(rt.id)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition"
                        title="Delete routine"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Expanded Details Drawer */}
                {isExpanded && (
                  <div
                    className="mt-3.5 pt-3.5 border-t border-slate-100 dark:border-slate-800 space-y-3 cursor-default"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {/* Metadata Badges */}
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-semibold ${freqBadgeStyle}`}
                      >
                        <CalendarDays className="w-3 h-3" />
                        {formatRoutineSchedule(rt)}
                      </span>

                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                        {proj ? (
                          proj.name
                        ) : (
                          <>
                            <Globe className="w-3 h-3 text-indigo-500" /> All Allowed Projects
                          </>
                        )}
                      </span>

                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                        {rt.missedRunPolicy === 'skip'
                          ? 'Offline: Skip if missed'
                          : 'Offline: Catch up once'}
                      </span>

                      {rt.modelId && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-violet-50 dark:bg-violet-950/50 text-violet-700 dark:text-violet-300 font-mono">
                          <Cpu className="w-3 h-3" />
                          {rt.modelId}
                        </span>
                      )}

                      {rt.notifyOnComplete !== false && (
                        <span
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-500"
                          title="Sends desktop notification on completion"
                        >
                          <Bell className="w-3 h-3" /> Notify on complete
                        </span>
                      )}
                    </div>

                    {/* Instruction Prompt Preview */}
                    <div
                      dir={detectTextDirection(rt.instruction)}
                      className="text-xs text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/60 p-3 rounded-xl leading-relaxed whitespace-pre-wrap"
                    >
                      {rt.instruction}
                    </div>

                    {/* Referenced "/" Items */}
                    {rt.referencedItems && rt.referencedItems.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {rt.referencedItems.map((ref) => (
                          <span
                            key={`${ref.type}-${ref.id}`}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-indigo-50/70 dark:bg-indigo-950/40 border border-indigo-200/70 dark:border-indigo-800/60 text-[11px] font-medium text-indigo-700 dark:text-indigo-300"
                          >
                            {getRefIcon(ref.type)}
                            {ref.name}
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Expanded Footer: Last Run + Pending Review Link */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-slate-500 dark:text-slate-400">
                      <span>
                        {rt.lastRunAt
                          ? `Last run: ${new Date(rt.lastRunAt).toLocaleString()}`
                          : 'Never run yet'}
                      </span>

                      {pendingCountForRoutine > 0 && (
                        <button
                          type="button"
                          onClick={() => setActiveNav('review-inbox')}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 text-xs font-semibold hover:bg-amber-200 dark:hover:bg-amber-900 transition"
                        >
                          <GitCompare className="w-3.5 h-3.5" />
                          Review ({pendingCountForRoutine})
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Expandable Run History & Transcripts */}
      <div className="p-3.5 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-indigo-500" />
              Run History ({filteredLogs.length})
            </h3>
            <p className="hidden sm:block text-[11px] text-slate-500 mt-0.5">
              Click any run to inspect the full AI summary, tool actions, created items, and pending
              Review Inbox diffs.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              value={logRoutineFilter}
              onChange={(e) => setLogRoutineFilter(e.target.value)}
              className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
            >
              <option value="all">All Routines</option>
              {state.routines.map((rt) => (
                <option key={rt.id} value={rt.id}>
                  {rt.name}
                </option>
              ))}
            </select>

            <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden bg-slate-50 dark:bg-slate-800">
              {(
                [
                  ['all', 'All'],
                  ['success', 'On Time'],
                  ['late', 'Late'],
                  ['skipped', 'Skipped'],
                  ['error', 'Errors'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setLogStatusFilter(key)}
                  className={`px-2.5 py-1.5 text-[11px] font-medium transition ${
                    logStatusFilter === key
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {state.routineLogs.length > 0 && (
              <button
                type="button"
                onClick={clearRoutineLogs}
                className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-[11px] text-slate-500 hover:text-rose-600 transition"
              >
                Clear Log
              </button>
            )}
          </div>
        </div>

        {filteredLogs.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400">
            No matching routine runs recorded yet.
          </div>
        ) : (
          <div className="space-y-2.5">
            {filteredLogs.map((log: RoutineRunLog) => {
              const isExpanded = Boolean(expandedLogIds[log.id]);
              const relatedProposals = (log.proposedEditIds || [])
                .map((pid) => state.editProposals.find((p) => p.id === pid))
                .filter(Boolean);

              return (
                <div
                  key={log.id}
                  className="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80 overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => toggleLogExpanded(log.id)}
                    className="w-full text-left p-3 sm:p-3.5 flex flex-col gap-2 hover:bg-slate-100/70 dark:hover:bg-slate-800 transition"
                  >
                    {/* Row 1: Chevron + Full-width Routine Title */}
                    <div className="flex items-start gap-2 min-w-0 w-full">
                      <span className="mt-0.5 text-slate-400 shrink-0">
                        {isExpanded ? (
                          <ChevronDown className="w-4 h-4" />
                        ) : (
                          <ChevronRight className="w-4 h-4" />
                        )}
                      </span>
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            dir={detectTextDirection(log.routineName)}
                            className="font-bold text-sm text-slate-900 dark:text-white break-words"
                          >
                            {log.routineName}
                          </span>

                          {log.status === 'success' && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 font-semibold whitespace-nowrap shrink-0">
                              <CheckCircle2 className="w-3 h-3 shrink-0" /> Executed
                            </span>
                          )}
                          {log.status === 'skipped_already_claimed' && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] bg-indigo-100 dark:bg-indigo-950 text-indigo-800 dark:text-indigo-300 font-semibold whitespace-nowrap shrink-0">
                              <ShieldCheck className="w-3 h-3 shrink-0" /> Skipped
                            </span>
                          )}
                          {log.status === 'skipped_missed_offline' && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 font-semibold whitespace-nowrap shrink-0">
                              <Clock className="w-3 h-3 shrink-0" /> Offline
                            </span>
                          )}
                          {log.status === 'error' && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] bg-rose-100 dark:bg-rose-950 text-rose-800 dark:text-rose-300 font-semibold whitespace-nowrap shrink-0">
                              <AlertTriangle className="w-3 h-3 shrink-0" /> Error
                            </span>
                          )}

                          {log.triggerSource === 'manual' && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] bg-slate-200/80 dark:bg-slate-700 text-slate-600 dark:text-slate-300 font-medium whitespace-nowrap shrink-0">
                              Manual
                            </span>
                          )}

                          {log.wasLate && log.status === 'success' && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 font-semibold whitespace-nowrap shrink-0">
                              <AlertTriangle className="w-3 h-3 shrink-0" /> Late (+
                              {formatLateDuration(log.lateByMinutes)})
                            </span>
                          )}

                          {log.proposedEditIds.length > 0 && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] bg-indigo-100 dark:bg-indigo-950/80 text-indigo-700 dark:text-indigo-300 font-semibold whitespace-nowrap shrink-0">
                              <GitCompare className="w-3 h-3 shrink-0" /> {log.proposedEditIds.length}{' '}
                              in Review
                            </span>
                          )}
                        </div>

                        {log.actionsSummary && (
                          <p
                            dir={detectTextDirection(log.actionsSummary)}
                            className="text-xs text-slate-600 dark:text-slate-300 line-clamp-2 break-words"
                          >
                            {log.actionsSummary}
                          </p>
                        )}

                        {/* Clean non-overlapping metadata footer */}
                        <div className="pt-1.5 border-t border-slate-200/60 dark:border-slate-700/60 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-slate-500">
                          <span className="inline-flex items-center gap-1.5 min-w-0">
                            <Laptop className="w-3 h-3 shrink-0 text-slate-400" />
                            <span className="font-medium text-slate-600 dark:text-slate-300 truncate max-w-[160px]">
                              {log.deviceName}
                            </span>
                            <span className="text-slate-300 dark:text-slate-600">·</span>
                            <span className="whitespace-nowrap">
                              {new Date(log.executedAt).toLocaleString()}
                            </span>
                          </span>
                          {(log.durationMs || log.modelUsed || log.tokenUsage?.totalTokens) && (
                            <span className="font-mono text-[10px] text-slate-400 truncate max-w-full">
                              {log.modelUsed
                                ? log.modelUsed.replace(/^(gemini|openai|claude):/i, '')
                                : ''}
                              {log.durationMs
                                ? `${log.modelUsed ? ' · ' : ''}${Math.max(
                                    1,
                                    Math.round(log.durationMs / 1000)
                                  )}s`
                                : ''}
                              {log.tokenUsage?.totalTokens
                                ? ` · ${log.tokenUsage.totalTokens.toLocaleString()} tok`
                                : ''}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </button>

                  {/* Expanded Transcript Details */}
                  {isExpanded && (
                    <div className="px-4 pb-4 pt-2 border-t border-slate-200/80 dark:border-slate-700/80 space-y-3 bg-white/70 dark:bg-slate-900/50">
                      {/* Tool calls */}
                      {log.toolCalls && log.toolCalls.length > 0 && (
                        <div className="space-y-1.5">
                          <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1">
                            <Wrench className="w-3 h-3" /> Tool Actions ({log.toolCalls.length})
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {log.toolCalls.map((tc, idx) => (
                              <span
                                key={`${tc.name}-${idx}`}
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] border ${
                                  tc.ok
                                    ? 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                                    : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
                                }`}
                              >
                                <span className="font-mono text-[10px] opacity-70">{tc.name}</span>
                                <span>· {tc.summary}</span>
                              </span>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Full AI Markdown Response */}
                      {log.aiResponseText && (
                        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200/70 dark:border-slate-800 text-xs">
                          <MarkdownMessage content={log.aiResponseText} />
                        </div>
                      )}

                      {/* Created Items Links */}
                      {log.createdItems && log.createdItems.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mr-1">
                            Actions Applied:
                          </span>
                          {log.createdItems.map((item, idx) => (
                            <button
                              key={`${item.id}-${idx}`}
                              type="button"
                              onClick={() => {
                                if (item.type === 'task') {
                                  navigateToItem('task', item.id, item.projectId);
                                } else if (item.type === 'page') {
                                  navigateToItem('page', item.id, item.projectId);
                                } else if (item.type === 'canvas') {
                                  navigateToItem('canvas', item.id, item.projectId);
                                } else if (item.type === 'calendar_event') {
                                  setActiveNav('calendar');
                                } else if (item.type === 'email') {
                                  setActiveNav('gmail');
                                }
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-[11px] font-medium hover:bg-emerald-100 transition"
                            >
                              {item.action === 'trashed'
                                ? 'Moved to Trash'
                                : item.action === 'edited'
                                ? 'Updated'
                                : 'Created'}{' '}
                              {item.type}: {item.title}
                              <ExternalLink className="w-3 h-3" />
                            </button>
                          ))}
                        </div>
                      )}

                      {/* Inline Review Cards for Proposals Generated by This Run */}
                      {relatedProposals.length > 0 && (
                        <div className="space-y-2 pt-1">
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-500">
                              File Changes Sent to Review Inbox ({relatedProposals.length})
                            </span>
                            <button
                              type="button"
                              onClick={() => setActiveNav('review-inbox')}
                              className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline inline-flex items-center gap-1"
                            >
                              Open Review Inbox <ExternalLink className="w-3 h-3" />
                            </button>
                          </div>
                          {relatedProposals.map(
                            (prop) => prop && <DiffReviewCard key={prop.id} proposal={prop} />
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Create / Edit Routine Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => setModalOpen(false)}
        >
          <div
            className="bg-white dark:bg-slate-900 rounded-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto p-6 border border-slate-200 dark:border-slate-800 shadow-2xl space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base text-slate-900 dark:text-white flex items-center gap-2">
                <Zap className="w-4 h-4 text-indigo-600" />
                {editingRoutineId ? 'Edit Automated Routine' : 'Create Automated Routine'}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Routine Name */}
            <div className="space-y-1">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Routine Name
              </label>
              <input
                type="text"
                dir={detectTextDirection(name)}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Morning Email Triage / סיכום משימות שבועי..."
                className="w-full px-3.5 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            {/* Instruction with "/" Reference Picker */}
            <div className="space-y-1.5 relative">
              <div className="flex items-center justify-between">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  AI Agent Instruction
                </label>
                <span className="text-[11px] text-slate-400">
                  Type <kbd className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[10px]">/</kbd> to reference a project, folder, page, or canvas
                </span>
              </div>

              <textarea
                ref={instructionRef}
                dir={detectTextDirection(instruction)}
                value={instruction}
                onChange={handleInstructionChange}
                onKeyDown={handleInstructionKeyDown}
                rows={4}
                placeholder="Describe what the AI Agent should do (e.g., Check allowed emails, create follow-up tasks, and propose updates to /Roadmap)..."
                className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />

              {/* Slash "/" Autocomplete Popover */}
              {slashQuery !== null && filteredSlashCandidates.length > 0 && (
                <div className="absolute left-0 right-0 z-30 mt-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl overflow-hidden max-h-56 overflow-y-auto">
                  {filteredSlashCandidates.map((cand, idx) => (
                    <button
                      key={`${cand.type}-${cand.id}`}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        selectSlashCandidate(cand);
                      }}
                      className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 text-xs transition ${
                        idx === slashSelectedIdx
                          ? 'bg-indigo-50 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200'
                      }`}
                    >
                      <span className="flex items-center gap-2 font-medium truncate">
                        {getRefIcon(cand.type)}
                        <span className="truncate">{cand.name}</span>
                      </span>
                      <span className="text-[10px] text-slate-400 shrink-0">{cand.subtitle}</span>
                    </button>
                  ))}
                </div>
              )}

              {/* Attached Reference Chips */}
              {referencedItems.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  {referencedItems.map((ref) => (
                    <span
                      key={`${ref.type}-${ref.id}`}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800 text-xs font-medium text-indigo-700 dark:text-indigo-300"
                    >
                      {getRefIcon(ref.type)}
                      <span>{ref.name}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setReferencedItems((prev) =>
                            prev.filter((r) => !(r.type === ref.type && r.id === ref.id))
                          )
                        }
                        className="text-indigo-400 hover:text-rose-500"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Schedule Section: Daily | Weekly | Monthly */}
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80 space-y-3.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-indigo-500" />
                  Schedule
                </span>
                <span className="text-[11px] font-medium text-indigo-600 dark:text-indigo-400">
                  Next: {draftNextRun.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}{' '}
                  at {scheduleTime} ({formatRelativeCountdown(draftNextRun, nowTick)})
                </span>
              </div>

              {/* 3 Frequency Tabs */}
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    ['daily', 'Daily', 'Every day at a set hour'],
                    ['weekly', 'Weekly', 'Specific weekday & hour'],
                    ['monthly', 'Monthly', 'Specific date & hour'],
                  ] as const
                ).map(([freq, title, desc]) => (
                  <button
                    key={freq}
                    type="button"
                    onClick={() => setScheduleFrequency(freq)}
                    className={`p-2.5 rounded-xl border text-left transition ${
                      scheduleFrequency === freq
                        ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                        : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-indigo-400'
                    }`}
                  >
                    <div className="text-xs font-bold">{title}</div>
                    <div
                      className={`text-[10px] mt-0.5 ${
                        scheduleFrequency === freq ? 'text-indigo-100' : 'text-slate-400'
                      }`}
                    >
                      {desc}
                    </div>
                  </button>
                ))}
              </div>

              {/* Dynamic Day / Date + Time Controls */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                {scheduleFrequency === 'weekly' && (
                  <div className="space-y-1.5 sm:col-span-2">
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      Day of Week
                    </label>
                    <div className="grid grid-cols-7 gap-1.5">
                      {DAY_OF_WEEK_SHORT.map((dayLabel, idx) => (
                        <button
                          key={dayLabel}
                          type="button"
                          onClick={() => setScheduleDayOfWeek(idx)}
                          className={`py-2 rounded-lg text-xs font-semibold border transition ${
                            scheduleDayOfWeek === idx
                              ? 'bg-indigo-600 text-white border-indigo-600'
                              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-indigo-400'
                          }`}
                        >
                          {dayLabel}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {scheduleFrequency === 'monthly' && (
                  <div className="space-y-1">
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      Day of Month (1–31)
                    </label>
                    <select
                      value={scheduleDayOfMonth}
                      onChange={(e) => setScheduleDayOfMonth(parseInt(e.target.value, 10))}
                      className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                    >
                      {Array.from({ length: 31 }, (_, i) => i + 1).map((day) => (
                        <option key={day} value={day}>
                          {formatOrdinalDay(day)} of every month
                        </option>
                      ))}
                    </select>
                    {scheduleDayOfMonth >= 29 && (
                      <p className="text-[10px] text-slate-400">
                        In shorter months (e.g. Feb), automatically runs on the last day of the
                        month.
                      </p>
                    )}
                  </div>
                )}

                <div className={`space-y-1 ${scheduleFrequency === 'daily' ? 'sm:col-span-2' : ''}`}>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                    Hour &amp; Minute (Local Time)
                  </label>
                  <input
                    type="time"
                    value={scheduleTime}
                    onChange={(e) => setScheduleTime(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                  />
                </div>
              </div>
            </div>

            {/* Scope & Model Override */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="space-y-1">
                <label className="block font-semibold text-slate-700 dark:text-slate-300">
                  Project Scope
                </label>
                <select
                  value={targetProjectId}
                  onChange={(e) => setTargetProjectId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                >
                  <option value="">🌐 All Allowed Projects</option>
                  {allowedProjects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="block font-semibold text-slate-700 dark:text-slate-300">
                  AI Model
                </label>
                <select
                  value={modelId}
                  onChange={(e) => setModelId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                >
                  <option value="">
                    Workspace Default ({state.settings.selectedModelId})
                  </option>
                  {activeProviderModels.map((m) => (
                    <option key={m} value={m}>
                      {MODEL_LABELS[m] || m}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Offline Policy & Notifications */}
            <div className="space-y-2.5">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                If All Devices Are Offline at Scheduled Time
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setMissedRunPolicy('catch_up_once')}
                  className={`p-3 rounded-xl border text-left transition ${
                    missedRunPolicy === 'catch_up_once'
                      ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/40'
                      : 'border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800/40'
                  }`}
                >
                  <div className="text-xs font-bold text-slate-900 dark:text-white">
                    Catch up once when online
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Runs the latest missed slot once on next wake and marks it as &quot;Ran Late&quot;.
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setMissedRunPolicy('skip')}
                  className={`p-3 rounded-xl border text-left transition ${
                    missedRunPolicy === 'skip'
                      ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/40'
                      : 'border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800/40'
                  }`}
                >
                  <div className="text-xs font-bold text-slate-900 dark:text-white">
                    Skip if missed
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    If offline &gt;15m past due, skip and wait for the next scheduled slot.
                  </div>
                </button>
              </div>

              <label className="inline-flex items-center gap-2 pt-1 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={notifyOnComplete}
                  onChange={(e) => setNotifyOnComplete(e.target.checked)}
                  className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                <span>Send desktop notification when routine completes or queues Review changes</span>
              </label>
            </div>

            {/* Footer Buttons */}
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="px-4 py-2 text-xs font-medium rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!name.trim() || !instruction.trim()}
                onClick={handleSaveRoutine}
                className="px-5 py-2 text-xs font-semibold rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white shadow-xs transition"
              >
                {editingRoutineId ? 'Save Changes' : 'Create Routine'}
              </button>
            </div>
          </div>
        </div>
      )}
        </div>
      </div>
    </div>
  );
};
