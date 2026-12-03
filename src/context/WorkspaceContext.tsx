import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AgentConversation,
  AgentEditProposal,
  AgentMemoryCategory,
  AgentMemoryItem,
  AgentMessage,
  AgentRunStep,
  AgentTokenUsage,
  AppSettings,
  CanvasBoard,
  CanvasConnector,
  CanvasNode,
  CanvasVersionSnapshot,
  CalendarEvent,
  MeetingNote,
  PageBlock,
  PageDocument,
  PriorityLevel,
  Project,
  RecurrenceRule,
  Routine,
  RoutineClaim,
  RoutineRunLog,
  Subfolder,
  Task,
  TaskList,
  TaskSourceType,
  TaskTag,
  WorkspaceFile,
  WorkspaceState,
} from '../types/domain';
import {
  FirestoreRestSyncBackend,
  loadWorkspaceFromLocalDb,
  saveWorkspaceToLocalDb,
  SyncMutation,
  resolvePageConflict,
  resolveTaskConflict,
} from '../services/syncEngine';
import { createInitialWorkspaceState } from '../services/seedData';
import { AgentToolExecutors, LiveAgentProgress, runAgentTurn } from '../services/aiAgentService';
import { maybeSummarizeConversationHistory } from '../services/agentMemoryService';
import { transcribeAndSummarizeMeetingAudio } from '../services/mediaAiService';
import { isEmailAllowedByPolicy } from '../services/searchEngine';
import {
  extractGoogleClientId,
  signInWithGoogleOAuth,
  validateGoogleAccessToken,
  revokeGoogleAccessToken,
} from '../services/googleAuthService';
import {
  getOrCreateDriveFolder,
  uploadFileToDrive,
  downloadFileFromDrive,
  listDriveFolderFiles,
  renameFileInDrive,
  trashFileInDrive,
  untrashFileInDrive,
  deleteFilePermanentlyFromDrive,
  testGoogleDriveConnection,
} from '../services/googleDriveService';
import {
  DEFAULT_EVENT_COLOR_ID,
  getGoogleEventColorHex,
  fetchAllowedGmailMessages,
  fetchGoogleCalendarEvents,
  createGoogleCalendarEvent,
  updateGoogleCalendarEvent,
  deleteGoogleCalendarEvent,
} from '../services/googleWorkspaceService';
import {
  pushBatchMutationsToFirestore,
  testFirestoreConnection,
  pushFullWorkspaceToFirestore,
  pullAllWorkspaceFromFirestore,
  subscribeToFirestoreSync,
} from '../services/firestoreSyncService';

export type ActiveNavSection =
  | 'home'
  | 'project'
  | 'all-tasks'
  | 'calendar'
  | 'search'
  | 'agent'
  | 'review-inbox'
  | 'routines'
  | 'gmail'
  | 'android-widget'
  | 'trash'
  | 'settings';

export type ProjectSubTab = 'overview' | 'tasks' | 'pages' | 'files' | 'canvases' | 'meetings';

export interface ActiveProjectFile {
  type: 'page' | 'canvas' | 'meeting' | 'file' | 'new-meeting';
  id: string;
  folderId?: string | null;
}

export interface AgentPromptRef {
  type: 'project' | 'folder' | 'page' | 'file' | 'meeting' | 'canvas';
  id: string;
  name: string;
  projectId?: string;
}

interface WorkspaceContextValue {
  state: WorkspaceState;
  isLoaded: boolean;
  activeNav: ActiveNavSection;
  setActiveNav: (nav: ActiveNavSection) => void;
  selectedProjectId: string | null;
  setSelectedProjectId: (id: string | null) => void;
  selectedFolderId: string | null;
  setSelectedFolderId: (id: string | null) => void;
  projectSubTab: ProjectSubTab;
  setProjectSubTab: (tab: ProjectSubTab) => void;
  selectedPageId: string | null;
  setSelectedPageId: (id: string | null) => void;
  selectedCanvasId: string | null;
  setSelectedCanvasId: (id: string | null) => void;
  selectedMeetingId: string | null;
  setSelectedMeetingId: (id: string | null) => void;
  selectedFileId: string | null;
  setSelectedFileId: (id: string | null) => void;
  activeProjectFile: ActiveProjectFile | null;
  setActiveProjectFile: (file: ActiveProjectFile | null) => void;
  quickCaptureMode: 'none' | 'task' | 'voice-agent' | 'text-agent';
  setQuickCaptureMode: (mode: 'none' | 'task' | 'voice-agent' | 'text-agent') => void;
  agentPromptDraft: string;
  setAgentPromptDraft: React.Dispatch<React.SetStateAction<string>>;
  agentPromptRefs: AgentPromptRef[];
  setAgentPromptRefs: React.Dispatch<React.SetStateAction<AgentPromptRef[]>>;
  agentSelectedConvId: string | null;
  setAgentSelectedConvId: (id: string | null) => void;

  // Project & Subfolder actions
  createProject: (name: string, description: string, icon: string, color: string) => Project;
  updateProject: (id: string, patch: Partial<Project>) => void;
  deleteProjectToTrash: (id: string) => void;
  createSubfolder: (projectId: string, parentId: string | null, name: string, icon?: string) => Subfolder;
  deleteSubfolderToTrash: (id: string) => void;
  moveItemToLocation: (
    itemType: 'task' | 'page' | 'file' | 'canvas' | 'meeting' | 'subfolder',
    itemId: string,
    targetProjectId: string,
    targetFolderId: string | null
  ) => void;
  reorderProjectItems: (
    orderedItems: Array<{
      itemType: 'page' | 'file' | 'canvas' | 'meeting' | 'subfolder';
      itemId: string;
      folderId: string | null;
      order: number;
    }>
  ) => void;

  // Task & Tag actions
  createTask: (input: {
    projectId: string;
    folderId?: string | null;
    taskListId?: string;
    title: string;
    description?: string;
    dueDate?: string;
    dueTime?: string;
    priority?: PriorityLevel;
    reminderMinutesBefore?: number | null;
    recurrence?: RecurrenceRule;
    tagIds?: string[];
    attachmentFileIds?: string[];
    syncToGoogleCalendar?: boolean;
    sourceType?: TaskSourceType;
    sourceId?: string;
    sourceTitle?: string;
    sourceUrl?: string;
  }) => Task;
  updateTask: (id: string, patch: Partial<Task>) => void;
  toggleTaskCompletion: (id: string) => void;
  deleteTaskToTrash: (id: string) => void;
  createTaskList: (projectId: string, name: string, showInAndroidWidget?: boolean) => TaskList;
  toggleTaskListWidgetVisibility: (taskListId: string) => void;
  createTag: (name: string, color: string) => TaskTag;

  // Page & Block actions
  createPage: (projectId: string, folderId: string | null, title: string, icon?: string, initialBlocks?: PageBlock[], createdByAgent?: boolean) => PageDocument;
  updatePage: (id: string, patch: Partial<PageDocument>, snapshotReason?: { reason: 'manual_snapshot' | 'agent_edit'; summary: string }) => void;
  restorePageVersion: (pageId: string, versionId: string) => void;
  deletePageToTrash: (id: string) => void;

  // File & OCR actions
  uploadWorkspaceFile: (
    file: File,
    projectId: string,
    folderId: string | null,
    taskId?: string | null,
    onCreated?: (placeholder: WorkspaceFile) => void
  ) => Promise<WorkspaceFile>;
  renameWorkspaceFile: (id: string, newName: string) => void;
  hydrateFileFromDrive: (id: string) => Promise<{ success: boolean; error?: string }>;
  deleteFileToTrash: (id: string) => void;

  // Canvas actions
  createCanvas: (
    projectId: string,
    folderId: string | null,
    title: string,
    initialNodes?: CanvasNode[],
    initialConnectors?: CanvasConnector[]
  ) => CanvasBoard;
  updateCanvas: (id: string, patch: Partial<CanvasBoard>) => void;
  restoreCanvasVersion: (canvasId: string, versionId: string) => void;
  deleteCanvasToTrash: (id: string) => void;

  // Meeting actions
  createMeetingNote: (input: {
    projectId: string;
    folderId: string | null;
    title: string;
    captureMode: 'mic_only' | 'mic_and_system_audio';
    durationSec: number;
    userLiveNotes: string;
    audioDataUrl?: string;
    audioMimeType?: string;
    liveSegments?: MeetingNote['segments'];
  }) => Promise<MeetingNote>;
  updateMeetingNote: (id: string, patch: Partial<MeetingNote>) => void;
  renameMeetingSpeaker: (meetingId: string, speakerId: string, newLabel: string) => void;
  deleteMeetingOriginalAudio: (meetingId: string) => void;
  handleMeetingTaskSuggestion: (
    meetingId: string,
    suggestionId: string,
    decision: 'accept' | 'reject',
    editedTitle?: string
  ) => void;
  deleteMeetingToTrash: (id: string) => void;

  // AI Agent, Live Telemetry, Memory & Diff Review actions
  liveAgentRunState: {
    isRunning: boolean;
    currentLabel: string;
    diagnosticStatus?: string;
    startedAt: number;
    planSteps: string[];
    steps: AgentRunStep[];
    streamingThought?: string;
    streamingText?: string;
    tokenUsage?: AgentTokenUsage;
  } | null;
  sendAgentPrompt: (prompt: string, conversationId: string, scopeProjectId: string | null) => Promise<void>;
  cancelAgentRun: () => void;
  resetAiTokenUsage: () => void;
  createNewConversation: (scopeProjectId: string | null) => AgentConversation;
  deleteConversation: (conversationId: string) => void;
  clearConversationMessages: (conversationId: string) => void;
  getAgentToolExecutors: () => AgentToolExecutors;
  appendLiveVoiceTurn: (
    conversationId: string,
    turn: {
      userText?: string;
      assistantText?: string;
      modelUsed?: string;
      tokenUsage?: AgentTokenUsage;
      editProposals?: AgentEditProposal[];
      toolCalls?: AgentMessage['toolCalls'];
      citations?: AgentMessage['citations'];
      createdItems?: AgentMessage['createdItems'];
      deletionSuggestion?: AgentMessage['deletionSuggestion'];
    }
  ) => void;
  addAgentMemory: (
    content: string,
    category?: AgentMemoryCategory,
    source?: 'user' | 'agent'
  ) => AgentMemoryItem;
  updateAgentMemory: (id: string, content: string, category?: AgentMemoryCategory) => void;
  deleteAgentMemory: (id: string) => void;
  applyEditProposalDecision: (
    proposalId: string,
    decision: 'accept_all' | 'accept_selected' | 'reject',
    selectedBlockIds?: string[]
  ) => void;
  createAgentProposalForPage: (pageId: string, instruction: string) => void;

  // Routines & Google Integrations
  createRoutine: (routine: Omit<Routine, 'id' | 'createdAt' | 'updatedAt'>) => Routine;
  updateRoutine: (id: string, patch: Partial<Routine>) => void;
  deleteRoutine: (id: string) => void;
  executeRoutineNow: (routineId: string, simulateLateMinutes?: number, simulateDeviceName?: string) => Promise<void>;
  extractTaskFromGmailMessage: (emailId: string, targetProjectId: string) => Task | null;
  deleteGmailMessage: (emailId: string) => void;
  restoreDismissedGmailMessages: () => void;
  syncGmailMessages: (override?: {
    accessToken?: string;
    allowedLabels?: string[];
    allowedSenders?: string[];
  }) => Promise<{ success: boolean; count: number; availableLabels: string[]; error?: string }>;
  syncGoogleCalendarEvents: (options?: {
    accessToken?: string;
    centerDate?: Date;
  }) => Promise<{ success: boolean; count: number; calendarsCount: number; error?: string }>;
  createCalendarEvent: (input: {
    title: string;
    date: string;
    startTime: string;
    endTime: string;
    colorId?: string;
    description?: string;
  }) => Promise<{ success: boolean; event?: CalendarEvent; error?: string }>;
  updateCalendarEvent: (input: {
    eventId: string;
    title?: string;
    date?: string;
    startTime?: string;
    endTime?: string;
    colorId?: string;
    description?: string;
  }) => Promise<{ success: boolean; event?: CalendarEvent; error?: string }>;
  deleteCalendarEvent: (eventId: string) => Promise<{ success: boolean; error?: string }>;

  // Google & Cloud Sync Actions (Google Sign-In, Google Drive, Firestore)
  signInWithGoogle: (clientId?: string) => Promise<{
    success: boolean;
    email?: string;
    displayName?: string;
    folderId?: string;
    uploaded?: number;
    downloaded?: number;
    driveErrors?: string[];
    error?: string;
  }>;
  signOutGoogle: () => Promise<void>;
  testGoogleDrive: () => Promise<{ success: boolean; folderId?: string; fileCount?: number; error?: string }>;
  syncDriveFiles: (override?: {
    accessToken?: string;
    folderId?: string;
    folderName?: string;
  }) => Promise<{ uploaded: number; downloaded: number; errors: string[] }>;
  testFirestore: () => Promise<{ success: boolean; latencyMs?: number; error?: string }>;
  connectAndSyncFirestore: (
    overrideConfig?: Partial<AppSettings['firebaseConfig']>
  ) => Promise<{
    success: boolean;
    latencyMs?: number;
    readsCount: number;
    writesCount: number;
    error?: string;
  }>;
  pushWorkspaceToFirestore: () => Promise<{ success: boolean; writesCount: number; error?: string }>;
  pullWorkspaceFromFirestore: () => Promise<{ success: boolean; readsCount: number; error?: string }>;

  // Trash & Settings
  restoreTrashItem: (itemType: 'project' | 'subfolder' | 'task' | 'page' | 'file' | 'canvas' | 'meeting', id: string) => void;
  permanentlyPurgeTrashItem: (itemType: 'project' | 'subfolder' | 'task' | 'page' | 'file' | 'canvas' | 'meeting', id: string) => void;
  updateSettings: (patch: Partial<AppSettings>) => void;
  navigateToItem: (itemType: string, itemId: string, projectId?: string) => void;
}

function mergeItemsById<T extends { id: string; updatedAt?: string }>(
  localItems: T[],
  remoteItems?: T[],
  preserveLocalFields?: (winner: T, local: T) => T
): T[] {
  if (!remoteItems || remoteItems.length === 0) return localItems;
  const map = new Map<string, T>(localItems.map((item) => [item.id, item]));
  for (const rem of remoteItems) {
    const loc = map.get(rem.id);
    if (!loc) {
      map.set(rem.id, rem);
    } else {
      const winner =
        rem.updatedAt && loc.updatedAt
          ? rem.updatedAt > loc.updatedAt
            ? rem
            : loc
          : rem;
      map.set(rem.id, preserveLocalFields ? preserveLocalFields(winner, loc) : winner);
    }
  }
  return Array.from(map.values());
}

