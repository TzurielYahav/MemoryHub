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
  ArrowUp,
  ArrowLeft,
  Image as ImageIcon,
  FileText,
  AudioLines,
} from 'lucide-react';
import {
  AIProviderId,
  AgentChatAttachment,
  AgentMemoryCategory,
  AgentRunStep,
} from '../types/domain';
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
  isMainSidebarCollapsed?: boolean;
  onShowMainSidebar?: () => void;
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

export const AgentWorkspaceView: React.FC<AgentWorkspaceViewProps> = ({
  mode = 'chat',
  isMainSidebarCollapsed,
  onShowMainSidebar,
}) => {
  const {
    state,
    isLoaded,
    setActiveNav,
    goBackNav,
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
    connectAndSyncFirestore,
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

  // Gemini Live / Standard Fallback Voice Chat state
  const [liveVoiceStatus, setLiveVoiceStatus] = useState<GeminiLiveStatus>('idle');
  const [liveVoiceMode, setLiveVoiceMode] = useState<'live' | 'standard'>('live');
  const [liveVoiceDetail, setLiveVoiceDetail] = useState('');
  const [liveVoiceMuted, setLiveVoiceMuted] = useState(false);
  const [liveVoiceError, setLiveVoiceError] = useState<string | null>(null);
  const [liveVoiceToolLabel, setLiveVoiceToolLabel] = useState<string | null>(null);
  const [voiceActivityLevel, setVoiceActivityLevel] = useState<number>(0);
  const [liveTranscript, setLiveTranscript] = useState<{ userText: string; assistantText: string }>({
    userText: '',
    assistantText: '',
  });

  // Chat photo / file attachments state
  const [attachedFiles, setAttachedFiles] = useState<AgentChatAttachment[]>([]);
  const [isAttachMenuOpen, setIsAttachMenuOpen] = useState(false);
  const attachMenuRef = useRef<HTMLDivElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Gemini-style Expandable Sidebar & Top Model Picker state
  const [isAgentSidebarOpen, setIsAgentSidebarOpen] = useState(false);
  const [isModelPickerOpen, setIsModelPickerOpen] = useState(false);
  const modelPickerRef = useRef<HTMLDivElement | null>(null);
  const [isSyncingFirebase, setIsSyncingFirebase] = useState(false);
  const [firebaseSyncNote, setFirebaseSyncNote] = useState<string | null>(null);

  const handleSyncFirebase = async () => {
    const cfg = state.settings.firebaseConfig;
    if (!cfg.projectId?.trim() || !cfg.apiKey?.trim()) {
      setIsAgentSidebarOpen(false);
      setActiveNav('settings');
      return;
    }
    setIsSyncingFirebase(true);
    setFirebaseSyncNote(null);
    try {
      const res = await connectAndSyncFirestore();
      if (res.success) {
        setFirebaseSyncNote(`Synced · ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
      } else {
        setFirebaseSyncNote(res.error || 'Sync failed');
      }
    } finally {
      setIsSyncingFirebase(false);
    }
  };

  useEffect(() => {
    if (!isAttachMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (attachMenuRef.current && !attachMenuRef.current.contains(e.target as Node)) {
        setIsAttachMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isAttachMenuOpen]);

  // Smooth decay / ambient motion for voice activity glow when idle or in standard voice mode
  useEffect(() => {
    if (liveVoiceStatus === 'idle') {
      setVoiceActivityLevel(0);
      return;
    }
    const timer = window.setInterval(() => {
      setVoiceActivityLevel((prev) => {
        if (liveVoiceMuted) return Math.max(0, prev * 0.6);
        if (liveVoiceMode === 'standard') {
          if (liveVoiceStatus === 'speaking') return 0.45 + Math.random() * 0.45;
          if (liveVoiceStatus === 'listening') return 0.18 + Math.random() * 0.25;
          if (liveVoiceStatus === 'connecting' || liveVoiceStatus === 'tool_running') return 0.22;
        }
        if (liveVoiceStatus === 'connecting' || liveVoiceStatus === 'tool_running') {
          return 0.2 + Math.sin(Date.now() / 280) * 0.08;
        }
        // Gentle decay between RMS callbacks so the glow looks fluid
        return prev > 0.04 ? prev * 0.84 : 0.03;
      });
    }, 80);
    return () => window.clearInterval(timer);
  }, [liveVoiceStatus, liveVoiceMuted, liveVoiceMode]);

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

  const handleAttachSelectedFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList).slice(0, 6);
    const nextAttachments: AgentChatAttachment[] = [];

    for (const file of files) {
      const mimeType = file.type || 'application/octet-stream';
      const isTextLike =
        mimeType.startsWith('text/') ||
        /\.(txt|md|markdown|csv|json|js|ts|tsx|jsx|py|java|kt|html|css|xml|yaml|yml|log)$/i.test(
          file.name
        );

      let dataUrl: string | undefined;
      let textContent: string | undefined;

      if (isTextLike && file.size < 300_000) {
        try {
          textContent = await file.text();
        } catch {
          // fallback to dataUrl
        }
      }

      if (
        mimeType.startsWith('image/') ||
        mimeType === 'application/pdf' ||
        mimeType.startsWith('audio/') ||
        !textContent
      ) {
        dataUrl = await new Promise<string | undefined>((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : undefined);
          reader.onerror = () => resolve(undefined);
          reader.readAsDataURL(file);
        });
      }

      nextAttachments.push({
        id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: file.name,
        mimeType,
        sizeBytes: file.size,
        dataUrl,
        textContent,
      });
    }

    if (nextAttachments.length > 0) {
      setAttachedFiles((prev) => [...prev, ...nextAttachments].slice(0, 8));
    }
    setIsAttachMenuOpen(false);
    promptTextareaRef.current?.focus();
  };

  const handleSend = async (customPrompt?: string) => {
    const baseText = (customPrompt ?? promptInput).trim();
    const attachmentsSnapshot = customPrompt ? [] : [...attachedFiles];
    if (!baseText && attachmentsSnapshot.length === 0) return;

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
    setAttachedFiles([]);
    setSlashState(null);
    setIsSending(true);
    try {
      await sendAgentPrompt(
        `${baseText}${refFooter}`,
        targetConvId,
        null,
        attachmentsSnapshot.length > 0 ? attachmentsSnapshot : undefined
      );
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
        onAudioLevel: (level) => {
          setVoiceActivityLevel((prev) => Math.max(level, prev * 0.55));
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
      <div className="flex flex-col w-full h-full">
        {/* Top Review Inbox Header Bar — matches Home, Settings & Routines headers */}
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
              <GitCompare className="w-4 h-4 text-indigo-600 shrink-0" />
              <h2 className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                {t.nav.reviewInbox}
              </h2>
              <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 shrink-0">
                {allPending.length} pending
              </span>
            </div>
          </div>
        </header>

        <div className="flex-1 min-h-0 overflow-y-auto p-3.5 sm:p-6">
          <div className="space-y-5 max-w-5xl">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-slate-500 hidden sm:block">
                Every Page or Canvas creation/edit proposed by the AI Agent or Automated Routines waits here for your side-by-side approval.
              </p>

              <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden bg-white dark:bg-slate-900 text-xs">
                <button
                  type="button"
                  onClick={() => setReviewOriginFilter('all')}
                  className={`px-3 py-1.5 font-semibold transition ${
                    reviewOriginFilter === 'all'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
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
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  Routines ({routinePendingCount})
                </button>
                <button
                  type="button"
                  onClick={() => setReviewOriginFilter('chat')}
                  className={`px-3 py-1.5 font-semibold transition ${
                    reviewOriginFilter === 'chat'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  AI Chat ({chatPendingCount})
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
        </div>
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
        <aside className="fixed inset-y-0 start-0 z-50 md:static md:z-auto w-72 md:w-80 max-w-[85vw] h-full shrink-0 flex flex-col bg-white dark:bg-slate-900 border-e border-slate-200 dark:border-slate-800 shadow-2xl md:shadow-none pt-safe pb-safe overflow-hidden select-none">
          <div className="flex-1 min-h-0 overflow-y-auto p-3.5 md:p-4 space-y-4">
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

          </div>

          {/* 3. Pinned Bottom Firebase Sync Icon Button */}
          <div className="shrink-0 px-3.5 md:px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-center">
            <button
              type="button"
              onClick={handleSyncFirebase}
              disabled={isSyncingFirebase}
              className="p-2 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/70 dark:bg-indigo-950/40 hover:bg-indigo-100 dark:hover:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 flex items-center justify-center transition disabled:opacity-50"
              title={
                firebaseSyncNote ||
                (isSyncingFirebase
                  ? 'Syncing Firebase...'
                  : state.settings.firebaseConfig.projectId
                  ? state.usageStats.lastSyncedAt
                    ? `Sync with Firebase (Last sync: ${new Date(
                        state.usageStats.lastSyncedAt
                      ).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`
                    : 'Sync with Firebase'
                  : 'Connect Firebase')
              }
              aria-label="Sync with Firebase"
            >
              <RefreshCw className={`w-4 h-4 ${isSyncingFirebase ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </aside>
      )}

      {/* Full-Page Gemini-Style Chat Column */}
      <div className="flex-1 flex flex-col min-w-0 relative">
        {/* Top Agent Header Bar: Sidebar Toggle + Model Selector at Top + Quick New Chat */}
        <header className="pt-safe md:pt-0 bg-white dark:bg-slate-900 border-b border-slate-200/80 dark:border-slate-800/80 shrink-0 z-20">
          <div className="h-14 px-3 sm:px-4 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {!isAgentSidebarOpen && (
                <button
                  type="button"
                  onClick={() => setIsAgentSidebarOpen(true)}
                  className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition shrink-0"
                  title="Open Agent sidebar (Conversations & Memory)"
                >
                  <PanelLeftOpen className="w-4 h-4" />
                </button>
              )}

              {/* Top Model Picker Button + Popover */}
              <div ref={modelPickerRef} className="relative min-w-0">
                <button
                  type="button"
                  onClick={() => setIsModelPickerOpen((open) => !open)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800/90 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 text-xs font-semibold text-slate-800 dark:text-slate-100 transition max-w-[215px] sm:max-w-xs"
                  title="Switch AI provider & model"
                >
                  <Sparkles className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                  <span className="truncate">{activeModelShortLabel}</span>
                  {!hasActiveApiKey && (
                    <span
                      className="w-2 h-2 rounded-full bg-amber-500 shrink-0"
                      title="API key missing — click to configure"
                    />
                  )}
                  <ChevronDown
                    className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform ${
                      isModelPickerOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {isModelPickerOpen && (
                  <div className="absolute top-full start-0 mt-2 z-40 w-72 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl p-3 space-y-2.5">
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
            </div>

            <button
              type="button"
              onClick={() => {
                setSelectedConvId(null);
                setPromptInput('');
                setAttachedFiles([]);
                setAgentPromptRefs([]);
              }}
              className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition shrink-0"
              title="New Chat"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Messages Scroll Area (centered like Gemini) */}
        <div className="flex-1 overflow-y-auto overflow-x-hidden px-3.5 sm:px-8 pt-5 pb-6">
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

                <div className="max-w-2xl min-w-0 space-y-2.5 flex-1">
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
                    className={`p-3.5 sm:p-4 rounded-2xl text-sm leading-relaxed space-y-2 ${
                      isUser
                        ? 'bg-indigo-600 text-white rounded-tr-xs whitespace-pre-wrap'
                        : 'bg-slate-50 dark:bg-slate-800/80 text-slate-800 dark:text-slate-100 border border-slate-200/80 dark:border-slate-700/80 rounded-tl-xs'
                    }`}
                  >
                    {msg.attachments && msg.attachments.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {msg.attachments.map((att) =>
                          att.mimeType.startsWith('image/') && att.dataUrl ? (
                            <img
                              key={att.id}
                              src={att.dataUrl}
                              alt={att.name}
                              className="max-h-40 max-w-[200px] rounded-xl object-cover border border-white/20"
                            />
                          ) : (
                            <span
                              key={att.id}
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium ${
                                isUser
                                  ? 'bg-white/15 text-white'
                                  : 'bg-slate-200/80 dark:bg-slate-700 text-slate-700 dark:text-slate-200'
                              }`}
                            >
                              {att.mimeType.startsWith('image/') ? (
                                <ImageIcon className="w-3.5 h-3.5 shrink-0" />
                              ) : (
                                <FileText className="w-3.5 h-3.5 shrink-0" />
                              )}
                              <span className="truncate max-w-[160px]">{att.name}</span>
                            </span>
                          )
                        )}
                      </div>
                    )}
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
            <div className="flex items-start gap-2.5 sm:gap-3 min-w-0">
              <div className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0 bg-violet-100 dark:bg-violet-950 text-violet-700 dark:text-violet-300">
                <Bot className="w-4 h-4" />
              </div>

              <div className="max-w-2xl min-w-0 flex-1 space-y-2.5">
                {/* Collapsible Thinking & Diagnostics Card */}
                <div className="p-3 sm:p-3.5 rounded-2xl rounded-tl-xs border border-indigo-200 dark:border-indigo-800/80 bg-indigo-50/40 dark:bg-indigo-950/25 space-y-2.5 overflow-hidden">
                  <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                    <div className="flex items-center gap-2 text-xs font-bold text-indigo-700 dark:text-indigo-300 min-w-0 flex-1">
                      <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                      <span className="truncate">{liveAgentRunState.currentLabel}</span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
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
                                  <span className="break-words min-w-0 flex-1">{step.label}</span>
                                </div>
                                {step.detail && (
                                  <div
                                    dir="auto"
                                    className="ml-4 sm:ml-6 pl-2.5 border-l-2 border-violet-300 dark:border-violet-700 text-[11px] italic text-slate-500 dark:text-slate-400 whitespace-pre-wrap break-words max-h-32 overflow-y-auto overflow-x-hidden"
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
                          <div className="p-2.5 rounded-xl bg-violet-50/70 dark:bg-violet-950/30 border border-violet-200/80 dark:border-violet-800/60 space-y-1 overflow-hidden">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-violet-600 dark:text-violet-400">
                              Live Thinking
                            </span>
                            <p
                              dir="auto"
                              className="text-xs italic text-slate-600 dark:text-slate-300 whitespace-pre-wrap break-words max-h-36 overflow-y-auto overflow-x-hidden"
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
                    className="p-3.5 sm:p-4 rounded-2xl rounded-tl-xs bg-slate-50 dark:bg-slate-800/80 text-slate-800 dark:text-slate-100 border border-indigo-200/80 dark:border-indigo-700/80 break-words overflow-hidden"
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

        {/* Hidden Photo & File Inputs for Chat Attachments */}
        <input
          ref={photoInputRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            void handleAttachSelectedFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            void handleAttachSelectedFiles(e.target.files);
            e.target.value = '';
          }}
        />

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

        {/* Bottom Composer: Gemini-Style Glowing Live Voice Pill OR Sleek Icon-Only Chat Pill */}
        <div className="px-3 sm:px-8 pb-3 sm:pb-4 pt-2 bg-white dark:bg-slate-900">
          {liveVoiceStatus !== 'idle' ? (
            <div className="max-w-3xl mx-auto space-y-2.5">
              {/* Minimal Floating Live Transcript / Tool Caption */}
              {(liveVoiceToolLabel || liveTranscript.userText || liveTranscript.assistantText) && (
                <div className="px-3.5 py-2.5 rounded-2xl bg-slate-900/90 dark:bg-slate-800/95 border border-white/10 text-xs text-slate-100 space-y-1 shadow-lg">
                  {liveVoiceToolLabel && (
                    <div className="inline-flex items-center gap-1.5 text-[11px] text-sky-300 font-medium">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      <span>{liveVoiceToolLabel}</span>
                    </div>
                  )}
                  {liveTranscript.userText && (
                    <p dir={detectTextDirection(liveTranscript.userText)} className="text-slate-300">
                      <span className="text-sky-400 font-semibold">You:</span> {liveTranscript.userText}
                    </p>
                  )}
                  {liveTranscript.assistantText && (
                    <p dir={detectTextDirection(liveTranscript.assistantText)} className="text-white">
                      <span className="text-indigo-300 font-semibold">AI:</span>{' '}
                      {liveTranscript.assistantText}
                    </p>
                  )}
                </div>
              )}

              {/* Gemini-Style Dark Glowing Pill Bar with Real-Time Voice Activity Aura */}
              <div
                style={{
                  boxShadow: liveVoiceMuted
                    ? '0 6px 24px rgba(15, 23, 42, 0.45)'
                    : `0 8px ${Math.round(24 + voiceActivityLevel * 28)}px rgba(59, 130, 246, ${
                        0.3 + voiceActivityLevel * 0.45
                      })`,
                }}
                className="relative h-14 sm:h-16 rounded-full bg-[#131722] border border-white/15 overflow-hidden px-2.5 sm:px-4 flex items-center justify-between gap-2 transition-shadow duration-150"
              >
                {/* Bottom Radiant Blue/Cyan/White Voice-Reactive Glow Wave */}
                <div
                  aria-hidden="true"
                  style={{
                    opacity: liveVoiceMuted ? 0.14 : Math.min(1, 0.45 + voiceActivityLevel * 0.55),
                    transform: `scaleY(${liveVoiceMuted ? 0.45 : 0.72 + voiceActivityLevel * 0.95})`,
                  }}
                  className="pointer-events-none absolute inset-x-0 bottom-0 h-11 origin-bottom transition-transform duration-100 ease-out"
                >
                  <div
                    className="gemini-live-aura absolute -inset-x-6 bottom-0 h-full"
                    style={{
                      background:
                        liveVoiceStatus === 'speaking'
                          ? 'radial-gradient(ellipse 68% 95% at 52% 100%, rgba(255,255,255,0.96) 0%, rgba(186,230,253,0.9) 24%, rgba(99,102,241,0.78) 54%, rgba(37,99,235,0.28) 78%, transparent 100%)'
                          : 'radial-gradient(ellipse 72% 95% at 50% 100%, rgba(255,255,255,0.95) 0%, rgba(147,197,253,0.9) 26%, rgba(59,130,246,0.82) 55%, rgba(29,78,216,0.25) 78%, transparent 100%)',
                      filter: 'blur(6px)',
                    }}
                  />
                  <div
                    className="absolute inset-x-4 bottom-0 h-2.5 rounded-full"
                    style={{
                      background:
                        'linear-gradient(90deg, rgba(59,130,246,0.3), rgba(224,242,254,0.95), rgba(255,255,255,1), rgba(147,197,253,0.95), rgba(59,130,246,0.3))',
                      filter: 'blur(4px)',
                    }}
                  />
                </div>

                {/* Left: Attach Photo/File Button */}
                <button
                  type="button"
                  onClick={() => photoInputRef.current?.click()}
                  className="relative z-10 w-10 h-10 rounded-full text-white/90 hover:bg-white/10 flex items-center justify-center transition shrink-0"
                  title="Attach photo"
                >
                  <Plus className="w-5 h-5" />
                </button>

                {/* Center: Live Voice Activity Indicator + Status */}
                <div className="relative z-10 flex-1 min-w-0 flex items-center justify-center gap-2.5 px-1">
                  <div className="flex items-center gap-[3px] h-5 shrink-0" aria-hidden="true">
                    {[0.65, 1, 0.8, 0.55].map((mult, idx) => {
                      const barPct = liveVoiceMuted
                        ? 18
                        : Math.min(100, Math.max(22, Math.round((0.18 + voiceActivityLevel * mult) * 100)));
                      return (
                        <span
                          key={idx}
                          style={{ height: `${barPct}%` }}
                          className="w-[3px] rounded-full bg-white/90 transition-all duration-100"
                        />
                      );
                    })}
                  </div>
                  <span className="text-sm font-medium text-white/85 truncate">
                    {liveVoiceMuted
                      ? 'Muted'
                      : liveVoiceStatus === 'connecting'
                      ? 'Connecting...'
                      : liveVoiceStatus === 'speaking'
                      ? 'Speaking...'
                      : liveVoiceStatus === 'tool_running'
                      ? 'Working...'
                      : 'Listening...'}
                  </span>
                </div>

                {/* Right: Icon-Only Controls (Standard Send/Interrupt + Mic Toggle + Close X) */}
                <div className="relative z-10 flex items-center gap-1 shrink-0">
                  {liveVoiceMode === 'standard' && liveVoiceStatus === 'listening' && (
                    <button
                      type="button"
                      onClick={() => fallbackVoiceSessionRef.current?.sendNow()}
                      className="w-10 h-10 rounded-full text-sky-200 hover:bg-white/10 flex items-center justify-center transition"
                      title="Send voice input now"
                    >
                      <ArrowUp className="w-5 h-5" />
                    </button>
                  )}
                  {liveVoiceMode === 'standard' && liveVoiceStatus === 'speaking' && (
                    <button
                      type="button"
                      onClick={() => fallbackVoiceSessionRef.current?.interruptSpeaking()}
                      className="w-10 h-10 rounded-full text-sky-200 hover:bg-white/10 flex items-center justify-center transition"
                      title="Interrupt"
                    >
                      <Square className="w-4 h-4 fill-current" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={toggleLiveVoiceMute}
                    className={`w-10 h-10 rounded-full flex items-center justify-center transition ${
                      liveVoiceMuted
                        ? 'bg-amber-400/25 text-amber-200'
                        : 'text-white/90 hover:bg-white/10'
                    }`}
                    title={liveVoiceMuted ? 'Unmute microphone' : 'Mute microphone'}
                  >
                    {liveVoiceMuted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
                  </button>
                  <button
                    type="button"
                    onClick={stopGeminiLiveVoice}
                    className="w-10 h-10 rounded-full text-white/90 hover:bg-white/10 flex items-center justify-center transition"
                    title="End Live Voice"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="relative max-w-3xl mx-auto space-y-2">
              {/* Floating Slash ("/") Autocomplete Popover */}
              {slashState && (
                <div className="absolute bottom-full left-0 right-0 mb-2 z-30 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-slate-900 shadow-xl overflow-hidden">
                  <div className="px-3 py-1.5 bg-indigo-50/70 dark:bg-indigo-950/50 border-b border-indigo-100 dark:border-indigo-900 flex items-center justify-between text-[11px]">
                    <span className="font-bold text-indigo-700 dark:text-indigo-300">
                      Reference a Project, Folder, Page, or File
                    </span>
                    <span className="hidden sm:inline text-[10px] text-slate-400 font-mono">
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

              {/* Attached Photos / Files & "/" Reference Chips */}
              {(attachedFiles.length > 0 || agentPromptRefs.length > 0) && (
                <div className="flex flex-wrap items-center gap-1.5 px-1">
                  {attachedFiles.map((att) => (
                    <div
                      key={att.id}
                      className="inline-flex items-center gap-1.5 px-2 py-1 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-200"
                    >
                      {att.mimeType.startsWith('image/') && att.dataUrl ? (
                        <img
                          src={att.dataUrl}
                          alt={att.name}
                          className="w-6 h-6 rounded-md object-cover shrink-0"
                        />
                      ) : (
                        <FileText className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                      )}
                      <span className="max-w-[140px] truncate text-[11px] font-medium">
                        {att.name}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setAttachedFiles((prev) => prev.filter((f) => f.id !== att.id))
                        }
                        className="text-slate-400 hover:text-rose-500"
                        title="Remove attachment"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                  {agentPromptRefs.map((ref) => (
                    <span
                      key={`${ref.type}-${ref.id}`}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 text-[11px] font-medium text-indigo-700 dark:text-indigo-300"
                    >
                      <span className="uppercase text-[9px] font-bold opacity-75">{ref.type}</span>
                      <span className="max-w-[160px] truncate">{ref.name}</span>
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

              {/* Sleek Pill Chat Bar — Icon-Only Buttons (No Button Text) */}
              <div className="flex items-end gap-1.5 rounded-[28px] border border-slate-200 dark:border-slate-700 bg-slate-100/90 dark:bg-slate-800/90 px-2 py-1.5 shadow-sm focus-within:border-indigo-400 dark:focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-500/20 transition">
                {/* "+" Attach Photo / File Button & Mini Popover */}
                <div ref={attachMenuRef} className="relative shrink-0">
                  <button
                    type="button"
                    onClick={() => setIsAttachMenuOpen((v) => !v)}
                    className="w-9 h-9 rounded-full text-slate-600 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-slate-700 flex items-center justify-center transition"
                    title="Attach photo or file"
                  >
                    <Plus className="w-5 h-5" />
                  </button>

                  {isAttachMenuOpen && (
                    <div className="absolute bottom-full start-0 mb-2 z-40 w-44 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl p-1.5 space-y-1">
                      <button
                        type="button"
                        onClick={() => photoInputRef.current?.click()}
                        className="w-full px-3 py-2 rounded-xl text-left text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2.5 transition"
                      >
                        <ImageIcon className="w-4 h-4 text-indigo-500 shrink-0" />
                        <span>Photo</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="w-full px-3 py-2 rounded-xl text-left text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2.5 transition"
                      >
                        <FileText className="w-4 h-4 text-emerald-500 shrink-0" />
                        <span>File / PDF</span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Auto-expanding Textarea */}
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
                  rows={1}
                  placeholder={state.settings.language === 'he' ? 'שאל הכל...' : 'Ask anything...'}
                  className="flex-1 min-w-0 max-h-32 px-1.5 py-2 text-sm bg-transparent text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none resize-none leading-snug"
                />

                {/* Right Icon-Only Controls: Live Voice + Send/Stop */}
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={toggleGeminiLiveVoice}
                    className="w-9 h-9 rounded-full text-slate-600 dark:text-slate-300 hover:bg-indigo-100/80 hover:text-indigo-600 dark:hover:bg-indigo-950/60 dark:hover:text-indigo-300 flex items-center justify-center transition"
                    title="Start Live Voice Chat"
                  >
                    <AudioLines className="w-5 h-5" />
                  </button>

                  {isSending ? (
                    <button
                      type="button"
                      onClick={cancelAgentRun}
                      className="w-9 h-9 rounded-full bg-rose-600 hover:bg-rose-700 text-white flex items-center justify-center transition shadow-xs"
                      title="Stop generating"
                    >
                      <Square className="w-3.5 h-3.5 fill-current" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleSend()}
                      disabled={!promptInput.trim() && attachedFiles.length === 0}
                      className="w-9 h-9 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white flex items-center justify-center transition shadow-xs disabled:opacity-35"
                      title="Send"
                    >
                      <ArrowUp className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
