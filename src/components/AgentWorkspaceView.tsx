import React, { useState, useRef, useMemo, useEffect } from 'react';
import {
  Sparkles,
  Send,
  Mic,
  MicOff,
  ShieldAlert,
  ExternalLink,
  Plus,
  Trash2,
  CheckCircle2,
  Bot,
  User,
  GitCompare,
  RefreshCw,
  RotateCcw,
  AlertCircle,
  Loader2,
  Brain,
  ChevronRight,
  ChevronDown,
  PanelLeftOpen,
  PanelLeftClose,
  Pencil,
  Check,
  X,
  ListChecks,
  Coins,
  Radio,
  PhoneOff,
  Square,
  Clock,
} from 'lucide-react';
import { AIProviderId, AgentMemoryCategory, AgentRunStep } from '../types/domain';
import { AgentPromptRef, useWorkspace } from '../context/WorkspaceContext';
import { detectTextDirection, useTranslations } from '../i18n/translations';
import { getActiveAgentMemories } from '../services/agentMemoryService';
import {
  GeminiLiveErrorKind,
  GeminiLiveStatus,
  GeminiLiveVoiceSession,
} from '../services/geminiLiveService';
import { StandardVoiceChatSession } from '../services/voiceFallbackService';
import { DiffReviewCard } from './DiffReviewCard';
import { MarkdownMessage } from './MarkdownMessage';

interface AgentWorkspaceViewProps {
  mode?: 'chat' | 'review-inbox';
}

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

function formatTokenCount(n: number): string {
  return n.toLocaleString();
}

const PHASE_BADGE_STYLES: Record<
  AgentRunStep['phase'],
  { label: string; className: string }
> = {
  plan: {
    label: 'PLAN',
    className:
      'bg-violet-100 dark:bg-violet-950/70 text-violet-700 dark:text-violet-300 border-violet-200 dark:border-violet-800',
  },
  tool_read: {
    label: 'READ',
    className:
      'bg-sky-100 dark:bg-sky-950/70 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800',
  },
  tool_write: {
    label: 'WRITE',
    className:
      'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
  },
  guardrail: {
    label: 'GUARDRAIL',
    className:
      'bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800',
  },
  reflect: {
    label: 'REFLECT',
    className:
      'bg-rose-100 dark:bg-rose-950/70 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800',
  },
  memory: {
    label: 'MEMORY',
    className:
      'bg-fuchsia-100 dark:bg-fuchsia-950/70 text-fuchsia-700 dark:text-fuchsia-300 border-fuchsia-200 dark:border-fuchsia-800',
  },
};

function renderStepStatusIcon(status: AgentRunStep['status']) {
  if (status === 'running') {
    return <Loader2 className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 animate-spin shrink-0" />;
  }
  if (status === 'done') {
    return <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />;
  }
  if (status === 'blocked') {
    return <ShieldAlert className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />;
  }
  return <AlertCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />;
}