function mergeWorkspaceWithRemote(
  prev: WorkspaceState,
  remote: Partial<WorkspaceState>
): WorkspaceState {
  let mergedPages = [...prev.pages];
  if (remote.pages && remote.pages.length > 0) {
    const pageMap = new Map<string, PageDocument>(prev.pages.map((p) => [p.id, p]));
    for (const remPage of remote.pages) {
      const locPage = pageMap.get(remPage.id);
      pageMap.set(
        remPage.id,
        locPage ? resolvePageConflict(locPage, remPage) : remPage
      );
    }
    mergedPages = Array.from(pageMap.values());
  }

  let mergedTasks = [...prev.tasks];
  if (remote.tasks && remote.tasks.length > 0) {
    const taskMap = new Map<string, Task>(prev.tasks.map((t) => [t.id, t]));
    for (const remTask of remote.tasks) {
      const locTask = taskMap.get(remTask.id);
      taskMap.set(
        remTask.id,
        locTask ? resolveTaskConflict(locTask, remTask) : remTask
      );
    }
    mergedTasks = Array.from(taskMap.values());
  }

  return {
    ...prev,
    projects: mergeItemsById(prev.projects, remote.projects),
    subfolders: mergeItemsById(prev.subfolders, remote.subfolders),
    tasks: mergedTasks,
    pages: mergedPages,
    // Always preserve locally cached binary dataUrl / audioDataUrl since Firestore strips heavy binaries
    files: mergeItemsById(prev.files, remote.files, (winner, loc) => ({
      ...winner,
      dataUrl: winner.dataUrl || loc.dataUrl,
    })),
    canvases: mergeItemsById(prev.canvases, remote.canvases),
    meetings: mergeItemsById(prev.meetings, remote.meetings, (winner, loc) => ({
      ...winner,
      audioDataUrl: winner.audioDataUrl || loc.audioDataUrl,
    })),
    routines: mergeItemsById(prev.routines, remote.routines),
    agentMemories: mergeItemsById(prev.agentMemories || [], remote.agentMemories),
  };
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

function computeNextRecurrenceDate(currentDateStr: string | undefined, rule: RecurrenceRule): string {
  const base = currentDateStr ? new Date(`${currentDateStr}T12:00:00`) : new Date();
  const next = new Date(base.getTime());
  if (rule.frequency === 'daily') {
    next.setDate(next.getDate() + 1);
  } else if (rule.frequency === 'weekly') {
    next.setDate(next.getDate() + 7);
  } else if (rule.frequency === 'monthly') {
    next.setMonth(next.getMonth() + 1);
  } else if (rule.frequency === 'custom') {
    next.setDate(next.getDate() + Math.max(1, rule.intervalDays || 3));
  }
  return next.toISOString().slice(0, 10);
}

export const WorkspaceProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [state, setState] = useState<WorkspaceState>(() => createInitialWorkspaceState());
  const [isLoaded, setIsLoaded] = useState(false);

  const [activeNav, setActiveNav] = useState<ActiveNavSection>('home');
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>('proj-product-2026');
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [projectSubTab, setProjectSubTab] = useState<ProjectSubTab>('overview');
  const [selectedPageId, setSelectedPageId] = useState<string | null>('page-arch-overview');
  const [selectedCanvasId, setSelectedCanvasId] = useState<string | null>('canvas-system-flow');
  const [selectedMeetingId, setSelectedMeetingId] = useState<string | null>('meeting-bilingual-sync');
  const [selectedFileId, setSelectedFileId] = useState<string | null>('file-prd-architecture');
  const [activeProjectFile, setActiveProjectFile] = useState<ActiveProjectFile | null>({
    type: 'page',
    id: 'page-arch-overview',
  });
  const [quickCaptureMode, setQuickCaptureMode] = useState<'none' | 'task' | 'voice-agent' | 'text-agent'>('none');
  const [agentPromptDraft, setAgentPromptDraft] = useState<string>(() => {
    try {
      return localStorage.getItem('memory_hub_agent_draft') || '';
    } catch {
      return '';
    }
  });
  const [agentPromptRefs, setAgentPromptRefs] = useState<AgentPromptRef[]>([]);
  const [agentSelectedConvId, setAgentSelectedConvId] = useState<string | null>(null);

  useEffect(() => {
    try {
      if (agentPromptDraft) {
        localStorage.setItem('memory_hub_agent_draft', agentPromptDraft);
      } else {
        localStorage.removeItem('memory_hub_agent_draft');
      }
    } catch {
      // ignore storage errors
    }
  }, [agentPromptDraft]);
  const [liveAgentRunState, setLiveAgentRunState] = useState<{
    isRunning: boolean;
    currentLabel: string;
    diagnosticStatus?: string;
    startedAt: number;
    planSteps: string[];
    steps: AgentRunStep[];
    streamingThought?: string;
    streamingText?: string;
    tokenUsage?: AgentTokenUsage;
  } | null>(null);
  const agentAbortControllerRef = useRef<AbortController | null>(null);

  const pendingMutationsRef = useRef<SyncMutation[]>([]);
  const debounceTimerRef = useRef<number | null>(null);
  const didInitialCloudPullRef = useRef(false);

  // Load initial state from IndexedDB & handle URL query params for Android Widget quick-entry overlays (FR-12.3 - FR-12.6)
  useEffect(() => {
    let mounted = true;
    loadWorkspaceFromLocalDb().then((loaded) => {
      if (!mounted) return;
      setState(loaded);
      setIsLoaded(true);

      const params = new URLSearchParams(window.location.search);
      const mode = params.get('mode');
      if (mode === 'quick-task') setQuickCaptureMode('task');
      if (mode === 'quick-voice') setQuickCaptureMode('voice-agent');
      if (mode === 'quick-agent') setQuickCaptureMode('text-agent');
    });

    // Listen for Electron global shortcut IPC events (FR-13.2)
    const win = window as unknown as {
      electronAPI?: {
        onGlobalShortcut?: (cb: (action: string) => void) => void;
      };
    };
    if (win.electronAPI?.onGlobalShortcut) {
      win.electronAPI.onGlobalShortcut((action: string) => {
        if (action === 'quick-add-task') setQuickCaptureMode('task');
        if (action === 'open-agent') setActiveNav('agent');
        if (action === 'quick-voice-agent') setQuickCaptureMode('voice-agent');
      });
    }

    return () => {
      mounted = false;
    };
  }, []);

  // Apply RTL/LTR direction and Light/Dark theme to document root (FR-14.1, FR-14.3)
  useEffect(() => {
    const dir = state.settings.language === 'he' ? 'rtl' : 'ltr';
    document.documentElement.dir = dir;
    document.documentElement.lang = state.settings.language;

    const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
    const isDark =
      state.settings.theme === 'dark' || (state.settings.theme === 'system' && prefersDark);
    if (isDark) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [state.settings.language, state.settings.theme]);

  // Debounced Local Persistence + Firestore Spark Free-Tier Batch Sync (Section 6.4)
  const queueSyncMutation = useCallback(
    (collection: string, docId: string, operation: 'upsert' | 'delete', payload: unknown) => {
      pendingMutationsRef.current.push({
        collection,
        docId,
        operation,
        payload,
        timestamp: new Date().toISOString(),
      });
    },
    []
  );

  useEffect(() => {
    if (!isLoaded) return;

    // Immediately save to local IndexedDB for zero data loss (Section 9 Reliability)
    saveWorkspaceToLocalDb(state).then((byteSize) => {
      setState((prev) => {
        if (Math.abs(prev.usageStats.estimatedBytesUsed - byteSize) < 512) return prev;
        return {
          ...prev,
          usageStats: {
            ...prev.usageStats,
            estimatedBytesUsed: byteSize,
          },
        };
      });
    });

    // Debounce cloud sync writes by 5 seconds (Section 6.4: no write per keystroke)
    if (debounceTimerRef.current) {
      window.clearTimeout(debounceTimerRef.current);
    }

    if (pendingMutationsRef.current.length > 0) {
      debounceTimerRef.current = window.setTimeout(async () => {
        const batch = [...pendingMutationsRef.current];
        pendingMutationsRef.current = [];

        const dedupedCount = new Set(batch.map((b) => `${b.collection}:${b.docId}`)).size;
        const fbConfig = state.settings.firebaseConfig;
        let pushSucceeded = false;

        if (fbConfig.enabled && fbConfig.projectId && fbConfig.apiKey) {
          const res = await pushBatchMutationsToFirestore(fbConfig, batch);
          if (res.success) {
            pushSucceeded = true;
          } else {
            // Fallback to REST backend
            try {
              const backend = new FirestoreRestSyncBackend(fbConfig.projectId, fbConfig.apiKey);
              const restRes = await backend.pushBatchedMutations(batch);
              pushSucceeded = restRes.writesCount > 0;
            } catch {
              pushSucceeded = false;
            }
          }
        }

        setState((prev) => ({
          ...prev,
          usageStats: {
            ...prev.usageStats,
            writesToday: pushSucceeded
              ? prev.usageStats.writesToday + Math.max(1, dedupedCount)
              : prev.usageStats.writesToday,
            pendingBatchWrites: 0,
            lastSyncedAt: pushSucceeded ? new Date().toISOString() : prev.usageStats.lastSyncedAt,
            syncState: !navigator.onLine
              ? 'offline'
              : fbConfig.enabled && fbConfig.projectId && fbConfig.apiKey
              ? pushSucceeded
                ? 'synced'
                : 'offline'
              : prev.usageStats.syncState,
          },
        }));
      }, 5000);
    }
  }, [state, isLoaded]);

  // Initial cloud pull on startup when Firestore sync is already enabled & connected
  useEffect(() => {
    if (!isLoaded || didInitialCloudPullRef.current) return;
    const fbConfig = state.settings.firebaseConfig;
    if (!fbConfig.enabled || !fbConfig.connected || !fbConfig.projectId || !fbConfig.apiKey) {
      return;
    }
    didInitialCloudPullRef.current = true;
    pullAllWorkspaceFromFirestore(fbConfig).then((res) => {
      if (res.success && res.data) {
        setState((prev) => ({
          ...mergeWorkspaceWithRemote(prev, res.data!),
          usageStats: {
            ...prev.usageStats,
            readsToday: prev.usageStats.readsToday + res.readsCount,
            lastSyncedAt: new Date().toISOString(),
            syncState: 'synced',
          },
        }));
      }
    });
  }, [isLoaded, state.settings.firebaseConfig]);

  // Global keyboard shortcuts inside the window as well (`Ctrl+Shift+Space` -> Quick Task, `Ctrl+Shift+A` -> AI Agent, `Ctrl+K` -> Search)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setActiveNav('search');
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.code === 'Space') {
        e.preventDefault();
        setQuickCaptureMode('task');
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setActiveNav('agent');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // FR-6.5: Automatically transcribe offline-queued meetings when internet connection returns
  useEffect(() => {
    const processOfflineMeetings = async () => {
      if (!navigator.onLine) return;
      const queued = state.meetings.filter(
        (m) => !m.isDeleted && m.transcriptionStatus === 'queued_offline'
      );
      for (const m of queued) {
        const result = await transcribeAndSummarizeMeetingAudio(
          m.audioDataUrl,
          m.audioMimeType || 'audio/webm',
          m.userLiveNotes,
          m.title,
          state.settings
        );
        setState((prev) => ({
          ...prev,
          meetings: prev.meetings.map((item) =>
            item.id === m.id
              ? {
                  ...item,
                  transcriptionStatus: 'completed',
                  speakerLabels: result.speakerLabels,
                  segments: result.segments,
                  summary: result.summary,
                  keyPoints: result.keyPoints,
                  decisions: result.decisions,
                  taskSuggestions: result.taskSuggestions,
                  updatedAt: new Date().toISOString(),
                }
              : item
          ),
        }));
      }
    };
    window.addEventListener('online', processOfflineMeetings);
    return () => window.removeEventListener('online', processOfflineMeetings);
  }, [state.meetings, state.settings]);

  // FR-2.4: Task Reminder Local Notification Checker (Windows & Android)
  useEffect(() => {
    const interval = window.setInterval(() => {
      const now = new Date();
      state.tasks.forEach((task) => {
        if (
          task.isDeleted ||
          task.completed ||
          task.reminderNotified ||
          task.reminderMinutesBefore == null ||
          !task.dueDate
        ) {
          return;
        }
        const dueDateTime = new Date(`${task.dueDate}T${task.dueTime || '09:00'}:00`);
        const triggerTime = new Date(
          dueDateTime.getTime() - task.reminderMinutesBefore * 60 * 1000
        );
        if (now >= triggerTime && now.getTime() - triggerTime.getTime() < 3600 * 1000) {
          if ('Notification' in window && Notification.permission === 'granted') {
            new Notification(`Memory Hub Reminder: ${task.title}`, {
              body: task.description || `Due ${task.dueDate} ${task.dueTime || ''}`,
            });
          }
          setState((prev) => ({
            ...prev,
            tasks: prev.tasks.map((t) =>
              t.id === task.id ? { ...t, reminderNotified: true } : t
            ),
          }));
        }
      });
    }, 30000);
    return () => window.clearInterval(interval);
  }, [state.tasks]);

  // --- Actions ---

  const createProject = useCallback(
    (name: string, description: string, icon: string, color: string): Project => {
      const now = new Date().toISOString();
      const proj: Project = {
        id: `proj-${Date.now()}`,
        name: name.trim() || 'Untitled Project',
        description,
        icon: icon || '📁',
        color: color || '#4F46E5',
        order: state.projects.length,
        isArchived: false,
        excludeFromAgent: false,
        isDeleted: false,
        createdAt: now,
        updatedAt: now,
      };
      const defaultList: TaskList = {
        id: `list-${Date.now()}`,
        projectId: proj.id,
        folderId: null,
        name: 'General Tasks',
        order: 0,
        showInAndroidWidget: true,
        createdAt: now,
        updatedAt: now,
      };
      queueSyncMutation('projects', proj.id, 'upsert', proj);
      setState((prev) => ({
        ...prev,
        projects: [...prev.projects, proj],
        taskLists: [...prev.taskLists, defaultList],
      }));
      setSelectedProjectId(proj.id);
      setSelectedFolderId(null);
      setActiveNav('project');
      return proj;
    },
    [state.projects.length, queueSyncMutation]
  );

  const updateProject = useCallback(
    (id: string, patch: Partial<Project>) => {
      const now = new Date().toISOString();
      queueSyncMutation('projects', id, 'upsert', patch);
      setState((prev) => ({
        ...prev,
        projects: prev.projects.map((p) =>
          p.id === id ? { ...p, ...patch, updatedAt: now } : p
        ),
      }));
    },
    [queueSyncMutation]
  );

  const deleteProjectToTrash = useCallback(
    (id: string) => {
      const now = new Date().toISOString();
      queueSyncMutation('projects', id, 'delete', { isDeleted: true, deletedAt: now });
      setState((prev) => ({
        ...prev,
        projects: prev.projects.map((p) =>
          p.id === id ? { ...p, isDeleted: true, deletedAt: now, updatedAt: now } : p
        ),
      }));
      if (selectedProjectId === id) {
        setActiveNav('home');
      }
    },
    [selectedProjectId, queueSyncMutation]
  );

  const createSubfolder = useCallback(
    (projectId: string, parentId: string | null, name: string, icon = '📂'): Subfolder => {
      const now = new Date().toISOString();
      const folder: Subfolder = {
        id: `folder-${Date.now()}`,
        projectId,
        parentId,
        name: name.trim() || 'New Subfolder',
        icon,
        order: state.subfolders.length,
        isDeleted: false,
        createdAt: now,
        updatedAt: now,
      };
      queueSyncMutation('subfolders', folder.id, 'upsert', folder);
      setState((prev) => ({
        ...prev,
        subfolders: [...prev.subfolders, folder],
      }));
      return folder;
    },
    [state.subfolders.length, queueSyncMutation]
  );

  const deleteSubfolderToTrash = useCallback(
    (id: string) => {
      const now = new Date().toISOString();
      queueSyncMutation('subfolders', id, 'delete', { isDeleted: true });
      setState((prev) => ({
        ...prev,
        subfolders: prev.subfolders.map((f) =>
          f.id === id ? { ...f, isDeleted: true, deletedAt: now, updatedAt: now } : f
        ),
      }));
      if (selectedFolderId === id) setSelectedFolderId(null);
    },
    [selectedFolderId, queueSyncMutation]
  );

  // FR-1.4: Move any item between projects and folders
  const moveItemToLocation = useCallback(
    (
      itemType: 'task' | 'page' | 'file' | 'canvas' | 'meeting' | 'subfolder',
      itemId: string,
      targetProjectId: string,
      targetFolderId: string | null
    ) => {
      const now = new Date().toISOString();
      queueSyncMutation(itemType, itemId, 'upsert', { targetProjectId, targetFolderId });
      setState((prev) => {
        if (itemType === 'task') {
          return {
            ...prev,
            tasks: prev.tasks.map((t) =>
              t.id === itemId
                ? { ...t, projectId: targetProjectId, folderId: targetFolderId, updatedAt: now }
                : t
            ),
          };
        }
        if (itemType === 'page') {
          return {
            ...prev,
            pages: prev.pages.map((p) =>
              p.id === itemId
                ? { ...p, projectId: targetProjectId, folderId: targetFolderId, updatedAt: now }
                : p
            ),
          };
        }
        if (itemType === 'file') {
          return {
            ...prev,
            files: prev.files.map((f) =>
              f.id === itemId
                ? { ...f, projectId: targetProjectId, folderId: targetFolderId, updatedAt: now }
                : f
            ),
          };
        }
        if (itemType === 'canvas') {
          return {
            ...prev,
            canvases: prev.canvases.map((c) =>
              c.id === itemId
                ? { ...c, projectId: targetProjectId, folderId: targetFolderId, updatedAt: now }
                : c
            ),
          };
        }
        if (itemType === 'meeting') {
          return {
            ...prev,
            meetings: prev.meetings.map((m) =>
              m.id === itemId
                ? { ...m, projectId: targetProjectId, folderId: targetFolderId, updatedAt: now }
                : m
            ),
          };
        }
        if (itemType === 'subfolder') {
          return {
            ...prev,
            subfolders: prev.subfolders.map((sf) =>
              sf.id === itemId && targetFolderId !== itemId
                ? { ...sf, projectId: targetProjectId, parentId: targetFolderId, updatedAt: now }
                : sf
            ),
          };
        }
        return prev;
      });
    },
    [queueSyncMutation]
  );

  const reorderProjectItems = useCallback(
    (
      orderedItems: Array<{
        itemType: 'page' | 'file' | 'canvas' | 'meeting' | 'subfolder';
        itemId: string;
        folderId: string | null;
        order: number;
      }>
    ) => {
      const now = new Date().toISOString();
      const mapByTypeAndId = new Map<
        string,
        { folderId: string | null; order: number }
      >();
      orderedItems.forEach((it) => {
        mapByTypeAndId.set(`${it.itemType}:${it.itemId}`, {
          folderId: it.folderId,
          order: it.order,
        });
        queueSyncMutation(it.itemType, it.itemId, 'upsert', {
          folderId: it.folderId,
          order: it.order,
        });
      });

      setState((prev) => ({
        ...prev,
        pages: prev.pages.map((p) => {
          const hit = mapByTypeAndId.get(`page:${p.id}`);
          return hit
            ? { ...p, folderId: hit.folderId, order: hit.order, updatedAt: now }
            : p;
        }),
        canvases: prev.canvases.map((c) => {
          const hit = mapByTypeAndId.get(`canvas:${c.id}`);
          return hit
            ? { ...c, folderId: hit.folderId, order: hit.order, updatedAt: now }
            : c;
        }),
        meetings: prev.meetings.map((m) => {
          const hit = mapByTypeAndId.get(`meeting:${m.id}`);
          return hit
            ? { ...m, folderId: hit.folderId, order: hit.order, updatedAt: now }
            : m;
        }),
        files: prev.files.map((f) => {
          const hit = mapByTypeAndId.get(`file:${f.id}`);
          return hit
            ? { ...f, folderId: hit.folderId, order: hit.order, updatedAt: now }
            : f;
        }),
        subfolders: prev.subfolders.map((sf) => {
          const hit = mapByTypeAndId.get(`subfolder:${sf.id}`);
          return hit && hit.folderId !== sf.id
            ? { ...sf, parentId: hit.folderId, order: hit.order, updatedAt: now }
            : sf;
        }),
      }));
    },
    [queueSyncMutation]
  );

  const createTask = useCallback(
    (input: {
      projectId: string;
      folderId?: string | null;
      taskListId?: string;
      title: string;
      description?: string;
      dueDate?: string;
      dueTime?: string;
      priority?: PriorityLevel;
      reminderMinutesBefore?: number | null;
      recurrence?: RecurrenceRule;
      tagIds?: string[];
      attachmentFileIds?: string[];
      syncToGoogleCalendar?: boolean;
      sourceType?: TaskSourceType;
      sourceId?: string;
      sourceTitle?: string;
      sourceUrl?: string;
    }): Task => {
      const now = new Date().toISOString();
      const defaultList =
        state.taskLists.find((l) => l.projectId === input.projectId) || state.taskLists[0];
      const taskId = `task-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

      const newTask: Task = {
        id: taskId,
        projectId: input.projectId,
        folderId: input.folderId ?? null,
        taskListId: input.taskListId || defaultList?.id || 'list-main-product',
        title: input.title.trim() || 'Untitled Task',
        description: input.description || '',
        completed: false,
        dueDate: input.dueDate,
        dueTime: input.dueTime,
        priority: input.priority || 'none',
        reminderMinutesBefore: input.reminderMinutesBefore ?? null,
        recurrence: input.recurrence || { frequency: 'none' },
        tagIds: input.tagIds || [],
        attachmentFileIds: input.attachmentFileIds || [],
        syncToGoogleCalendar: false,
        sourceType: input.sourceType || 'user',
        sourceId: input.sourceId,
        sourceTitle: input.sourceTitle,
        sourceUrl: input.sourceUrl,
        isDeleted: false,
        createdAt: now,
        updatedAt: now,
        fieldUpdatedAt: { title: now, completed: now, priority: now },
      };

      queueSyncMutation('tasks', newTask.id, 'upsert', newTask);

      setState((prev) => ({
        ...prev,
        tasks: [newTask, ...prev.tasks],
      }));

      return newTask;
    },
    [state.taskLists, queueSyncMutation]
  );

  const updateTask = useCallback(
    (id: string, patch: Partial<Task>) => {
      const now = new Date().toISOString();
      queueSyncMutation('tasks', id, 'upsert', patch);
      setState((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) => {
          if (t.id !== id) return t;
          const fieldTimes = { ...(t.fieldUpdatedAt || {}) };
          Object.keys(patch).forEach((k) => {
            fieldTimes[k] = now;
          });
          return { ...t, ...patch, updatedAt: now, fieldUpdatedAt: fieldTimes };
        }),
      }));
    },
    [queueSyncMutation]
  );

  // FR-2.5: Completing a recurring task automatically creates the next occurrence!
  const toggleTaskCompletion = useCallback(
    (id: string) => {
      const now = new Date().toISOString();
      queueSyncMutation('tasks', id, 'upsert', { toggleComplete: true, timestamp: now });

      setState((prev) => {
        const target = prev.tasks.find((t) => t.id === id);
        if (!target) return prev;
        const becomingCompleted = !target.completed;
        const nextTasks = prev.tasks.map((t) =>
          t.id === id
            ? {
                ...t,
                completed: becomingCompleted,
                completedAt: becomingCompleted ? now : undefined,
                updatedAt: now,
              }
            : t
        );

        if (becomingCompleted && target.recurrence && target.recurrence.frequency !== 'none') {
          const nextDueDate = computeNextRecurrenceDate(target.dueDate, target.recurrence);
          const nextOccurrence: Task = {
            ...target,
            id: `task-${Date.now()}-rec`,
            completed: false,
            completedAt: undefined,
            dueDate: nextDueDate,
            reminderNotified: false,
            createdAt: now,
            updatedAt: now,
          };
          nextTasks.unshift(nextOccurrence);
        }

        return {
          ...prev,
          tasks: nextTasks,
        };
      });
    },
    [queueSyncMutation]
  );

  const deleteTaskToTrash = useCallback(
    (id: string) => {
      const now = new Date().toISOString();
      const targetTask = state.tasks.find((t) => t.id === id);
      const linkedCalEvent = state.calendarEvents.find(
        (ev) =>
          ev.linkedTaskId === id ||
          (targetTask?.googleCalendarEventId &&
            ev.googleEventId === targetTask.googleCalendarEventId)
      );

      queueSyncMutation('tasks', id, 'delete', { isDeleted: true });
      setState((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === id ? { ...t, isDeleted: true, deletedAt: now, updatedAt: now } : t
        ),
        calendarEvents: prev.calendarEvents.filter(
          (ev) =>
            ev.linkedTaskId !== id &&
            !(
              targetTask?.googleCalendarEventId &&
              ev.googleEventId === targetTask.googleCalendarEventId
            )
        ),
      }));

      // Also delete the linked event from Google Calendar if it exists
      const realGcalId =
        (linkedCalEvent?.googleEventId && !linkedCalEvent.googleEventId.startsWith('gcal-')
          ? linkedCalEvent.googleEventId
          : undefined) ||
        (targetTask?.googleCalendarEventId &&
        !targetTask.googleCalendarEventId.startsWith('gcal-')
          ? targetTask.googleCalendarEventId
          : undefined);

      if (
        realGcalId &&
        state.settings.googleAccount.connected &&
        state.settings.googleAccount.accessToken
      ) {
        deleteGoogleCalendarEvent({
          accessToken: state.settings.googleAccount.accessToken,
          googleEventId: realGcalId,
          calendarId: linkedCalEvent?.calendarId || 'primary',
        }).catch((err) => console.warn('Failed to delete linked Google Calendar event:', err));
      }
    },
    [state.tasks, state.calendarEvents, state.settings.googleAccount, queueSyncMutation]
  );

  const createTaskList = useCallback(
    (projectId: string, name: string, showInAndroidWidget = true): TaskList => {
      const now = new Date().toISOString();
      const list: TaskList = {
        id: `list-${Date.now()}`,
        projectId,
        folderId: null,
        name: name.trim() || 'Task List',
        order: state.taskLists.length,
        showInAndroidWidget,
        createdAt: now,
        updatedAt: now,
      };
      setState((prev) => ({
        ...prev,
        taskLists: [...prev.taskLists, list],
        settings: showInAndroidWidget
          ? {
              ...prev.settings,
              androidWidgetSettings: {
                ...prev.settings.androidWidgetSettings,
                selectedTaskListIds: [
                  ...prev.settings.androidWidgetSettings.selectedTaskListIds,
                  list.id,
                ],
              },
            }
          : prev.settings,
      }));
      return list;
    },
    [state.taskLists.length]
  );

  const toggleTaskListWidgetVisibility = useCallback((taskListId: string) => {
    setState((prev) => {
      const selected = new Set(prev.settings.androidWidgetSettings.selectedTaskListIds);
      if (selected.has(taskListId)) {
        selected.delete(taskListId);
      } else {
        selected.add(taskListId);
      }
      return {
        ...prev,
        taskLists: prev.taskLists.map((l) =>
          l.id === taskListId ? { ...l, showInAndroidWidget: selected.has(taskListId) } : l
        ),
        settings: {
          ...prev.settings,
          androidWidgetSettings: {
            ...prev.settings.androidWidgetSettings,
            selectedTaskListIds: Array.from(selected),
          },
        },
      };
    });
  }, []);

  const createTag = useCallback((name: string, color: string): TaskTag => {
    const tag: TaskTag = {
      id: `tag-${Date.now()}`,
      name: name.trim(),
      color,
    };
    setState((prev) => ({
      ...prev,
      tags: [...prev.tags, tag],
    }));
    return tag;
  }, []);

  const createPage = useCallback(
    (
      projectId: string,
      folderId: string | null,
      title: string,
      icon = '📄',
      initialBlocks?: PageBlock[],
      createdByAgent = false
    ): PageDocument => {
      const now = new Date().toISOString();
      const page: PageDocument = {
        id: `page-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        projectId,
        folderId,
        title: title.trim() || 'Untitled Page',
        icon,
        createdByAgent,
        isDeleted: false,
        createdAt: now,
        updatedAt: now,
        versionHistory: [],
        blocks:
          initialBlocks && initialBlocks.length > 0
            ? initialBlocks
            : [
                {
                  id: `blk-${Date.now()}-1`,
                  type: 'heading1',
                  content: title.trim() || 'Untitled Page',
                  dir: 'auto',
                  updatedAt: now,
                },
                {
                  id: `blk-${Date.now()}-2`,
                  type: 'paragraph',
                  content: '',
                  dir: 'auto',
                  updatedAt: now,
                },
              ],
      };
      queueSyncMutation('pages', page.id, 'upsert', page);
      setState((prev) => ({
        ...prev,
        pages: [page, ...prev.pages],
      }));
      setSelectedPageId(page.id);
      return page;
    },
    [queueSyncMutation]
  );

  const updatePage = useCallback(
    (
      id: string,
      patch: Partial<PageDocument>,
      snapshotReason?: { reason: 'manual_snapshot' | 'agent_edit'; summary: string }
    ) => {
      const now = new Date().toISOString();
      queueSyncMutation('pages', id, 'upsert', patch);
      setState((prev) => ({
        ...prev,
        pages: prev.pages.map((p) => {
          if (p.id !== id) return p;
          const nextHistory = [...(p.versionHistory || [])];
          if (snapshotReason) {
            nextHistory.unshift({
              id: `ver-${Date.now()}`,
              pageId: p.id,
              timestamp: now,
              reason: snapshotReason.reason,
              summary: snapshotReason.summary,
              title: p.title,
              blocks: p.blocks,
            });
          }
          return {
            ...p,
            ...patch,
            versionHistory: nextHistory,
            updatedAt: now,
          };
        }),
      }));
    },
    [queueSyncMutation]
  );

  const restorePageVersion = useCallback(
    (pageId: string, versionId: string) => {
      const now = new Date().toISOString();
      setState((prev) => ({
        ...prev,
        pages: prev.pages.map((p) => {
          if (p.id !== pageId) return p;
          const snap = p.versionHistory.find((v) => v.id === versionId);
          if (!snap) return p;
          return {
            ...p,
            title: snap.title,
            blocks: snap.blocks,
            versionHistory: [
              {
                id: `ver-${Date.now()}`,
                pageId: p.id,
                timestamp: now,
                reason: 'manual_snapshot',
                summary: `Backed up state before restoring snapshot from ${new Date(
                  snap.timestamp
                ).toLocaleTimeString()}`,
                title: p.title,
                blocks: p.blocks,
              },
              ...p.versionHistory,
            ],
            updatedAt: now,
          };
        }),
      }));
    },
    []
  );

  const deletePageToTrash = useCallback(
    (id: string) => {
      const now = new Date().toISOString();
      queueSyncMutation('pages', id, 'delete', { isDeleted: true });
      setState((prev) => ({
        ...prev,
        pages: prev.pages.map((p) =>
          p.id === id ? { ...p, isDeleted: true, deletedAt: now, updatedAt: now } : p
        ),
      }));
    },
    [queueSyncMutation]
  );

  // FR-4.1 - FR-4.2: Optimistically create file in hierarchy, then read locally & upload to Google Drive
  const uploadWorkspaceFile = useCallback(
    async (
      file: File,
      projectId: string,
      folderId: string | null,
      taskId: string | null = null,
      onCreated?: (placeholder: WorkspaceFile) => void
    ): Promise<WorkspaceFile> => {
      const now = new Date().toISOString();
      const fileId = `file-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;

      const placeholderFile: WorkspaceFile = {
        id: fileId,
        projectId,
        folderId,
        taskId,
        name: file.name,
        mimeType: file.type || 'application/octet-stream',
        sizeBytes: file.size,
        dataUrl: undefined,
        extractedText: '',
        ocrStatus: 'none',
        driveFileId: undefined,
        driveWebViewLink: undefined,
        driveSyncStatus: 'syncing',
        isDeleted: false,
        createdAt: now,
        updatedAt: now,
      };

      // Immediately insert into state so the file appears in the hierarchy and can open with a loading screen
      setState((prev) => ({
        ...prev,
        files: [placeholderFile, ...prev.files],
        tasks: taskId
          ? prev.tasks.map((t) =>
              t.id === taskId
                ? {
                    ...t,
                    attachmentFileIds: Array.from(new Set([...t.attachmentFileIds, fileId])),
                    updatedAt: now,
                  }
                : t
            )
          : prev.tasks,
      }));

      onCreated?.(placeholderFile);

      const dataUrl: string = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => resolve('');
        reader.readAsDataURL(file);
      });

      // Only read plain text files directly; skip slow OCR/extraction for PDFs and images
      const lowerName = file.name.toLowerCase();
      const isPlainText =
        file.type.startsWith('text/') ||
        lowerName.endsWith('.md') ||
        lowerName.endsWith('.txt') ||
        lowerName.endsWith('.json') ||
        lowerName.endsWith('.csv');

      let extractedText = '';
      if (isPlainText) {
        try {
          extractedText = await file.text();
        } catch {
          extractedText = '';
        }
      }

      let driveFileId: string | undefined = undefined;
      let driveWebViewLink: string | undefined = undefined;
      let driveSyncStatus: 'local_only' | 'syncing' | 'synced' | 'error' = 'local_only';

      if (state.settings.googleAccount.connected && state.settings.googleAccount.accessToken) {
        try {
          const folderIdOnDrive =
            state.settings.googleAccount.driveFolderId ||
            (await getOrCreateDriveFolder(
              state.settings.googleAccount.accessToken,
              state.settings.googleAccount.driveFolderName || 'MemoryHub'
            ));

          const driveRes = await uploadFileToDrive({
            accessToken: state.settings.googleAccount.accessToken,
            folderId: folderIdOnDrive,
            fileName: file.name,
            mimeType: file.type || 'application/octet-stream',
            blobOrDataUrl: file,
          });

          if (driveRes.success && driveRes.driveFileId) {
            driveFileId = driveRes.driveFileId;
            driveWebViewLink = driveRes.webViewLink;
            driveSyncStatus = 'synced';
          }
        } catch {
          driveSyncStatus = 'local_only';
        }
      }

      const completedAt = new Date().toISOString();
      const completedFile: WorkspaceFile = {
        ...placeholderFile,
        dataUrl,
        extractedText,
        ocrStatus: isPlainText ? 'completed' : 'none',
        driveFileId,
        driveWebViewLink,
        driveSyncStatus,
        updatedAt: completedAt,
      };

      setState((prev) => ({
        ...prev,
        files: prev.files.map((f) =>
          f.id === fileId
            ? {
                ...f,
                dataUrl,
                extractedText,
                ocrStatus: isPlainText ? 'completed' : 'none',
                driveFileId,
                driveWebViewLink,
                driveSyncStatus,
                updatedAt: completedAt,
              }
            : f
        ),
      }));

      queueSyncMutation('files', completedFile.id, 'upsert', { ...completedFile, dataUrl: undefined });

      return completedFile;
    },
    [state.settings, queueSyncMutation]
  );

  const renameWorkspaceFile = useCallback(
    (id: string, newName: string) => {
      const trimmed = newName.trim();
      if (!trimmed) return;
      const now = new Date().toISOString();
      const targetFile = state.files.find((f) => f.id === id);

      setState((prev) => ({
        ...prev,
        files: prev.files.map((f) =>
          f.id === id ? { ...f, name: trimmed, updatedAt: now } : f
        ),
      }));

      queueSyncMutation('files', id, 'upsert', { name: trimmed, updatedAt: now });

      if (
        targetFile?.driveFileId &&
        state.settings.googleAccount.connected &&
        state.settings.googleAccount.accessToken
      ) {
        renameFileInDrive(
          state.settings.googleAccount.accessToken,
          targetFile.driveFileId,
          trimmed
        ).catch((err) => console.warn('Failed to rename file in Google Drive:', err));
      }
    },
    [state.files, state.settings.googleAccount, queueSyncMutation]
  );

  const hydrateFileFromDrive = useCallback(
    async (id: string): Promise<{ success: boolean; error?: string }> => {
      const targetFile = state.files.find((f) => f.id === id);
      if (!targetFile) {
        return { success: false, error: 'File not found.' };
      }
      if (targetFile.dataUrl) {
        return { success: true };
      }
      const token = state.settings.googleAccount.accessToken;
      if (!state.settings.googleAccount.connected || !token) {
        return {
          success: false,
          error: 'Sign in with Google in Settings to download this file from Google Drive.',
        };
      }
      if (!targetFile.driveFileId || targetFile.driveFileId.startsWith('gdrive-')) {
        return { success: false, error: 'This file does not have a linked Google Drive ID.' };
      }

      try {
        const downloaded = await downloadFileFromDrive(token, targetFile.driveFileId);
        setState((prev) => ({
          ...prev,
          files: prev.files.map((f) =>
            f.id === id
              ? {
                  ...f,
                  dataUrl: downloaded.dataUrl,
                  mimeType: f.mimeType || downloaded.mimeType,
                }
              : f
          ),
        }));
        return { success: true };
      } catch (err: any) {
        return {
          success: false,
          error:
            err?.message ||
            'Could not download file from Google Drive. Your Google session may have expired — try reconnecting in Settings.',
        };
      }
    },
    [state.files, state.settings.googleAccount]
  );

  const deleteFileToTrash = useCallback(
    (id: string) => {
      const now = new Date().toISOString();
      const targetFile = state.files.find((f) => f.id === id);

      queueSyncMutation('files', id, 'delete', { isDeleted: true });
      setState((prev) => ({
        ...prev,
        files: prev.files.map((f) =>
          f.id === id ? { ...f, isDeleted: true, deletedAt: now, updatedAt: now } : f
        ),
      }));

      // Also move the file to Google Drive Trash so it disappears from /MemoryHub immediately
      if (
        targetFile?.driveFileId &&
        state.settings.googleAccount.connected &&
        state.settings.googleAccount.accessToken
      ) {
        trashFileInDrive(state.settings.googleAccount.accessToken, targetFile.driveFileId).catch(
          (err) => console.warn('Failed to trash file in Google Drive:', err)
        );
      }
    },
    [state.files, state.settings.googleAccount, queueSyncMutation]
  );

  const createCanvas = useCallback(
    (
      projectId: string,
      folderId: string | null,
      title: string,
      initialNodes?: CanvasNode[],
      initialConnectors?: CanvasConnector[]
    ): CanvasBoard => {
      const now = new Date().toISOString();
      const canvas: CanvasBoard = {
        id: `canvas-${Date.now()}`,
        projectId,
        folderId,
        title: title.trim() || 'Untitled Canvas',
        viewport: { x: 40, y: 40, zoom: 1 },
        nodes:
          initialNodes && initialNodes.length > 0
            ? initialNodes
            : [
                {
                  id: `node-${Date.now()}-1`,
                  type: 'rounded_rect',
                  x: 140,
                  y: 120,
                  width: 200,
                  height: 90,
                  text: title.trim() || 'Start Idea',
                  fillColor: '#EEF2FF',
                  borderColor: '#4F46E5',
                  borderStyle: 'solid',
                  borderWidth: 2,
                  textColor: '#1E1B4B',
                  fontSize: 14,
                  textAlign: 'center',
                  zIndex: 1,
                },
              ],
        connectors: initialConnectors ? [...initialConnectors] : [],
        versionHistory: [],
        isDeleted: false,
        createdAt: now,
        updatedAt: now,
      };
      queueSyncMutation('canvases', canvas.id, 'upsert', canvas);
      setState((prev) => ({
        ...prev,
        canvases: [canvas, ...prev.canvases],
      }));
      setSelectedCanvasId(canvas.id);
      return canvas;
    },
    [queueSyncMutation]
  );

  const updateCanvas = useCallback(
    (id: string, patch: Partial<CanvasBoard>) => {
      const now = new Date().toISOString();
      queueSyncMutation('canvases', id, 'upsert', patch);
      setState((prev) => ({
        ...prev,
        canvases: prev.canvases.map((c) =>
          c.id === id ? { ...c, ...patch, updatedAt: now } : c
        ),
      }));
    },
    [queueSyncMutation]
  );

  const restoreCanvasVersion = useCallback(
    (canvasId: string, versionId: string) => {
      const now = new Date().toISOString();
      setState((prev) => {
        let restoredForCloud: CanvasBoard | null = null;
        const nextCanvases = prev.canvases.map((c) => {
          if (c.id !== canvasId) return c;
          const snap = (c.versionHistory || []).find((v) => v.id === versionId);
          if (!snap) return c;
          const backup: CanvasVersionSnapshot = {
            id: `cver-${Date.now()}`,
            canvasId: c.id,
            timestamp: now,
            reason: 'manual_snapshot',
            summary: `Backed up state before restoring snapshot from ${new Date(
              snap.timestamp
            ).toLocaleTimeString()}`,
            title: c.title,
            nodes: c.nodes.map((n) => ({ ...n })),
            connectors: c.connectors.map((cn) => ({ ...cn })),
          };
          const updated: CanvasBoard = {
            ...c,
            title: snap.title,
            nodes: snap.nodes.map((n) => ({ ...n })),
            connectors: snap.connectors.map((cn) => ({ ...cn })),
            versionHistory: [backup, ...(c.versionHistory || [])],
            updatedAt: now,
          };
          restoredForCloud = updated;
          return updated;
        });
        if (restoredForCloud) {
          queueSyncMutation('canvases', (restoredForCloud as CanvasBoard).id, 'upsert', restoredForCloud);
        }
        return { ...prev, canvases: nextCanvases };
      });
    },
    [queueSyncMutation]
  );

  const deleteCanvasToTrash = useCallback(
    (id: string) => {
      const now = new Date().toISOString();
      queueSyncMutation('canvases', id, 'delete', { isDeleted: true });
      setState((prev) => ({
        ...prev,
        canvases: prev.canvases.map((c) =>
          c.id === id ? { ...c, isDeleted: true, deletedAt: now, updatedAt: now } : c
        ),
      }));
    },
    [queueSyncMutation]
  );

  // FR-6.1 - FR-6.10: Create meeting note, handle offline queueing, transcribe & separate speakers
  const createMeetingNote = useCallback(
    async (input: {
      projectId: string;
      folderId: string | null;
      title: string;
      captureMode: 'mic_only' | 'mic_and_system_audio';
      durationSec: number;
      userLiveNotes: string;
      audioDataUrl?: string;
      audioMimeType?: string;
      liveSegments?: MeetingNote['segments'];
    }): Promise<MeetingNote> => {
      const now = new Date().toISOString();
      const isOnline = navigator.onLine;
      const meetingId = `meeting-${Date.now()}`;

      let speakerLabels: Record<string, string> = {
        speaker_1: 'Speaker 1',
        speaker_2: 'Speaker 2',
      };
      let segments: MeetingNote['segments'] = input.liveSegments || [];
      let summary = '';
      let keyPoints: string[] = [];
      let decisions: string[] = [];
      let taskSuggestions: MeetingNote['taskSuggestions'] = [];
      let status: MeetingNote['transcriptionStatus'] = isOnline ? 'completed' : 'queued_offline';

      if (isOnline) {
        const result = await transcribeAndSummarizeMeetingAudio(
          input.audioDataUrl,
          input.audioMimeType || 'audio/webm',
          input.userLiveNotes,
          input.title,
          state.settings,
          input.liveSegments
        );
        speakerLabels = result.speakerLabels;
        segments = result.segments;
        summary = result.summary;
        keyPoints = result.keyPoints;
        decisions = result.decisions;
        taskSuggestions = result.taskSuggestions;
      } else {
        summary =
          'Recorded while offline. Audio is safely saved on device and will be transcribed automatically when internet connection returns (FR-6.5).';
      }

      const meeting: MeetingNote = {
        id: meetingId,
        projectId: input.projectId,
        folderId: input.folderId,
        title: input.title.trim() || 'Meeting Note',
        recordedAt: now,
        durationSec: input.durationSec,
        captureMode: input.captureMode,
        transcriptionStatus: status,
        transcriptionProvider: state.settings.transcriptionProvider,
        speakerLabels,
        segments,
        userLiveNotes: input.userLiveNotes,
        summary,
        keyPoints,
        decisions,
        taskSuggestions,
        audioDataUrl: input.audioDataUrl,
        audioMimeType: input.audioMimeType,
        audioDeleted: state.settings.audioRetention === 'delete_after_summary',
        driveAudioFileId: `drive-audio-${meetingId}`,
        isDeleted: false,
        createdAt: now,
        updatedAt: now,
      };

      queueSyncMutation('meetings', meeting.id, 'upsert', { ...meeting, audioDataUrl: undefined });
      setState((prev) => ({
        ...prev,
        meetings: [meeting, ...prev.meetings],
      }));
      setSelectedMeetingId(meeting.id);

      // FR-6.6: Upload meeting audio to Google Drive in the background when connected
      if (
        input.audioDataUrl &&
        state.settings.googleAccount.connected &&
        state.settings.googleAccount.accessToken
      ) {
        (async () => {
          try {
            const folderId =
              state.settings.googleAccount.driveFolderId ||
              (await getOrCreateDriveFolder(
                state.settings.googleAccount.accessToken,
                state.settings.googleAccount.driveFolderName || 'MemoryHub'
              ));
            const upRes = await uploadFileToDrive({
              accessToken: state.settings.googleAccount.accessToken,
              folderId,
              fileName: `meeting-${meetingId}-audio.webm`,
              mimeType: input.audioMimeType || 'audio/webm',
              blobOrDataUrl: input.audioDataUrl!,
            });
            if (upRes.success && upRes.driveFileId) {
              setState((prev) => ({
                ...prev,
                meetings: prev.meetings.map((m) =>
                  m.id === meetingId ? { ...m, driveAudioFileId: upRes.driveFileId } : m
                ),
              }));
            }
          } catch {
            // Keep local audio
          }
        })();
      }

      return meeting;
    },
    [state.settings, queueSyncMutation]
  );

  const updateMeetingNote = useCallback(
    (id: string, patch: Partial<MeetingNote>) => {
      const now = new Date().toISOString();
      queueSyncMutation('meetings', id, 'upsert', patch);
      setState((prev) => ({
        ...prev,
        meetings: prev.meetings.map((m) =>
          m.id === id ? { ...m, ...patch, updatedAt: now } : m
        ),
      }));
    },
    [queueSyncMutation]
  );

  // FR-6.4: Rename speaker once and apply across the entire transcript
  const renameMeetingSpeaker = useCallback(
    (meetingId: string, speakerId: string, newLabel: string) => {
      const trimmed = newLabel.trim();
      if (!trimmed) return;
      const now = new Date().toISOString();
      setState((prev) => ({
        ...prev,
        meetings: prev.meetings.map((m) =>
          m.id === meetingId
            ? {
                ...m,
                speakerLabels: {
                  ...m.speakerLabels,
                  [speakerId]: trimmed,
                },
                updatedAt: now,
              }
            : m
        ),
      }));
    },
    []
  );

  // FR-6.6: Delete original audio while keeping the transcript intact
  const deleteMeetingOriginalAudio = useCallback((meetingId: string) => {
    const now = new Date().toISOString();
    setState((prev) => ({
      ...prev,
      meetings: prev.meetings.map((m) =>
        m.id === meetingId
          ? {
              ...m,
              audioDataUrl: undefined,
              driveAudioFileId: undefined,
              audioDeleted: true,
              updatedAt: now,
            }
          : m
      ),
    }));
  }, []);

  // FR-6.8 & FR-2.9: Accept, edit, or reject suggested tasks from a meeting, linking back to the meeting
  const handleMeetingTaskSuggestion = useCallback(
    (
      meetingId: string,
      suggestionId: string,
      decision: 'accept' | 'reject',
      editedTitle?: string
    ) => {
      const meeting = state.meetings.find((m) => m.id === meetingId);
      if (!meeting) return;
      const suggestion = meeting.taskSuggestions.find((s) => s.id === suggestionId);
      if (!suggestion) return;

      let createdTaskId: string | undefined;
      if (decision === 'accept') {
        const created = createTask({
          projectId: meeting.projectId,
          folderId: meeting.folderId,
          title: (editedTitle ?? suggestion.title).trim(),
          description: suggestion.description,
          priority: suggestion.priority,
          dueDate: suggestion.dueDate,
          sourceType: 'meeting',
          sourceId: meeting.id,
          sourceTitle: meeting.title,
        });
        createdTaskId = created.id;
      }

      setState((prev) => ({
        ...prev,
        meetings: prev.meetings.map((m) =>
          m.id === meetingId
            ? {
                ...m,
                taskSuggestions: m.taskSuggestions.map((s) =>
                  s.id === suggestionId
                    ? {
                        ...s,
                        title: editedTitle ?? s.title,
                        status: decision === 'accept' ? 'accepted' : 'rejected',
                        createdTaskId,
                      }
                    : s
                ),
              }
            : m
        ),
      }));
    },
    [state.meetings, createTask]
  );

  const deleteMeetingToTrash = useCallback(
    (id: string) => {
      const now = new Date().toISOString();
      queueSyncMutation('meetings', id, 'delete', { isDeleted: true });
      setState((prev) => ({
        ...prev,
        meetings: prev.meetings.map((m) =>
          m.id === id ? { ...m, isDeleted: true, deletedAt: now, updatedAt: now } : m
        ),
      }));
    },
    [queueSyncMutation]
  );

  // --- Calendar Event Create / Update (used by Calendar UI and AI Agent tools) ---
  const createCalendarEvent = useCallback(
    async (input: {
      title: string;
      date: string;
      startTime: string;
      endTime: string;
      colorId?: string;
      description?: string;
    }): Promise<{ success: boolean; event?: CalendarEvent; error?: string }> => {
      const cleanTitle = input.title.trim();
      if (!cleanTitle || !input.date) {
        return { success: false, error: 'Event title and date are required.' };
      }

      const startTime = input.startTime || '10:00';
      let endTime = input.endTime || '';
      if (!endTime || endTime <= startTime) {
        const [hh, mm] = startTime.split(':').map((n) => parseInt(n, 10) || 0);
        endTime = `${String(Math.min(23, hh + 1)).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
      }

      const startIso = `${input.date}T${startTime}:00`;
      const endIso = `${input.date}T${endTime}:00`;
      const colorId = input.colorId || DEFAULT_EVENT_COLOR_ID;
      const colorHex =
        getGoogleEventColorHex(colorId) || getGoogleEventColorHex(DEFAULT_EVENT_COLOR_ID);
      const localId = `local-evt-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;

      const newEvent: CalendarEvent = {
        id: localId,
        googleEventId: localId,
        title: cleanTitle,
        description: input.description || 'Created in Memory Hub',
        startIso,
        endIso,
        allDay: false,
        color: colorHex,
        colorId,
        calendarId: 'primary',
        calendarName: state.settings.googleAccount.email || 'Primary',
        createdInApp: true,
        source: 'google_calendar',
      };

      setState((prev) => ({
        ...prev,
        calendarEvents: [...prev.calendarEvents, newEvent],
      }));

      if (state.settings.googleAccount.connected && state.settings.googleAccount.accessToken) {
        const gRes = await createGoogleCalendarEvent({
          accessToken: state.settings.googleAccount.accessToken,
          title: cleanTitle,
          description: input.description || 'Created in Memory Hub',
          startIso,
          endIso,
          allDay: false,
          colorId,
        });

        if (gRes.success && gRes.googleEventId) {
          const syncedEvent: CalendarEvent = {
            ...newEvent,
            id: `gcal-primary-${gRes.googleEventId}`,
            googleEventId: gRes.googleEventId,
            htmlLink: gRes.htmlLink,
          };
          setState((prev) => ({
            ...prev,
            calendarEvents: prev.calendarEvents.map((ev) =>
              ev.id === localId ? syncedEvent : ev
            ),
          }));
          return { success: true, event: syncedEvent };
        }
        return { success: false, event: newEvent, error: gRes.error };
      }

      return { success: true, event: newEvent };
    },
    [state.settings.googleAccount]
  );

  const updateCalendarEvent = useCallback(
    async (input: {
      eventId: string;
      title?: string;
      date?: string;
      startTime?: string;
      endTime?: string;
      colorId?: string;
      description?: string;
    }): Promise<{ success: boolean; event?: CalendarEvent; error?: string }> => {
      const target = state.calendarEvents.find(
        (ev) => ev.id === input.eventId || ev.googleEventId === input.eventId
      );
      if (!target) {
        return { success: false, error: `Calendar event "${input.eventId}" not found.` };
      }

      const nextDate = input.date || target.startIso.slice(0, 10);
      const existingStartTime = target.startIso.length > 10 ? target.startIso.slice(11, 16) : '10:00';
      const existingEndTime = target.endIso.length > 10 ? target.endIso.slice(11, 16) : '11:00';
      const nextStartTime = input.startTime || existingStartTime;
      let nextEndTime = input.endTime || existingEndTime;
      if (nextEndTime <= nextStartTime) {
        const [hh, mm] = nextStartTime.split(':').map((n) => parseInt(n, 10) || 0);
        nextEndTime = `${String(Math.min(23, hh + 1)).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
      }

      const nextStartIso = target.allDay && !input.startTime ? nextDate : `${nextDate}T${nextStartTime}:00`;
      const nextEndIso = target.allDay && !input.endTime ? nextDate : `${nextDate}T${nextEndTime}:00`;
      const nextColorId = input.colorId || target.colorId;
      const nextColor = nextColorId ? getGoogleEventColorHex(nextColorId) || target.color : target.color;

      const updatedEvent: CalendarEvent = {
        ...target,
        title: input.title !== undefined ? input.title.trim() || target.title : target.title,
        description: input.description !== undefined ? input.description : target.description,
        startIso: nextStartIso,
        endIso: nextEndIso,
        allDay: target.allDay && !input.startTime && !input.endTime,
        colorId: nextColorId,
        color: nextColor,
      };

      setState((prev) => ({
        ...prev,
        calendarEvents: prev.calendarEvents.map((ev) =>
          ev.id === target.id ? updatedEvent : ev
        ),
      }));

      if (
        target.googleEventId &&
        !target.googleEventId.startsWith('gcal-') &&
        !target.googleEventId.startsWith('local-evt-') &&
        state.settings.googleAccount.connected &&
        state.settings.googleAccount.accessToken
      ) {
        const gRes = await updateGoogleCalendarEvent({
          accessToken: state.settings.googleAccount.accessToken,
          googleEventId: target.googleEventId,
          calendarId: target.calendarId || 'primary',
          title: updatedEvent.title,
          description: updatedEvent.description,
          startIso: updatedEvent.startIso,
          endIso: updatedEvent.endIso,
          allDay: updatedEvent.allDay,
          colorId: updatedEvent.colorId,
        });
        if (!gRes.success) {
          return { success: false, event: updatedEvent, error: gRes.error };
        }
      }

      return { success: true, event: updatedEvent };
    },
    [state.calendarEvents, state.settings.googleAccount]
  );

  // --- Persistent Agent Memory CRUD (Synced to Firestore `agent_memories`) ---

  const addAgentMemory = useCallback(
    (
      content: string,
      category: AgentMemoryCategory = 'preference',
      source: 'user' | 'agent' = 'user'
    ): AgentMemoryItem => {
      const now = new Date().toISOString();
      const item: AgentMemoryItem = {
        id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        content: content.trim(),
        category,
        source,
        createdAt: now,
        updatedAt: now,
      };
      queueSyncMutation('agent_memories', item.id, 'upsert', item);
      setState((prev) => ({
        ...prev,
        agentMemories: [item, ...(prev.agentMemories || [])],
      }));
      return item;
    },
    [queueSyncMutation]
  );

  const updateAgentMemory = useCallback(
    (id: string, content: string, category?: AgentMemoryCategory) => {
      const trimmed = content.trim();
      if (!trimmed) return;
      const now = new Date().toISOString();
      const patch: Partial<AgentMemoryItem> = {
        content: trimmed,
        ...(category ? { category } : {}),
        updatedAt: now,
      };
      queueSyncMutation('agent_memories', id, 'upsert', patch);
      setState((prev) => ({
        ...prev,
        agentMemories: (prev.agentMemories || []).map((m) =>
          m.id === id ? { ...m, ...patch } : m
        ),
      }));
    },
    [queueSyncMutation]
  );

  const deleteAgentMemory = useCallback(
    (id: string) => {
      const now = new Date().toISOString();
      queueSyncMutation('agent_memories', id, 'delete', { isDeleted: true });
      setState((prev) => ({
        ...prev,
        agentMemories: (prev.agentMemories || []).map((m) =>
          m.id === id ? { ...m, isDeleted: true, updatedAt: now } : m
        ),
      }));
    },
    [queueSyncMutation]
  );

  // --- AI Agent & Stateful Orchestration Graph Workflow (FR-7.1 - FR-7.15) ---

  const getLocalTodayKey = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
      d.getDate()
    ).padStart(2, '0')}`;
  };

  const maybeAutoTitle = (currentTitle: string, promptText: string): string => {
    const isGeneric = /^(Conversation\s+\d+|New Conversation|Main Workspace Agent)$/i.test(
      currentTitle.trim()
    );
    if (!isGeneric) return currentTitle;
    const cleaned = promptText.replace(/\s+/g, ' ').trim();
    if (!cleaned) return currentTitle;
    return cleaned.length > 42 ? `${cleaned.slice(0, 42)}…` : cleaned;
  };

  const accumulateTokenUsageState = (
    prevUsage: WorkspaceState['aiTokenUsage'] | undefined,
    tok: AgentTokenUsage | undefined,
    rawModelUsed: string | undefined
  ): WorkspaceState['aiTokenUsage'] | undefined => {
    if (!tok || tok.totalTokens <= 0) return prevUsage;
    const base = prevUsage || {
      promptTokens: 0,
      completionTokens: 0,
      thoughtsTokens: 0,
      totalTokens: 0,
      requestsCount: 0,
      dailyModelUsage: {},
    };
    const dayKey = getLocalTodayKey();
    const cleanModel = (rawModelUsed || 'unknown').replace(/^(gemini-live|gemini|openai|claude):/i, '');
    const prevDaily = base.dailyModelUsage || {};
    const prevDayMap = prevDaily[dayKey] || {};
    const prevModelBucket = prevDayMap[cleanModel] || {
      promptTokens: 0,
      completionTokens: 0,
      thoughtsTokens: 0,
      totalTokens: 0,
      requestsCount: 0,
    };

    return {
      promptTokens: base.promptTokens + tok.promptTokens,
      completionTokens: base.completionTokens + tok.completionTokens,
      thoughtsTokens: base.thoughtsTokens + (tok.thoughtsTokens || 0),
      totalTokens: base.totalTokens + tok.totalTokens,
      requestsCount: base.requestsCount + 1,
      lastUpdatedAt: new Date().toISOString(),
      dailyModelUsage: {
        ...prevDaily,
        [dayKey]: {
          ...prevDayMap,
          [cleanModel]: {
            promptTokens: prevModelBucket.promptTokens + tok.promptTokens,
            completionTokens: prevModelBucket.completionTokens + tok.completionTokens,
            thoughtsTokens: prevModelBucket.thoughtsTokens + (tok.thoughtsTokens || 0),
            totalTokens: prevModelBucket.totalTokens + tok.totalTokens,
            requestsCount: prevModelBucket.requestsCount + 1,
          },
        },
      },
    };
  };

  const cancelAgentRun = useCallback(() => {
    if (agentAbortControllerRef.current) {
      agentAbortControllerRef.current.abort();
      agentAbortControllerRef.current = null;
    }
  }, []);

  const sendAgentPrompt = useCallback(
    async (prompt: string, conversationId: string, scopeProjectId: string | null) => {
      const trimmed = prompt.trim();
      if (!trimmed) return;
      const now = new Date().toISOString();

      const existingConv = state.conversations.find((c) => c.id === conversationId);

      const userMessage = {
        id: `msg-user-${Date.now()}`,
        role: 'user' as const,
        content: trimmed,
        timestamp: now,
      };

      setState((prev) => ({
        ...prev,
        conversations: prev.conversations.map((c) =>
          c.id === conversationId
            ? {
                ...c,
                title: maybeAutoTitle(c.title, trimmed),
                scopeProjectId,
                messages: [...c.messages, userMessage],
                updatedAt: now,
              }
            : c
        ),
      }));

      const abortController = new AbortController();
      agentAbortControllerRef.current = abortController;
      const runStartedAt = Date.now();

      setLiveAgentRunState({
        isRunning: true,
        currentLabel: /[\u0590-\u05FF]/.test(trimmed)
          ? 'מנתח בקשה ובוחר כלים...'
          : 'Analyzing request & selecting tools...',
        diagnosticStatus: `Connecting to ${state.settings.selectedModelId}...`,
        startedAt: runStartedAt,
        planSteps: [],
        steps: [],
      });

      try {
        const turnResult = await runAgentTurn(
          state,
          trimmed,
          scopeProjectId,
          {
            createTask: (input) =>
              createTask({
                projectId: input.projectId,
                title: input.title,
                description: input.description,
                priority: input.priority,
                dueDate: input.dueDate,
                dueTime: input.dueTime,
                sourceType: 'agent',
                sourceTitle: 'AI Agent Chat',
              }),
            editTask: (taskId, patch) => {
              const found = state.tasks.find((t) => !t.isDeleted && t.id === taskId);
              if (!found) return null;
              updateTask(taskId, patch);
              return { ...found, ...patch };
            },
            createPage: (input) => {
              const blocks: PageBlock[] = input.blocks.map((b, idx) => ({
                id: `blk-agent-${Date.now()}-${idx}`,
                type: b.type,
                content: b.content,
                checked: b.checked,
                dir: 'auto',
                updatedAt: new Date().toISOString(),
              }));
              return createPage(
                input.projectId,
                input.folderId ?? null,
                input.title,
                '✨',
                blocks,
                true
              );
            },
            renameFile: (fileId, newName) => {
              const found = state.files.find((f) => !f.isDeleted && f.id === fileId);
              if (!found) return null;
              renameWorkspaceFile(fileId, newName);
              return { ...found, name: newName };
            },
            createEvent: (input) =>
              createCalendarEvent({
                title: input.title,
                date: input.date,
                startTime: input.startTime,
                endTime: input.endTime || '',
                colorId: input.colorId,
                description: input.description,
              }),
            editEvent: (input) => updateCalendarEvent(input),
            saveMemory: ({ content, category }) => addAgentMemory(content, category, 'agent'),
            removeMemory: (memoryId) => {
              const exists = (state.agentMemories || []).some(
                (m) => !m.isDeleted && m.id === memoryId
              );
              if (!exists) return false;
              deleteAgentMemory(memoryId);
              return true;
            },
            createFolder: ({ projectId, parentId, name, icon }) =>
              createSubfolder(projectId, parentId ?? null, name, icon),
            createCanvas: ({ projectId, folderId, title, nodes, connectors }) =>
              createCanvas(projectId, folderId ?? null, title, nodes, connectors),
            moveItem: ({ itemType, itemId, targetProjectId, targetFolderId }) => {
              moveItemToLocation(itemType, itemId, targetProjectId, targetFolderId);
              return true;
            },
          },
          existingConv,
          (progress: LiveAgentProgress) => {
            setLiveAgentRunState({
              isRunning: true,
              currentLabel: progress.currentLabel,
              diagnosticStatus: progress.diagnosticStatus,
              startedAt: progress.startedAt,
              planSteps: progress.planSteps,
              steps: progress.steps,
              streamingThought: progress.streamingThought,
              streamingText: progress.streamingText,
              tokenUsage: progress.tokenUsage,
            });
          },
          abortController.signal
        );

        const updatedConvForSummary: AgentConversation | null = existingConv
          ? {
              ...existingConv,
              messages: [...existingConv.messages, userMessage, turnResult.assistantMessage],
            }
          : null;

        const turnTokens = turnResult.assistantMessage.tokenUsage;

        setState((prev) => ({
          ...prev,
          aiTokenUsage: accumulateTokenUsageState(
            prev.aiTokenUsage,
            turnTokens,
            turnResult.assistantMessage.modelUsed
          ),
          editProposals: [...turnResult.editProposals, ...prev.editProposals],
          conversations: prev.conversations.map((c) =>
            c.id === conversationId
              ? {
                  ...c,
                  messages: [...c.messages, turnResult.assistantMessage],
                  updatedAt: new Date().toISOString(),
                }
              : c
          ),
        }));

        // Background Short-Term Memory Rolling Summarizer (non-blocking)
        const { selectedProvider, selectedModelId, apiKeys } = state.settings;
        const activeKey = (apiKeys[selectedProvider] || '').trim();
        if (updatedConvForSummary && activeKey && !abortController.signal.aborted) {
          maybeSummarizeConversationHistory({
            conversation: updatedConvForSummary,
            provider: selectedProvider,
            modelId: selectedModelId,
            apiKey: activeKey,
          })
            .then((summaryRes) => {
              if (!summaryRes) return;
              setState((prev) => ({
                ...prev,
                conversations: prev.conversations.map((c) =>
                  c.id === conversationId
                    ? {
                        ...c,
                        rollingSummary: summaryRes.rollingSummary,
                        summarizedUpToIndex: summaryRes.summarizedUpToIndex,
                      }
                    : c
                ),
              }));
            })
            .catch(() => {
              // Ignore non-critical background summarization failures
            });
        }
      } finally {
        agentAbortControllerRef.current = null;
        setLiveAgentRunState(null);
      }
    },
    [
      state,
      createTask,
      updateTask,
      createPage,
      renameWorkspaceFile,
      createCalendarEvent,
      updateCalendarEvent,
      addAgentMemory,
      deleteAgentMemory,
      createSubfolder,
      createCanvas,
      moveItemToLocation,
    ]
  );

  const createNewConversation = useCallback(
    (scopeProjectId: string | null): AgentConversation => {
      const now = new Date().toISOString();
      let maxNum = 0;
      for (const existing of state.conversations) {
        const m = /^Conversation\s+(\d+)$/i.exec(existing.title.trim());
        if (m) {
          const n = parseInt(m[1], 10);
          if (n > maxNum) maxNum = n;
        }
      }
      const nextNum = Math.max(maxNum + 1, state.conversations.length + 1);
      const conv: AgentConversation = {
        id: `conv-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        title: `Conversation ${nextNum}`,
        scopeProjectId,
        messages: [],
        createdAt: now,
        updatedAt: now,
      };
      setState((prev) => ({
        ...prev,
        conversations: [conv, ...prev.conversations],
      }));
      return conv;
    },
    [state.conversations]
  );

  const deleteConversation = useCallback((conversationId: string) => {
    const now = new Date().toISOString();
    setState((prev) => {
      const remaining = prev.conversations.filter((c) => c.id !== conversationId);
      if (remaining.length === 0) {
        const fresh: AgentConversation = {
          id: `conv-${Date.now()}`,
          title: 'New Conversation',
          scopeProjectId: null,
          messages: [],
          createdAt: now,
          updatedAt: now,
        };
        return { ...prev, conversations: [fresh] };
      }
      return { ...prev, conversations: remaining };
    });
  }, []);

  const getAgentToolExecutors = useCallback((): AgentToolExecutors => {
    return {
      createTask: (input) =>
        createTask({
          projectId: input.projectId,
          title: input.title,
          description: input.description,
          priority: input.priority,
          dueDate: input.dueDate,
          dueTime: input.dueTime,
          sourceType: 'agent',
          sourceTitle: 'AI Agent Voice',
        }),
      editTask: (taskId, patch) => {
        const found = state.tasks.find((t) => !t.isDeleted && t.id === taskId);
        if (!found) return null;
        updateTask(taskId, patch);
        return { ...found, ...patch };
      },
      createPage: (input) => {
        const blocks: PageBlock[] = input.blocks.map((b, idx) => ({
          id: `blk-agent-${Date.now()}-${idx}`,
          type: b.type,
          content: b.content,
          checked: b.checked,
          dir: 'auto',
          updatedAt: new Date().toISOString(),
        }));
        return createPage(
          input.projectId,
          input.folderId ?? null,
          input.title,
          '✨',
          blocks,
          true
        );
      },
      renameFile: (fileId, newName) => {
        const found = state.files.find((f) => !f.isDeleted && f.id === fileId);
        if (!found) return null;
        renameWorkspaceFile(fileId, newName);
        return { ...found, name: newName };
      },
      createEvent: (input) =>
        createCalendarEvent({
          title: input.title,
          date: input.date,
          startTime: input.startTime,
          endTime: input.endTime || '',
          colorId: input.colorId,
          description: input.description,
        }),
      editEvent: (input) => updateCalendarEvent(input),
      saveMemory: ({ content, category }) => addAgentMemory(content, category, 'agent'),
      removeMemory: (memoryId) => {
        const exists = (state.agentMemories || []).some(
          (m) => !m.isDeleted && m.id === memoryId
        );
        if (!exists) return false;
        deleteAgentMemory(memoryId);
        return true;
      },
      createFolder: ({ projectId, parentId, name, icon }) =>
        createSubfolder(projectId, parentId ?? null, name, icon),
      createCanvas: ({ projectId, folderId, title, nodes, connectors }) =>
        createCanvas(projectId, folderId ?? null, title, nodes, connectors),
      moveItem: ({ itemType, itemId, targetProjectId, targetFolderId }) => {
        moveItemToLocation(itemType, itemId, targetProjectId, targetFolderId);
        return true;
      },
    };
  }, [
    state.tasks,
    state.files,
    state.agentMemories,
    createTask,
    updateTask,
    createPage,
    renameWorkspaceFile,
    createCalendarEvent,
    updateCalendarEvent,
    addAgentMemory,
    deleteAgentMemory,
    createSubfolder,
    createCanvas,
    moveItemToLocation,
  ]);

  const appendLiveVoiceTurn = useCallback(
    (
      conversationId: string,
      turn: {
        userText?: string;
        assistantText?: string;
        modelUsed?: string;
        tokenUsage?: AgentTokenUsage;
        editProposals?: AgentEditProposal[];
        toolCalls?: AgentMessage['toolCalls'];
        citations?: AgentMessage['citations'];
        createdItems?: AgentMessage['createdItems'];
        deletionSuggestion?: AgentMessage['deletionSuggestion'];
      }
    ) => {
      const now = new Date().toISOString();
      const newMessages: AgentMessage[] = [];
      if (turn.userText && turn.userText.trim()) {
        newMessages.push({
          id: `msg-voice-user-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          role: 'user',
          content: turn.userText.trim(),
          timestamp: now,
        });
      }
      if (
        (turn.assistantText && turn.assistantText.trim()) ||
        (turn.toolCalls && turn.toolCalls.length > 0) ||
        (turn.editProposals && turn.editProposals.length > 0)
      ) {
        newMessages.push({
          id: `msg-voice-asst-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          role: 'assistant',
          content: turn.assistantText?.trim() || 'Done.',
          timestamp: now,
          modelUsed: turn.modelUsed,
          tokenUsage: turn.tokenUsage,
          citations: turn.citations && turn.citations.length > 0 ? turn.citations : undefined,
          createdItems:
            turn.createdItems && turn.createdItems.length > 0 ? turn.createdItems : undefined,
          editProposalIds:
            turn.editProposals && turn.editProposals.length > 0
              ? turn.editProposals.map((p) => p.id)
              : undefined,
          toolCalls: turn.toolCalls && turn.toolCalls.length > 0 ? turn.toolCalls : undefined,
          deletionSuggestion: turn.deletionSuggestion,
        });
      }

      if (newMessages.length === 0) return;

      setState((prev) => ({
        ...prev,
        aiTokenUsage: accumulateTokenUsageState(
          prev.aiTokenUsage,
          turn.tokenUsage,
          turn.modelUsed
        ),
        editProposals:
          turn.editProposals && turn.editProposals.length > 0
            ? [...turn.editProposals, ...prev.editProposals]
            : prev.editProposals,
        conversations: prev.conversations.map((c) =>
          c.id === conversationId
            ? {
                ...c,
                title: turn.userText ? maybeAutoTitle(c.title, turn.userText) : c.title,
                messages: [...c.messages, ...newMessages],
                updatedAt: now,
              }
            : c
        ),
      }));
    },
    []
  );

  const clearConversationMessages = useCallback((conversationId: string) => {
    setState((prev) => ({
      ...prev,
      conversations: prev.conversations.map((c) =>
        c.id === conversationId
          ? {
              ...c,
              messages: [],
              rollingSummary: undefined,
              summarizedUpToIndex: undefined,
              updatedAt: new Date().toISOString(),
            }
          : c
      ),
    }));
  }, []);

  const resetAiTokenUsage = useCallback(() => {
    setState((prev) => ({
      ...prev,
      aiTokenUsage: {
        promptTokens: 0,
        completionTokens: 0,
        thoughtsTokens: 0,
        totalTokens: 0,
        requestsCount: 0,
        lastUpdatedAt: new Date().toISOString(),
        dailyModelUsage: {},
      },
    }));
  }, []);

  // FR-7.9 & FR-7.12: Apply or reject an Agent Edit Proposal (Accept All, Accept Selected Blocks, or Reject),
  // saving the previous page state into versionHistory so the user can always undo!
  const applyEditProposalDecision = useCallback(
    (
      proposalId: string,
      decision: 'accept_all' | 'accept_selected' | 'reject',
      selectedBlockIds?: string[]
    ) => {
      const now = new Date().toISOString();
      setState((prev) => {
        const proposal = prev.editProposals.find((p) => p.id === proposalId);
        if (!proposal || proposal.status !== 'pending') return prev;

        if (decision === 'reject') {
          return {
            ...prev,
            editProposals: prev.editProposals.map((p) =>
              p.id === proposalId ? { ...p, status: 'rejected' } : p
            ),
          };
        }

        // Handle Canvas Visual Diff Proposal Acceptance (New Canvas OR Existing Canvas with Version History snapshot!)
        if (proposal.targetType === 'canvas' && proposal.afterCanvasState) {
          if (proposal.isNewFile) {
            const newCanvas: CanvasBoard = {
              id: proposal.targetId,
              projectId: proposal.projectId,
              folderId: proposal.folderId ?? null,
              title: proposal.afterCanvasState.title || proposal.targetTitle || 'Untitled Canvas',
              viewport: { x: 40, y: 40, zoom: 1 },
              nodes: proposal.afterCanvasState.nodes.map((n) => ({ ...n })),
              connectors: proposal.afterCanvasState.connectors.map((cn) => ({ ...cn })),
              versionHistory: [],
              isDeleted: false,
              createdAt: now,
              updatedAt: now,
            };
            queueSyncMutation('canvases', newCanvas.id, 'upsert', newCanvas);
            return {
              ...prev,
              canvases: [newCanvas, ...prev.canvases.filter((c) => c.id !== newCanvas.id)],
              editProposals: prev.editProposals.map((p) =>
                p.id === proposalId ? { ...p, status: 'accepted_all' } : p
              ),
            };
          }

          let syncedCanvasForCloud: CanvasBoard | null = null;
          const nextCanvases = prev.canvases.map((canvas) => {
            if (canvas.id !== proposal.targetId) return canvas;
            const snapshot: CanvasVersionSnapshot = {
              id: `cver-agent-${Date.now()}`,
              canvasId: canvas.id,
              timestamp: now,
              reason: 'agent_edit',
              summary: `Before applying AI Agent proposal: "${proposal.summaryOfChanges}"`,
              title: canvas.title,
              nodes: canvas.nodes.map((n) => ({ ...n })),
              connectors: canvas.connectors.map((cn) => ({ ...cn })),
            };
            const updatedCanvas: CanvasBoard = {
              ...canvas,
              title: proposal.afterCanvasState!.title || canvas.title,
              nodes: proposal.afterCanvasState!.nodes.map((n) => ({ ...n })),
              connectors: proposal.afterCanvasState!.connectors.map((cn) => ({ ...cn })),
              versionHistory: [snapshot, ...(canvas.versionHistory || [])],
              updatedAt: now,
            };
            syncedCanvasForCloud = updatedCanvas;
            return updatedCanvas;
          });

          if (syncedCanvasForCloud) {
            queueSyncMutation(
              'canvases',
              (syncedCanvasForCloud as CanvasBoard).id,
              'upsert',
              syncedCanvasForCloud
            );
          }

          return {
            ...prev,
            canvases: nextCanvases,
            editProposals: prev.editProposals.map((p) =>
              p.id === proposalId ? { ...p, status: 'accepted_all' } : p
            ),
          };
        }

        const acceptedSet =
          decision === 'accept_all'
            ? new Set(proposal.blockChanges.map((bc) => bc.blockId))
            : new Set(
                selectedBlockIds ||
                  proposal.blockChanges.filter((bc) => bc.accepted).map((bc) => bc.blockId)
              );

        // Handle New Page Creation Proposal Acceptance
        if (proposal.isNewFile && proposal.targetType === 'page') {
          const acceptedBlocks: PageBlock[] = proposal.blockChanges
            .filter((bc) => acceptedSet.has(bc.blockId))
            .map(
              (bc) =>
                bc.afterBlock || {
                  id: bc.blockId,
                  type: 'paragraph' as const,
                  content: bc.afterText,
                  dir: 'auto' as const,
                  updatedAt: now,
                }
            );
          const newPage: PageDocument = {
            id: proposal.targetId,
            projectId: proposal.projectId,
            folderId: proposal.folderId ?? null,
            title: proposal.proposedTitle || proposal.targetTitle || 'Untitled Page',
            icon: '✨',
            blocks:
              acceptedBlocks.length > 0
                ? acceptedBlocks
                : [
                    {
                      id: `blk-${Date.now()}-1`,
                      type: 'paragraph',
                      content: '',
                      dir: 'auto',
                      updatedAt: now,
                    },
                  ],
            versionHistory: [],
            createdByAgent: true,
            isDeleted: false,
            createdAt: now,
            updatedAt: now,
          };
          queueSyncMutation('pages', newPage.id, 'upsert', newPage);
          return {
            ...prev,
            pages: [newPage, ...prev.pages.filter((pg) => pg.id !== newPage.id)],
            editProposals: prev.editProposals.map((p) =>
              p.id === proposalId
                ? {
                    ...p,
                    status: decision === 'accept_all' ? 'accepted_all' : 'accepted_partial',
                  }
                : p
            ),
          };
        }

        let syncedPageForCloud: PageDocument | null = null;

        const nextPages = prev.pages.map((page) => {
          if (page.id !== proposal.targetId) return page;

          // Save full pre-edit snapshot in Version History (FR-7.12)
          const snapshot = {
            id: `ver-agent-${Date.now()}`,
            pageId: page.id,
            timestamp: now,
            reason: 'agent_edit' as const,
            summary: `Before applying AI Agent proposal: "${proposal.summaryOfChanges}"`,
            title: page.title,
            blocks: page.blocks.map((b) => ({ ...b })),
          };

          const deletedIds = new Set(
            proposal.blockChanges
              .filter((bc) => bc.changeType === 'deleted' && acceptedSet.has(bc.blockId))
              .map((bc) => bc.blockId)
          );

          const updatedBlocks: PageBlock[] = [];
          for (const blk of page.blocks) {
            if (!deletedIds.has(blk.id)) {
              const modChange = proposal.blockChanges.find(
                (bc) => bc.blockId === blk.id && bc.changeType === 'modified'
              );
              if (modChange && acceptedSet.has(blk.id)) {
                updatedBlocks.push({
                  ...blk,
                  type: modChange.afterBlock?.type || blk.type,
                  content: modChange.afterText,
                  checked:
                    typeof modChange.afterBlock?.checked === 'boolean'
                      ? modChange.afterBlock.checked
                      : blk.checked,
                  updatedAt: now,
                });
              } else {
                updatedBlocks.push(blk);
              }
            }

            // Insert any accepted new blocks targeted after this blockId
            for (const addedAfter of proposal.blockChanges) {
              if (
                addedAfter.changeType === 'added' &&
                addedAfter.insertAfterBlockId === blk.id &&
                acceptedSet.has(addedAfter.blockId)
              ) {
                updatedBlocks.push(
                  addedAfter.afterBlock || {
                    id: addedAfter.blockId,
                    type: 'paragraph',
                    content: addedAfter.afterText,
                    dir: 'auto',
                    updatedAt: now,
                  }
                );
              }
            }
          }

          // Append accepted new blocks without an insertAfterBlockId (or whose anchor was not found)
          const existingIds = new Set(page.blocks.map((b) => b.id));
          for (const addedChange of proposal.blockChanges) {
            if (
              addedChange.changeType === 'added' &&
              acceptedSet.has(addedChange.blockId) &&
              (!addedChange.insertAfterBlockId || !existingIds.has(addedChange.insertAfterBlockId))
            ) {
              updatedBlocks.push(
                addedChange.afterBlock || {
                  id: addedChange.blockId,
                  type: 'paragraph',
                  content: addedChange.afterText,
                  dir: 'auto',
                  updatedAt: now,
                }
              );
            }
          }

          const updatedPage: PageDocument = {
            ...page,
            title: proposal.proposedTitle || page.title,
            blocks: updatedBlocks,
            versionHistory: [snapshot, ...(page.versionHistory || [])],
            updatedAt: now,
          };
          syncedPageForCloud = updatedPage;
          return updatedPage;
        });

        if (syncedPageForCloud) {
          queueSyncMutation('pages', (syncedPageForCloud as PageDocument).id, 'upsert', syncedPageForCloud);
        }

        return {
          ...prev,
          pages: nextPages,
          editProposals: prev.editProposals.map((p) =>
            p.id === proposalId
              ? {
                  ...p,
                  status: decision === 'accept_all' ? 'accepted_all' : 'accepted_partial',
                }
              : p
          ),
        };
      });
    },
    [queueSyncMutation]
  );

  const createAgentProposalForPage = useCallback(
    (pageId: string, instruction: string) => {
      const page = state.pages.find((p) => p.id === pageId);
      if (!page) return;
      const isHebrew = /[\u0590-\u05FF]/.test(instruction + page.title);
      const targetBlock = page.blocks[0];
      const newBlkId = `blk-prop-${Date.now()}`;

      const proposal: AgentEditProposal = {
        id: `prop-${Date.now()}`,
        targetType: 'page',
        targetId: page.id,
        targetTitle: page.title,
        projectId: page.projectId,
        summaryOfChanges: instruction.trim() || 'AI Agent structural refinement & summary addition',
        createdAt: new Date().toISOString(),
        origin: 'chat',
        status: 'pending',
        blockChanges: [
          ...(targetBlock
            ? [
                {
                  blockId: targetBlock.id,
                  changeType: 'modified' as const,
                  beforeText: targetBlock.content,
                  afterText: `${targetBlock.content} — ${
                    isHebrew ? '[שופר ע״י סוכן AI]' : '[Polished by AI Agent]'
                  }`,
                  accepted: true,
                },
              ]
            : []),
          {
            blockId: newBlkId,
            changeType: 'added' as const,
            beforeText: '',
            afterText: isHebrew
              ? `✨ סיכום ותובנות סוכן AI (${instruction || 'שיפור אוטומטי'}): הוגדרו נקודות המשך וקונסולידציה של תוכן הדף.`
              : `✨ AI Agent Synthesis (${instruction || 'Page Enhancement'}): Added key takeaways and action summary block.`,
            accepted: true,
          },
        ],
      };

      setState((prev) => ({
        ...prev,
        editProposals: [proposal, ...prev.editProposals],
      }));
    },
    [state.pages]
  );

  // --- Routines & Multi-Device Claim Engine (FR-10.1 - FR-10.7) ---

  const createRoutine = useCallback(
    (input: Omit<Routine, 'id' | 'createdAt' | 'updatedAt'>): Routine => {
      const now = new Date().toISOString();
      const routine: Routine = {
        ...input,
        id: `routine-${Date.now()}`,
        createdAt: now,
        updatedAt: now,
      };
      setState((prev) => ({
        ...prev,
        routines: [routine, ...prev.routines],
      }));
      return routine;
    },
    []
  );

  const updateRoutine = useCallback((id: string, patch: Partial<Routine>) => {
    setState((prev) => ({
      ...prev,
      routines: prev.routines.map((r) =>
        r.id === id ? { ...r, ...patch, updatedAt: new Date().toISOString() } : r
      ),
    }));
  }, []);

  const deleteRoutine = useCallback((id: string) => {
    setState((prev) => ({
      ...prev,
      routines: prev.routines.filter((r) => r.id !== id),
    }));
  }, []);

  // FR-10.4, FR-10.5, FR-10.6, FR-10.7: Run routine with multi-device slot claiming, late-run logging, and Review Inbox diff queueing
  const executeRoutineNow = useCallback(
    async (routineId: string, simulateLateMinutes = 0, simulateDeviceName?: string) => {
      const routine = state.routines.find((r) => r.id === routineId);
      if (!routine) return;
      const now = new Date();
      const todayKey = now.toISOString().slice(0, 10);
      const slotKey = `${routine.id}_${todayKey}_${routine.scheduleTime}`;
      const deviceId = simulateDeviceName ? `dev-${simulateDeviceName}` : state.settings.deviceId;
      const deviceName = simulateDeviceName || state.settings.deviceName;

      // FR-10.4: Check if another device already claimed this scheduled run slot
      const existingClaim = state.routineClaims.find((c) => c.slotKey === slotKey);
      if (existingClaim && existingClaim.claimedByDeviceId !== deviceId && simulateLateMinutes === 0) {
        const skipLog: RoutineRunLog = {
          id: `rlog-${Date.now()}`,
          routineId: routine.id,
          routineName: routine.name,
          scheduledFor: `${todayKey} ${routine.scheduleTime}`,
          executedAt: now.toISOString(),
          wasLate: false,
          lateByMinutes: 0,
          deviceId,
          deviceName,
          status: 'skipped_already_claimed',
          actionsSummary: `Skipped duplicate run: Slot "${slotKey}" was already claimed by ${existingClaim.claimedByDeviceName}.`,
          createdTaskIds: [],
          proposedEditIds: [],
        };
        setState((prev) => ({
          ...prev,
          routineLogs: [skipLog, ...prev.routineLogs],
        }));
        return;
      }

      const newClaim: RoutineClaim = {
        slotKey,
        routineId: routine.id,
        claimedByDeviceId: deviceId,
        claimedByDeviceName: deviceName,
        claimedAt: now.toISOString(),
      };

      // Filter allowed emails if the routine uses Gmail (FR-9.2, FR-10.6)
      const allowedEmails = state.gmailMessages.filter((em) =>
        isEmailAllowedByPolicy(
          em,
          state.settings.gmailAllowlist.allowedLabels,
          state.settings.gmailAllowlist.allowedSenders
        )
      );

      const createdTask = createTask({
        projectId: routine.targetProjectId,
        title: `[Routine: ${routine.name}] Follow up on ${
          allowedEmails[0]?.subject || 'scheduled project review'
        }`,
        description: `Automated routine instruction: "${routine.instruction}"`,
        priority: 'medium',
        dueDate: todayKey,
        sourceType: 'routine',
        sourceId: routine.id,
        sourceTitle: routine.name,
      });

      // Also propose an edit to a page in the target project that waits in Review Inbox (FR-10.6)
      const targetPage = state.pages.find(
        (p) => !p.isDeleted && p.projectId === routine.targetProjectId
      );
      const proposedEditIds: string[] = [];
      const newProposals: AgentEditProposal[] = [];

      if (targetPage) {
        const propId = `prop-routine-${Date.now()}`;
        proposedEditIds.push(propId);
        newProposals.push({
          id: propId,
          targetType: 'page',
          targetId: targetPage.id,
          targetTitle: targetPage.title,
          projectId: targetPage.projectId,
          summaryOfChanges: `Routine "${routine.name}" proposed appending today's status update`,
          createdAt: now.toISOString(),
          origin: 'routine',
          routineId: routine.id,
          status: 'pending',
          blockChanges: [
            {
              blockId: `blk-routine-${Date.now()}`,
              changeType: 'added',
              beforeText: '',
              afterText: `🤖 Routine Update (${todayKey} ${routine.scheduleTime}): Processed ${allowedEmails.length} allowed emails and created task "${createdTask.title}".`,
              accepted: true,
            },
          ],
        });
      }

      const runLog: RoutineRunLog = {
        id: `rlog-${Date.now()}`,
        routineId: routine.id,
        routineName: routine.name,
        scheduledFor: `${todayKey} ${routine.scheduleTime}`,
        executedAt: now.toISOString(),
        wasLate: simulateLateMinutes > 0,
        lateByMinutes: simulateLateMinutes,
        deviceId,
        deviceName,
        status: 'success',
        actionsSummary:
          simulateLateMinutes > 0
            ? `Executed late (+${simulateLateMinutes}m catch-up after device came online). Claimed slot "${slotKey}", scanned ${allowedEmails.length} allowed emails, created 1 task, and queued ${newProposals.length} edit proposal in Review Inbox.`
            : `Claimed slot "${slotKey}" on ${deviceName}. Scanned ${allowedEmails.length} allowed emails, created 1 task, and queued ${newProposals.length} edit proposal in Review Inbox.`,
        createdTaskIds: [createdTask.id],
        proposedEditIds,
      };

      setState((prev) => ({
        ...prev,
        routines: prev.routines.map((r) =>
          r.id === routine.id
            ? { ...r, lastRunAt: now.toISOString(), lastSlotClaimed: slotKey }
            : r
        ),
        routineClaims: [
          newClaim,
          ...prev.routineClaims.filter((c) => c.slotKey !== slotKey),
        ],
        routineLogs: [runLog, ...prev.routineLogs],
        editProposals: [...newProposals, ...prev.editProposals],
      }));
    },
    [state, createTask]
  );

  // FR-9.4: Extract task from an allowed Gmail message with source backlink
  const extractTaskFromGmailMessage = useCallback(
    (emailId: string, targetProjectId: string): Task | null => {
      const email = state.gmailMessages.find((e) => e.id === emailId);
      if (!email) return null;
      if (
        !isEmailAllowedByPolicy(
          email,
          state.settings.gmailAllowlist.allowedLabels,
          state.settings.gmailAllowlist.allowedSenders
        )
      ) {
        return null;
      }
      return createTask({
        projectId: targetProjectId,
        title: email.subject,
        description: `Extracted from email by ${email.fromName} (<${email.fromEmail}>):\n\n${email.bodyText}`,
        priority: 'medium',
        dueDate: new Date(Date.now() + 86400000).toISOString().slice(0, 10),
        sourceType: 'email',
        sourceId: email.id,
        sourceTitle: `${email.fromName} — ${email.subject}`,
        sourceUrl: email.gmailWebUrl,
      });
    },
    [state.gmailMessages, state.settings.gmailAllowlist, createTask]
  );

  // FR-1.7: Restore or Permanently Purge items in Trash
  const restoreTrashItem = useCallback(
    (
      itemType: 'project' | 'subfolder' | 'task' | 'page' | 'file' | 'canvas' | 'meeting',
      id: string
    ) => {
      if (itemType === 'file') {
        const targetFile = state.files.find((f) => f.id === id);
        if (targetFile) {
          queueSyncMutation('files', id, 'upsert', {
            ...targetFile,
            dataUrl: undefined,
            isDeleted: false,
            deletedAt: undefined,
            updatedAt: new Date().toISOString(),
          });
          if (
            targetFile.driveFileId &&
            state.settings.googleAccount.connected &&
            state.settings.googleAccount.accessToken
          ) {
            untrashFileInDrive(
              state.settings.googleAccount.accessToken,
              targetFile.driveFileId
            ).catch((err) => console.warn('Failed to restore file in Google Drive:', err));
          }
        }
      }

      setState((prev) => {
        const restore = <T extends { id: string; isDeleted: boolean; deletedAt?: string }>(
          arr: T[]
        ) => arr.map((x) => (x.id === id ? { ...x, isDeleted: false, deletedAt: undefined } : x));

        if (itemType === 'project') return { ...prev, projects: restore(prev.projects) };
        if (itemType === 'subfolder') return { ...prev, subfolders: restore(prev.subfolders) };
        if (itemType === 'task') return { ...prev, tasks: restore(prev.tasks) };
        if (itemType === 'page') return { ...prev, pages: restore(prev.pages) };
        if (itemType === 'file') return { ...prev, files: restore(prev.files) };
        if (itemType === 'canvas') return { ...prev, canvases: restore(prev.canvases) };
        if (itemType === 'meeting') return { ...prev, meetings: restore(prev.meetings) };
        return prev;
      });
    },
    [state.files, state.settings.googleAccount, queueSyncMutation]
  );

  const permanentlyPurgeTrashItem = useCallback(
    (
      itemType: 'project' | 'subfolder' | 'task' | 'page' | 'file' | 'canvas' | 'meeting',
      id: string
    ) => {
      if (
        itemType === 'file' &&
        state.settings.googleAccount.connected &&
        state.settings.googleAccount.accessToken
      ) {
        const targetFile = state.files.find((f) => f.id === id);
        if (targetFile?.driveFileId) {
          deleteFilePermanentlyFromDrive(
            state.settings.googleAccount.accessToken,
            targetFile.driveFileId
          ).catch((err) => console.warn('Failed to permanently delete file from Drive:', err));
        }
      } else if (
        itemType === 'meeting' &&
        state.settings.googleAccount.connected &&
        state.settings.googleAccount.accessToken
      ) {
        const targetMeeting = state.meetings.find((m) => m.id === id);
        if (targetMeeting?.driveAudioFileId) {
          deleteFilePermanentlyFromDrive(
            state.settings.googleAccount.accessToken,
            targetMeeting.driveAudioFileId
          ).catch((err) => console.warn('Failed to permanently delete meeting audio from Drive:', err));
        }
      }

      setState((prev) => {
        if (itemType === 'project')
          return { ...prev, projects: prev.projects.filter((x) => x.id !== id) };
        if (itemType === 'subfolder')
          return { ...prev, subfolders: prev.subfolders.filter((x) => x.id !== id) };
        if (itemType === 'task') return { ...prev, tasks: prev.tasks.filter((x) => x.id !== id) };
        if (itemType === 'page') return { ...prev, pages: prev.pages.filter((x) => x.id !== id) };
        if (itemType === 'file') return { ...prev, files: prev.files.filter((x) => x.id !== id) };
        if (itemType === 'canvas')
          return { ...prev, canvases: prev.canvases.filter((x) => x.id !== id) };
        if (itemType === 'meeting')
          return { ...prev, meetings: prev.meetings.filter((x) => x.id !== id) };
        return prev;
      });
    },
    [state.files, state.meetings, state.settings.googleAccount]
  );

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setState((prev) => ({
      ...prev,
      settings: {
        ...prev.settings,
        ...patch,
      },
    }));
  }, []);

  // ============================================================================
  // GOOGLE SIGN-IN, GOOGLE DRIVE & FIRESTORE CLOUD METHODS
  // ============================================================================
  const syncDriveFiles = useCallback(
    async (override?: {
      accessToken?: string;
      folderId?: string;
      folderName?: string;
    }): Promise<{
      uploaded: number;
      downloaded: number;
      errors: string[];
    }> => {
      const token = override?.accessToken || state.settings.googleAccount.accessToken;
      if (!token) {
        return {
          uploaded: 0,
          downloaded: 0,
          errors: ['Google Account is not connected. Please connect in Settings.'],
        };
      }

      const folderName = override?.folderName || state.settings.googleAccount.driveFolderName || 'MemoryHub';
      const errors: string[] = [];
      let uploaded = 0;
      let downloaded = 0;

      try {
        const folderId =
          override?.folderId ||
          state.settings.googleAccount.driveFolderId ||
          (await getOrCreateDriveFolder(token, folderName));

        // 1. Upload local files that are not synced yet
        const unsyncedFiles = state.files.filter(
          (f) => !f.isDeleted && (f.driveSyncStatus !== 'synced' || !f.driveFileId) && f.dataUrl
        );

        for (const file of unsyncedFiles) {
          try {
            const upRes = await uploadFileToDrive({
              accessToken: token,
              folderId,
              fileName: file.name,
              mimeType: file.mimeType,
              blobOrDataUrl: file.dataUrl!,
            });

            if (upRes.success && upRes.driveFileId) {
              uploaded++;
              const updatedAt = new Date().toISOString();
              setState((prev) => ({
                ...prev,
                files: prev.files.map((f) =>
                  f.id === file.id
                    ? {
                        ...f,
                        driveFileId: upRes.driveFileId,
                        driveWebViewLink: upRes.webViewLink,
                        driveSyncStatus: 'synced',
                        updatedAt,
                      }
                    : f
                ),
              }));
              queueSyncMutation('files', file.id, 'upsert', {
                driveFileId: upRes.driveFileId,
                driveWebViewLink: upRes.webViewLink,
                driveSyncStatus: 'synced',
                updatedAt,
              });
            } else if (upRes.error) {
              errors.push(`${file.name}: ${upRes.error}`);
            }
          } catch (fErr: any) {
            errors.push(`${file.name}: ${fErr?.message || 'Upload error'}`);
          }
        }

        // 1b. Upload any meeting recordings that have local audio not yet offloaded to Drive
        const unsyncedMeetings = state.meetings.filter(
          (m) => !m.isDeleted && !m.audioDeleted && !m.driveAudioFileId && m.audioDataUrl
        );
        for (const meeting of unsyncedMeetings) {
          try {
            const safeTitle = meeting.title.replace(/[^a-zA-Z0-9\u0590-\u05FF_-]+/g, '_');
            const upRes = await uploadFileToDrive({
              accessToken: token,
              folderId,
              fileName: `Meeting_${safeTitle}.webm`,
              mimeType: meeting.audioMimeType || 'audio/webm',
              blobOrDataUrl: meeting.audioDataUrl!,
            });
            if (upRes.success && upRes.driveFileId) {
              uploaded++;
              const updatedAt = new Date().toISOString();
              setState((prev) => ({
                ...prev,
                meetings: prev.meetings.map((m) =>
                  m.id === meeting.id
                    ? { ...m, driveAudioFileId: upRes.driveFileId, updatedAt }
                    : m
                ),
              }));
              queueSyncMutation('meetings', meeting.id, 'upsert', {
                driveAudioFileId: upRes.driveFileId,
                updatedAt,
              });
            } else if (upRes.error) {
              errors.push(`${meeting.title} (audio): ${upRes.error}`);
            }
          } catch (mErr: any) {
            errors.push(`${meeting.title} (audio): ${mErr?.message || 'Upload error'}`);
          }
        }

        // 2. Fetch Drive files in the folder and download any missing into local cache
        // Also hydrate local files whose metadata exists (e.g. from Firestore) but binary dataUrl is not cached locally yet
        const uncachedLocalFiles = state.files.filter(
          (f) => !f.isDeleted && f.driveFileId && !f.driveFileId.startsWith('gdrive-') && !f.dataUrl
        );
        for (const locFile of uncachedLocalFiles) {
          try {
            const downloadedData = await downloadFileFromDrive(token, locFile.driveFileId!);
            downloaded++;
            setState((prev) => ({
              ...prev,
              files: prev.files.map((f) =>
                f.id === locFile.id
                  ? { ...f, dataUrl: downloadedData.dataUrl, mimeType: f.mimeType || downloadedData.mimeType }
                  : f
              ),
            }));
          } catch (hErr: any) {
            errors.push(`${locFile.name}: ${hErr?.message || 'Download error'}`);
          }
        }

        const driveFiles = await listDriveFolderFiles(token, folderId);
        const existingDriveIds = new Set([
          ...state.files.filter((f) => f.driveFileId).map((f) => f.driveFileId!),
          ...state.meetings
            .filter((m) => m.driveAudioFileId)
            .map((m) => m.driveAudioFileId!),
        ]);

        for (const dFile of driveFiles) {
          if (!existingDriveIds.has(dFile.id)) {
            try {
              const downloadedData = await downloadFileFromDrive(token, dFile.id);
              downloaded++;
              const newFile: WorkspaceFile = {
                id: `file-drive-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                projectId: state.projects.find((p) => !p.isDeleted)?.id || 'proj-product-2026',
                folderId: null,
                name: dFile.name,
                mimeType: dFile.mimeType,
                sizeBytes: dFile.size ? parseInt(dFile.size, 10) : downloadedData.blob.size,
                dataUrl: downloadedData.dataUrl,
                extractedText: '',
                ocrStatus: 'completed',
                driveFileId: dFile.id,
                driveWebViewLink: dFile.webViewLink,
                driveSyncStatus: 'synced',
                isDeleted: false,
                createdAt: dFile.createdTime || new Date().toISOString(),
                updatedAt: dFile.modifiedTime || new Date().toISOString(),
              };

              setState((prev) => ({
                ...prev,
                files: [newFile, ...prev.files],
              }));
              queueSyncMutation('files', newFile.id, 'upsert', { ...newFile, dataUrl: undefined });
            } catch (dErr: any) {
              errors.push(`${dFile.name}: ${dErr?.message || 'Download error'}`);
            }
          }
        }
      } catch (err: any) {
        errors.push(err?.message || 'Sync failed.');
      }

      return { uploaded, downloaded, errors };
    },
    [state.files, state.meetings, state.projects, state.settings.googleAccount, queueSyncMutation]
  );

  const signInWithGoogle = useCallback(
    async (customClientId?: string) => {
      const rawClientId = customClientId || state.settings.googleAccount.clientId;
      const clientId = extractGoogleClientId(rawClientId) || rawClientId?.trim();
      if (!clientId) {
        return {
          success: false,
          error: 'Please enter your Google OAuth 2.0 Web Client ID in Settings first.',
        };
      }

      const res = await signInWithGoogleOAuth(clientId);
      if (!res.success || !res.accessToken) {
        return { success: false, error: res.error || 'Google Sign-In failed.' };
      }

      const folderName = state.settings.googleAccount.driveFolderName || 'MemoryHub';
      let folderId = state.settings.googleAccount.driveFolderId;
      let driveInitError: string | undefined;
      try {
        folderId = await getOrCreateDriveFolder(res.accessToken, folderName);
      } catch (fErr: any) {
        driveInitError = fErr?.message || 'Could not initialize Google Drive folder.';
        console.warn('Could not initialize Google Drive folder:', fErr);
      }

      const updatedGoogleAccount = {
        connected: true,
        email: res.user?.email || 'google-user@memoryhub.app',
        displayName: res.user?.name || 'Google Account Owner',
        avatarUrl: res.user?.picture,
        clientId,
        accessToken: res.accessToken,
        tokenExpiresAt: res.tokenExpiresAt,
        driveFolderId: folderId,
        driveFolderName: folderName,
        scopes: res.scopes,
      };

      updateSettings({ googleAccount: updatedGoogleAccount });

      // Automatically start syncing local & cloud Drive files upon connection
      let uploaded = 0;
      let downloaded = 0;
      let driveErrors: string[] = driveInitError ? [driveInitError] : [];
      if (folderId) {
        const syncRes = await syncDriveFiles({
          accessToken: res.accessToken,
          folderId,
          folderName,
        });
        uploaded = syncRes.uploaded;
        downloaded = syncRes.downloaded;
        driveErrors = [...driveErrors, ...syncRes.errors];
      }

      return {
        success: true,
        email: updatedGoogleAccount.email,
        displayName: updatedGoogleAccount.displayName,
        folderId,
        uploaded,
        downloaded,
        driveErrors,
      };
    },
    [state.settings.googleAccount, updateSettings, syncDriveFiles]
  );

  const deleteGmailMessage = useCallback((emailId: string) => {
    setState((prev) => {
      const existingDismissed = prev.settings.gmailAllowlist.dismissedGmailIds || [];
      const nextDismissed = existingDismissed.includes(emailId)
        ? existingDismissed
        : [...existingDismissed, emailId];
      return {
        ...prev,
        gmailMessages: prev.gmailMessages.filter((em) => em.id !== emailId),
        settings: {
          ...prev.settings,
          gmailAllowlist: {
            ...prev.settings.gmailAllowlist,
            dismissedGmailIds: nextDismissed,
          },
        },
      };
    });
  }, []);

  const restoreDismissedGmailMessages = useCallback(() => {
    setState((prev) => ({
      ...prev,
      settings: {
        ...prev.settings,
        gmailAllowlist: {
          ...prev.settings.gmailAllowlist,
          dismissedGmailIds: [],
        },
      },
    }));
  }, []);

  const syncGmailMessages = useCallback(
    async (override?: {
      accessToken?: string;
      allowedLabels?: string[];
      allowedSenders?: string[];
    }): Promise<{ success: boolean; count: number; availableLabels: string[]; error?: string }> => {
      const token = override?.accessToken || state.settings.googleAccount.accessToken;
      if (!token) {
        return {
          success: false,
          count: 0,
          availableLabels: [],
          error: 'Google Account is not connected. Sign in with Google in Settings first.',
        };
      }

      const allowedLabels = override?.allowedLabels ?? state.settings.gmailAllowlist.allowedLabels;
      const allowedSenders = override?.allowedSenders ?? state.settings.gmailAllowlist.allowedSenders;
      const dismissedIds = state.settings.gmailAllowlist.dismissedGmailIds || [];

      const res = await fetchAllowedGmailMessages({
        accessToken: token,
        allowedLabels,
        allowedSenders,
        dismissedIds,
      });

      if (res.success) {
        setState((prev) => ({
          ...prev,
          gmailMessages: res.messages,
        }));
      }

      return {
        success: res.success,
        count: res.messages.length,
        availableLabels: res.availableLabels,
        error: res.error,
      };
    },
    [state.settings.googleAccount.accessToken, state.settings.gmailAllowlist]
  );

  const syncGoogleCalendarEvents = useCallback(
    async (options?: {
      accessToken?: string;
      centerDate?: Date;
    }): Promise<{ success: boolean; count: number; calendarsCount: number; error?: string }> => {
      const token = options?.accessToken || state.settings.googleAccount.accessToken;
      if (!token) {
        return {
          success: false,
          count: 0,
          calendarsCount: 0,
          error: 'Google Account is not connected. Sign in with Google in Settings first.',
        };
      }

      const center = options?.centerDate ? new Date(options.centerDate) : new Date();
      const timeMin = new Date(center.getFullYear(), center.getMonth() - 2, 1);
      const timeMax = new Date(center.getFullYear(), center.getMonth() + 4, 0, 23, 59, 59);

      const res = await fetchGoogleCalendarEvents({
        accessToken: token,
        timeMinIso: timeMin.toISOString(),
        timeMaxIso: timeMax.toISOString(),
      });

      if (res.success) {
        setState((prev) => {
          const fetchedGcalIds = new Set(
            res.events.map((ev) => ev.googleEventId).filter(Boolean)
          );
          const fetchedSignatures = new Set(
            res.events.map(
              (ev) => `${ev.title.trim().toLowerCase()}|${ev.startIso.slice(0, 16)}`
            )
          );

          // Preserve offline-created app events that have not been pushed to Google Calendar yet
          const localPendingAppEvents = prev.calendarEvents.filter((ev) => {
            if (!ev.createdInApp) return false;
            if (ev.googleEventId && !ev.googleEventId.startsWith('local-evt-')) return false;
            if (ev.googleEventId && fetchedGcalIds.has(ev.googleEventId)) return false;
            const sig = `${ev.title.trim().toLowerCase()}|${ev.startIso.slice(0, 16)}`;
            if (fetchedSignatures.has(sig)) return false;
            return true;
          });

          return {
            ...prev,
            calendarEvents: [...res.events, ...localPendingAppEvents],
          };
        });
      }

      return {
        success: res.success,
        count: res.events.length,
        calendarsCount: res.calendarsCount,
        error: res.error,
      };
    },
    [state.settings.googleAccount.accessToken]
  );

  const deleteCalendarEvent = useCallback(
    async (eventId: string): Promise<{ success: boolean; error?: string }> => {
      const target = state.calendarEvents.find((ev) => ev.id === eventId);
      if (!target) return { success: false, error: 'Event not found.' };
      if (!target.createdInApp) {
        return {
          success: false,
          error: 'Only events created in Memory Hub can be deleted from the app.',
        };
      }

      setState((prev) => ({
        ...prev,
        calendarEvents: prev.calendarEvents.filter((ev) => ev.id !== eventId),
      }));

      if (
        target.googleEventId &&
        !target.googleEventId.startsWith('gcal-') &&
        !target.googleEventId.startsWith('local-evt-') &&
        state.settings.googleAccount.connected &&
        state.settings.googleAccount.accessToken
      ) {
        const res = await deleteGoogleCalendarEvent({
          accessToken: state.settings.googleAccount.accessToken,
          googleEventId: target.googleEventId,
          calendarId: target.calendarId || 'primary',
        });
        return res;
      }

      return { success: true };
    },
    [state.calendarEvents, state.settings.googleAccount]
  );

  const signOutGoogle = useCallback(async () => {
    if (state.settings.googleAccount.accessToken) {
      await revokeGoogleAccessToken(state.settings.googleAccount.accessToken);
    }
    updateSettings({
      googleAccount: {
        ...state.settings.googleAccount,
        connected: false,
        accessToken: '',
        avatarUrl: undefined,
        tokenExpiresAt: undefined,
      },
    });
  }, [state.settings.googleAccount, updateSettings]);

  const testGoogleDrive = useCallback(async () => {
    const token = state.settings.googleAccount.accessToken;
    if (!token) {
      return { success: false, error: 'Google Account is not connected or token is missing.' };
    }
    const res = await testGoogleDriveConnection(
      token,
      state.settings.googleAccount.driveFolderName || 'MemoryHub'
    );
    if (res.success && res.folderId) {
      updateSettings({
        googleAccount: {
          ...state.settings.googleAccount,
          driveFolderId: res.folderId,
        },
      });
    }
    return res;
  }, [state.settings.googleAccount, updateSettings]);

  const testFirestore = useCallback(async () => {
    if (!state.settings.firebaseConfig.projectId || !state.settings.firebaseConfig.apiKey) {
      return { success: false, error: 'Please enter your Firebase Project ID and API Key.' };
    }
    const res = await testFirestoreConnection(state.settings.firebaseConfig);
    if (res.success) {
      updateSettings({
        firebaseConfig: {
          ...state.settings.firebaseConfig,
          connected: true,
          lastTestedAt: new Date().toISOString(),
        },
      });
    } else {
      updateSettings({
        firebaseConfig: {
          ...state.settings.firebaseConfig,
          connected: false,
        },
      });
    }
    return res;
  }, [state.settings.firebaseConfig, updateSettings]);

  const pushWorkspaceToFirestore = useCallback(async () => {
    if (!state.settings.firebaseConfig.projectId || !state.settings.firebaseConfig.apiKey) {
      return { success: false, writesCount: 0, error: 'Firebase Firestore is not configured.' };
    }
    const res = await pushFullWorkspaceToFirestore(state.settings.firebaseConfig, state);
    if (res.success) {
      setState((prev) => ({
        ...prev,
        usageStats: {
          ...prev.usageStats,
          writesToday: prev.usageStats.writesToday + res.writesCount,
          lastSyncedAt: new Date().toISOString(),
          syncState: 'synced',
        },
      }));
    }
    return res;
  }, [state, state.settings.firebaseConfig]);

  const pullWorkspaceFromFirestore = useCallback(async () => {
    if (!state.settings.firebaseConfig.projectId || !state.settings.firebaseConfig.apiKey) {
      return { success: false, readsCount: 0, error: 'Firebase Firestore is not configured.' };
    }
    const res = await pullAllWorkspaceFromFirestore(state.settings.firebaseConfig);
    if (res.success && res.data) {
      setState((prev) => ({
        ...mergeWorkspaceWithRemote(prev, res.data!),
        usageStats: {
          ...prev.usageStats,
          readsToday: prev.usageStats.readsToday + res.readsCount,
          lastSyncedAt: new Date().toISOString(),
          syncState: 'synced',
        },
      }));
    }
    return { success: res.success, readsCount: res.readsCount, error: res.error };
  }, [state.settings.firebaseConfig]);

  const connectAndSyncFirestore = useCallback(
    async (overrideConfig?: Partial<AppSettings['firebaseConfig']>) => {
      const targetConfig = {
        ...state.settings.firebaseConfig,
        ...overrideConfig,
      };
      if (!targetConfig.projectId?.trim() || !targetConfig.apiKey?.trim()) {
        return {
          success: false,
          readsCount: 0,
          writesCount: 0,
          error: 'Please enter both your Firebase Project ID and Web API Key.',
        };
      }

      const testRes = await testFirestoreConnection(targetConfig);
      if (!testRes.success) {
        updateSettings({
          firebaseConfig: {
            ...targetConfig,
            connected: false,
          },
        });
        return {
          success: false,
          readsCount: 0,
          writesCount: 0,
          error: testRes.error,
        };
      }

      const connectedConfig = {
        ...targetConfig,
        enabled: true,
        connected: true,
        lastTestedAt: new Date().toISOString(),
      };

      // 1. Pull & merge any existing cloud data first
      const pullRes = await pullAllWorkspaceFromFirestore(connectedConfig);
      const mergedState =
        pullRes.success && pullRes.data
          ? mergeWorkspaceWithRemote(state, pullRes.data)
          : state;

      // 2. Push the merged workspace so local data is immediately saved in Firestore
      const pushRes = await pushFullWorkspaceToFirestore(connectedConfig, mergedState);

      setState((prev) => {
        const nextMerged =
          pullRes.success && pullRes.data
            ? mergeWorkspaceWithRemote(prev, pullRes.data)
            : prev;
        return {
          ...nextMerged,
          settings: {
            ...nextMerged.settings,
            firebaseConfig: connectedConfig,
          },
          usageStats: {
            ...nextMerged.usageStats,
            readsToday: nextMerged.usageStats.readsToday + pullRes.readsCount,
            writesToday: nextMerged.usageStats.writesToday + pushRes.writesCount,
            pendingBatchWrites: 0,
            lastSyncedAt: pushRes.success ? new Date().toISOString() : nextMerged.usageStats.lastSyncedAt,
            syncState: pushRes.success ? 'synced' : 'offline',
          },
        };
      });

      return {
        success: pushRes.success,
        latencyMs: testRes.latencyMs,
        readsCount: pullRes.readsCount,
        writesCount: pushRes.writesCount,
        error: pushRes.error || pullRes.error,
      };
    },
    [state, updateSettings]
  );

  const navigateToItem = useCallback(
    (itemType: string, itemId: string, projectId?: string) => {
      if (projectId) {
        setSelectedProjectId(projectId);
      }
      if (itemType === 'project') {
        setSelectedProjectId(itemId);
        setSelectedFolderId(null);
        const firstPage = state.pages.find((p) => !p.isDeleted && p.projectId === itemId);
        if (firstPage) {
          setSelectedPageId(firstPage.id);
          setActiveProjectFile({ type: 'page', id: firstPage.id });
        }
        setProjectSubTab('overview');
        setActiveNav('project');
      } else if (itemType === 'calendar_event') {
        setActiveNav('calendar');
      } else if (itemType === 'page') {
        const pg = state.pages.find((p) => p.id === itemId);
        if (pg) setSelectedProjectId(pg.projectId);
        setSelectedPageId(itemId);
        setActiveProjectFile({ type: 'page', id: itemId });
        setProjectSubTab('pages');
        setActiveNav('project');
      } else if (itemType === 'task') {
        const tk = state.tasks.find((t) => t.id === itemId);
        if (tk) {
          setSelectedProjectId(tk.projectId);
          setProjectSubTab('tasks');
          setActiveNav('project');
        } else {
          setActiveNav('all-tasks');
        }
      } else if (itemType === 'meeting') {
        const mt = state.meetings.find((m) => m.id === itemId);
        if (mt) setSelectedProjectId(mt.projectId);
        setSelectedMeetingId(itemId);
        setActiveProjectFile({ type: 'meeting', id: itemId });
        setProjectSubTab('meetings');
        setActiveNav('project');
      } else if (itemType === 'canvas') {
        const cv = state.canvases.find((c) => c.id === itemId);
        if (cv) setSelectedProjectId(cv.projectId);
        setSelectedCanvasId(itemId);
        setActiveProjectFile({ type: 'canvas', id: itemId });
        setProjectSubTab('canvases');
        setActiveNav('project');
      } else if (itemType === 'file') {
        const fl = state.files.find((f) => f.id === itemId);
        if (fl) setSelectedProjectId(fl.projectId);
        setSelectedFileId(itemId);
        setActiveProjectFile({ type: 'file', id: itemId });
        setProjectSubTab('files');
        setActiveNav('project');
      } else if (itemType === 'email') {
        setActiveNav('gmail');
      }
    },
    [state.pages, state.tasks, state.meetings, state.canvases, state.files]
  );

  const value = useMemo<WorkspaceContextValue>(
    () => ({
      state,
      isLoaded,
      activeNav,
      setActiveNav,
      selectedProjectId,
      setSelectedProjectId,
      selectedFolderId,
      setSelectedFolderId,
      projectSubTab,
      setProjectSubTab,
      selectedPageId,
      setSelectedPageId,
      selectedCanvasId,
      setSelectedCanvasId,
      selectedMeetingId,
      setSelectedMeetingId,
      selectedFileId,
      setSelectedFileId,
      activeProjectFile,
      setActiveProjectFile,
      quickCaptureMode,
      setQuickCaptureMode,
      agentPromptDraft,
      setAgentPromptDraft,
      agentPromptRefs,
      setAgentPromptRefs,
      agentSelectedConvId,
      setAgentSelectedConvId,
      createProject,
      updateProject,
      deleteProjectToTrash,
      createSubfolder,
      deleteSubfolderToTrash,
      moveItemToLocation,
      reorderProjectItems,
      createTask,
      updateTask,
      toggleTaskCompletion,
      deleteTaskToTrash,
      createTaskList,
      toggleTaskListWidgetVisibility,
      createTag,
      createPage,
      updatePage,
      restorePageVersion,
      deletePageToTrash,
      uploadWorkspaceFile,
      renameWorkspaceFile,
      hydrateFileFromDrive,
      deleteFileToTrash,
      createCanvas,
      updateCanvas,
      restoreCanvasVersion,
      deleteCanvasToTrash,
      createMeetingNote,
      updateMeetingNote,
      renameMeetingSpeaker,
      deleteMeetingOriginalAudio,
      handleMeetingTaskSuggestion,
      deleteMeetingToTrash,
      liveAgentRunState,
      sendAgentPrompt,
      cancelAgentRun,
      resetAiTokenUsage,
      createNewConversation,
      deleteConversation,
      clearConversationMessages,
      getAgentToolExecutors,
      appendLiveVoiceTurn,
      addAgentMemory,
      updateAgentMemory,
      deleteAgentMemory,
      applyEditProposalDecision,
      createAgentProposalForPage,
      createRoutine,
      updateRoutine,
      deleteRoutine,
      executeRoutineNow,
      extractTaskFromGmailMessage,
      deleteGmailMessage,
      restoreDismissedGmailMessages,
      syncGmailMessages,
      syncGoogleCalendarEvents,
      createCalendarEvent,
      updateCalendarEvent,
      deleteCalendarEvent,
      restoreTrashItem,
      permanentlyPurgeTrashItem,
      updateSettings,
      navigateToItem,
      signInWithGoogle,
      signOutGoogle,
      testGoogleDrive,
      syncDriveFiles,
      testFirestore,
      connectAndSyncFirestore,
      pushWorkspaceToFirestore,
      pullWorkspaceFromFirestore,
    }),
    [
      state,
      isLoaded,
      activeNav,
      selectedProjectId,
      selectedFolderId,
      projectSubTab,
      selectedPageId,
      selectedCanvasId,
      selectedMeetingId,
      selectedFileId,
      activeProjectFile,
      quickCaptureMode,
      agentPromptDraft,
      agentPromptRefs,
      agentSelectedConvId,
      createProject,
      updateProject,
      deleteProjectToTrash,
      createSubfolder,
      deleteSubfolderToTrash,
      moveItemToLocation,
      reorderProjectItems,
      createTask,
      updateTask,
      toggleTaskCompletion,
      deleteTaskToTrash,
      createTaskList,
      toggleTaskListWidgetVisibility,
      createTag,
      createPage,
      updatePage,
      restorePageVersion,
      deletePageToTrash,
      uploadWorkspaceFile,
      renameWorkspaceFile,
      hydrateFileFromDrive,
      deleteFileToTrash,
      createCanvas,
      updateCanvas,
      restoreCanvasVersion,
      deleteCanvasToTrash,
      createMeetingNote,
      updateMeetingNote,
      renameMeetingSpeaker,
      deleteMeetingOriginalAudio,
      handleMeetingTaskSuggestion,
      deleteMeetingToTrash,
      liveAgentRunState,
      sendAgentPrompt,
      cancelAgentRun,
      resetAiTokenUsage,
      createNewConversation,
      deleteConversation,
      clearConversationMessages,
      getAgentToolExecutors,
      appendLiveVoiceTurn,
      addAgentMemory,
      updateAgentMemory,
      deleteAgentMemory,
      applyEditProposalDecision,
      createAgentProposalForPage,
      createRoutine,
      updateRoutine,
      deleteRoutine,
      executeRoutineNow,
      extractTaskFromGmailMessage,
      deleteGmailMessage,
      restoreDismissedGmailMessages,
      syncGmailMessages,
      syncGoogleCalendarEvents,
      createCalendarEvent,
      updateCalendarEvent,
      deleteCalendarEvent,
      restoreTrashItem,
      permanentlyPurgeTrashItem,
      updateSettings,
      navigateToItem,
      signInWithGoogle,
      signOutGoogle,
      testGoogleDrive,
      syncDriveFiles,
      testFirestore,
      connectAndSyncFirestore,
      pushWorkspaceToFirestore,
      pullWorkspaceFromFirestore,
    ]
  );

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
};

export function useWorkspace() {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) {
    throw new Error('useWorkspace must be used within a WorkspaceProvider');
  }
  return ctx;
}
