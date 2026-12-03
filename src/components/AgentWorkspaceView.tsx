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
  Lock,
  GitCompare,
  RotateCcw,
  Wrench,
  AlertCircle,
  Loader2,
  Brain,
  ChevronRight,
  Pencil,
  Check,
  X,
  ListChecks,
  Coins,
  RefreshCw,
} from 'lucide-react';
import { AIProviderId, AgentMemoryCategory, AgentRunStep } from '../types/domain';
import { useWorkspace } from '../context/WorkspaceContext';
import { detectTextDirection, useTranslations } from '../i18n/translations';
import { getActiveAgentMemories } from '../services/agentMemoryService';
import { discoverAvailableGeminiModels } from '../services/mediaAiService';
import { DiffReviewCard } from './DiffReviewCard';
import { MarkdownMessage } from './MarkdownMessage';

interface AgentWorkspaceViewProps {
  mode?: 'chat' | 'review-inbox';
}

const PROVIDER_MODELS: Record<AIProviderId, { label: string; models: string[] }> = {
  gemini: {
    label: 'Google Gemini',
    models: [
      'gemini-4-carbon',
      'gemini-4-neon',
      'gemini-4-argon',
      'gemini-4-hydrogen',
      'gemini-3.8-flash',
      'gemini-3.6-flash',
      'gemini-3.5-flash-lite',
      'gemini-3.1-pro-preview',
      'gemini-3-flash-preview',
      'gemini-2.5-pro',
      'gemini-2.5-flash',
      'gemini-2.0-flash',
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
  'gemini-4-carbon': 'gemini-4-carbon — Deepest Reasoning',
  'gemini-4-neon': 'gemini-4-neon — Frontier Fast',
  'gemini-4-argon': 'gemini-4-argon — Efficient Reasoning',
  'gemini-4-hydrogen': 'gemini-4-hydrogen — High Speed',
  'gemini-3.8-flash': 'gemini-3.8-flash — Agentic 1M',
  'gemini-3.6-flash': 'gemini-3.6-flash — Balanced',
  'gemini-3.5-flash-lite': 'gemini-3.5-flash-lite — Lightweight',
  'gemini-3.1-pro-preview': 'gemini-3.1-pro-preview — Pro Preview',
  'gemini-3-flash-preview': 'gemini-3-flash-preview — Flash Preview',
  'gemini-2.5-pro': 'gemini-2.5-pro — Legacy Pro',
  'gemini-2.5-flash': 'gemini-2.5-flash — Legacy Flash',
  'gemini-2.0-flash': 'gemini-2.0-flash — Legacy 2.0',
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
    setActiveNav,
    liveAgentRunState,
    sendAgentPrompt,
    resetAiTokenUsage,
    createNewConversation,
    clearConversationMessages,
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

  const [selectedConvId, setSelectedConvId] = useState<string>(
    state.conversations[0]?.id || 'conv-main'
  );
  const [scopeProjectId, setScopeProjectId] = useState<string | null>(null);
  const [promptInput, setPromptInput] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [isListeningVoice, setIsListeningVoice] = useState(false);
  const [voiceLang, setVoiceLang] = useState<'he-IL' | 'en-US'>(
    state.settings.language === 'he' ? 'he-IL' : 'en-US'
  );

  // Persistent Agent Memory Sidebar UI state
  const [isMemoryPanelOpen, setIsMemoryPanelOpen] = useState(true);
  const [isAddingMemory, setIsAddingMemory] = useState(false);
  const [newMemoryText, setNewMemoryText] = useState('');
  const [newMemoryCategory, setNewMemoryCategory] = useState<AgentMemoryCategory>('preference');
  const [editingMemoryId, setEditingMemoryId] = useState<string | null>(null);
  const [editingMemoryText, setEditingMemoryText] = useState('');

  // Dynamic Gemini models discovered from the user's API key
  const [discoveredGeminiModels, setDiscoveredGeminiModels] = useState<string[]>([]);
  const [isRefreshingModels, setIsRefreshingModels] = useState(false);

  const recognitionRef = useRef<any>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const geminiApiKey = (state.settings.apiKeys.gemini || '').trim();

  useEffect(() => {
    if (state.settings.selectedProvider !== 'gemini' || !geminiApiKey) return;
    let cancelled = false;
    discoverAvailableGeminiModels(geminiApiKey)
      .then((res) => {
        if (!cancelled && res.models.length > 0) {
          setDiscoveredGeminiModels(res.models);
        }
      })
      .catch(() => {
        // Fallback to curated list silently
      });
    return () => {
      cancelled = true;
    };
  }, [state.settings.selectedProvider, geminiApiKey]);

  const handleRefreshGeminiModels = async () => {
    if (!geminiApiKey) return;
    setIsRefreshingModels(true);
    try {
      const res = await discoverAvailableGeminiModels(geminiApiKey, true);
      if (res.models.length > 0) {
        setDiscoveredGeminiModels(res.models);
      }
    } finally {
      setIsRefreshingModels(false);
    }
  };

  const availableModelsForProvider = useMemo(() => {
    const base = PROVIDER_MODELS[state.settings.selectedProvider].models;
    if (state.settings.selectedProvider !== 'gemini' || discoveredGeminiModels.length === 0) {
      return base;
    }
    // Put curated latest models + any additional models returned live by Google's ListModels API
    const merged = Array.from(new Set([...discoveredGeminiModels, ...base]));
    return merged;
  }, [state.settings.selectedProvider, discoveredGeminiModels]);

  const activeConversation = useMemo(
    () =>
      state.conversations.find((c) => c.id === selectedConvId) || state.conversations[0],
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

  const excludedProjects = useMemo(
    () => state.projects.filter((p) => !p.isDeleted && p.excludeFromAgent),
    [state.projects]
  );

  const allowedProjects = useMemo(
    () => state.projects.filter((p) => !p.isDeleted && !p.excludeFromAgent),
    [state.projects]
  );

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [
    activeConversation?.messages.length,
    liveAgentRunState?.isRunning,
    liveAgentRunState?.steps.length,
  ]);

  const handleSend = async (customPrompt?: string) => {
    const text = (customPrompt ?? promptInput).trim();
    if (!text || !activeConversation) return;
    setPromptInput('');
    setIsSending(true);
    try {
      await sendAgentPrompt(text, activeConversation.id, scopeProjectId);
    } finally {
      setIsSending(false);
    }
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

  // FR-7.14: Voice-to-Text Input in Hebrew & English
  const toggleVoiceDictation = () => {
    if (isListeningVoice) {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // ignore
        }
      }
      setIsListeningVoice(false);
      return;
    }

    const SpeechRecognition =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

    if (SpeechRecognition) {
      const recognition = new SpeechRecognition();
      recognition.lang = voiceLang;
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;
      recognition.onresult = (event: any) => {
        const transcript = event.results?.[0]?.[0]?.transcript || '';
        if (transcript) {
          setPromptInput((prev) => (prev ? `${prev} ${transcript}` : transcript));
        }
        setIsListeningVoice(false);
      };
      recognition.onerror = () => {
        setIsListeningVoice(false);
      };
      recognition.onend = () => {
        setIsListeningVoice(false);
      };
      recognitionRef.current = recognition;
      setIsListeningVoice(true);
      recognition.start();
    } else {
      // Fallback sample dictation when browser SpeechRecognition API is unavailable
      setIsListeningVoice(true);
      window.setTimeout(() => {
        const sample =
          voiceLang === 'he-IL'
            ? 'סכם לי את הפגישה האחרונה ותציע משימות חדשות לפרויקט'
            : 'Summarize the latest architecture page and propose an edit adding a security checklist';
        setPromptInput((prev) => (prev ? `${prev} ${sample}` : sample));
        setIsListeningVoice(false);
      }, 1200);
    }
  };

  // Dedicated Review Inbox Mode (FR-10.6 & FR-7.9)
  if (mode === 'review-inbox') {
    const pendingProposals = state.editProposals.filter((p) => p.status === 'pending');
    const resolvedProposals = state.editProposals.filter((p) => p.status !== 'pending');

    return (
      <div className="space-y-6">
        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xs flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <GitCompare className="w-5 h-5 text-indigo-600" />
              {t.nav.reviewInbox} ({pendingProposals.length} Pending)
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              Every edit proposed by the AI Agent or background Routines waits here for your side-by-side before/after approval (FR-7.9, FR-10.6).
            </p>
          </div>
        </div>

        {pendingProposals.length === 0 ? (
          <div className="p-10 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center text-slate-500 text-sm">
            🎉 No pending agent edit proposals! You can ask the AI Agent to edit any page or run a Routine to generate a new diff proposal.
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

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 h-[calc(100vh-11rem)] min-h-[580px]">
      {/* Left Sidebar: Conversations, Model Switcher, Privacy Firewall & Agent Memory */}
      <div className="lg:col-span-4 flex flex-col gap-4 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 overflow-y-auto">
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-sm text-slate-900 dark:text-white flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-indigo-600" />
            {t.agent.title}
          </h3>
          <button
            onClick={() => {
              const created = createNewConversation(scopeProjectId);
              setSelectedConvId(created.id);
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700"
          >
            <Plus className="w-3.5 h-3.5" /> New Chat
          </button>
        </div>

        {/* Switchable AI Provider & Model (FR-7.1) */}
        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">
              AI Provider &amp; Model
            </label>
            {state.settings.apiKeys[state.settings.selectedProvider]?.trim() ? (
              <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 className="w-3 h-3" /> Key Ready
              </span>
            ) : (
              <button
                type="button"
                onClick={() => setActiveNav('settings')}
                className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-600 dark:text-amber-400 hover:underline"
              >
                <AlertCircle className="w-3 h-3" /> Add API Key
              </button>
            )}
          </div>
          <div className="grid grid-cols-3 gap-1">
            {(['gemini', 'claude', 'openai'] as AIProviderId[]).map((prov) => (
              <button
                key={prov}
                onClick={() =>
                  updateSettings({
                    selectedProvider: prov,
                    selectedModelId: PROVIDER_MODELS[prov].models[0],
                  })
                }
                className={`py-1.5 px-2 rounded-lg text-xs font-semibold capitalize transition ${
                  state.settings.selectedProvider === prov
                    ? 'bg-indigo-600 text-white shadow-2xs'
                    : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
                }`}
              >
                {prov}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            <select
              value={
                availableModelsForProvider.includes(state.settings.selectedModelId)
                  ? state.settings.selectedModelId
                  : availableModelsForProvider[0]
              }
              onChange={(e) => updateSettings({ selectedModelId: e.target.value })}
              className="flex-1 min-w-0 px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              {availableModelsForProvider.map((m) => (
                <option key={m} value={m}>
                  {MODEL_LABELS[m] || m}
                </option>
              ))}
            </select>
            {state.settings.selectedProvider === 'gemini' && geminiApiKey && (
              <button
                type="button"
                onClick={handleRefreshGeminiModels}
                disabled={isRefreshingModels}
                title="Refresh available Gemini models from your API key"
                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-500 hover:text-indigo-600 dark:hover:text-indigo-400 transition disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingModels ? 'animate-spin' : ''}`} />
              </button>
            )}
          </div>
        </div>

        {/* Token Usage Tracker */}
        <div className="p-3 rounded-xl bg-amber-50/50 dark:bg-amber-950/20 border border-amber-200/80 dark:border-amber-900/60 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300">
              <Coins className="w-3.5 h-3.5" />
              Token Usage
            </span>
            {(state.aiTokenUsage?.totalTokens || 0) > 0 && (
              <button
                type="button"
                onClick={resetAiTokenUsage}
                className="text-[10px] font-medium text-slate-500 hover:text-rose-600 dark:hover:text-rose-400"
                title="Reset cumulative total token counter"
              >
                Reset Total
              </button>
            )}
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs">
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
            <div className="p-2 rounded-lg bg-white/90 dark:bg-slate-900/80 border border-amber-200/60 dark:border-amber-900/40">
              <div className="text-[10px] text-slate-500">
                All Chats ({state.aiTokenUsage?.requestsCount || 0} turns)
              </div>
              <div className="font-mono font-bold text-amber-700 dark:text-amber-300">
                {formatTokenCount(state.aiTokenUsage?.totalTokens || 0)}
              </div>
              <div className="text-[10px] text-slate-400 font-mono">
                {formatTokenCount(state.aiTokenUsage?.promptTokens || 0)} in ·{' '}
                {formatTokenCount(state.aiTokenUsage?.completionTokens || 0)} out
              </div>
            </div>
          </div>
        </div>

        {/* Project Scope Selector (FR-7.2) */}
        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2">
          <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">
            Knowledge Scope (FR-7.2)
          </label>
          <select
            value={scopeProjectId || 'all'}
            onChange={(e) =>
              setScopeProjectId(e.target.value === 'all' ? null : e.target.value)
            }
            className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
          >
            <option value="all">🌐 {t.agent.scopeAll}</option>
            {allowedProjects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.icon} {p.name}
              </option>
            ))}
          </select>

          {/* Excluded Projects Privacy Indicator (FR-1.6) */}
          {excludedProjects.length > 0 && (
            <div className="flex items-start gap-2 p-2 rounded-lg bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-800/60 text-[11px] text-amber-800 dark:text-amber-300">
              <Lock className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>
                <strong>Privacy Lock Active:</strong>{' '}
                {excludedProjects.map((p) => p.name).join(', ')} is marked{' '}
                <em>Exclude from AI Agent</em> and is strictly blocked from tools &amp; prompts.
              </span>
            </div>
          )}
        </div>

        {/* Persistent Agent Memory Panel (Synced via Firestore) */}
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

        {/* Quick Prompt Starters */}
        <div className="space-y-1.5">
          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
            Try Multi-Step &amp; Tool Actions
          </span>
          {[
            'Check my calendar events and open tasks this week, then suggest a prioritized focus plan',
            'Read the Architecture Overview page and propose a page edit adding a Q1 security checklist',
            'Schedule a calendar event tomorrow from 14:00 to 15:00 titled "Deep Work" in Grape color',
            'Remember that I prefer high-priority tasks due at 09:30 and Deep Work events in Grape color',
            'סכם לי את המשימות הפתוחות והאירועים הקרובים שלי',
          ].map((sample, i) => (
            <button
              key={i}
              onClick={() => handleSend(sample)}
              disabled={isSending}
              dir={detectTextDirection(sample)}
              className="w-full text-left px-3 py-2 rounded-xl text-xs bg-slate-50 dark:bg-slate-800/70 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 border border-slate-200/80 dark:border-slate-700/80 text-slate-700 dark:text-slate-200 transition disabled:opacity-50"
            >
              ✨ {sample}
            </button>
          ))}
        </div>

        {/* Conversations List */}
        <div className="flex-1 space-y-1.5 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Conversations
            </span>
            {activeConversation && (
              <button
                onClick={() => clearConversationMessages(activeConversation.id)}
                className="text-[11px] text-slate-400 hover:text-slate-600 inline-flex items-center gap-1"
              >
                <RotateCcw className="w-3 h-3" /> Reset
              </button>
            )}
          </div>
          {state.conversations.map((c) => (
            <button
              key={c.id}
              onClick={() => setSelectedConvId(c.id)}
              className={`w-full text-left px-3 py-2 rounded-xl text-xs font-medium truncate transition ${
                activeConversation?.id === c.id
                  ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800'
                  : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400'
              }`}
            >
              💬 {c.title}
            </button>
          ))}
        </div>
      </div>

      {/* Right Column: Chat Stream, Plan & Steps Telemetry, Diff Review Cards & Input */}
      <div className="lg:col-span-8 flex flex-col bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden shadow-2xs">
        {/* Safety Guardrail & Telemetry Header */}
        <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-slate-600 dark:text-slate-300 font-medium">
            🛡️ {t.agent.safetyNotice}
          </span>
          <div className="flex items-center gap-2">
            {activeConversation?.rollingSummary && (
              <span
                title={activeConversation.rollingSummary}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-fuchsia-100 dark:bg-fuchsia-950 text-fuchsia-700 dark:text-fuchsia-300 text-[10px] font-semibold"
              >
                <Brain className="w-3 h-3" /> Rolling Summary Active
              </span>
            )}
            {conversationTokenTotals.total > 0 && (
              <span
                title={`Input: ${formatTokenCount(conversationTokenTotals.prompt)} | Output: ${formatTokenCount(conversationTokenTotals.completion)}${conversationTokenTotals.thoughts > 0 ? ` | Thinking: ${formatTokenCount(conversationTokenTotals.thoughts)}` : ''}`}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100/80 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 font-mono text-[10px] font-semibold"
              >
                <Coins className="w-3 h-3" />
                {formatTokenCount(conversationTokenTotals.total)} tok
              </span>
            )}
            <span className="font-mono text-[11px] text-indigo-600 dark:text-indigo-400">
              Model: {state.settings.selectedModelId}
            </span>
          </div>
        </div>

        {/* Messages Scroll Area */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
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

                  {/* Assistant Model & Token Usage Footer */}
                  {!isUser && (msg.tokenUsage || msg.modelUsed) && (
                    <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-400 dark:text-slate-500 px-1">
                      {msg.modelUsed && (
                        <span className="font-mono">{msg.modelUsed}</span>
                      )}
                      {msg.tokenUsage && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800/90 text-slate-600 dark:text-slate-300 font-mono">
                          <Coins className="w-2.5 h-2.5 text-amber-500" />
                          {formatTokenCount(msg.tokenUsage.totalTokens)} tokens (
                          {formatTokenCount(msg.tokenUsage.promptTokens)} in ·{' '}
                          {formatTokenCount(msg.tokenUsage.completionTokens)} out
                          {msg.tokenUsage.thoughtsTokens
                            ? ` · ${formatTokenCount(msg.tokenUsage.thoughtsTokens)} think`
                            : ''}
                          )
                        </span>
                      )}
                    </div>
                  )}

                  {/* Compact Tool Summary Pills */}
                  {msg.toolCalls && msg.toolCalls.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {msg.toolCalls.map((tc, idx) => (
                        <span
                          key={`${tc.name}-${idx}`}
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-medium border ${
                            tc.ok
                              ? 'bg-indigo-50/70 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border-indigo-200/70 dark:border-indigo-800/70'
                              : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                          }`}
                        >
                          <Wrench className="w-3 h-3 shrink-0" />
                          <span>{tc.summary}</span>
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Created / Edited Items Badges */}
                  {msg.createdItems && msg.createdItems.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {msg.createdItems.map((ci) => (
                        <button
                          key={`${ci.id}-${ci.action || 'created'}`}
                          onClick={() => navigateToItem(ci.type, ci.id, ci.projectId)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 transition"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>
                            {ci.action === 'edited' ? 'Edited' : 'Created'}{' '}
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
                        Non-Deletion Guardrail (FR-7.10) — Manual User Action Required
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

          {/* Live Step-by-Step Orchestration Telemetry Card */}
          {liveAgentRunState?.isRunning && (
            <div className="flex items-start gap-3">
              <div className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0 bg-violet-100 dark:bg-violet-950 text-violet-700 dark:text-violet-300">
                <Bot className="w-4 h-4" />
              </div>

              <div className="max-w-2xl flex-1 p-4 rounded-2xl rounded-tl-xs border border-indigo-200 dark:border-indigo-800/80 bg-indigo-50/40 dark:bg-indigo-950/25 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-indigo-700 dark:text-indigo-300">
                    <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                    <span>{liveAgentRunState.currentLabel}</span>
                  </div>
                  {liveAgentRunState.tokenUsage && liveAgentRunState.tokenUsage.totalTokens > 0 && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/80 dark:bg-slate-900/80 border border-indigo-200 dark:border-indigo-800 font-mono text-[10px] text-slate-600 dark:text-slate-300">
                      <Coins className="w-3 h-3 text-amber-500" />
                      {formatTokenCount(liveAgentRunState.tokenUsage.totalTokens)} tok so far
                    </span>
                  )}
                </div>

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
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        {/* Bottom Prompt Bar with Voice-to-Text (FR-7.14) */}
        <div className="p-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900">
          <div className="flex items-end gap-2">
            {/* Voice Language Selector & Mic Button */}
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() =>
                  setVoiceLang((prev) => (prev === 'he-IL' ? 'en-US' : 'he-IL'))
                }
                className="px-2 py-2 rounded-xl text-[11px] font-bold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300"
                title="Switch Voice Dictation Language (Hebrew / English)"
              >
                {voiceLang === 'he-IL' ? '🇮🇱 עב' : '🇺🇸 EN'}
              </button>
              <button
                type="button"
                onClick={toggleVoiceDictation}
                className={`p-2.5 rounded-xl border transition ${
                  isListeningVoice
                    ? 'bg-rose-600 text-white border-rose-600 animate-pulse'
                    : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100'
                }`}
                title="Voice-to-Text Input (Hebrew & English - FR-7.14)"
              >
                {isListeningVoice ? (
                  <MicOff className="w-4 h-4" />
                ) : (
                  <Mic className="w-4 h-4" />
                )}
              </button>
            </div>

            <textarea
              dir={detectTextDirection(promptInput)}
              value={promptInput}
              onChange={(e) => setPromptInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              rows={2}
              placeholder={t.agent.placeholder}
              className="flex-1 px-3.5 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-none"
            />

            <button
              onClick={() => handleSend()}
              disabled={isSending || !promptInput.trim()}
              className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold text-sm inline-flex items-center gap-1.5 transition disabled:opacity-40"
            >
              <Send className="w-4 h-4" />
              <span>{isSending ? 'Running...' : 'Send'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