export const AgentWorkspaceView: React.FC<AgentWorkspaceViewProps> = ({ mode = 'chat' }) => {
  const {
    state,
    isLoaded,
    setActiveNav,
    agentPromptDraft,
    setAgentPromptDraft,
    agentPromptRefs,
    setAgentPromptRefs,
    agentSelectedConvId,
    setAgentSelectedConvId,
    agentAutoStartVoice,
    setAgentAutoStartVoice,
    liveAgentRunState,
    sendAgentPrompt,
    cancelAgentRun,
    resetAiTokenUsage,
    deleteConversation,
    clearConversationMessages,
    getAgentToolExecutors,
    appendLiveVoiceTurn,
    addAgentMemory,
    updateAgentMemory,
    deleteAgentMemory,
    updateSettings,
    navigateToItem,
    deleteTaskToTrash,
    deletePageToTrash,
    deleteFileToTrash,
    deleteMeetingToTrash,
    deleteCanvasToTrash,
    deleteCalendarEvent,
  } = useWorkspace();
  const t = useTranslations(state.settings.language);

  const selectedConvId = agentSelectedConvId;
  const setSelectedConvId = (id: string | null) => setAgentSelectedConvId(id);
  const promptInput = agentPromptDraft;
  const setPromptInput = setAgentPromptDraft;
  const [isSending, setIsSending] = useState(false);
  const [reviewOriginFilter, setReviewOriginFilter] = useState<'all' | 'routine' | 'chat'>('all');
  const [isLiveThinkingExpanded, setIsLiveThinkingExpanded] = useState(true);
  const [liveElapsedMs, setLiveElapsedMs] = useState(0);

  // Slash ("/") workspace reference autocomplete state
  const [slashState, setSlashState] = useState<{
    start: number;
    end: number;
    query: string;
  } | null>(null);
  const [slashActiveIndex, setSlashActiveIndex] = useState(0);
  const promptTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const todayDateKey = useMemo(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
      d.getDate()
    ).padStart(2, '0')}`;
  }, []);
  const [selectedTokenDate, setSelectedTokenDate] = useState<string>(todayDateKey);

  // Gemini Live / Standard Fallback Voice Chat state
  const [liveVoiceStatus, setLiveVoiceStatus] = useState<GeminiLiveStatus>('idle');
  const [liveVoiceMode, setLiveVoiceMode] = useState<'live' | 'standard'>('live');
  const [liveVoiceDetail, setLiveVoiceDetail] = useState('');
  const [liveVoiceMuted, setLiveVoiceMuted] = useState(false);
  const [liveVoiceError, setLiveVoiceError] = useState<string | null>(null);
  const [liveVoiceToolLabel, setLiveVoiceToolLabel] = useState<string | null>(null);
  const [liveTranscript, setLiveTranscript] = useState<{ userText: string; assistantText: string }>({
    userText: '',
    assistantText: '',
  });

  // Gemini-style Expandable Sidebar & Inline Model Picker state
  const [isAgentSidebarOpen, setIsAgentSidebarOpen] = useState(false);
  const [isModelPickerOpen, setIsModelPickerOpen] = useState(false);
  const modelPickerRef = useRef<HTMLDivElement | null>(null);

  // Persistent Agent Memory Sidebar UI state
  const [isMemoryPanelOpen, setIsMemoryPanelOpen] = useState(true);
  const [isAddingMemory, setIsAddingMemory] = useState(false);
  const [newMemoryText, setNewMemoryText] = useState('');
  const [newMemoryCategory, setNewMemoryCategory] = useState<AgentMemoryCategory>('preference');
  const [editingMemoryId, setEditingMemoryId] = useState<string | null>(null);
  const [editingMemoryText, setEditingMemoryText] = useState('');

  useEffect(() => {
    if (!isModelPickerOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (modelPickerRef.current && !modelPickerRef.current.contains(e.target as Node)) {
        setIsModelPickerOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsModelPickerOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isModelPickerOpen]);

  const liveSessionRef = useRef<GeminiLiveVoiceSession | null>(null);
  const fallbackVoiceSessionRef = useRef<StandardVoiceChatSession | null>(null);
  const stateRef = useRef(state);
  const executorsRef = useRef(getAgentToolExecutors);
  const sendAgentPromptRef = useRef(sendAgentPrompt);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  // Keep refs synchronously up-to-date so widget cold-start effects never read stale pre-hydration state
  stateRef.current = state;
  executorsRef.current = getAgentToolExecutors;
  sendAgentPromptRef.current = sendAgentPrompt;

  useEffect(() => {
    return () => {
      liveSessionRef.current?.stop();
      liveSessionRef.current = null;
      fallbackVoiceSessionRef.current?.stop();
      fallbackVoiceSessionRef.current = null;
    };
  }, []);

  const availableModelsForProvider = PROVIDER_MODELS[state.settings.selectedProvider].models;

  const savedConversations = useMemo(
    () => state.conversations.filter((c) => c.messages.length > 0),
    [state.conversations]
  );

  const activeConversation = useMemo(
    () =>
      selectedConvId
        ? state.conversations.find((c) => c.id === selectedConvId) || null
        : null,
    [state.conversations, selectedConvId]
  );

  const conversationTokenTotals = useMemo(() => {
    const msgs = activeConversation?.messages || [];
    return msgs.reduce(
      (acc, m) => {
        if (m.tokenUsage) {
          acc.prompt += m.tokenUsage.promptTokens || 0;
          acc.completion += m.tokenUsage.completionTokens || 0;
          acc.thoughts += m.tokenUsage.thoughtsTokens || 0;
          acc.total += m.tokenUsage.totalTokens || 0;
        }
        return acc;
      },
      { prompt: 0, completion: 0, thoughts: 0, total: 0 }
    );
  }, [activeConversation?.messages]);

  const activeMemories = useMemo(
    () => getActiveAgentMemories(state.agentMemories),
    [state.agentMemories]
  );

  useEffect(() => {
    if (!liveAgentRunState?.isRunning) {
      setLiveElapsedMs(0);
      return;
    }
    const updateElapsed = () => {
      setLiveElapsedMs(Math.max(0, Date.now() - liveAgentRunState.startedAt));
    };
    updateElapsed();
    const timer = window.setInterval(updateElapsed, 1000);
    return () => window.clearInterval(timer);
  }, [liveAgentRunState?.isRunning, liveAgentRunState?.startedAt]);

  const dailyModelUsageMap = useMemo(() => {
    const stored = state.aiTokenUsage?.dailyModelUsage;
    if (stored && Object.keys(stored).length > 0) {
      return stored;
    }
    // Derive from existing conversation messages if dailyModelUsage has not been populated yet
    const derived: Record<
      string,
      Record<
        string,
        {
          promptTokens: number;
          completionTokens: number;
          thoughtsTokens: number;
          totalTokens: number;
          requestsCount: number;
        }
      >
    > = {};
    for (const conv of state.conversations) {
      for (const m of conv.messages) {
        if (!m.tokenUsage || m.tokenUsage.totalTokens <= 0) continue;
        const day = (m.timestamp || '').slice(0, 10) || todayDateKey;
        const model = (m.modelUsed || 'unknown').replace(/^(gemini-live|gemini|openai|claude):/i, '');
        if (!derived[day]) derived[day] = {};
        if (!derived[day][model]) {
          derived[day][model] = {
            promptTokens: 0,
            completionTokens: 0,
            thoughtsTokens: 0,
            totalTokens: 0,
            requestsCount: 0,
          };
        }
        derived[day][model].promptTokens += m.tokenUsage.promptTokens || 0;
        derived[day][model].completionTokens += m.tokenUsage.completionTokens || 0;
        derived[day][model].thoughtsTokens += m.tokenUsage.thoughtsTokens || 0;
        derived[day][model].totalTokens += m.tokenUsage.totalTokens || 0;
        derived[day][model].requestsCount += 1;
      }
    }
    return derived;
  }, [state.aiTokenUsage?.dailyModelUsage, state.conversations, todayDateKey]);

  const availableTokenDates = useMemo(() => {
    const dates = Array.from(new Set([todayDateKey, ...Object.keys(dailyModelUsageMap)]));
    return dates.sort((a, b) => (a < b ? 1 : -1));
  }, [dailyModelUsageMap, todayDateKey]);

  const selectedDayModelEntries = useMemo(() => {
    const dayObj = dailyModelUsageMap[selectedTokenDate] || {};
    return Object.entries(dayObj).sort((a, b) => b[1].totalTokens - a[1].totalTokens);
  }, [dailyModelUsageMap, selectedTokenDate]);

  const selectedDayTotalTokens = useMemo(
    () => selectedDayModelEntries.reduce((sum, [, b]) => sum + b.totalTokens, 0),
    [selectedDayModelEntries]
  );

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [
    activeConversation?.messages.length,
    liveAgentRunState?.isRunning,
    liveAgentRunState?.steps.length,
    liveAgentRunState?.streamingText,
    liveAgentRunState?.streamingThought,
    liveTranscript.userText,
    liveTranscript.assistantText,
  ]);

  // Slash ("/") reference candidates across all allowed projects, folders, pages, files, meetings, and canvases
  const allSlashItems = useMemo(() => {
    const allowedProjects = state.projects.filter((p) => !p.isDeleted && !p.excludeFromAgent);
    const allowedProjectMap = new Map(allowedProjects.map((p) => [p.id, p]));
    const folderMap = new Map(
      state.subfolders.filter((sf) => !sf.isDeleted).map((sf) => [sf.id, sf])
    );

    const items: Array<AgentPromptRef & { icon: string; subtitle: string; badge: string }> = [];

    for (const p of allowedProjects) {
      items.push({
        type: 'project',
        id: p.id,
        name: p.name,
        projectId: p.id,
        icon: '',
        subtitle: p.description || 'Project',
        badge: 'PROJECT',
      });
    }

    for (const sf of state.subfolders) {
      if (sf.isDeleted) continue;
      const proj = allowedProjectMap.get(sf.projectId);
      if (!proj) continue;
      items.push({
        type: 'folder',
        id: sf.id,
        name: sf.name,
        projectId: sf.projectId,
        icon: sf.icon || '📁',
        subtitle: proj.name,
        badge: 'FOLDER',
      });
    }

    for (const pg of state.pages) {
      if (pg.isDeleted) continue;
      const proj = allowedProjectMap.get(pg.projectId);
      if (!proj) continue;
      const folder = pg.folderId ? folderMap.get(pg.folderId) : null;
      items.push({
        type: 'page',
        id: pg.id,
        name: pg.title,
        projectId: pg.projectId,
        icon: pg.icon || '📄',
        subtitle: folder ? `${proj.name} / ${folder.name}` : proj.name,
        badge: 'PAGE',
      });
    }

    for (const f of state.files) {
      if (f.isDeleted) continue;
      const proj = allowedProjectMap.get(f.projectId);
      if (!proj) continue;
      const folder = f.folderId ? folderMap.get(f.folderId) : null;
      items.push({
        type: 'file',
        id: f.id,
        name: f.name,
        projectId: f.projectId,
        icon: '📎',
        subtitle: folder ? `${proj.name} / ${folder.name}` : proj.name,
        badge: 'FILE',
      });
    }

    for (const m of state.meetings) {
      if (m.isDeleted) continue;
      const proj = allowedProjectMap.get(m.projectId);
      if (!proj) continue;
      items.push({
        type: 'meeting',
        id: m.id,
        name: m.title,
        projectId: m.projectId,
        icon: '🎙️',
        subtitle: proj.name,
        badge: 'MEETING',
      });
    }

    for (const c of state.canvases) {
      if (c.isDeleted) continue;
      const proj = allowedProjectMap.get(c.projectId);
      if (!proj) continue;
      items.push({
        type: 'canvas',
        id: c.id,
        name: c.title,
        projectId: c.projectId,
        icon: '🎨',
        subtitle: proj.name,
        badge: 'CANVAS',
      });
    }

    return items;
  }, [state.projects, state.subfolders, state.pages, state.files, state.meetings, state.canvases]);

  const filteredSlashItems = useMemo(() => {
    if (!slashState) return [];
    const q = slashState.query.trim().toLowerCase();
    const matches = q
      ? allSlashItems.filter(
          (it) =>
            it.name.toLowerCase().includes(q) ||
            it.subtitle.toLowerCase().includes(q) ||
            it.badge.toLowerCase().includes(q)
        )
      : allSlashItems;
    return matches.slice(0, 10);
  }, [slashState, allSlashItems]);

  const detectSlashTrigger = (value: string, cursorPos: number) => {
    const beforeCursor = value.slice(0, cursorPos);
    const match = /(^|\s)\/([^\s]*)$/.exec(beforeCursor);
    if (!match) {
      setSlashState(null);
      return;
    }
    const query = match[2] || '';
    const slashStart = cursorPos - query.length - 1;
    setSlashState({ start: slashStart, end: cursorPos, query });
    setSlashActiveIndex(0);
  };

  const handleSelectSlashItem = (
    item: AgentPromptRef & { icon: string; subtitle: string; badge: string }
  ) => {
    if (!slashState) return;
    const before = promptInput.slice(0, slashState.start);
    const after = promptInput.slice(slashState.end);
    const inserted = `${item.name} `;
    const nextValue = `${before}${inserted}${after}`;
    const nextCursor = before.length + inserted.length;

    setPromptInput(nextValue);
    setAgentPromptRefs((prev) =>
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
    setSlashState(null);

    window.requestAnimationFrame(() => {
      if (promptTextareaRef.current) {
        promptTextareaRef.current.focus();
        promptTextareaRef.current.setSelectionRange(nextCursor, nextCursor);
      }
    });
  };

  const handleSend = async (customPrompt?: string) => {
    const baseText = (customPrompt ?? promptInput).trim();
    if (!baseText) return;

    const targetConvId = activeConversation?.id || `conv-${Date.now()}`;
    const refsSnapshot = [...agentPromptRefs];
    const refFooter =
      refsSnapshot.length > 0
        ? `\n\n[Referenced items: ${refsSnapshot
            .map((r) => `${r.type} "${r.name}" (id: ${r.id}${r.projectId && r.type !== 'project' ? `, projectId: ${r.projectId}` : ''})`)
            .join('; ')}]`
        : '';

    setPromptInput('');
    setAgentPromptRefs([]);
    setSlashState(null);
    setIsSending(true);
    try {
      await sendAgentPrompt(`${baseText}${refFooter}`, targetConvId, null);
    } finally {
      setIsSending(false);
    }
  };

  const handleDeleteConversation = (convId: string) => {
    if (activeConversation?.id === convId) {
      const next = savedConversations.find((c) => c.id !== convId);
      setSelectedConvId(next ? next.id : null);
    }
    deleteConversation(convId);
  };

  const handleSaveNewMemory = () => {
    const clean = newMemoryText.trim();
    if (!clean) return;
    addAgentMemory(clean, newMemoryCategory, 'user');
    setNewMemoryText('');
    setIsAddingMemory(false);
  };

  const handleSaveEditedMemory = (id: string) => {
    const clean = editingMemoryText.trim();
    if (!clean) return;
    updateAgentMemory(id, clean);
    setEditingMemoryId(null);
    setEditingMemoryText('');
  };

  // Real-Time Gemini Live Voice Chat with automatic Standard Voice fallback
  const stopGeminiLiveVoice = () => {
    liveSessionRef.current?.stop();
    liveSessionRef.current = null;
    fallbackVoiceSessionRef.current?.stop();
    fallbackVoiceSessionRef.current = null;
    setLiveVoiceStatus('idle');
    setLiveVoiceMode('live');
    setLiveVoiceDetail('');
    setLiveVoiceMuted(false);
    setLiveVoiceToolLabel(null);
    setLiveTranscript({ userText: '', assistantText: '' });
  };

  const startStandardVoiceFallback = async (convId: string, notice?: string) => {
    liveSessionRef.current?.stop();
    liveSessionRef.current = null;
    fallbackVoiceSessionRef.current?.stop();

    setLiveVoiceMode('standard');
    setLiveVoiceMuted(false);
    setLiveVoiceToolLabel(null);
    if (notice) {
      setLiveVoiceError(notice);
    }

    const fallbackSession = new StandardVoiceChatSession({
      getSettings: () => stateRef.current.settings,
      sendPrompt: async (spokenText) => {
        return await sendAgentPromptRef.current(spokenText, convId, null);
      },
      callbacks: {
        onStatusChange: (status, detail) => {
          setLiveVoiceStatus(status);
          setLiveVoiceDetail(detail || '');
          if (status !== 'tool_running') {
            setLiveVoiceToolLabel(null);
          }
        },
        onLiveTranscript: (info) => {
          setLiveTranscript(info);
        },
        onError: (msg) => {
          setLiveVoiceError(msg);
          setLiveVoiceStatus('idle');
          fallbackVoiceSessionRef.current = null;
        },
      },
    });

    fallbackVoiceSessionRef.current = fallbackSession;
    await fallbackSession.start();
  };

  const toggleGeminiLiveVoice = async () => {
    if (liveVoiceStatus !== 'idle') {
      stopGeminiLiveVoice();
      return;
    }

    setLiveVoiceError(null);
    setLiveVoiceMuted(false);
    setLiveVoiceToolLabel(null);
    const nowIso = new Date().toISOString();
    const convForSession = activeConversation || {
      id: `conv-${Date.now()}`,
      title: 'Voice Chat',
      scopeProjectId: null,
      messages: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    const convId = convForSession.id;

    const currentSettings = stateRef.current.settings;
    const hasGeminiKey = Boolean((currentSettings.apiKeys.gemini || '').trim());
    const hasSelectedProviderKey = Boolean(
      (currentSettings.apiKeys[currentSettings.selectedProvider] || '').trim()
    );

    // If user doesn't have a Gemini key (e.g. using Claude or OpenAI), go directly to Standard Voice Mode
    if (!hasGeminiKey && hasSelectedProviderKey) {
      await startStandardVoiceFallback(convId);
      return;
    }

    setLiveVoiceMode('live');
    let liveModelConnected = false;

    const session = new GeminiLiveVoiceSession({
      getState: () => stateRef.current,
      getExecutors: () => executorsRef.current(),
      conversation: convForSession,
      callbacks: {
        onStatusChange: (status, detail) => {
          setLiveVoiceStatus(status);
          setLiveVoiceDetail(detail || '');
          if (status !== 'tool_running') {
            setLiveVoiceToolLabel(null);
          }
        },
        onModelResolved: () => {
          liveModelConnected = true;
        },
        onLiveTranscript: (info) => {
          setLiveTranscript(info);
        },
        onToolActivity: (label) => {
          setLiveVoiceToolLabel(label);
        },
        onTurnComplete: (turn) => {
          appendLiveVoiceTurn(convId, turn);
        },
        onError: (msg, kind?: GeminiLiveErrorKind) => {
          liveSessionRef.current = null;
          const canFallbackToStandard =
            !liveModelConnected &&
            kind !== 'mic_denied' &&
            kind !== 'auth_error' &&
            Boolean(
              (
                stateRef.current.settings.apiKeys[stateRef.current.settings.selectedProvider] || ''
              ).trim()
            );

          if (canFallbackToStandard) {
            void startStandardVoiceFallback(
              convId,
              `${msg} — switched to Standard Voice mode automatically.`
            );
            return;
          }

          setLiveVoiceError(msg);
          setLiveVoiceStatus('idle');
        },
      },
    });

    liveSessionRef.current = session;
    await session.start();
  };

  // Auto-start real voice conversation when launched from Android widget voice button,
  // waiting until IndexedDB workspace state (including API keys) has finished loading.
  useEffect(() => {
    if (mode !== 'chat' || !agentAutoStartVoice || !isLoaded) return;
    setAgentAutoStartVoice(false);
    if (liveVoiceStatus === 'idle') {
      void toggleGeminiLiveVoice();
    }
  }, [mode, agentAutoStartVoice, isLoaded]);

  const toggleLiveVoiceMute = () => {
    const next = !liveVoiceMuted;
    setLiveVoiceMuted(next);
    liveSessionRef.current?.setMuted(next);
    fallbackVoiceSessionRef.current?.setMuted(next);
  };

  // Dedicated Review Inbox Mode (FR-10.6 & FR-7.9)
  if (mode === 'review-inbox') {
    const matchesOrigin = (origin: 'chat' | 'routine') =>
      reviewOriginFilter === 'all' ? true : origin === reviewOriginFilter;

    const allPending = state.editProposals.filter((p) => p.status === 'pending');
    const routinePendingCount = allPending.filter((p) => p.origin === 'routine').length;
    const chatPendingCount = allPending.filter((p) => p.origin === 'chat').length;

    const pendingProposals = allPending.filter((p) => matchesOrigin(p.origin));
    const resolvedProposals = state.editProposals.filter(
      (p) => p.status !== 'pending' && matchesOrigin(p.origin)
    );

    return (
      <div className="space-y-6">
        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xs flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <GitCompare className="w-5 h-5 text-indigo-600" />
              {t.nav.reviewInbox} ({allPending.length} Pending)
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              Every Page or Canvas creation/edit proposed by the AI Agent or Automated Routines waits here for your side-by-side approval.
            </p>
          </div>

          <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden bg-slate-50 dark:bg-slate-800 text-xs">
            <button
              type="button"
              onClick={() => setReviewOriginFilter('all')}
              className={`px-3 py-1.5 font-semibold transition ${
                reviewOriginFilter === 'all'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700'
              }`}
            >
              All ({allPending.length})
            </button>
            <button
              type="button"
              onClick={() => setReviewOriginFilter('routine')}
              className={`px-3 py-1.5 font-semibold transition ${
                reviewOriginFilter === 'routine'
                  ? 'bg-amber-500 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700'
              }`}
            >
              From Routines ({routinePendingCount})
            </button>
            <button
              type="button"
              onClick={() => setReviewOriginFilter('chat')}
              className={`px-3 py-1.5 font-semibold transition ${
                reviewOriginFilter === 'chat'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700'
              }`}
            >
              From AI Chat ({chatPendingCount})
            </button>
          </div>
        </div>

        {pendingProposals.length === 0 ? (
          <div className="p-10 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center text-slate-500 text-sm">
            {reviewOriginFilter === 'routine'
              ? '🎉 No pending file changes from Routines right now.'
              : reviewOriginFilter === 'chat'
              ? '🎉 No pending file changes from AI Chat right now.'
              : '🎉 No pending agent edit proposals! Ask the AI Agent to edit a page/canvas or run a Routine to queue changes here.'}
          </div>
        ) : (
          <div className="space-y-4">
            {pendingProposals.map((prop) => (
              <DiffReviewCard key={prop.id} proposal={prop} />
            ))}
          </div>
        )}

        {resolvedProposals.length > 0 && (
          <div className="space-y-3 pt-4 border-t border-slate-200 dark:border-slate-800">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
              Resolved Edit Proposals History ({resolvedProposals.length})
            </h3>
            {resolvedProposals.map((prop) => (
              <DiffReviewCard key={prop.id} proposal={prop} />
            ))}
          </div>
        )}
      </div>
    );
  }

  const activeModelId = availableModelsForProvider.includes(state.settings.selectedModelId)
    ? state.settings.selectedModelId
    : availableModelsForProvider[0];
  const activeModelShortLabel = (MODEL_LABELS[activeModelId] || activeModelId).replace(
    /\s*\(Default\)$/i,
    ''
  );
  const hasActiveApiKey = Boolean(
    state.settings.apiKeys[state.settings.selectedProvider]?.trim()
  );
  const pendingReviewCount = useMemo(
    () => state.editProposals.filter((p) => p.status === 'pending').length,
    [state.editProposals]
  );

  return (
    <div className="flex flex-1 min-h-0 h-full w-full bg-white dark:bg-slate-900 overflow-hidden relative">
      {/* Mobile Slide-Over Backdrop (matches App sidebar) */}
      {isAgentSidebarOpen && (
        <div
          onClick={() => setIsAgentSidebarOpen(false)}
          className="fixed inset-0 z-40 bg-black/45 backdrop-blur-[1px] md:hidden"
        />
      )}

      {/* Expandable Agent Sidebar (styled like App sidebar: slide-over on mobile, docked on md+) */}
      {isAgentSidebarOpen && (
        <aside className="fixed inset-y-0 start-0 z-50 md:static md:z-auto w-72 md:w-80 max-w-[85vw] shrink-0 flex flex-col gap-4 bg-white dark:bg-slate-900 border-e border-slate-200 dark:border-slate-800 shadow-2xl md:shadow-none pt-safe pb-safe p-3.5 md:p-4 overflow-y-auto select-none">
          {/* Sidebar Header: Title on Left, Collapse Button on Right, New Chat Underneath */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2 px-1">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-600 to-violet-600 text-white flex items-center justify-center shadow-sm">
                  <Sparkles className="w-4 h-4" />
                </div>
                <h3 className="font-extrabold text-sm tracking-tight text-slate-900 dark:text-white">
                  {t.agent.title}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsAgentSidebarOpen(false)}
                className="p-2 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                title="Collapse sidebar"
              >
                <PanelLeftClose className="w-4 h-4" />
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                if (liveVoiceStatus !== 'idle') stopGeminiLiveVoice();
                setSelectedConvId(null);
                setIsAgentSidebarOpen(false);
              }}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 shadow-2xs transition"
            >
              <Plus className="w-3.5 h-3.5" /> New Chat
            </button>
          </div>

          {/* 1. Conversations List (only conversations with at least one message) */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between px-1">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Conversations ({savedConversations.length})
              </span>
              {activeConversation && activeConversation.messages.length > 0 && (
                <button
                  type="button"
                  onClick={() => clearConversationMessages(activeConversation.id)}
                  className="text-[11px] text-slate-400 hover:text-slate-600 inline-flex items-center gap-1"
                  title="Clear messages in this conversation"
                >
                  <RotateCcw className="w-3 h-3" /> Reset
                </button>
              )}
            </div>
            <div className="space-y-1 max-h-56 overflow-y-auto pr-0.5">
              {savedConversations.length === 0 ? (
                <p className="text-[11px] text-slate-400 italic px-2 py-1">
                  No chats yet. Send a message to save a conversation.
                </p>
              ) : (
                savedConversations.map((c) => {
                  const isActive = activeConversation?.id === c.id;
                  return (
                    <div
                      key={c.id}
                      className={`group flex items-center gap-1 rounded-xl transition ${
                        isActive
                          ? 'bg-indigo-600 text-white font-semibold shadow-2xs'
                          : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedConvId(c.id);
                          if (typeof window !== 'undefined' && window.innerWidth < 768) {
                            setIsAgentSidebarOpen(false);
                          }
                        }}
                        className="flex-1 min-w-0 text-left px-3 py-2 text-xs truncate"
                      >
                        {c.title}
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteConversation(c.id);
                        }}
                        title="Delete conversation"
                        className={`p-1.5 mr-1 rounded-lg transition ${
                          isActive
                            ? 'text-indigo-100 hover:text-white hover:bg-indigo-500'
                            : 'text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 opacity-60 group-hover:opacity-100'
                        }`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Routines & Review Inbox Links (above Memory) */}
          <nav className="space-y-1 text-xs font-medium pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={() => {
                setIsAgentSidebarOpen(false);
                setActiveNav('routines');
              }}
              className="w-full flex items-center justify-between px-3 py-2 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
            >
              <span className="flex items-center gap-2.5 truncate">
                <RefreshCw className="w-4 h-4 shrink-0" />
                <span>{t.nav.routines}</span>
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setIsAgentSidebarOpen(false);
                setActiveNav('review-inbox');
              }}
              className="w-full flex items-center justify-between px-3 py-2 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
            >
              <span className="flex items-center gap-2.5 truncate">
                <GitCompare className="w-4 h-4 shrink-0" />
                <span>{t.nav.reviewInbox}</span>
              </span>
              {pendingReviewCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                  {pendingReviewCount}
                </span>
              )}
            </button>
          </nav>

          {/* 2. Persistent Agent Memory Panel */}
          <div className="p-3 rounded-xl bg-fuchsia-50/40 dark:bg-fuchsia-950/20 border border-fuchsia-200/80 dark:border-fuchsia-900/60 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setIsMemoryPanelOpen((prev) => !prev)}
                className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-100"
              >
                <ChevronRight
                  className={`w-3.5 h-3.5 text-fuchsia-600 transition-transform ${
                    isMemoryPanelOpen ? 'rotate-90' : ''
                  }`}
                />
                <Brain className="w-3.5 h-3.5 text-fuchsia-600 dark:text-fuchsia-400" />
                <span>Agent Memory ({activeMemories.length})</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsMemoryPanelOpen(true);
                  setIsAddingMemory((prev) => !prev);
                }}
                className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md bg-fuchsia-600 text-white text-[11px] font-semibold hover:bg-fuchsia-700"
              >
                <Plus className="w-3 h-3" /> Add
              </button>
            </div>

            {isMemoryPanelOpen && (
              <div className="space-y-2 pt-1">
                {isAddingMemory && (
                  <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-fuchsia-200 dark:border-fuchsia-800 space-y-1.5">
                    <textarea
                      rows={2}
                      dir={detectTextDirection(newMemoryText)}
                      value={newMemoryText}
                      onChange={(e) => setNewMemoryText(e.target.value)}
                      placeholder="e.g. Always schedule focus blocks in Grape color..."
                      className="w-full px-2 py-1 text-xs rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 resize-none focus:outline-none focus:ring-1 focus:ring-fuchsia-500"
                    />
                    <div className="flex items-center justify-between gap-1.5">
                      <select
                        value={newMemoryCategory}
                        onChange={(e) =>
                          setNewMemoryCategory(e.target.value as AgentMemoryCategory)
                        }
                        className="px-2 py-1 text-[11px] rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800"
                      >
                        <option value="preference">Preference</option>
                        <option value="workflow">Workflow</option>
                        <option value="project_fact">Project Fact</option>
                        <option value="personal">Personal</option>
                      </select>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            setIsAddingMemory(false);
                            setNewMemoryText('');
                          }}
                          className="px-2 py-1 rounded text-[11px] text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={handleSaveNewMemory}
                          disabled={!newMemoryText.trim()}
                          className="px-2.5 py-1 rounded bg-fuchsia-600 text-white text-[11px] font-semibold hover:bg-fuchsia-700 disabled:opacity-40"
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {activeMemories.length === 0 ? (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    No saved memories yet. Tell the agent <em>"Remember that..."</em> or add rules here — synced across devices via Firestore.
                  </p>
                ) : (
                  <div className="space-y-1.5 max-h-44 overflow-y-auto pr-0.5">
                    {activeMemories.map((mem) => {
                      const isEditing = editingMemoryId === mem.id;
                      return (
                        <div
                          key={mem.id}
                          className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 text-xs space-y-1"
                        >
                          {isEditing ? (
                            <div className="space-y-1.5">
                              <textarea
                                rows={2}
                                dir={detectTextDirection(editingMemoryText)}
                                value={editingMemoryText}
                                onChange={(e) => setEditingMemoryText(e.target.value)}
                                className="w-full px-2 py-1 text-xs rounded border border-fuchsia-300 dark:border-fuchsia-700 bg-slate-50 dark:bg-slate-800 resize-none focus:outline-none"
                              />
                              <div className="flex justify-end gap-1">
                                <button
                                  type="button"
                                  onClick={() => setEditingMemoryId(null)}
                                  className="p-1 rounded text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                                  title="Cancel"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleSaveEditedMemory(mem.id)}
                                  className="p-1 rounded text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
                                  title="Save"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          ) : (
                            <>
                              <div className="flex items-center justify-between gap-1">
                                <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-fuchsia-100 dark:bg-fuchsia-950 text-fuchsia-700 dark:text-fuchsia-300">
                                  {mem.category.replace('_', ' ')}
                                </span>
                                <div className="flex items-center gap-0.5">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingMemoryId(mem.id);
                                      setEditingMemoryText(mem.content);
                                    }}
                                    className="p-1 rounded text-slate-400 hover:text-indigo-600 hover:bg-slate-100 dark:hover:bg-slate-800"
                                    title="Edit memory"
                                  >
                                    <Pencil className="w-3 h-3" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => deleteAgentMemory(mem.id)}
                                    className="p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                                    title="Delete memory"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                </div>
                              </div>
                              <p
                                dir={detectTextDirection(mem.content)}
                                className="text-[11px] text-slate-700 dark:text-slate-200 leading-snug"
                              >
                                {mem.content}
                              </p>
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 3. Token Usage Tracker (Per Day / Per Model) */}
          <div className="p-3 rounded-xl bg-amber-50/50 dark:bg-amber-950/20 border border-amber-200/80 dark:border-amber-900/60 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                <Coins className="w-3.5 h-3.5" />
                Token Usage
              </span>
              <div className="flex items-center gap-1.5">
                <select
                  value={selectedTokenDate}
                  onChange={(e) => setSelectedTokenDate(e.target.value)}
                  className="px-1.5 py-0.5 text-[10px] font-mono rounded border border-amber-200 dark:border-amber-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200"
                  title="Select day for per-model token breakdown"
                >
                  {availableTokenDates.map((d) => (
                    <option key={d} value={d}>
                      {d === todayDateKey ? `Today (${d})` : d}
                    </option>
                  ))}
                </select>
                {(state.aiTokenUsage?.totalTokens || 0) > 0 && (
                  <button
                    type="button"
                    onClick={resetAiTokenUsage}
                    className="text-[10px] font-medium text-slate-500 hover:text-rose-600 dark:hover:text-rose-400"
                    title="Reset token usage counters"
                  >
                    Reset
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="p-2 rounded-lg bg-white/90 dark:bg-slate-900/80 border border-amber-200/60 dark:border-amber-900/40">
                <div className="text-[10px] text-slate-500">
                  {selectedTokenDate === todayDateKey ? 'Today Total' : selectedTokenDate}
                </div>
                <div className="font-mono font-bold text-amber-700 dark:text-amber-300">
                  {formatTokenCount(selectedDayTotalTokens)}
                </div>
                <div className="text-[10px] text-slate-400 font-mono">
                  {selectedDayModelEntries.length} model{selectedDayModelEntries.length === 1 ? '' : 's'}
                </div>
              </div>
              <div className="p-2 rounded-lg bg-white/90 dark:bg-slate-900/80 border border-amber-200/60 dark:border-amber-900/40">
                <div className="text-[10px] text-slate-500">This Chat</div>
                <div className="font-mono font-bold text-slate-900 dark:text-white">
                  {formatTokenCount(conversationTokenTotals.total)}
                </div>
                <div className="text-[10px] text-slate-400 font-mono">
                  {formatTokenCount(conversationTokenTotals.prompt)} in ·{' '}
                  {formatTokenCount(conversationTokenTotals.completion)} out
                </div>
              </div>
            </div>

            {/* Per-Model Breakdown for Selected Day */}
            <div className="space-y-1">
              {selectedDayModelEntries.length === 0 ? (
                <p className="text-[10px] text-slate-400 text-center py-1">
                  No tokens recorded for {selectedTokenDate === todayDateKey ? 'today' : selectedTokenDate}.
                </p>
              ) : (
                selectedDayModelEntries.map(([modelName, bucket]) => (
                  <div
                    key={modelName}
                    className="px-2 py-1.5 rounded-lg bg-white/85 dark:bg-slate-900/75 border border-amber-200/50 dark:border-amber-900/40 flex items-center justify-between gap-2 text-[11px]"
                  >
                    <div className="min-w-0">
                      <div className="font-mono font-semibold text-slate-800 dark:text-slate-100 truncate">
                        {modelName}
                      </div>
                      <div className="text-[10px] text-slate-400 font-mono">
                        {bucket.requestsCount} turn{bucket.requestsCount === 1 ? '' : 's'} ·{' '}
                        {formatTokenCount(bucket.promptTokens)} in ·{' '}
                        {formatTokenCount(bucket.completionTokens)} out
                        {bucket.thoughtsTokens > 0
                          ? ` · ${formatTokenCount(bucket.thoughtsTokens)} think`
                          : ''}
                      </div>
                    </div>
                    <span className="font-mono font-bold text-amber-700 dark:text-amber-300 shrink-0">
                      {formatTokenCount(bucket.totalTokens)}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </aside>
      )}

      {/* Full-Page Gemini-Style Chat Column */}
      <div className="flex-1 flex flex-col min-w-0 relative">
        {/* Minimal Floating Sidebar Expand Control (when sidebar is collapsed) */}
        {!isAgentSidebarOpen && (
          <div className="absolute top-3 start-3 z-20 flex items-center gap-1">
            <button
              type="button"
              onClick={() => setIsAgentSidebarOpen(true)}
              className="p-2 rounded-xl bg-white/90 dark:bg-slate-900/90 backdrop-blur-xs border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-400 hover:border-indigo-300 shadow-2xs transition"
              title="Open Agent sidebar (Conversations, Memory & Token Usage)"
            >
              <PanelLeftOpen className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Messages Scroll Area (centered like Gemini) */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-8 pt-14 pb-6">
          <div className="max-w-3xl mx-auto space-y-5">
          {activeConversation?.messages.map((msg) => {
            const isUser = msg.role === 'user';
            const dir = detectTextDirection(msg.content);
            const proposals = (msg.editProposalIds || [])
              .map((id) => state.editProposals.find((p) => p.id === id))
              .filter(Boolean);
            const hasExecutionTrace =
              !isUser &&
              ((msg.executionSteps && msg.executionSteps.length > 0) ||
                (msg.planSteps && msg.planSteps.length > 0));

            return (
              <div
                key={msg.id}
                className={`flex items-start gap-3 ${isUser ? 'flex-row-reverse' : ''}`}
              >
                <div
                  className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                    isUser
                      ? 'bg-indigo-600 text-white'
                      : 'bg-violet-100 dark:bg-violet-950 text-violet-700 dark:text-violet-300'
                  }`}
                >
                  {isUser ? <User className="w-4 h-4" /> : <Bot className="w-4 h-4" />}
                </div>

                <div className="max-w-2xl space-y-2.5 flex-1">
                  {/* Collapsible "Plan & Steps" Execution Trace */}
                  {hasExecutionTrace && (
                    <details className="group rounded-xl border border-slate-200/90 dark:border-slate-700/90 bg-slate-50/70 dark:bg-slate-800/50 text-xs overflow-hidden">
                      <summary className="cursor-pointer list-none px-3 py-2 flex items-center justify-between gap-2 select-none hover:bg-slate-100/80 dark:hover:bg-slate-800 transition">
                        <div className="flex items-center gap-2 font-semibold text-slate-700 dark:text-slate-200">
                          <ChevronRight className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 transition-transform group-open:rotate-90" />
                          <ListChecks className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                          <span>
                            Plan &amp; Steps ({msg.executionSteps?.length || msg.planSteps?.length || 0})
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {msg.planSteps && msg.planSteps.length > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-violet-100 dark:bg-violet-950 text-violet-700 dark:text-violet-300 text-[10px] font-semibold">
                              {msg.planSteps.length}-step plan
                            </span>
                          )}
                          {msg.toolCalls && msg.toolCalls.length > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 text-[10px] font-semibold">
                              {msg.toolCalls.length} tool{msg.toolCalls.length === 1 ? '' : 's'}
                            </span>
                          )}
                        </div>
                      </summary>

                      <div className="px-3 pb-3 pt-2 border-t border-slate-200/70 dark:border-slate-700/70 space-y-2.5">
                        {msg.planSteps && msg.planSteps.length > 0 && (
                          <div className="space-y-1">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-violet-600 dark:text-violet-400">
                              Execution Plan
                            </span>
                            <ol className="list-decimal list-inside space-y-0.5 text-[11px] text-slate-700 dark:text-slate-300">
                              {msg.planSteps.map((ps, idx) => (
                                <li key={idx} dir={detectTextDirection(ps)}>
                                  {ps}
                                </li>
                              ))}
                            </ol>
                          </div>
                        )}

                        {msg.executionSteps && msg.executionSteps.length > 0 && (
                          <div className="space-y-1.5">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                              Graph Trace
                            </span>
                            {msg.executionSteps.map((step) => {
                              const badge = PHASE_BADGE_STYLES[step.phase];
                              return (
                                <div key={step.id} className="space-y-1">
                                  <div className="flex items-center gap-2 text-[11px] text-slate-700 dark:text-slate-300">
                                    {renderStepStatusIcon(step.status)}
                                    <span
                                      className={`px-1.5 py-0.2 rounded text-[9px] font-bold border ${badge.className}`}
                                    >
                                      {badge.label}
                                    </span>
                                    <span className="truncate">{step.label}</span>
                                  </div>
                                  {step.detail && (
                                    <div
                                      dir="auto"
                                      className="ml-6 pl-2.5 border-l-2 border-violet-300 dark:border-violet-700 text-[11px] italic text-slate-500 dark:text-slate-400 whitespace-pre-wrap"
                                    >
                                      {step.detail}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </details>
                  )}

                  <div
                    dir={dir}
                    className={`p-4 rounded-2xl text-sm leading-relaxed ${
                      isUser
                        ? 'bg-indigo-600 text-white rounded-tr-xs whitespace-pre-wrap'
                        : 'bg-slate-50 dark:bg-slate-800/80 text-slate-800 dark:text-slate-100 border border-slate-200/80 dark:border-slate-700/80 rounded-tl-xs'
                    }`}
                  >
                    {isUser ? msg.content : <MarkdownMessage content={msg.content} />}
                  </div>

                  {/* Created / Edited Items Badges */}
                  {msg.createdItems && msg.createdItems.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {msg.createdItems.map((ci) => (
                        <button
                          key={`${ci.id}-${ci.action || 'created'}`}
                          onClick={() => navigateToItem(ci.type, ci.id, ci.projectId)}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition ${
                            ci.action === 'trashed'
                              ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800 hover:bg-amber-100'
                              : 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100'
                          }`}
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>
                            {ci.action === 'trashed'
                              ? 'Moved to Trash'
                              : ci.action === 'edited'
                              ? 'Edited'
                              : 'Created'}{' '}
                            {ci.type === 'calendar_event' ? 'event' : ci.type}: {ci.title}
                          </span>
                          <ExternalLink className="w-3 h-3" />
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Inline Side-by-Side Diff Proposals (FR-7.9) */}
                  {proposals.map(
                    (prop) =>
                      prop && <DiffReviewCard key={prop.id} proposal={prop} />
                  )}

                  {/* Non-Deletion Guardrail Card (FR-7.10: Agent can NEVER delete items itself) */}
                  {msg.deletionSuggestion && (
                    <div className="p-4 rounded-2xl border-2 border-amber-300 dark:border-amber-700 bg-amber-50/70 dark:bg-amber-950/30 space-y-2">
                      <div className="flex items-center gap-2 text-amber-800 dark:text-amber-300 font-bold text-xs uppercase tracking-wider">
                        <ShieldAlert className="w-4 h-4" />
                        Manual Confirmation Required
                      </div>
                      <p className="text-xs text-slate-700 dark:text-slate-300">
                        The AI Agent is strictly prohibited from deleting any item directly. It identified{' '}
                        <strong>"{msg.deletionSuggestion.itemTitle}"</strong> (
                        {msg.deletionSuggestion.itemType}) for removal. Confirm manually below:
                      </p>
                      <button
                        onClick={() => {
                          const s = msg.deletionSuggestion!;
                          if (s.itemType === 'task') deleteTaskToTrash(s.itemId);
                          if (s.itemType === 'page') deletePageToTrash(s.itemId);
                          if (s.itemType === 'file') deleteFileToTrash(s.itemId);
                          if (s.itemType === 'meeting') deleteMeetingToTrash(s.itemId);
                          if (s.itemType === 'canvas') deleteCanvasToTrash(s.itemId);
                          if (s.itemType === 'calendar_event') deleteCalendarEvent(s.itemId);
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-600 text-white text-xs font-semibold hover:bg-rose-700"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        {msg.deletionSuggestion.itemType === 'calendar_event'
                          ? `Confirm: Delete Event "${msg.deletionSuggestion.itemTitle}"`
                          : `Confirm: Move "${msg.deletionSuggestion.itemTitle}" to Trash`}
                      </button>
                    </div>
                  )}

                  {/* Grounded Source Citations (FR-7.3) */}
                  {msg.citations && msg.citations.length > 0 && (
                    <div className="pt-1">
                      <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                        📚 {t.agent.sourcesUsed}:
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {msg.citations.map((cit) => (
                          <button
                            key={cit.id}
                            onClick={() =>
                              navigateToItem(cit.itemType, cit.itemId, cit.projectId)
                            }
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-indigo-400 transition"
                          >
                            <span className="uppercase text-[9px] font-bold px-1 py-0.2 rounded bg-indigo-50 dark:bg-indigo-950 text-indigo-600">
                              {cit.itemType}
                            </span>
                            <span className="truncate max-w-[180px] font-medium">
                              {cit.title}
                            </span>
                            <ExternalLink className="w-3 h-3 text-slate-400" />
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          {/* Live Step-by-Step Orchestration Telemetry & Real-Time Stream Card */}
          {liveAgentRunState?.isRunning && (
            <div className="flex items-start gap-3">
              <div className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0 bg-violet-100 dark:bg-violet-950 text-violet-700 dark:text-violet-300">
                <Bot className="w-4 h-4" />
              </div>

              <div className="max-w-2xl flex-1 space-y-2.5">
                {/* Collapsible Thinking & Diagnostics Card */}
                <div className="p-3.5 rounded-2xl rounded-tl-xs border border-indigo-200 dark:border-indigo-800/80 bg-indigo-50/40 dark:bg-indigo-950/25 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-bold text-indigo-700 dark:text-indigo-300 min-w-0">
                      <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                      <span className="truncate">{liveAgentRunState.currentLabel}</span>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {/* Live Elapsed Timer */}
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-mono text-[10px] font-semibold border ${
                          liveElapsedMs >= 15000
                            ? 'bg-amber-100 dark:bg-amber-950/60 border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300'
                            : 'bg-white/80 dark:bg-slate-900/80 border-indigo-200 dark:border-indigo-800 text-slate-600 dark:text-slate-300'
                        }`}
                        title="Elapsed thinking time"
                      >
                        <Clock className="w-2.5 h-2.5" />
                        {Math.floor(liveElapsedMs / 1000)}s
                      </span>

                      {liveAgentRunState.tokenUsage &&
                        liveAgentRunState.tokenUsage.totalTokens > 0 && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/80 dark:bg-slate-900/80 border border-indigo-200 dark:border-indigo-800 font-mono text-[10px] text-slate-600 dark:text-slate-300">
                            <Coins className="w-3 h-3 text-amber-500" />
                            {formatTokenCount(liveAgentRunState.tokenUsage.totalTokens)} tok
                          </span>
                        )}

                      {/* Collapse / Expand Thinking Steps Button */}
                      <button
                        type="button"
                        onClick={() => setIsLiveThinkingExpanded((prev) => !prev)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white/90 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-700 text-[10px] font-semibold text-slate-600 dark:text-slate-300 hover:border-indigo-400 transition"
                        title={
                          isLiveThinkingExpanded
                            ? 'Collapse thinking process'
                            : 'Expand thinking process'
                        }
                      >
                        <ChevronRight
                          className={`w-3 h-3 transition-transform ${
                            isLiveThinkingExpanded ? 'rotate-90' : ''
                          }`}
                        />
                        {isLiveThinkingExpanded
                          ? 'Hide'
                          : `Steps (${liveAgentRunState.steps.length})`}
                      </button>

                      {/* Cancel / Stop Button */}
                      <button
                        type="button"
                        onClick={cancelAgentRun}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[10px] font-semibold transition"
                        title="Stop agent run"
                      >
                        <Square className="w-2.5 h-2.5 fill-current" />
                        Stop
                      </button>
                    </div>
                  </div>

                  {/* Live Bottleneck / API Diagnostic Status Line */}
                  {liveAgentRunState.diagnosticStatus && (
                    <div className="px-2.5 py-1 rounded-lg bg-white/75 dark:bg-slate-900/70 border border-indigo-100 dark:border-indigo-900/70 text-[11px] font-mono text-slate-600 dark:text-slate-300 flex items-center justify-between gap-2">
                      <span className="truncate">⚡ {liveAgentRunState.diagnosticStatus}</span>
                      {liveElapsedMs >= 15000 && (
                        <span className="text-[10px] text-amber-700 dark:text-amber-300 font-sans font-semibold shrink-0">
                          Taking longer than usual — click Stop to cancel
                        </span>
                      )}
                    </div>
                  )}

                  {isLiveThinkingExpanded && (
                    <div className="space-y-2.5 pt-0.5">
                      {liveAgentRunState.planSteps.length > 0 && (
                        <div className="p-2.5 rounded-xl bg-white/80 dark:bg-slate-900/70 border border-violet-200/80 dark:border-violet-800/60 space-y-1">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-violet-600 dark:text-violet-400">
                            Multi-Step Plan
                          </span>
                          <ol className="list-decimal list-inside space-y-0.5 text-xs text-slate-700 dark:text-slate-200">
                            {liveAgentRunState.planSteps.map((ps, idx) => (
                              <li key={idx} dir={detectTextDirection(ps)}>
                                {ps}
                              </li>
                            ))}
                          </ol>
                        </div>
                      )}

                      {liveAgentRunState.steps.length > 0 && (
                        <div className="space-y-1.5">
                          {liveAgentRunState.steps.map((step) => {
                            const badge = PHASE_BADGE_STYLES[step.phase];
                            const isRunning = step.status === 'running';
                            return (
                              <div
                                key={step.id}
                                className={
                                  isRunning
                                    ? 'p-2 rounded-xl bg-white dark:bg-slate-900 border border-indigo-300 dark:border-indigo-700 shadow-2xs space-y-1'
                                    : 'px-1 space-y-1'
                                }
                              >
                                <div
                                  className={`flex items-center gap-2 text-xs ${
                                    isRunning
                                      ? 'font-semibold text-indigo-800 dark:text-indigo-200'
                                      : 'text-slate-700 dark:text-slate-300'
                                  }`}
                                >
                                  {renderStepStatusIcon(step.status)}
                                  <span
                                    className={`px-1.5 py-0.2 rounded text-[9px] font-bold border shrink-0 ${badge.className}`}
                                  >
                                    {badge.label}
                                  </span>
                                  <span className="break-words">{step.label}</span>
                                </div>
                                {step.detail && (
                                  <div
                                    dir="auto"
                                    className="ml-6 pl-2.5 border-l-2 border-violet-300 dark:border-violet-700 text-[11px] italic text-slate-500 dark:text-slate-400 whitespace-pre-wrap max-h-32 overflow-y-auto"
                                  >
                                    {step.detail}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {/* Live Streaming Thought Stream (when active round has no detail box yet) */}
                      {liveAgentRunState.streamingThought &&
                        !liveAgentRunState.steps.some(
                          (s) => s.status === 'running' && s.detail
                        ) && (
                          <div className="p-2.5 rounded-xl bg-violet-50/70 dark:bg-violet-950/30 border border-violet-200/80 dark:border-violet-800/60 space-y-1">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-violet-600 dark:text-violet-400">
                              Live Thinking
                            </span>
                            <p
                              dir="auto"
                              className="text-xs italic text-slate-600 dark:text-slate-300 whitespace-pre-wrap max-h-36 overflow-y-auto"
                            >
                              {liveAgentRunState.streamingThought}
                            </p>
                          </div>
                        )}
                    </div>
                  )}
                </div>

                {/* Live Streaming Answer Preview (visible even when thinking steps are collapsed!) */}
                {liveAgentRunState.streamingText && (
                  <div
                    dir={detectTextDirection(liveAgentRunState.streamingText)}
                    className="p-4 rounded-2xl rounded-tl-xs bg-slate-50 dark:bg-slate-800/80 text-slate-800 dark:text-slate-100 border border-indigo-200/80 dark:border-indigo-700/80"
                  >
                    <MarkdownMessage content={liveAgentRunState.streamingText} />
                    <span className="inline-block w-1.5 h-3.5 ml-1 bg-indigo-500 animate-pulse align-middle rounded-xs" />
                  </div>
                )}
              </div>
            </div>
          )}

          <div ref={messagesEndRef} />
          </div>
        </div>

        {/* Gemini Live Real-Time Voice Session Banner */}
        {liveVoiceStatus !== 'idle' && (
          <div className="px-4 py-3 border-t border-indigo-200 dark:border-indigo-800 bg-gradient-to-r from-indigo-50 via-violet-50 to-fuchsia-50 dark:from-indigo-950/60 dark:via-violet-950/50 dark:to-fuchsia-950/40 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-indigo-800 dark:text-indigo-200">
                <Radio
                  className={`w-4 h-4 ${
                    liveVoiceStatus === 'speaking'
                      ? 'text-fuchsia-600 animate-pulse'
                      : liveVoiceStatus === 'connecting'
                      ? 'text-amber-500 animate-spin'
                      : 'text-emerald-600 animate-pulse'
                  }`}
                />
                <span>{liveVoiceMode === 'live' ? 'Gemini Live Voice' : 'Standard Voice Chat'}</span>
                <span className="font-normal text-slate-600 dark:text-slate-300">
                  — {liveVoiceDetail || liveVoiceStatus}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {liveVoiceMode === 'standard' && liveVoiceStatus === 'listening' && (
                  <button
                    type="button"
                    onClick={() => fallbackVoiceSessionRef.current?.sendNow()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-semibold transition"
                  >
                    <Send className="w-3 h-3" />
                    Send Now
                  </button>
                )}
                {liveVoiceMode === 'standard' && liveVoiceStatus === 'speaking' && (
                  <button
                    type="button"
                    onClick={() => fallbackVoiceSessionRef.current?.interruptSpeaking()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-[11px] font-semibold transition"
                  >
                    <Square className="w-3 h-3 fill-current" />
                    Interrupt
                  </button>
                )}
                <button
                  type="button"
                  onClick={toggleLiveVoiceMute}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition ${
                    liveVoiceMuted
                      ? 'bg-amber-100 dark:bg-amber-950/60 border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300'
                      : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {liveVoiceMuted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                  {liveVoiceMuted ? 'Muted' : 'Mic On'}
                </button>
                <button
                  type="button"
                  onClick={stopGeminiLiveVoice}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold transition"
                >
                  <PhoneOff className="w-3.5 h-3.5" />
                  {liveVoiceMode === 'live' ? 'End Live' : 'End Voice'}
                </button>
              </div>
            </div>

            {liveVoiceToolLabel && (
              <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-white/80 dark:bg-slate-900/70 border border-indigo-200 dark:border-indigo-800 text-[11px] text-indigo-700 dark:text-indigo-300">
                <Loader2 className="w-3 h-3 animate-spin" />
                <span>{liveVoiceToolLabel}</span>
              </div>
            )}

            {(liveTranscript.userText || liveTranscript.assistantText) && (
              <div className="p-2.5 rounded-xl bg-white/85 dark:bg-slate-900/80 border border-slate-200/80 dark:border-slate-700/80 text-xs space-y-1">
                {liveTranscript.userText && (
                  <p dir={detectTextDirection(liveTranscript.userText)} className="text-slate-600 dark:text-slate-300">
                    <strong className="text-indigo-600 dark:text-indigo-400">You:</strong>{' '}
                    {liveTranscript.userText}
                  </p>
                )}
                {liveTranscript.assistantText && (
                  <p dir={detectTextDirection(liveTranscript.assistantText)} className="text-slate-800 dark:text-slate-100">
                    <strong className="text-violet-600 dark:text-violet-400">AI:</strong>{' '}
                    {liveTranscript.assistantText}
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {/* Gemini Live Error / Fallback Info Banner */}
        {liveVoiceError && (
          <div
            className={`px-4 py-2 border-t text-xs flex items-center justify-between gap-2 ${
              liveVoiceStatus !== 'idle'
                ? 'border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300'
                : 'border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'
            }`}
          >
            <span>{liveVoiceError}</span>
            <button
              type="button"
              onClick={() => setLiveVoiceError(null)}
              className="opacity-70 hover:opacity-100 shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Bottom Gemini-Style Centered Prompt Composer with Model Selector, Slash ("/") Menu & Voice */}
        <div className="px-4 sm:px-8 pb-4 pt-2 bg-white dark:bg-slate-900">
          <div className="relative max-w-3xl mx-auto rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 p-2.5 shadow-sm focus-within:border-indigo-400 dark:focus-within:border-indigo-600 focus-within:ring-2 focus-within:ring-indigo-500/20 transition space-y-2">
          {/* Floating Slash ("/") Autocomplete Popover */}
          {slashState && (
            <div className="absolute bottom-full left-0 right-0 mb-2 z-30 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-slate-900 shadow-xl overflow-hidden">
              <div className="px-3 py-1.5 bg-indigo-50/70 dark:bg-indigo-950/50 border-b border-indigo-100 dark:border-indigo-900 flex items-center justify-between text-[11px]">
                <span className="font-bold text-indigo-700 dark:text-indigo-300">
                  Reference a Project, Folder, Page, or File
                </span>
                <span className="text-[10px] text-slate-400 font-mono">
                  ↑↓ navigate · Enter/Tab select · Esc close
                </span>
              </div>
              {filteredSlashItems.length === 0 ? (
                <div className="px-3 py-3 text-xs text-slate-400 text-center">
                  No allowed projects, folders, or files match "/{slashState.query}".
                </div>
              ) : (
                <div className="max-h-56 overflow-y-auto py-1">
                  {filteredSlashItems.map((item, idx) => {
                    const isHighlighted = idx === slashActiveIndex;
                    return (
                      <button
                        key={`${item.type}-${item.id}`}
                        type="button"
                        onMouseEnter={() => setSlashActiveIndex(idx)}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          handleSelectSlashItem(item);
                        }}
                        className={`w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left text-xs transition ${
                          isHighlighted
                            ? 'bg-indigo-50 dark:bg-indigo-950/70 text-indigo-900 dark:text-indigo-100'
                            : 'text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/70'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {item.icon && <span className="shrink-0">{item.icon}</span>}
                          <div className="min-w-0">
                            <div
                              dir={detectTextDirection(item.name)}
                              className="font-medium truncate"
                            >
                              {item.name}
                            </div>
                            <div className="text-[10px] text-slate-400 truncate">
                              {item.subtitle}
                            </div>
                          </div>
                        </div>
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 font-mono text-[9px] font-bold shrink-0">
                          {item.badge}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Attached "/" Reference Chips */}
          {agentPromptRefs.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 px-1">
              {agentPromptRefs.map((ref) => (
                <span
                  key={`${ref.type}-${ref.id}`}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 text-[11px] font-medium text-indigo-700 dark:text-indigo-300"
                >
                  <span className="uppercase text-[9px] font-bold opacity-75">{ref.type}</span>
                  <span className="max-w-[180px] truncate">{ref.name}</span>
                  <button
                    type="button"
                    onClick={() =>
                      setAgentPromptRefs((prev) =>
                        prev.filter((r) => !(r.type === ref.type && r.id === ref.id))
                      )
                    }
                    className="ml-0.5 opacity-60 hover:opacity-100"
                    title="Remove reference"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          <textarea
            ref={promptTextareaRef}
            dir={detectTextDirection(promptInput)}
            value={promptInput}
            onChange={(e) => {
              const val = e.target.value;
              setPromptInput(val);
              detectSlashTrigger(val, e.target.selectionStart ?? val.length);
            }}
            onClick={(e) => {
              const target = e.currentTarget;
              detectSlashTrigger(target.value, target.selectionStart ?? target.value.length);
            }}
            onKeyDown={(e) => {
              if (slashState && filteredSlashItems.length > 0) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setSlashActiveIndex((prev) => (prev + 1) % filteredSlashItems.length);
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setSlashActiveIndex((prev) =>
                    prev === 0 ? filteredSlashItems.length - 1 : prev - 1
                  );
                  return;
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                  e.preventDefault();
                  const picked = filteredSlashItems[slashActiveIndex] || filteredSlashItems[0];
                  if (picked) handleSelectSlashItem(picked);
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setSlashState(null);
                  return;
                }
              } else if (slashState && e.key === 'Escape') {
                e.preventDefault();
                setSlashState(null);
                return;
              }

              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
            rows={2}
            placeholder={`${t.agent.placeholder} (Type / to reference a project, folder, or file)`}
            className="w-full px-2.5 py-1.5 text-sm bg-transparent text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none resize-none"
          />

          {/* Composer Action Row: Model Picker on Left, Voice + Send on Right */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            {/* Inline Model Picker Button + Popover */}
            <div ref={modelPickerRef} className="relative">
              <button
                type="button"
                onClick={() => setIsModelPickerOpen((open) => !open)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 text-xs font-semibold text-slate-700 dark:text-slate-200 transition"
                title="Switch AI provider & model"
              >
                <Sparkles className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                <span>{activeModelShortLabel}</span>
                {!hasActiveApiKey && (
                  <span
                    className="w-2 h-2 rounded-full bg-amber-500"
                    title="API key missing — click to configure"
                  />
                )}
                <ChevronDown
                  className={`w-3.5 h-3.5 text-slate-400 transition-transform ${
                    isModelPickerOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {isModelPickerOpen && (
                <div className="absolute bottom-full start-0 mb-2 z-40 w-72 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl p-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                      Choose Model
                    </span>
                    {hasActiveApiKey ? (
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                        <CheckCircle2 className="w-3 h-3" /> Key Ready
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setIsModelPickerOpen(false);
                          setActiveNav('settings');
                        }}
                        className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-600 dark:text-amber-400 hover:underline"
                      >
                        <AlertCircle className="w-3 h-3" /> Add API Key
                      </button>
                    )}
                  </div>

                  {/* Provider Tabs */}
                  <div className="grid grid-cols-3 gap-1">
                    {(['gemini', 'claude', 'openai'] as AIProviderId[]).map((prov) => (
                      <button
                        key={prov}
                        type="button"
                        onClick={() =>
                          updateSettings({
                            selectedProvider: prov,
                            selectedModelId: PROVIDER_MODELS[prov].models[0],
                          })
                        }
                        className={`py-1 px-2 rounded-lg text-xs font-semibold capitalize transition ${
                          state.settings.selectedProvider === prov
                            ? 'bg-indigo-600 text-white shadow-2xs'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                        }`}
                      >
                        {prov}
                      </button>
                    ))}
                  </div>

                  {/* Models for Selected Provider */}
                  <div className="space-y-1">
                    {availableModelsForProvider.map((m) => {
                      const isSelected = activeModelId === m;
                      return (
                        <button
                          key={m}
                          type="button"
                          onClick={() => {
                            updateSettings({ selectedModelId: m });
                            setIsModelPickerOpen(false);
                          }}
                          className={`w-full px-2.5 py-2 rounded-xl text-left text-xs flex items-center justify-between gap-2 transition ${
                            isSelected
                              ? 'bg-indigo-50 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 font-semibold'
                              : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                          }`}
                        >
                          <span className="truncate">{MODEL_LABELS[m] || m}</span>
                          {isSelected && <Check className="w-3.5 h-3.5 text-indigo-600 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={toggleGeminiLiveVoice}
                className={`p-2 rounded-xl border transition ${
                  liveVoiceStatus !== 'idle'
                    ? 'bg-rose-600 text-white border-rose-600 animate-pulse'
                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-indigo-950/40'
                }`}
                title={
                  liveVoiceStatus !== 'idle'
                    ? 'End Gemini Live Voice Chat'
                    : 'Start Real-Time Gemini Live Voice Chat (Auto-detects Hebrew & English)'
                }
              >
                {liveVoiceStatus !== 'idle' ? (
                  <PhoneOff className="w-4 h-4" />
                ) : (
                  <Mic className="w-4 h-4" />
                )}
              </button>

              <button
                type="button"
                onClick={() => handleSend()}
                disabled={isSending || !promptInput.trim()}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold text-xs inline-flex items-center gap-1.5 transition disabled:opacity-40"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{isSending ? 'Running...' : 'Send'}</span>
              </button>
            </div>
          </div>
          </div>
        </div>
      </div>
    </div>
  );
};
