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
  AgentChatAttachment,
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
  GmailMessage,
  MeetingBookmark,
  MeetingNote,
  PageBlock,
  PageDocument,
  PriorityLevel,
  Project,
  RecurrenceRule,
  Routine,
  RoutineClaim,
  RoutineRunLog,
  SpeakerVoiceProfile,
  Subfolder,
  Task,
  TaskList,
  TaskSourceType,
  TaskTag,
  TrashedGmailMessage,
  WorkspaceFile,
  WorkspaceState,
} from '../types/domain';
import {
  FirestoreRestSyncBackend,
  LEGACY_SEED_PLACEHOLDER_IDS,
  loadWorkspaceFromLocalDb,
  saveWorkspaceToLocalDb,
  SyncMutation,
  resolvePageConflict,
  resolveTaskConflict,
  purgeExpiredTrashedEmails,
  appendPageSaveSnapshot,
  serializePageContentForCompare,
} from '../services/syncEngine';
import { createEmptyWorkspaceState } from '../services/seedData';
import { AgentToolExecutors, LiveAgentProgress, runAgentTurn } from '../services/aiAgentService';
import { maybeSummarizeConversationHistory } from '../services/agentMemoryService';
import {
  MeetingTranscriptionProgress,
  transcribeMeetingWithGemini,
} from '../services/meetingTranscriptionService';
import { selectVoiceProfilesForProject } from '../services/speakerProfileService';
import { isEmailAllowedByPolicy } from '../services/searchEngine';
import {
  extractGoogleClientId,
  signInWithGoogleOAuth,
  validateGoogleAccessToken,
  revokeGoogleAccessToken,
  refreshGoogleAccessToken,
  isGoogleTokenExpiredOrExpiringSoon,
} from '../services/googleAuthService';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { Preferences } from '@capacitor/preferences';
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
  isPlaceholderDriveFileId,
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
  tryClaimRoutineSlotInFirestore,
} from '../services/firestoreSyncService';
import {
  buildRoutineExecutionPrompt,
  evaluateAllDueRoutines,
  formatLateDuration,
  formatScheduledForLabel,
  sendRoutineDesktopNotification,
} from '../services/routineSchedulerService';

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
  goBackNav: () => void;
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
  quickCaptureLaunchedFromWidget: boolean;
  setQuickCaptureLaunchedFromWidget: (val: boolean) => void;
  focusedTaskId: string | null;
  setFocusedTaskId: (id: string | null) => void;
  agentAutoStartVoice: boolean;
  setAgentAutoStartVoice: (val: boolean) => void;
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
  deleteTag: (id: string) => void;

  // Page & Block actions
  createPage: (projectId: string, folderId: string | null, title: string, icon?: string, initialBlocks?: PageBlock[], createdByAgent?: boolean) => PageDocument;
  updatePage: (
    id: string,
    patch: Partial<PageDocument>,
    snapshotReason?: { reason: 'autosave' | 'manual_snapshot' | 'agent_edit'; summary: string }
  ) => void;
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
  meetingTranscriptionProgress: Record<string, MeetingTranscriptionProgress>;
  createMeetingNote: (input: {
    projectId: string;
    folderId: string | null;
    title: string;
    captureMode: 'mic_only' | 'mic_and_system_audio';
    durationSec: number;
    userLiveNotes: string;
    bookmarks?: MeetingBookmark[];
    audioDataUrl?: string;
    audioMimeType?: string;
  }) => Promise<MeetingNote>;
  retranscribeMeeting: (meetingId: string) => Promise<{ success: boolean; error?: string }>;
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
  saveSpeakerProfile: (input: {
    name: string;
    roleOrNotes?: string;
    projectIds?: string[];
    sampleAudioDataUrl: string;
    sampleAudioMimeType?: string;
    sampleDurationSec: number;
    sourceMeetingId?: string;
  }) => SpeakerVoiceProfile;
  deleteSpeakerProfile: (profileId: string) => void;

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
  sendAgentPrompt: (
    prompt: string,
    conversationId: string,
    scopeProjectId: string | null,
    attachments?: AgentChatAttachment[]
  ) => Promise<string | null>;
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
  createAgentProposalForPage: (
    pageId: string,
    instruction: string,
    options?: {
      latestPageOverride?: PageDocument;
      onProgress?: (progress: LiveAgentProgress) => void;
      signal?: AbortSignal;
    }
  ) => Promise<{ ok: boolean; proposalCount: number; message: string }>;

  // Routines & Google Integrations
  runningRoutineIds: string[];
  createRoutine: (routine: Omit<Routine, 'id' | 'createdAt' | 'updatedAt'>) => Routine;
  updateRoutine: (id: string, patch: Partial<Routine>) => void;
  deleteRoutine: (id: string) => void;
  executeRoutineNow: (
    routineId: string,
    options?: {
      triggerSource?: 'scheduled' | 'manual' | 'catch_up';
      slotKey?: string;
      scheduledFor?: string;
      lateByMinutes?: number;
    }
  ) => Promise<RoutineRunLog | null>;
  clearRoutineLogs: () => void;
  extractTaskFromGmailMessage: (emailId: string, targetProjectId: string) => Task | null;
  deleteGmailMessage: (emailId: string, trashedBy?: 'user' | 'agent') => boolean;
  restoreTrashedGmailMessage: (emailId: string) => void;
  permanentlyDeleteTrashedGmailMessage: (emailId: string) => void;
  emptyGmailTrash: () => void;
  restoreDismissedGmailMessages: () => void;
  syncGmailMessages: (override?: {
    accessToken?: string;
    allowedLabels?: string[];
    allowedSenders?: string[];
  }) => Promise<{
    success: boolean;
    count: number;
    availableLabels: string[];
    messages?: GmailMessage[];
    error?: string;
  }>;
  syncGoogleCalendarEvents: (options?: {
    accessToken?: string;
    centerDate?: Date;
  }) => Promise<{
    success: boolean;
    count: number;
    calendarsCount: number;
    events?: CalendarEvent[];
    error?: string;
  }>;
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
  ensureFreshGoogleAccessToken: (forceRefresh?: boolean) => Promise<string | null>;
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
      const remTime = rem.updatedAt ? new Date(rem.updatedAt).getTime() : 0;
      const locTime = loc.updatedAt ? new Date(loc.updatedAt).getTime() : 0;
      const winner =
        rem.updatedAt && loc.updatedAt
          ? remTime > locTime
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
    speakerProfiles: mergeItemsById(
      prev.speakerProfiles || [],
      remote.speakerProfiles,
      (winner, loc) => ({
        ...winner,
        sampleAudioDataUrl: winner.sampleAudioDataUrl || loc.sampleAudioDataUrl,
      })
    ),
    routines: mergeItemsById(prev.routines, remote.routines),
    routineClaims: remote.routineClaims
      ? Array.from(
          new Map(
            [...prev.routineClaims, ...remote.routineClaims].map((c) => [c.slotKey, c])
          ).values()
        )
      : prev.routineClaims,
    routineLogs: remote.routineLogs
      ? mergeItemsById(prev.routineLogs, remote.routineLogs).sort((a, b) =>
          (b.executedAt || '').localeCompare(a.executedAt || '')
        )
      : prev.routineLogs,
    editProposals: remote.editProposals
      ? mergeItemsById(prev.editProposals, remote.editProposals).sort((a, b) =>
          (b.createdAt || '').localeCompare(a.createdAt || '')
        )
      : prev.editProposals,
    agentMemories: mergeItemsById(prev.agentMemories || [], remote.agentMemories),
    conversations: remote.conversations
      ? (() => {
          const map = new Map<string, AgentConversation>();
          for (const loc of prev.conversations || []) {
            map.set(loc.id, loc);
          }
          for (const rem of remote.conversations) {
            const loc = map.get(rem.id);
            if (!loc) {
              map.set(rem.id, rem);
            } else {
              const locTime = loc.updatedAt ? new Date(loc.updatedAt).getTime() : 0;
              const remTime = rem.updatedAt ? new Date(rem.updatedAt).getTime() : 0;
              const winner =
                remTime > locTime || (remTime === locTime && rem.messages.length > loc.messages.length)
                  ? rem
                  : loc;
              // Preserve local attachment thumbnails if winner came from Firestore
              const locAttById = new Map<string, string>();
              for (const m of loc.messages) {
                for (const att of m.attachments || []) {
                  if (att.dataUrl) locAttById.set(att.id, att.dataUrl);
                }
              }
              const hydratedWinner: AgentConversation =
                winner === rem && locAttById.size > 0
                  ? {
                      ...winner,
                      messages: winner.messages.map((m) =>
                        m.attachments
                          ? {
                              ...m,
                              attachments: m.attachments.map((att) =>
                                !att.dataUrl && locAttById.has(att.id)
                                  ? { ...att, dataUrl: locAttById.get(att.id) }
                                  : att
                              ),
                            }
                          : m
                      ),
                    }
                  : winner;
              map.set(rem.id, hydratedWinner);
            }
          }
          return Array.from(map.values()).sort((a, b) =>
            (b.updatedAt || '').localeCompare(a.updatedAt || '')
          );
        })()
      : prev.conversations,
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
  const [state, setState] = useState<WorkspaceState>(() => createEmptyWorkspaceState());
  const [isLoaded, setIsLoaded] = useState(false);

  const [activeNav, setActiveNavState] = useState<ActiveNavSection>('home');
  const navHistoryRef = useRef<ActiveNavSection[]>([]);
  const setActiveNav = useCallback((next: ActiveNavSection) => {
    setActiveNavState((curr) => {
      if (curr !== next) {
        navHistoryRef.current = [...navHistoryRef.current.slice(-9), curr];
      }
      return next;
    });
  }, []);
  const goBackNav = useCallback(() => {
    setActiveNavState((curr) => {
      while (navHistoryRef.current.length > 0) {
        const prev = navHistoryRef.current.pop()!;
        if (prev !== curr) return prev;
      }
      return 'home';
    });
  }, []);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [projectSubTab, setProjectSubTab] = useState<ProjectSubTab>('overview');
  const [selectedPageId, setSelectedPageId] = useState<string | null>(null);
  const [selectedCanvasId, setSelectedCanvasId] = useState<string | null>(null);
  const [selectedMeetingId, setSelectedMeetingId] = useState<string | null>(null);
  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);
  const [activeProjectFile, setActiveProjectFile] = useState<ActiveProjectFile | null>(null);
  const [quickCaptureMode, setQuickCaptureMode] = useState<'none' | 'task' | 'voice-agent' | 'text-agent'>('none');
  const [quickCaptureLaunchedFromWidget, setQuickCaptureLaunchedFromWidget] = useState(false);
  const [focusedTaskId, setFocusedTaskId] = useState<string | null>(null);
  const [agentAutoStartVoice, setAgentAutoStartVoice] = useState(false);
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
  const isFlushingCloudRef = useRef(false);
  const localSaveTimerRef = useRef<number | null>(null);
  const stateRef = useRef<WorkspaceState>(state);
  stateRef.current = state;

  const [runningRoutineIds, setRunningRoutineIds] = useState<string[]>([]);
  const [meetingTranscriptionProgress, setMeetingTranscriptionProgress] = useState<
    Record<string, MeetingTranscriptionProgress>
  >({});
  const runningRoutineIdsRef = useRef<Set<string>>(new Set());
  const inFlightRoutineSlotsRef = useRef<Set<string>>(new Set());
  const retranscribeMeetingRef = useRef<
    (meetingId: string) => Promise<{ success: boolean; error?: string }>
  >(async () => ({ success: false, error: 'Not ready' }));
  const deleteGmailMessageRef = useRef<(emailId: string, trashedBy?: 'user' | 'agent') => boolean>(
    () => false
  );
  const syncGmailMessagesRef = useRef<
    WorkspaceContextValue['syncGmailMessages']
  >(async () => ({ success: false, count: 0, availableLabels: [], error: 'Not ready' }));
  const syncGoogleCalendarEventsRef = useRef<
    WorkspaceContextValue['syncGoogleCalendarEvents']
  >(async () => ({ success: false, count: 0, calendarsCount: 0, error: 'Not ready' }));

  // Load initial state from IndexedDB & handle URL query params for Android Widget quick-entry overlays (FR-12.3 - FR-12.6)
  useEffect(() => {
    let mounted = true;

    type WidgetPendingTaskPayload = {
      id?: string;
      title?: string;
      description?: string;
      dueDate?: string;
      dueTime?: string;
      priority?: PriorityLevel;
      projectId?: string;
      createdAt?: string;
    };

    const readNativeWidgetQueues = async (): Promise<{
      pendingTasks: WidgetPendingTaskPayload[];
      completedIds: string[];
    }> => {
      if (!Capacitor.isNativePlatform()) {
        return { pendingTasks: [], completedIds: [] };
      }
      let pendingTasks: WidgetPendingTaskPayload[] = [];
      let completedIds: string[] = [];
      try {
        const { value: pendingRaw } = await Preferences.get({
          key: 'memoryhub_widget_pending_tasks',
        });
        if (pendingRaw) {
          const parsed = JSON.parse(pendingRaw);
          if (Array.isArray(parsed)) pendingTasks = parsed;
        }
      } catch {
        // Ignore malformed preference
      }
      try {
        const { value: completedRaw } = await Preferences.get({
          key: 'memoryhub_widget_completed_ids',
        });
        if (completedRaw) {
          const parsed = JSON.parse(completedRaw);
          if (Array.isArray(parsed)) completedIds = parsed;
        }
      } catch {
        // Ignore malformed preference
      }
      return { pendingTasks, completedIds };
    };

    const applyNativeWidgetQueuesToState = (
      prev: WorkspaceState,
      pendingTasks: WidgetPendingTaskPayload[],
      completedIds: string[]
    ): { next: WorkspaceState; changed: boolean } => {
      if (pendingTasks.length === 0 && completedIds.length === 0) {
        return { next: prev, changed: false };
      }
      const nowIso = new Date().toISOString();
      let changed = false;
      const existingIds = new Set(prev.tasks.map((t) => t.id));
      const selectedWidgetListId = prev.settings.androidWidgetSettings.selectedTaskListIds[0];
      const defaultWidgetList =
        (selectedWidgetListId && prev.taskLists.find((l) => l.id === selectedWidgetListId)) ||
        prev.taskLists.find((l) => l.showInAndroidWidget) ||
        prev.taskLists[0];
      const addedTasks: Task[] = [];

      for (const item of pendingTasks) {
        const title = (item?.title || '').trim();
        if (!title) continue;
        const id =
          item.id && item.id.trim()
            ? item.id.trim()
            : `task-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        if (existingIds.has(id)) continue;
        existingIds.add(id);
        const createdAt = item.createdAt || nowIso;
        const priority: PriorityLevel =
          item.priority === 'high' ||
          item.priority === 'medium' ||
          item.priority === 'low' ||
          item.priority === 'none'
            ? item.priority
            : 'none';
        const newTask: Task = {
          id,
          projectId: item.projectId || '',
          folderId: null,
          taskListId: defaultWidgetList?.id || 'list-main-product',
          title,
          description: item.description || '',
          completed: false,
          dueDate: item.dueDate || undefined,
          dueTime: item.dueTime || undefined,
          priority,
          reminderMinutesBefore: null,
          recurrence: { frequency: 'none' },
          tagIds: [],
          attachmentFileIds: [],
          syncToGoogleCalendar: false,
          sourceType: 'user',
          isDeleted: false,
          createdAt,
          updatedAt: createdAt,
          fieldUpdatedAt: { title: createdAt, completed: createdAt, priority: createdAt },
        };
        addedTasks.unshift(newTask);
        queueSyncMutation('tasks', newTask.id, 'upsert', newTask);
        changed = true;
      }

      const idSet = new Set(completedIds);
      const combinedTasks = addedTasks.length > 0 ? [...addedTasks, ...prev.tasks] : prev.tasks;
      const nextTasks =
        idSet.size > 0
          ? combinedTasks.map((task) => {
              if (!idSet.has(task.id) || task.completed) return task;
              changed = true;
              const updated = {
                ...task,
                completed: true,
                completedAt: nowIso,
                updatedAt: nowIso,
              };
              queueSyncMutation('tasks', task.id, 'upsert', updated);
              return updated;
            })
          : combinedTasks;

      return changed
        ? { next: { ...prev, tasks: nextTasks }, changed: true }
        : { next: prev, changed: false };
    };

    const clearNativeWidgetQueues = async (hasPending: boolean, hasCompleted: boolean) => {
      if (!Capacitor.isNativePlatform()) return;
      try {
        if (hasPending) {
          await Preferences.remove({ key: 'memoryhub_widget_pending_tasks' });
        }
        if (hasCompleted) {
          await Preferences.remove({ key: 'memoryhub_widget_completed_ids' });
        }
      } catch {
        // Ignore preference cleanup error
      }
    };

    const syncWidgetChangesIntoLiveState = async () => {
      const { pendingTasks, completedIds } = await readNativeWidgetQueues();
      if (pendingTasks.length === 0 && completedIds.length === 0) return;
      setState((prev) => applyNativeWidgetQueuesToState(prev, pendingTasks, completedIds).next);
      await clearNativeWidgetQueues(pendingTasks.length > 0, completedIds.length > 0);
    };

    loadWorkspaceFromLocalDb().then(async (loaded) => {
      const { pendingTasks, completedIds } = await readNativeWidgetQueues();
      if (!mounted) return;
      const { next } = applyNativeWidgetQueuesToState(loaded, pendingTasks, completedIds);
      setState(next);
      setIsLoaded(true);
      await clearNativeWidgetQueues(pendingTasks.length > 0, completedIds.length > 0);

      const params = new URLSearchParams(window.location.search);
      const mode = params.get('mode');
      if (mode === 'quick-task') {
        setQuickCaptureLaunchedFromWidget(true);
        setQuickCaptureMode('task');
      } else if (mode === 'quick-voice') {
        setAgentSelectedConvId(null);
        setAgentAutoStartVoice(true);
        setActiveNav('agent');
      } else if (mode === 'quick-agent') {
        setAgentSelectedConvId(null);
        setActiveNav('agent');
      }
    });

    let widgetSyncHandle: { remove: () => Promise<void> } | null = null;
    if (Capacitor.isNativePlatform()) {
      CapacitorApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive) void syncWidgetChangesIntoLiveState();
      })
        .then((h) => {
          widgetSyncHandle = h;
        })
        .catch(() => {});
    }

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
      widgetSyncHandle?.remove().catch(() => {});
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

  const isFirestoreSyncActive = (fbConfig?: AppSettings['firebaseConfig']) =>
    Boolean(
      fbConfig &&
        fbConfig.projectId?.trim() &&
        fbConfig.apiKey?.trim() &&
        (fbConfig.enabled || fbConfig.connected)
    );

  const flushPendingCloudMutationsRef = useRef<
    (overrideConfig?: AppSettings['firebaseConfig']) => Promise<{ success: boolean; writesCount: number }>
  >(async () => ({ success: true, writesCount: 0 }));

  // Debounced Local Persistence + Firestore Spark Free-Tier Batch Sync (Section 6.4)
  const queueSyncMutation = useCallback(
    (
      collection: string,
      docId: string,
      operation: 'upsert' | 'delete',
      payload: unknown,
      options?: { immediate?: boolean }
    ) => {
      pendingMutationsRef.current.push({
        collection,
        docId,
        operation,
        payload,
        timestamp: new Date().toISOString(),
      });

      const delayMs = options?.immediate ? 250 : 1200;
      if (debounceTimerRef.current) {
        window.clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        void flushPendingCloudMutationsRef.current();
      }, delayMs);
    },
    []
  );

  const flushPendingCloudMutations = useCallback(
    async (overrideConfig?: AppSettings['firebaseConfig']) => {
      if (debounceTimerRef.current) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      if (pendingMutationsRef.current.length === 0) {
        return { success: true, writesCount: 0 };
      }
      if (isFlushingCloudRef.current) {
        // Another flush is already in flight; schedule a quick follow-up so newly queued items flush right after
        debounceTimerRef.current = window.setTimeout(() => {
          debounceTimerRef.current = null;
          void flushPendingCloudMutationsRef.current(overrideConfig);
        }, 300);
        return { success: true, writesCount: 0 };
      }

      isFlushingCloudRef.current = true;
      const batch = [...pendingMutationsRef.current];
      pendingMutationsRef.current = [];

      const dedupedCount = new Set(batch.map((b) => `${b.collection}:${b.docId}`)).size;
      const fbConfig = overrideConfig || stateRef.current.settings.firebaseConfig;
      let pushSucceeded = false;

      try {
        if (isFirestoreSyncActive(fbConfig)) {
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

          if (!pushSucceeded) {
            // Keep failed mutations queued so they retry on next sync or reconnect
            pendingMutationsRef.current = [...batch, ...pendingMutationsRef.current];
          }
        }
      } finally {
        isFlushingCloudRef.current = false;
      }

      setState((prev) => ({
        ...prev,
        usageStats: {
          ...prev.usageStats,
          writesToday: pushSucceeded
            ? prev.usageStats.writesToday + Math.max(1, dedupedCount)
            : prev.usageStats.writesToday,
          pendingBatchWrites: pendingMutationsRef.current.length,
          lastSyncedAt: pushSucceeded ? new Date().toISOString() : prev.usageStats.lastSyncedAt,
          syncState: !navigator.onLine
            ? 'offline'
            : isFirestoreSyncActive(fbConfig)
            ? pushSucceeded
              ? 'synced'
              : 'offline'
            : prev.usageStats.syncState,
        },
      }));

      // If more mutations were queued while this batch was in flight, flush them right away
      if (pushSucceeded && pendingMutationsRef.current.length > 0 && !debounceTimerRef.current) {
        debounceTimerRef.current = window.setTimeout(() => {
          debounceTimerRef.current = null;
          void flushPendingCloudMutationsRef.current();
        }, 250);
      }

      return { success: pushSucceeded, writesCount: pushSucceeded ? dedupedCount : 0 };
    },
    []
  );
  flushPendingCloudMutationsRef.current = flushPendingCloudMutations;

  useEffect(() => {
    if (!isLoaded) return;

    // Debounce local IndexedDB persistence (600ms) so fast typing never blocks the UI thread;
    // flushed immediately on pagehide / visibilitychange below for zero data loss.
    if (localSaveTimerRef.current) {
      window.clearTimeout(localSaveTimerRef.current);
    }
    localSaveTimerRef.current = window.setTimeout(() => {
      localSaveTimerRef.current = null;
      saveWorkspaceToLocalDb(stateRef.current).then((byteSize) => {
        setState((prev) => {
          if (Math.abs(prev.usageStats.estimatedBytesUsed - byteSize) < 4096) return prev;
          return {
            ...prev,
            usageStats: {
              ...prev.usageStats,
              estimatedBytesUsed: byteSize,
            },
          };
        });
      });
    }, 600);
  }, [state, isLoaded]);

  // Flush pending local IndexedDB save & queued Firestore mutations immediately on close, backgrounding, or reconnect
  useEffect(() => {
    if (!isLoaded) return;
    const flushLocalAndCloud = () => {
      if (localSaveTimerRef.current) {
        window.clearTimeout(localSaveTimerRef.current);
        localSaveTimerRef.current = null;
        void saveWorkspaceToLocalDb(stateRef.current);
      }
      if (pendingMutationsRef.current.length > 0) {
        void flushPendingCloudMutations();
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        flushLocalAndCloud();
      } else if (document.visibilityState === 'visible' && pendingMutationsRef.current.length > 0) {
        void flushPendingCloudMutations();
      }
    };
    const onOnline = () => {
      if (pendingMutationsRef.current.length > 0) {
        void flushPendingCloudMutations();
      }
    };
    window.addEventListener('beforeunload', flushLocalAndCloud);
    window.addEventListener('pagehide', flushLocalAndCloud);
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisibility);

    let capHandle: { remove: () => Promise<void> } | null = null;
    if (Capacitor.isNativePlatform()) {
      CapacitorApp.addListener('appStateChange', ({ isActive }) => {
        if (!isActive) {
          flushLocalAndCloud();
        } else if (pendingMutationsRef.current.length > 0) {
          void flushPendingCloudMutations();
        }
      })
        .then((h) => {
          capHandle = h;
        })
        .catch(() => {});
    }

    return () => {
      window.removeEventListener('beforeunload', flushLocalAndCloud);
      window.removeEventListener('pagehide', flushLocalAndCloud);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisibility);
      capHandle?.remove().catch(() => {});
    };
  }, [isLoaded, flushPendingCloudMutations]);

  // Real-time bidirectional Firestore sync listener across devices (onSnapshot)
  useEffect(() => {
    if (!isLoaded) return;
    const fbConfig = state.settings.firebaseConfig;
    if (!isFirestoreSyncActive(fbConfig)) return;

    const SYNC_COLLECTIONS = [
      'projects',
      'subfolders',
      'tasks',
      'pages',
      'files',
      'canvases',
      'meetings',
      'routines',
      'routine_claims',
      'routine_logs',
      'edit_proposals',
      'agent_memories',
      'conversations',
      'speaker_profiles',
    ] as const;

    type SyncColName = (typeof SYNC_COLLECTIONS)[number];
    const upsertsByCol = new Map<SyncColName, Map<string, any>>();
    const removalsByCol = new Map<SyncColName, Set<string>>();
    let bufferedReads = 0;
    let flushTimer: number | null = null;

    const applyBufferedRemoteChanges = () => {
      flushTimer = null;
      if (upsertsByCol.size === 0 && removalsByCol.size === 0) return;

      const patch: Partial<WorkspaceState> = {};
      const dummyProj = LEGACY_SEED_PLACEHOLDER_IDS.projects;
      const dummyFolder = LEGACY_SEED_PLACEHOLDER_IDS.subfolders;

      const takeDocs = (col: SyncColName) => {
        const m = upsertsByCol.get(col);
        return m ? Array.from(m.values()) : [];
      };

      const projDocs = takeDocs('projects');
      if (projDocs.length > 0) {
        patch.projects = (projDocs as Project[]).filter((p) => !dummyProj.has(p.id));
      }
      const subDocs = takeDocs('subfolders');
      if (subDocs.length > 0) {
        patch.subfolders = (subDocs as Subfolder[]).filter(
          (f) => !dummyFolder.has(f.id) && !dummyProj.has(f.projectId)
        );
      }
      const taskDocs = takeDocs('tasks');
      if (taskDocs.length > 0) {
        patch.tasks = (taskDocs as Task[]).filter(
          (t) => !LEGACY_SEED_PLACEHOLDER_IDS.tasks.has(t.id)
        );
      }
      const pageDocs = takeDocs('pages');
      if (pageDocs.length > 0) {
        patch.pages = (pageDocs as PageDocument[]).filter(
          (p) => !LEGACY_SEED_PLACEHOLDER_IDS.pages.has(p.id)
        );
      }
      const fileDocs = takeDocs('files');
      if (fileDocs.length > 0) {
        patch.files = (fileDocs as WorkspaceFile[]).filter(
          (f) => !LEGACY_SEED_PLACEHOLDER_IDS.files.has(f.id)
        );
      }
      const canvasDocs = takeDocs('canvases');
      if (canvasDocs.length > 0) {
        patch.canvases = (canvasDocs as CanvasBoard[]).filter(
          (c) => !LEGACY_SEED_PLACEHOLDER_IDS.canvases.has(c.id)
        );
      }
      const meetingDocs = takeDocs('meetings');
      if (meetingDocs.length > 0) {
        patch.meetings = (meetingDocs as MeetingNote[]).filter(
          (m) => !LEGACY_SEED_PLACEHOLDER_IDS.meetings.has(m.id)
        );
      }
      const routineDocs = takeDocs('routines');
      if (routineDocs.length > 0) {
        patch.routines = (routineDocs as Routine[]).filter(
          (r) => !LEGACY_SEED_PLACEHOLDER_IDS.routines.has(r.id)
        );
      }
      const claimDocs = takeDocs('routine_claims');
      if (claimDocs.length > 0) {
        patch.routineClaims = claimDocs as RoutineClaim[];
      }
      const logDocs = takeDocs('routine_logs');
      if (logDocs.length > 0) {
        patch.routineLogs = (logDocs as RoutineRunLog[]).filter(
          (l) => !LEGACY_SEED_PLACEHOLDER_IDS.routineLogs.has(l.id)
        );
      }
      const propDocs = takeDocs('edit_proposals');
      if (propDocs.length > 0) {
        patch.editProposals = (propDocs as AgentEditProposal[]).filter(
          (p) => !LEGACY_SEED_PLACEHOLDER_IDS.editProposals.has(p.id)
        );
      }
      const memDocs = takeDocs('agent_memories');
      if (memDocs.length > 0) {
        patch.agentMemories = memDocs as AgentMemoryItem[];
      }
      const convDocs = takeDocs('conversations');
      if (convDocs.length > 0) {
        patch.conversations = (convDocs as AgentConversation[]).filter(
          (c) => c && typeof c.id === 'string'
        );
      }
      const profileDocs = takeDocs('speaker_profiles');
      if (profileDocs.length > 0) {
        patch.speakerProfiles = (profileDocs as SpeakerVoiceProfile[]).filter(
          (p) => p && typeof p.id === 'string' && typeof p.name === 'string'
        );
      }

      const removalsSnapshot = new Map<SyncColName, Set<string>>();
      removalsByCol.forEach((set, col) => {
        if (set.size > 0) removalsSnapshot.set(col, new Set(set));
      });
      const readsToAdd = bufferedReads;

      upsertsByCol.clear();
      removalsByCol.clear();
      bufferedReads = 0;

      const pendingUpsertKeys = new Set(
        pendingMutationsRef.current
          .filter((m) => m.operation === 'upsert')
          .map((m) => `${m.collection}:${m.docId}`)
      );

      setState((prev) => {
        let next = mergeWorkspaceWithRemote(prev, patch);

        const removeIds = <T extends { id: string }>(arr: T[], col: SyncColName): T[] => {
          const remSet = removalsSnapshot.get(col);
          if (!remSet || remSet.size === 0) return arr;
          return arr.filter((item) => !remSet.has(item.id) || pendingUpsertKeys.has(`${col}:${item.id}`));
        };

        if (removalsSnapshot.size > 0) {
          next = {
            ...next,
            projects: removeIds(next.projects, 'projects'),
            subfolders: removeIds(next.subfolders, 'subfolders'),
            tasks: removeIds(next.tasks, 'tasks'),
            pages: removeIds(next.pages, 'pages'),
            files: removeIds(next.files, 'files'),
            canvases: removeIds(next.canvases, 'canvases'),
            meetings: removeIds(next.meetings, 'meetings'),
            routines: removeIds(next.routines, 'routines'),
            routineLogs: removeIds(next.routineLogs, 'routine_logs'),
            editProposals: removeIds(next.editProposals, 'edit_proposals'),
            agentMemories: removeIds(next.agentMemories || [], 'agent_memories'),
            conversations: removeIds(next.conversations || [], 'conversations'),
            speakerProfiles: removeIds(next.speakerProfiles || [], 'speaker_profiles'),
          };
        }

        return {
          ...next,
          usageStats: {
            ...next.usageStats,
            readsToday: next.usageStats.readsToday + readsToAdd,
            lastSyncedAt: new Date().toISOString(),
            syncState: 'synced',
          },
        };
      });
    };

    const scheduleApply = () => {
      if (flushTimer) window.clearTimeout(flushTimer);
      flushTimer = window.setTimeout(applyBufferedRemoteChanges, 150);
    };

    const unsubscribers: Array<() => void> = [];
    for (const colName of SYNC_COLLECTIONS) {
      const unsub = subscribeToFirestoreSync(
        fbConfig,
        colName,
        (docId, data, changeType) => {
          bufferedReads += 1;
          if (changeType === 'removed') {
            upsertsByCol.get(colName)?.delete(docId);
            if (!removalsByCol.has(colName)) removalsByCol.set(colName, new Set());
            removalsByCol.get(colName)!.add(docId);
          } else if (data && typeof data === 'object') {
            removalsByCol.get(colName)?.delete(docId);
            if (!upsertsByCol.has(colName)) upsertsByCol.set(colName, new Map());
            const withId = colName === 'routine_claims' ? data : { ...data, id: data.id || docId };
            upsertsByCol.get(colName)!.set(docId, withId);
          }
          scheduleApply();
        },
        (err) => {
          console.warn(`Firestore live listener error on "${colName}":`, err?.message || err);
        }
      );
      if (unsub) unsubscribers.push(unsub);
    }

    return () => {
      if (flushTimer) window.clearTimeout(flushTimer);
      for (const unsub of unsubscribers) {
        try {
          unsub();
        } catch {
          // ignore cleanup error
        }
      }
    };
  }, [
    isLoaded,
    state.settings.firebaseConfig.projectId,
    state.settings.firebaseConfig.apiKey,
    state.settings.firebaseConfig.enabled,
    state.settings.firebaseConfig.connected,
  ]);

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

  // FR-6.5: Automatically transcribe offline-queued meetings with Gemini Native Audio when internet returns
  useEffect(() => {
    const processOfflineMeetings = async () => {
      if (!navigator.onLine) return;
      const queued = stateRef.current.meetings.filter(
        (m) => !m.isDeleted && m.transcriptionStatus === 'queued_offline' && Boolean(m.audioDataUrl)
      );
      for (const m of queued) {
        await retranscribeMeetingRef.current(m.id);
      }
    };
    window.addEventListener('online', processOfflineMeetings);
    return () => window.removeEventListener('online', processOfflineMeetings);
  }, []);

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
        icon: icon || '',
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
      setState((prev) => ({
        ...prev,
        projects: prev.projects.map((p) => {
          if (p.id !== id) return p;
          const updated = { ...p, ...patch, updatedAt: now };
          queueSyncMutation('projects', id, 'upsert', updated);
          return updated;
        }),
      }));
    },
    [queueSyncMutation]
  );

  const deleteProjectToTrash = useCallback(
    (id: string) => {
      const now = new Date().toISOString();
      const curr = stateRef.current;

      // Trash any Drive-backed files belonging to this project
      if (curr.settings.googleAccount.connected && curr.settings.googleAccount.accessToken) {
        const token = curr.settings.googleAccount.accessToken;
        curr.files
          .filter((f) => !f.isDeleted && f.projectId === id && f.driveFileId)
          .forEach((f) => {
            trashFileInDrive(token, f.driveFileId!).catch((err) =>
              console.warn('Failed to move project file to Drive trash:', err)
            );
          });
      }

      setState((prev) => {
        const markProjectItems = <
          T extends {
            id: string;
            projectId: string;
            isDeleted: boolean;
            deletedAt?: string;
            updatedAt?: string;
          }
        >(
          arr: T[],
          collectionName: string
        ): T[] =>
          arr.map((item) => {
            if (item.projectId !== id || item.isDeleted) return item;
            const deletedItem = {
              ...item,
              isDeleted: true,
              deletedAt: now,
              ...(item.updatedAt !== undefined ? { updatedAt: now } : {}),
              ...(collectionName === 'tasks'
                ? {
                    fieldUpdatedAt: {
                      ...((item as unknown as Task).fieldUpdatedAt || {}),
                      isDeleted: now,
                      deletedAt: now,
                    },
                  }
                : {}),
            };
            queueSyncMutation(collectionName, item.id, 'upsert', deletedItem, { immediate: true });
            return deletedItem;
          });

        const nextProjects = prev.projects.map((p) => {
          if (p.id !== id) return p;
          const deletedProj = { ...p, isDeleted: true, deletedAt: now, updatedAt: now };
          queueSyncMutation('projects', id, 'upsert', deletedProj, { immediate: true });
          return deletedProj;
        });

        return {
          ...prev,
          projects: nextProjects,
          subfolders: markProjectItems(prev.subfolders, 'subfolders'),
          tasks: markProjectItems(prev.tasks, 'tasks'),
          pages: markProjectItems(prev.pages, 'pages'),
          files: markProjectItems(prev.files, 'files'),
          canvases: markProjectItems(prev.canvases, 'canvases'),
          meetings: markProjectItems(prev.meetings, 'meetings'),
        };
      });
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
      setState((prev) => ({
        ...prev,
        subfolders: prev.subfolders.map((f) => {
          if (f.id !== id) return f;
          const deleted = { ...f, isDeleted: true, deletedAt: now, updatedAt: now };
          queueSyncMutation('subfolders', id, 'upsert', deleted, { immediate: true });
          return deleted;
        }),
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
      setState((prev) => {
        if (itemType === 'task') {
          return {
            ...prev,
            tasks: prev.tasks.map((t) => {
              if (t.id !== itemId) return t;
              const updated: Task = {
                ...t,
                projectId: targetProjectId,
                folderId: null,
                updatedAt: now,
                fieldUpdatedAt: {
                  ...(t.fieldUpdatedAt || {}),
                  projectId: now,
                  folderId: now,
                },
              };
              queueSyncMutation('tasks', itemId, 'upsert', updated);
              return updated;
            }),
          };
        }
        if (itemType === 'page') {
          return {
            ...prev,
            pages: prev.pages.map((p) => {
              if (p.id !== itemId) return p;
              const updated = { ...p, projectId: targetProjectId, folderId: targetFolderId, updatedAt: now };
              queueSyncMutation('pages', itemId, 'upsert', updated);
              return updated;
            }),
          };
        }
        if (itemType === 'file') {
          return {
            ...prev,
            files: prev.files.map((f) => {
              if (f.id !== itemId) return f;
              const updated = { ...f, projectId: targetProjectId, folderId: targetFolderId, updatedAt: now };
              queueSyncMutation('files', itemId, 'upsert', { ...updated, dataUrl: undefined });
              return updated;
            }),
          };
        }
        if (itemType === 'canvas') {
          return {
            ...prev,
            canvases: prev.canvases.map((c) => {
              if (c.id !== itemId) return c;
              const updated = { ...c, projectId: targetProjectId, folderId: targetFolderId, updatedAt: now };
              queueSyncMutation('canvases', itemId, 'upsert', updated);
              return updated;
            }),
          };
        }
        if (itemType === 'meeting') {
          return {
            ...prev,
            meetings: prev.meetings.map((m) => {
              if (m.id !== itemId) return m;
              const updated = { ...m, projectId: targetProjectId, folderId: targetFolderId, updatedAt: now };
              queueSyncMutation('meetings', itemId, 'upsert', { ...updated, audioDataUrl: undefined });
              return updated;
            }),
          };
        }
        if (itemType === 'subfolder') {
          return {
            ...prev,
            subfolders: prev.subfolders.map((sf) => {
              if (sf.id !== itemId || targetFolderId === itemId) return sf;
              const updated = { ...sf, projectId: targetProjectId, parentId: targetFolderId, updatedAt: now };
              queueSyncMutation('subfolders', itemId, 'upsert', updated);
              return updated;
            }),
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
      });

      setState((prev) => ({
        ...prev,
        pages: prev.pages.map((p) => {
          const hit = mapByTypeAndId.get(`page:${p.id}`);
          if (!hit) return p;
          const updated = { ...p, folderId: hit.folderId, order: hit.order, updatedAt: now };
          queueSyncMutation('pages', p.id, 'upsert', updated);
          return updated;
        }),
        canvases: prev.canvases.map((c) => {
          const hit = mapByTypeAndId.get(`canvas:${c.id}`);
          if (!hit) return c;
          const updated = { ...c, folderId: hit.folderId, order: hit.order, updatedAt: now };
          queueSyncMutation('canvases', c.id, 'upsert', updated);
          return updated;
        }),
        meetings: prev.meetings.map((m) => {
          const hit = mapByTypeAndId.get(`meeting:${m.id}`);
          if (!hit) return m;
          const updated = { ...m, folderId: hit.folderId, order: hit.order, updatedAt: now };
          queueSyncMutation('meetings', m.id, 'upsert', { ...updated, audioDataUrl: undefined });
          return updated;
        }),
        files: prev.files.map((f) => {
          const hit = mapByTypeAndId.get(`file:${f.id}`);
          if (!hit) return f;
          const updated = { ...f, folderId: hit.folderId, order: hit.order, updatedAt: now };
          queueSyncMutation('files', f.id, 'upsert', { ...updated, dataUrl: undefined });
          return updated;
        }),
        subfolders: prev.subfolders.map((sf) => {
          const hit = mapByTypeAndId.get(`subfolder:${sf.id}`);
          if (!hit || hit.folderId === sf.id) return sf;
          const updated = { ...sf, parentId: hit.folderId, order: hit.order, updatedAt: now };
          queueSyncMutation('subfolders', sf.id, 'upsert', updated);
          return updated;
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
      setState((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) => {
          if (t.id !== id) return t;
          const fieldTimes = { ...(t.fieldUpdatedAt || {}) };
          Object.keys(patch).forEach((k) => {
            fieldTimes[k] = now;
          });
          const updated: Task = { ...t, ...patch, updatedAt: now, fieldUpdatedAt: fieldTimes };
          queueSyncMutation('tasks', id, 'upsert', updated);
          return updated;
        }),
      }));
    },
    [queueSyncMutation]
  );

  // FR-2.5: Completing a recurring task automatically creates the next occurrence!
  const toggleTaskCompletion = useCallback(
    (id: string) => {
      const now = new Date().toISOString();

      setState((prev) => {
        const target = prev.tasks.find((t) => t.id === id);
        if (!target) return prev;
        const becomingCompleted = !target.completed;
        const nextTasks = prev.tasks.map((t) => {
          if (t.id !== id) return t;
          const updated: Task = {
            ...t,
            completed: becomingCompleted,
            completedAt: becomingCompleted ? now : undefined,
            updatedAt: now,
            fieldUpdatedAt: {
              ...(t.fieldUpdatedAt || {}),
              completed: now,
              completedAt: now,
            },
          };
          queueSyncMutation('tasks', id, 'upsert', updated, { immediate: true });
          return updated;
        });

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
            fieldUpdatedAt: { title: now, completed: now, dueDate: now },
          };
          queueSyncMutation('tasks', nextOccurrence.id, 'upsert', nextOccurrence, { immediate: true });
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

      setState((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) => {
          if (t.id !== id) return t;
          const deleted: Task = {
            ...t,
            isDeleted: true,
            deletedAt: now,
            updatedAt: now,
            fieldUpdatedAt: {
              ...(t.fieldUpdatedAt || {}),
              isDeleted: now,
              deletedAt: now,
            },
          };
          queueSyncMutation('tasks', id, 'upsert', deleted, { immediate: true });
          return deleted;
        }),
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

      if (realGcalId && stateRef.current.settings.googleAccount.connected) {
        (async () => {
          let token = await ensureFreshGoogleAccessTokenRef.current();
          if (!token) token = await ensureFreshGoogleAccessTokenRef.current(true);
          if (!token) return;
          let gRes = await deleteGoogleCalendarEvent({
            accessToken: token,
            googleEventId: realGcalId,
            calendarId: linkedCalEvent?.calendarId || 'primary',
          });
          if (!gRes.success && /401|unauth|expired|invalid/i.test(gRes.error || '')) {
            const fresh = await ensureFreshGoogleAccessTokenRef.current(true);
            if (fresh) {
              gRes = await deleteGoogleCalendarEvent({
                accessToken: fresh,
                googleEventId: realGcalId,
                calendarId: linkedCalEvent?.calendarId || 'primary',
              });
            }
          }
        })().catch((err) => console.warn('Failed to delete linked Google Calendar event:', err));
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

  const deleteTag = useCallback((id: string) => {
    setState((prev) => ({
      ...prev,
      tags: prev.tags.filter((tg) => tg.id !== id),
      tasks: prev.tasks.map((task) =>
        task.tagIds.includes(id)
          ? { ...task, tagIds: task.tagIds.filter((tid) => tid !== id) }
          : task
      ),
    }));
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
      snapshotReason?: { reason: 'autosave' | 'manual_snapshot' | 'agent_edit'; summary: string }
    ) => {
      const now = new Date().toISOString();
      let updatedPageForSync: PageDocument | null = null;
      setState((prev) => ({
        ...prev,
        pages: prev.pages.map((p) => {
          if (p.id !== id) return p;
          const nextTitle = patch.title !== undefined ? patch.title : p.title;
          const nextBlocks = patch.blocks !== undefined ? patch.blocks : p.blocks;
          let nextHistory = [...(p.versionHistory || [])];
          if (snapshotReason) {
            nextHistory = appendPageSaveSnapshot(nextHistory, {
              id: `ver-${snapshotReason.reason}-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
              pageId: p.id,
              timestamp: now,
              reason: snapshotReason.reason,
              summary: snapshotReason.summary,
              title: nextTitle,
              blocks: nextBlocks.map((b) => ({ ...b })),
            });
          }
          const updated: PageDocument = {
            ...p,
            ...patch,
            versionHistory: nextHistory,
            updatedAt: now,
          };
          updatedPageForSync = updated;
          return updated;
        }),
      }));
      if (updatedPageForSync) {
        queueSyncMutation('pages', id, 'upsert', updatedPageForSync);
      }
    },
    [queueSyncMutation]
  );

  const restorePageVersion = useCallback(
    (pageId: string, versionId: string) => {
      const now = new Date().toISOString();
      let updatedPageForSync: PageDocument | null = null;
      setState((prev) => ({
        ...prev,
        pages: prev.pages.map((p) => {
          if (p.id !== pageId) return p;
          const snap = p.versionHistory.find((v) => v.id === versionId);
          if (!snap) return p;

          const currentSig = serializePageContentForCompare(p.title, p.blocks);
          const snapSig = serializePageContentForCompare(snap.title, snap.blocks);
          const latestSaved = p.versionHistory[0];
          const latestSavedSig = latestSaved
            ? serializePageContentForCompare(latestSaved.title, latestSaved.blocks)
            : null;

          const nextHistory =
            currentSig !== snapSig && currentSig !== latestSavedSig
              ? appendPageSaveSnapshot(p.versionHistory, {
                  id: `ver-autosave-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                  pageId: p.id,
                  timestamp: now,
                  reason: 'autosave',
                  summary: 'Autosave before restore',
                  title: p.title,
                  blocks: p.blocks.map((b) => ({ ...b })),
                })
              : p.versionHistory;

          const updated: PageDocument = {
            ...p,
            title: snap.title,
            blocks: snap.blocks.map((b) => ({ ...b })),
            versionHistory: nextHistory,
            updatedAt: now,
          };
          updatedPageForSync = updated;
          return updated;
        }),
      }));
      if (updatedPageForSync) {
        queueSyncMutation('pages', pageId, 'upsert', updatedPageForSync);
      }
    },
    [queueSyncMutation]
  );

  const deletePageToTrash = useCallback(
    (id: string) => {
      const now = new Date().toISOString();
      setState((prev) => ({
        ...prev,
        pages: prev.pages.map((p) => {
          if (p.id !== id) return p;
          const deleted = { ...p, isDeleted: true, deletedAt: now, updatedAt: now };
          queueSyncMutation('pages', id, 'upsert', deleted, { immediate: true });
          return deleted;
        }),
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
      const token = await ensureFreshGoogleAccessTokenRef.current();
      if (!stateRef.current.settings.googleAccount.connected || !token) {
        return {
          success: false,
          error: 'Sign in with Google in Settings to download this file from Google Drive.',
        };
      }
      if (!targetFile.driveFileId || isPlaceholderDriveFileId(targetFile.driveFileId)) {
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

      setState((prev) => ({
        ...prev,
        files: prev.files.map((f) => {
          if (f.id !== id) return f;
          const deleted = { ...f, isDeleted: true, deletedAt: now, updatedAt: now };
          queueSyncMutation('files', id, 'upsert', { ...deleted, dataUrl: undefined }, { immediate: true });
          return deleted;
        }),
      }));

      // Also move the file to Google Drive Trash so it disappears from /MemoryHub immediately
      if (
        !isPlaceholderDriveFileId(targetFile?.driveFileId) &&
        state.settings.googleAccount.connected &&
        state.settings.googleAccount.accessToken
      ) {
        trashFileInDrive(state.settings.googleAccount.accessToken, targetFile!.driveFileId!).catch(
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
      setState((prev) => ({
        ...prev,
        canvases: prev.canvases.map((c) => {
          if (c.id !== id) return c;
          const deleted = { ...c, isDeleted: true, deletedAt: now, updatedAt: now };
          queueSyncMutation('canvases', id, 'upsert', deleted, { immediate: true });
          return deleted;
        }),
      }));
    },
    [queueSyncMutation]
  );

  // Transcribe or re-transcribe a saved meeting using Gemini Native Audio
  const retranscribeMeeting = useCallback(
    async (meetingId: string): Promise<{ success: boolean; error?: string }> => {
      const target = stateRef.current.meetings.find((m) => m.id === meetingId && !m.isDeleted);
      if (!target) {
        return { success: false, error: 'Meeting not found.' };
      }
      if (!target.audioDataUrl) {
        return {
          success: false,
          error: 'No audio recording is attached to this meeting note.',
        };
      }
      if (!navigator.onLine) {
        const now = new Date().toISOString();
        setState((prev) => ({
          ...prev,
          meetings: prev.meetings.map((m) =>
            m.id === meetingId
              ? {
                  ...m,
                  transcriptionStatus: 'queued_offline',
                  transcriptionError: undefined,
                  updatedAt: now,
                }
              : m
          ),
        }));
        return {
          success: false,
          error: 'Offline — queued to transcribe automatically when internet returns.',
        };
      }

      const startIso = new Date().toISOString();
      setState((prev) => ({
        ...prev,
        meetings: prev.meetings.map((m) =>
          m.id === meetingId
            ? {
                ...m,
                transcriptionStatus: 'transcribing',
                transcriptionError: undefined,
                transcriptionProvider: 'gemini_audio',
                updatedAt: startIso,
              }
            : m
        ),
      }));

      try {
        // Select up to 6 relevant saved speaker voice profiles for this project & hydrate any Drive-only clips
        const candidateProfiles = selectVoiceProfilesForProject(
          stateRef.current.speakerProfiles,
          target.projectId,
          6
        );
        const readyProfiles: SpeakerVoiceProfile[] = [];
        for (const prof of candidateProfiles) {
          if (prof.sampleAudioDataUrl) {
            readyProfiles.push(prof);
          } else if (
            prof.driveFileId &&
            stateRef.current.settings.googleAccount.connected
          ) {
            try {
              const token = await ensureFreshGoogleAccessTokenRef.current();
              if (token) {
                const dl = await downloadFileFromDrive(token, prof.driveFileId);
                const hydrated: SpeakerVoiceProfile = {
                  ...prof,
                  sampleAudioDataUrl: dl.dataUrl,
                  sampleAudioMimeType: prof.sampleAudioMimeType || dl.mimeType,
                };
                readyProfiles.push(hydrated);
                setState((prev) => ({
                  ...prev,
                  speakerProfiles: (prev.speakerProfiles || []).map((p) =>
                    p.id === prof.id ? hydrated : p
                  ),
                }));
              }
            } catch {
              // Skip if Drive download fails
            }
          }
        }

        // Collect previously used non-generic speaker names from other meetings in this project
        const genericSpeakerRe = /^(speaker\s*\d+|me|דובר\s*\d+)$/i;
        const knownSpeakerNames = Array.from(
          new Set(
            stateRef.current.meetings
              .filter((m) => !m.isDeleted && m.projectId === target.projectId && m.id !== meetingId)
              .flatMap((m) => Object.values(m.speakerLabels || {}))
              .map((n) => n.trim())
              .filter((n) => n && !genericSpeakerRe.test(n))
          )
        );

        const result = await transcribeMeetingWithGemini({
          audioDataUrl: target.audioDataUrl,
          audioMimeType: target.audioMimeType || 'audio/webm',
          durationSec: target.durationSec,
          captureMode: target.captureMode,
          title: target.title,
          userLiveNotes: target.userLiveNotes,
          bookmarks: target.bookmarks,
          speakerProfiles: readyProfiles,
          knownSpeakerNames,
          settings: stateRef.current.settings,
          onProgress: (progress) => {
            setMeetingTranscriptionProgress((prev) => ({
              ...prev,
              [meetingId]: progress,
            }));
          },
        });

        const doneIso = new Date().toISOString();
        const deleteAudioAfterSummary =
          stateRef.current.settings.audioRetention === 'delete_after_summary';

        setState((prev) => {
          let syncedMeeting: MeetingNote | null = null;
          const nextMeetings = prev.meetings.map((m) => {
            if (m.id !== meetingId) return m;
            const updated: MeetingNote = {
              ...m,
              transcriptionStatus: 'completed',
              transcriptionError: undefined,
              transcriptionProvider: 'gemini_audio',
              speakerLabels: result.speakerLabels,
              segments: result.segments,
              summary: result.summary,
              keyPoints: result.keyPoints,
              decisions: result.decisions,
              taskSuggestions: result.taskSuggestions,
              audioDataUrl: deleteAudioAfterSummary ? undefined : m.audioDataUrl,
              audioDeleted: deleteAudioAfterSummary ? true : m.audioDeleted,
              updatedAt: doneIso,
            };
            syncedMeeting = updated;
            return updated;
          });

          if (syncedMeeting) {
            queueSyncMutation(
              'meetings',
              meetingId,
              'upsert',
              { ...(syncedMeeting as MeetingNote), audioDataUrl: undefined },
              { immediate: true }
            );
          }

          return {
            ...prev,
            meetings: nextMeetings,
            aiTokenUsage: accumulateTokenUsageState(
              prev.aiTokenUsage,
              result.tokenUsage,
              result.modelUsed
            ),
          };
        });

        setMeetingTranscriptionProgress((prev) => {
          const next = { ...prev };
          delete next[meetingId];
          return next;
        });

        return { success: true };
      } catch (err: any) {
        const errMsg = err?.message || 'Gemini meeting transcription failed.';
        const failIso = new Date().toISOString();
        setState((prev) => ({
          ...prev,
          meetings: prev.meetings.map((m) => {
            if (m.id !== meetingId) return m;
            const failed: MeetingNote = {
              ...m,
              transcriptionStatus: 'error',
              transcriptionError: errMsg,
              updatedAt: failIso,
            };
            queueSyncMutation(
              'meetings',
              meetingId,
              'upsert',
              { ...failed, audioDataUrl: undefined },
              { immediate: true }
            );
            return failed;
          }),
        }));
        setMeetingTranscriptionProgress((prev) => {
          const next = { ...prev };
          delete next[meetingId];
          return next;
        });
        return { success: false, error: errMsg };
      }
    },
    [queueSyncMutation]
  );
  retranscribeMeetingRef.current = retranscribeMeeting;

  // Create meeting note: save audio immediately (crash/offline safe), upload to Drive, & transcribe with Gemini Native Audio
  const createMeetingNote = useCallback(
    async (input: {
      projectId: string;
      folderId: string | null;
      title: string;
      captureMode: 'mic_only' | 'mic_and_system_audio';
      durationSec: number;
      userLiveNotes: string;
      bookmarks?: MeetingBookmark[];
      audioDataUrl?: string;
      audioMimeType?: string;
    }): Promise<MeetingNote> => {
      const now = new Date().toISOString();
      const isOnline = navigator.onLine;
      const meetingId = `meeting-${Date.now()}`;
      const mimeType = input.audioMimeType || 'audio/webm';
      const hasAudio = Boolean(input.audioDataUrl);

      const initialMeeting: MeetingNote = {
        id: meetingId,
        projectId: input.projectId,
        folderId: input.folderId,
        title: input.title.trim() || 'Meeting Note',
        recordedAt: now,
        durationSec: input.durationSec,
        captureMode: input.captureMode,
        transcriptionStatus: !hasAudio
          ? 'completed'
          : isOnline
          ? 'transcribing'
          : 'queued_offline',
        transcriptionProvider: 'gemini_audio',
        speakerLabels:
          input.captureMode === 'mic_and_system_audio'
            ? { speaker_me: 'Me', speaker_1: 'Speaker 1' }
            : { speaker_1: 'Speaker 1' },
        segments: [],
        bookmarks: input.bookmarks || [],
        userLiveNotes: input.userLiveNotes,
        summary: !hasAudio
          ? input.userLiveNotes.trim() || 'Meeting note saved.'
          : isOnline
          ? 'Transcribing recording with Gemini Native Audio...'
          : 'Recorded while offline. Audio is saved on this device and will transcribe automatically when internet returns.',
        keyPoints: [],
        decisions: [],
        taskSuggestions: [],
        audioDataUrl: input.audioDataUrl,
        audioMimeType: mimeType,
        audioDeleted: !hasAudio,
        isDeleted: false,
        createdAt: now,
        updatedAt: now,
      };

      // Save immediately to state & ref so audio is never lost even if transcription fails
      stateRef.current = {
        ...stateRef.current,
        meetings: [initialMeeting, ...stateRef.current.meetings],
      };
      setState((prev) => ({
        ...prev,
        meetings: [initialMeeting, ...prev.meetings],
      }));
      queueSyncMutation(
        'meetings',
        meetingId,
        'upsert',
        { ...initialMeeting, audioDataUrl: undefined },
        { immediate: true }
      );
      setSelectedMeetingId(meetingId);

      // Upload meeting audio to Google Drive in the background using a fresh OAuth token
      if (input.audioDataUrl && stateRef.current.settings.googleAccount.connected) {
        (async () => {
          try {
            const token = await ensureFreshGoogleAccessTokenRef.current();
            if (!token) return;
            const folderId =
              stateRef.current.settings.googleAccount.driveFolderId ||
              (await getOrCreateDriveFolder(
                token,
                stateRef.current.settings.googleAccount.driveFolderName || 'MemoryHub'
              ));
            const ext = mimeType.includes('mp4') || mimeType.includes('m4a')
              ? 'm4a'
              : mimeType.includes('wav')
              ? 'wav'
              : mimeType.includes('mpeg') || mimeType.includes('mp3')
              ? 'mp3'
              : 'webm';
            const upRes = await uploadFileToDrive({
              accessToken: token,
              folderId,
              fileName: `meeting-${meetingId}-audio.${ext}`,
              mimeType,
              blobOrDataUrl: input.audioDataUrl!,
            });
            if (upRes.success && upRes.driveFileId) {
              const syncedIso = new Date().toISOString();
              setState((prev) => ({
                ...prev,
                meetings: prev.meetings.map((m) => {
                  if (m.id !== meetingId) return m;
                  const updated = { ...m, driveAudioFileId: upRes.driveFileId, updatedAt: syncedIso };
                  queueSyncMutation(
                    'meetings',
                    meetingId,
                    'upsert',
                    { ...updated, audioDataUrl: undefined },
                    { immediate: true }
                  );
                  return updated;
                }),
              }));
            }
          } catch {
            // Keep local audio safely cached
          }
        })();
      }

      // Run Gemini Native Audio transcription when online
      if (hasAudio && isOnline) {
        void retranscribeMeeting(meetingId);
      }

      return initialMeeting;
    },
    [queueSyncMutation, retranscribeMeeting]
  );

  const updateMeetingNote = useCallback(
    (id: string, patch: Partial<MeetingNote>) => {
      const now = new Date().toISOString();
      setState((prev) => ({
        ...prev,
        meetings: prev.meetings.map((m) => {
          if (m.id !== id) return m;
          const updated = { ...m, ...patch, updatedAt: now };
          queueSyncMutation(
            'meetings',
            id,
            'upsert',
            { ...updated, audioDataUrl: undefined },
            { immediate: true }
          );
          return updated;
        }),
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
        meetings: prev.meetings.map((m) => {
          if (m.id !== meetingId) return m;
          const updated: MeetingNote = {
            ...m,
            speakerLabels: {
              ...m.speakerLabels,
              [speakerId]: trimmed,
            },
            updatedAt: now,
          };
          queueSyncMutation(
            'meetings',
            meetingId,
            'upsert',
            { ...updated, audioDataUrl: undefined },
            { immediate: true }
          );
          return updated;
        }),
      }));
    },
    [queueSyncMutation]
  );

  // FR-6.6: Delete original audio while keeping the transcript intact
  const deleteMeetingOriginalAudio = useCallback(
    (meetingId: string) => {
      const now = new Date().toISOString();
      setState((prev) => ({
        ...prev,
        meetings: prev.meetings.map((m) => {
          if (m.id !== meetingId) return m;
          const updated: MeetingNote = {
            ...m,
            audioDataUrl: undefined,
            driveAudioFileId: undefined,
            audioDeleted: true,
            updatedAt: now,
          };
          queueSyncMutation(
            'meetings',
            meetingId,
            'upsert',
            { ...updated, audioDataUrl: undefined },
            { immediate: true }
          );
          return updated;
        }),
      }));
    },
    [queueSyncMutation]
  );

  // FR-6.8 & FR-2.9: Accept, edit, or reject suggested tasks from a meeting, linking back to the meeting
  const handleMeetingTaskSuggestion = useCallback(
    (
      meetingId: string,
      suggestionId: string,
      decision: 'accept' | 'reject',
      editedTitle?: string
    ) => {
      const meeting = stateRef.current.meetings.find((m) => m.id === meetingId);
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

      const now = new Date().toISOString();
      setState((prev) => ({
        ...prev,
        meetings: prev.meetings.map((m) => {
          if (m.id !== meetingId) return m;
          const updated: MeetingNote = {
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
            updatedAt: now,
          };
          queueSyncMutation(
            'meetings',
            meetingId,
            'upsert',
            { ...updated, audioDataUrl: undefined },
            { immediate: true }
          );
          return updated;
        }),
      }));
    },
    [createTask, queueSyncMutation]
  );

  const deleteMeetingToTrash = useCallback(
    (id: string) => {
      const now = new Date().toISOString();
      setState((prev) => ({
        ...prev,
        meetings: prev.meetings.map((m) => {
          if (m.id !== id) return m;
          const deleted = { ...m, isDeleted: true, deletedAt: now, updatedAt: now };
          queueSyncMutation('meetings', id, 'upsert', { ...deleted, audioDataUrl: undefined }, { immediate: true });
          return deleted;
        }),
      }));
    },
    [queueSyncMutation]
  );

  // Long-Term Speaker Voice Profiles (synced via Firestore metadata + Google Drive .wav voice clip)
  const saveSpeakerProfile = useCallback(
    (input: {
      name: string;
      roleOrNotes?: string;
      projectIds?: string[];
      sampleAudioDataUrl: string;
      sampleAudioMimeType?: string;
      sampleDurationSec: number;
      sourceMeetingId?: string;
    }): SpeakerVoiceProfile => {
      const now = new Date().toISOString();
      const cleanName = input.name.trim() || 'Unknown Speaker';
      const existing = (stateRef.current.speakerProfiles || []).find(
        (p) => p.name.trim().toLowerCase() === cleanName.toLowerCase()
      );
      const id = existing?.id || `spkprof-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
      const mergedProjectIds =
        input.projectIds !== undefined
          ? Array.from(new Set([...(existing?.projectIds || []), ...input.projectIds]))
          : existing?.projectIds || [];
      const mimeType = input.sampleAudioMimeType || 'audio/wav';

      const profile: SpeakerVoiceProfile = {
        id,
        name: cleanName,
        roleOrNotes: input.roleOrNotes?.trim() || existing?.roleOrNotes,
        projectIds: input.projectIds && input.projectIds.length === 0 ? [] : mergedProjectIds,
        sampleAudioDataUrl: input.sampleAudioDataUrl,
        sampleAudioMimeType: mimeType,
        sampleDurationSec: Math.max(1, Math.round(input.sampleDurationSec)),
        driveFileId: existing?.driveFileId,
        sourceMeetingId: input.sourceMeetingId || existing?.sourceMeetingId,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
      };

      setState((prev) => {
        const list = prev.speakerProfiles || [];
        const nextList = existing
          ? list.map((p) => (p.id === id ? profile : p))
          : [profile, ...list];
        return { ...prev, speakerProfiles: nextList };
      });

      queueSyncMutation(
        'speaker_profiles',
        id,
        'upsert',
        { ...profile, sampleAudioDataUrl: undefined },
        { immediate: true }
      );

      // Upload compact voice clip to Google Drive in the background so other devices auto-download it
      if (stateRef.current.settings.googleAccount.connected) {
        (async () => {
          try {
            const token = await ensureFreshGoogleAccessTokenRef.current();
            if (!token) return;
            const folderId =
              stateRef.current.settings.googleAccount.driveFolderId ||
              (await getOrCreateDriveFolder(
                token,
                stateRef.current.settings.googleAccount.driveFolderName || 'MemoryHub'
              ));
            const upRes = await uploadFileToDrive({
              accessToken: token,
              folderId,
              fileName: `voice-profile-${id}.wav`,
              mimeType,
              blobOrDataUrl: input.sampleAudioDataUrl,
            });
            if (upRes.success && upRes.driveFileId) {
              const syncedAt = new Date().toISOString();
              setState((prev) => ({
                ...prev,
                speakerProfiles: (prev.speakerProfiles || []).map((p) => {
                  if (p.id !== id) return p;
                  const updated = { ...p, driveFileId: upRes.driveFileId, updatedAt: syncedAt };
                  queueSyncMutation(
                    'speaker_profiles',
                    id,
                    'upsert',
                    { ...updated, sampleAudioDataUrl: undefined },
                    { immediate: true }
                  );
                  return updated;
                }),
              }));
            }
          } catch {
            // Keep local voice clip safely cached
          }
        })();
      }

      return profile;
    },
    [queueSyncMutation]
  );

  const deleteSpeakerProfile = useCallback(
    (profileId: string) => {
      const target = (stateRef.current.speakerProfiles || []).find((p) => p.id === profileId);
      setState((prev) => ({
        ...prev,
        speakerProfiles: (prev.speakerProfiles || []).filter((p) => p.id !== profileId),
      }));
      queueSyncMutation('speaker_profiles', profileId, 'delete', { id: profileId }, { immediate: true });

      if (target?.driveFileId && stateRef.current.settings.googleAccount.connected) {
        (async () => {
          try {
            const token = await ensureFreshGoogleAccessTokenRef.current();
            if (token) {
              await deleteFilePermanentlyFromDrive(token, target.driveFileId!);
            }
          } catch {
            // Best-effort Drive cleanup
          }
        })();
      }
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

      const currentGoogleAccount = stateRef.current.settings.googleAccount;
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
        calendarName: currentGoogleAccount.email || 'Primary',
        createdInApp: true,
        source: 'google_calendar',
      };

      setState((prev) => ({
        ...prev,
        calendarEvents: [...prev.calendarEvents, newEvent],
      }));

      if (currentGoogleAccount.connected) {
        let token = await ensureFreshGoogleAccessTokenRef.current();
        if (!token) {
          token = await ensureFreshGoogleAccessTokenRef.current(true);
        }
        if (!token) {
          return {
            success: false,
            event: newEvent,
            error:
              'Google Calendar session expired and could not be refreshed automatically. Please reconnect Google in Settings.',
          };
        }

        let gRes = await createGoogleCalendarEvent({
          accessToken: token,
          title: cleanTitle,
          description: input.description || 'Created in Memory Hub',
          startIso,
          endIso,
          allDay: false,
          colorId,
        });

        if (!gRes.success && /401|unauth|expired|invalid/i.test(gRes.error || '')) {
          const fresh = await ensureFreshGoogleAccessTokenRef.current(true);
          if (fresh) {
            gRes = await createGoogleCalendarEvent({
              accessToken: fresh,
              title: cleanTitle,
              description: input.description || 'Created in Memory Hub',
              startIso,
              endIso,
              allDay: false,
              colorId,
            });
          }
        }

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
    []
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
      const target = stateRef.current.calendarEvents.find(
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
        stateRef.current.settings.googleAccount.connected
      ) {
        let token = await ensureFreshGoogleAccessTokenRef.current();
        if (!token) {
          token = await ensureFreshGoogleAccessTokenRef.current(true);
        }
        if (!token) {
          return {
            success: false,
            event: updatedEvent,
            error:
              'Google Calendar session expired and could not be refreshed automatically. Please reconnect Google in Settings.',
          };
        }

        let gRes = await updateGoogleCalendarEvent({
          accessToken: token,
          googleEventId: target.googleEventId,
          calendarId: target.calendarId || 'primary',
          title: updatedEvent.title,
          description: updatedEvent.description,
          startIso: updatedEvent.startIso,
          endIso: updatedEvent.endIso,
          allDay: updatedEvent.allDay,
          colorId: updatedEvent.colorId,
        });

        if (!gRes.success && /401|unauth|expired|invalid/i.test(gRes.error || '')) {
          const fresh = await ensureFreshGoogleAccessTokenRef.current(true);
          if (fresh) {
            gRes = await updateGoogleCalendarEvent({
              accessToken: fresh,
              googleEventId: target.googleEventId,
              calendarId: target.calendarId || 'primary',
              title: updatedEvent.title,
              description: updatedEvent.description,
              startIso: updatedEvent.startIso,
              endIso: updatedEvent.endIso,
              allDay: updatedEvent.allDay,
              colorId: updatedEvent.colorId,
            });
          }
        }

        if (!gRes.success) {
          return { success: false, event: updatedEvent, error: gRes.error };
        }
      }

      return { success: true, event: updatedEvent };
    },
    []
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
    const isGeneric = /^(Conversation\s+\d+|New Conversation|New Chat|Voice Chat|Main Workspace Agent)$/i.test(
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
    async (
      prompt: string,
      conversationId: string,
      scopeProjectId: string | null,
      attachments?: AgentChatAttachment[]
    ): Promise<string | null> => {
      const trimmed = prompt.trim();
      const validAttachments = attachments && attachments.length > 0 ? attachments : undefined;
      if (!trimmed && !validAttachments) return null;
      const effectivePrompt =
        trimmed ||
        (validAttachments
          ? `Please analyze the attached file${validAttachments.length > 1 ? 's' : ''}: ${validAttachments
              .map((a) => a.name)
              .join(', ')}`
          : '');
      const now = new Date().toISOString();

      const existingConv = stateRef.current.conversations.find((c) => c.id === conversationId);

      const userMessage: AgentMessage = {
        id: `msg-user-${Date.now()}`,
        role: 'user' as const,
        content: effectivePrompt,
        timestamp: now,
        attachments: validAttachments,
      };

      const updatedUserConv: AgentConversation = existingConv
        ? {
            ...existingConv,
            title: maybeAutoTitle(existingConv.title, effectivePrompt),
            scopeProjectId,
            messages: [...existingConv.messages, userMessage],
            updatedAt: now,
          }
        : {
            id: conversationId,
            title: maybeAutoTitle('New Chat', effectivePrompt),
            scopeProjectId,
            messages: [userMessage],
            createdAt: now,
            updatedAt: now,
          };

      queueSyncMutation('conversations', updatedUserConv.id, 'upsert', updatedUserConv);
      setAgentSelectedConvId(conversationId);
      setState((prev) => {
        const hasConv = prev.conversations.some((c) => c.id === conversationId);
        if (!hasConv) {
          return {
            ...prev,
            conversations: [updatedUserConv, ...prev.conversations],
          };
        }
        return {
          ...prev,
          conversations: prev.conversations.map((c) =>
            c.id === conversationId
              ? {
                  ...c,
                  title: maybeAutoTitle(c.title, effectivePrompt),
                  scopeProjectId,
                  messages: [...c.messages, userMessage],
                  updatedAt: now,
                }
              : c
          ),
        };
      });

      const abortController = new AbortController();
      agentAbortControllerRef.current = abortController;
      const runStartedAt = Date.now();

      setLiveAgentRunState({
        isRunning: true,
        currentLabel: /[\u0590-\u05FF]/.test(effectivePrompt)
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
          effectivePrompt,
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
            deleteEmail: (emailId) => deleteGmailMessageRef.current(emailId, 'agent'),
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
          abortController.signal,
          validAttachments
        );

        const assistantTimestamp = new Date().toISOString();
        const updatedConvForSummary: AgentConversation = {
          ...updatedUserConv,
          messages: [...updatedUserConv.messages, turnResult.assistantMessage],
          updatedAt: assistantTimestamp,
        };

        queueSyncMutation('conversations', conversationId, 'upsert', updatedConvForSummary);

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
                  updatedAt: assistantTimestamp,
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
              const summarizedConv: AgentConversation = {
                ...updatedConvForSummary,
                rollingSummary: summaryRes.rollingSummary,
                summarizedUpToIndex: summaryRes.summarizedUpToIndex,
              };
              queueSyncMutation('conversations', conversationId, 'upsert', summarizedConv);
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
        return turnResult.assistantMessage.content || null;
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
      queueSyncMutation('conversations', conv.id, 'upsert', conv);
      setState((prev) => ({
        ...prev,
        conversations: [conv, ...prev.conversations],
      }));
      return conv;
    },
    [state.conversations, queueSyncMutation]
  );

  const deleteConversation = useCallback(
    (conversationId: string) => {
      queueSyncMutation('conversations', conversationId, 'delete', { id: conversationId });
      setState((prev) => ({
        ...prev,
        conversations: prev.conversations.filter((c) => c.id !== conversationId),
      }));
    },
    [queueSyncMutation]
  );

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
      deleteEmail: (emailId) => deleteGmailMessageRef.current(emailId, 'agent'),
      updateMeetingNote: (meetingId, patch) => {
        const found = stateRef.current.meetings.find((m) => !m.isDeleted && m.id === meetingId);
        if (!found) return null;
        updateMeetingNote(meetingId, patch);
        return { ...found, ...patch };
      },
      renameMeetingSpeaker: (meetingId, speakerId, newLabel) => {
        const exists = stateRef.current.meetings.some((m) => !m.isDeleted && m.id === meetingId);
        if (!exists) return false;
        renameMeetingSpeaker(meetingId, speakerId, newLabel);
        return true;
      },
      applyMeetingTaskSuggestion: (meetingId, suggestionId, decision, editedTitle) => {
        const found = stateRef.current.meetings.find((m) => !m.isDeleted && m.id === meetingId);
        if (!found || !found.taskSuggestions.some((s) => s.id === suggestionId)) return false;
        handleMeetingTaskSuggestion(meetingId, suggestionId, decision, editedTitle);
        return true;
      },
      retranscribeMeeting: (meetingId) => retranscribeMeeting(meetingId),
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
    updateMeetingNote,
    renameMeetingSpeaker,
    handleMeetingTaskSuggestion,
    retranscribeMeeting,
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

      setAgentSelectedConvId(conversationId);
      setState((prev) => {
        const hasConv = prev.conversations.some((c) => c.id === conversationId);
        let syncedConv: AgentConversation | null = null;
        const nextConversations = hasConv
          ? prev.conversations.map((c) => {
              if (c.id !== conversationId) return c;
              syncedConv = {
                ...c,
                title: turn.userText ? maybeAutoTitle(c.title, turn.userText) : c.title,
                messages: [...c.messages, ...newMessages],
                updatedAt: now,
              };
              return syncedConv;
            })
          : (() => {
              syncedConv = {
                id: conversationId,
                title: turn.userText ? maybeAutoTitle('New Chat', turn.userText) : 'Voice Chat',
                scopeProjectId: null,
                messages: newMessages,
                createdAt: now,
                updatedAt: now,
              };
              return [syncedConv, ...prev.conversations];
            })();

        if (syncedConv) {
          queueSyncMutation('conversations', syncedConv.id, 'upsert', syncedConv);
        }

        return {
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
          conversations: nextConversations,
        };
      });
    },
    [queueSyncMutation]
  );

  const clearConversationMessages = useCallback(
    (conversationId: string) => {
      const now = new Date().toISOString();
      setState((prev) => ({
        ...prev,
        conversations: prev.conversations.map((c) => {
          if (c.id !== conversationId) return c;
          const cleared: AgentConversation = {
            ...c,
            messages: [],
            rollingSummary: undefined,
            summarizedUpToIndex: undefined,
            updatedAt: now,
          };
          queueSyncMutation('conversations', conversationId, 'upsert', cleared);
          return cleared;
        }),
      }));
    },
    [queueSyncMutation]
  );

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

        const markProposalStatus = (
          status: AgentEditProposal['status']
        ): AgentEditProposal[] =>
          prev.editProposals.map((p) => {
            if (p.id !== proposalId) return p;
            const nextProp: AgentEditProposal = { ...p, status };
            queueSyncMutation('edit_proposals', p.id, 'upsert', nextProp);
            return nextProp;
          });

        if (decision === 'reject') {
          return {
            ...prev,
            editProposals: markProposalStatus('rejected'),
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
              editProposals: markProposalStatus('accepted_all'),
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
            editProposals: markProposalStatus('accepted_all'),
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
          const finalNewBlocks: PageBlock[] =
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
                ];
          const finalNewTitle = proposal.proposedTitle || proposal.targetTitle || 'Untitled Page';
          const newPage: PageDocument = {
            id: proposal.targetId,
            projectId: proposal.projectId,
            folderId: proposal.folderId ?? null,
            title: finalNewTitle,
            icon: '✨',
            blocks: finalNewBlocks,
            versionHistory: [
              {
                id: `ver-agent-${Date.now()}`,
                pageId: proposal.targetId,
                timestamp: now,
                reason: 'agent_edit',
                summary: `Agent Save: ${proposal.summaryOfChanges}`,
                title: finalNewTitle,
                blocks: finalNewBlocks.map((b) => ({ ...b })),
              },
            ],
            createdByAgent: true,
            isDeleted: false,
            createdAt: now,
            updatedAt: now,
          };
          queueSyncMutation('pages', newPage.id, 'upsert', newPage);
          return {
            ...prev,
            pages: [newPage, ...prev.pages.filter((pg) => pg.id !== newPage.id)],
            editProposals: markProposalStatus(
              decision === 'accept_all' ? 'accepted_all' : 'accepted_partial'
            ),
          };
        }

        let syncedPageForCloud: PageDocument | null = null;

        const nextPages = prev.pages.map((page) => {
          if (page.id !== proposal.targetId) return page;

          // Ensure pre-edit state is preserved as an autosave if it differs from the latest save
          const preEditSig = serializePageContentForCompare(page.title, page.blocks);
          const latestSaved = page.versionHistory?.[0];
          const latestSavedSig = latestSaved
            ? serializePageContentForCompare(latestSaved.title, latestSaved.blocks)
            : null;

          let nextHistory = [...(page.versionHistory || [])];
          if (preEditSig !== latestSavedSig) {
            nextHistory = appendPageSaveSnapshot(nextHistory, {
              id: `ver-autosave-pre-agent-${Date.now()}`,
              pageId: page.id,
              timestamp: new Date(Date.now() - 1).toISOString(),
              reason: 'autosave',
              summary: 'Autosave before AI Agent edit',
              title: page.title,
              blocks: page.blocks.map((b) => ({ ...b })),
            });
          }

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

          const nextTitle = proposal.proposedTitle || page.title;
          const agentAppliedSave = {
            id: `ver-agent-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
            pageId: page.id,
            timestamp: now,
            reason: 'agent_edit' as const,
            summary: `Agent Save: ${proposal.summaryOfChanges}`,
            title: nextTitle,
            blocks: updatedBlocks.map((b) => ({ ...b })),
          };
          nextHistory = appendPageSaveSnapshot(nextHistory, agentAppliedSave);

          const updatedPage: PageDocument = {
            ...page,
            title: nextTitle,
            blocks: updatedBlocks,
            versionHistory: nextHistory,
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
          editProposals: markProposalStatus(
            decision === 'accept_all' ? 'accepted_all' : 'accepted_partial'
          ),
        };
      });
    },
    [queueSyncMutation]
  );

  const createAgentProposalForPage = useCallback(
    async (
      pageId: string,
      instruction: string,
      options?: {
        latestPageOverride?: PageDocument;
        onProgress?: (progress: LiveAgentProgress) => void;
        signal?: AbortSignal;
      }
    ): Promise<{ ok: boolean; proposalCount: number; message: string }> => {
      const latestState = stateRef.current;
      const effectivePages = options?.latestPageOverride
        ? latestState.pages.map((p) => (p.id === pageId ? options.latestPageOverride! : p))
        : latestState.pages;
      const page = effectivePages.find((p) => p.id === pageId && !p.isDeleted);
      if (!page) {
        return { ok: false, proposalCount: 0, message: 'Page not found.' };
      }

      const project = latestState.projects.find((p) => p.id === page.projectId && !p.isDeleted);
      if (project?.excludeFromAgent) {
        return {
          ok: false,
          proposalCount: 0,
          message:
            'This project is excluded from AI Agent access. Enable AI Agent access in the project header to use this feature.',
        };
      }

      const cleanInstruction =
        instruction.trim() || 'Refine the page structure, improve clarity, and polish formatting.';
      const effectiveState: WorkspaceState = {
        ...latestState,
        pages: effectivePages,
      };

      const agentPrompt = [
        `The user is currently viewing page "${page.title}" (pageId: "${page.id}", projectId: "${page.projectId}") and asked you to edit/improve it.`,
        `User instruction: ${cleanInstruction}`,
        `Instructions:`,
        `1. Call read_page with pageId "${page.id}" first to inspect the exact current blocks and block IDs.`,
        `2. If helpful for fulfilling the request, you may also inspect other allowed workspace items.`,
        `3. Call propose_page_edit targeting pageId "${page.id}" with concrete block edits (modifications, additions, or deletions) so the user can review a Side-by-Side Diff Proposal.`,
        `4. Reply concisely in the same language as the user's instruction/page summarizing the proposed changes.`,
      ].join('\n');

      try {
        const turnResult = await runAgentTurn(
          effectiveState,
          agentPrompt,
          page.projectId,
          getAgentToolExecutors(),
          undefined,
          options?.onProgress,
          options?.signal
        );

        const turnTokens = turnResult.assistantMessage.tokenUsage;
        const generatedProposals = turnResult.editProposals || [];

        setState((prev) => ({
          ...prev,
          aiTokenUsage: accumulateTokenUsageState(
            prev.aiTokenUsage,
            turnTokens,
            turnResult.assistantMessage.modelUsed
          ),
          editProposals: [...generatedProposals, ...prev.editProposals],
        }));

        for (const prop of generatedProposals) {
          queueSyncMutation('edit_proposals', prop.id, 'upsert', prop);
        }

        return {
          ok: generatedProposals.length > 0,
          proposalCount: generatedProposals.length,
          message: turnResult.assistantMessage.content,
        };
      } catch (err: any) {
        const msg =
          err?.name === 'AbortError'
            ? 'Cancelled AI Agent request.'
            : err?.message || 'Failed to run AI Agent.';
        return { ok: false, proposalCount: 0, message: msg };
      }
    },
    [getAgentToolExecutors, queueSyncMutation]
  );

  // --- Routines & Multi-Device Claim Engine (FR-10.1 - FR-10.7) ---

  const createRoutine = useCallback(
    (input: Omit<Routine, 'id' | 'createdAt' | 'updatedAt'>): Routine => {
      const now = new Date().toISOString();
      const routine: Routine = {
        ...input,
        id: `routine-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        missedRunPolicy: input.missedRunPolicy || 'catch_up_once',
        notifyOnComplete: input.notifyOnComplete !== false,
        scheduleUpdatedAt: input.scheduleUpdatedAt || now,
        createdAt: now,
        updatedAt: now,
      };
      setState((prev) => ({
        ...prev,
        routines: [routine, ...prev.routines],
      }));
      queueSyncMutation('routines', routine.id, 'upsert', routine);
      return routine;
    },
    [queueSyncMutation]
  );

  const updateRoutine = useCallback(
    (id: string, patch: Partial<Routine>) => {
      const now = new Date().toISOString();
      let updatedForSync: Routine | null = null;
      const scheduleChanged =
        patch.scheduleFrequency !== undefined ||
        patch.scheduleTime !== undefined ||
        patch.scheduleDayOfWeek !== undefined ||
        patch.scheduleDayOfMonth !== undefined ||
        patch.enabled === true;

      setState((prev) => ({
        ...prev,
        routines: prev.routines.map((r) => {
          if (r.id !== id) return r;
          const next: Routine = {
            ...r,
            ...patch,
            scheduleUpdatedAt: scheduleChanged ? now : r.scheduleUpdatedAt,
            updatedAt: now,
          };
          updatedForSync = next;
          return next;
        }),
      }));
      if (updatedForSync) {
        queueSyncMutation('routines', id, 'upsert', updatedForSync);
      }
    },
    [queueSyncMutation]
  );

  const deleteRoutine = useCallback(
    (id: string) => {
      setState((prev) => ({
        ...prev,
        routines: prev.routines.filter((r) => r.id !== id),
      }));
      queueSyncMutation('routines', id, 'delete', { id });
    },
    [queueSyncMutation]
  );

  const clearRoutineLogs = useCallback(() => {
    setState((prev) => ({
      ...prev,
      routineLogs: [],
    }));
  }, []);

  // FR-10.4, FR-10.5, FR-10.6, FR-10.7: Real AI Agent routine execution with atomic Firestore claim lock,
  // late-run catch-up logging, Review Inbox diff queueing, and desktop notifications.
  const executeRoutineNow = useCallback(
    async (
      routineId: string,
      options?: {
        triggerSource?: 'scheduled' | 'manual' | 'catch_up';
        slotKey?: string;
        scheduledFor?: string;
        lateByMinutes?: number;
      }
    ): Promise<RoutineRunLog | null> => {
      const currentState = stateRef.current;
      const routine = currentState.routines.find((r) => r.id === routineId);
      if (!routine) return null;

      if (runningRoutineIdsRef.current.has(routineId)) {
        return null;
      }

      const now = new Date();
      const triggerSource = options?.triggerSource || 'manual';
      const lateByMinutes = options?.lateByMinutes ?? 0;
      const wasLate = triggerSource === 'catch_up' && lateByMinutes > 0;
      const slotKey = options?.slotKey;
      const scheduledFor = options?.scheduledFor || formatScheduledForLabel(now);
      const deviceId = currentState.settings.deviceId;
      const deviceName = currentState.settings.deviceName;
      const fbConfig = currentState.settings.firebaseConfig;
      const isFirestoreActive = Boolean(
        fbConfig.enabled && fbConfig.connected && fbConfig.projectId && fbConfig.apiKey
      );

      // Atomic Multi-Device Claim Lock for scheduled / catch-up slots
      let createdClaim: RoutineClaim | null = null;
      if (triggerSource !== 'manual' && slotKey) {
        const localClaim = currentState.routineClaims.find((c) => c.slotKey === slotKey);
        if (localClaim) {
          if (localClaim.claimedByDeviceId !== deviceId) {
            const skipLog: RoutineRunLog = {
              id: `rlog-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
              routineId: routine.id,
              routineName: routine.name,
              slotKey,
              triggerSource,
              scheduledFor,
              executedAt: now.toISOString(),
              wasLate: false,
              lateByMinutes: 0,
              deviceId,
              deviceName,
              status: 'skipped_already_claimed',
              actionsSummary: `Skipped duplicate run — slot already claimed by ${localClaim.claimedByDeviceName}.`,
              createdTaskIds: [],
              proposedEditIds: [],
            };
            setState((prev) => ({
              ...prev,
              routineLogs: [skipLog, ...prev.routineLogs].slice(0, 150),
            }));
            return skipLog;
          }
          return null;
        }

        const candidateClaim: RoutineClaim = {
          slotKey,
          routineId: routine.id,
          claimedByDeviceId: deviceId,
          claimedByDeviceName: deviceName,
          claimedAt: now.toISOString(),
          outcome: 'executed',
        };

        if (isFirestoreActive) {
          const txRes = await tryClaimRoutineSlotInFirestore(fbConfig, candidateClaim);
          if (!txRes.claimed) {
            const winner = txRes.existingClaim;
            const skipLog: RoutineRunLog = {
              id: `rlog-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
              routineId: routine.id,
              routineName: routine.name,
              slotKey,
              triggerSource,
              scheduledFor,
              executedAt: now.toISOString(),
              wasLate: false,
              lateByMinutes: 0,
              deviceId,
              deviceName,
              status: 'skipped_already_claimed',
              actionsSummary: `Skipped duplicate run — Firestore slot already claimed by ${
                winner?.claimedByDeviceName || 'another device'
              }.`,
              createdTaskIds: [],
              proposedEditIds: [],
            };
            setState((prev) => ({
              ...prev,
              routineClaims: winner
                ? [winner, ...prev.routineClaims.filter((c) => c.slotKey !== slotKey)].slice(0, 200)
                : prev.routineClaims,
              routineLogs: [skipLog, ...prev.routineLogs].slice(0, 150),
            }));
            return skipLog;
          }
        } else {
          queueSyncMutation('routine_claims', slotKey, 'upsert', candidateClaim);
        }

        createdClaim = candidateClaim;
        setState((prev) => ({
          ...prev,
          routineClaims: [
            candidateClaim,
            ...prev.routineClaims.filter((c) => c.slotKey !== slotKey),
          ].slice(0, 200),
          routines: prev.routines.map((r) =>
            r.id === routine.id ? { ...r, lastSlotClaimed: slotKey } : r
          ),
        }));
      }

      runningRoutineIdsRef.current.add(routineId);
      setRunningRoutineIds(Array.from(runningRoutineIdsRef.current));
      const startedMs = Date.now();

      try {
        // Reconnect / refresh Google OAuth token & pull fresh Gmail + Calendar data BEFORE running
        // so background / tray / catch-up routines never run with expired credentials or stale inbox/calendar.
        let syncedGmailMessages: GmailMessage[] | undefined;
        let syncedCalendarEvents: CalendarEvent[] | undefined;
        let refreshedGoogleToken: string | null = null;

        if (stateRef.current.settings.googleAccount.connected) {
          try {
            refreshedGoogleToken = await ensureFreshGoogleAccessTokenRef.current();
            if (!refreshedGoogleToken) {
              refreshedGoogleToken = await ensureFreshGoogleAccessTokenRef.current(true);
            }
            if (refreshedGoogleToken) {
              const [gmailSyncRes, calSyncRes] = await Promise.all([
                syncGmailMessagesRef
                  .current({ accessToken: refreshedGoogleToken })
                  .catch(() => ({
                    success: false,
                    count: 0,
                    availableLabels: [] as string[],
                    messages: undefined as GmailMessage[] | undefined,
                    error: 'Gmail sync failed',
                  })),
                syncGoogleCalendarEventsRef
                  .current({ accessToken: refreshedGoogleToken })
                  .catch(() => ({
                    success: false,
                    count: 0,
                    calendarsCount: 0,
                    events: undefined as CalendarEvent[] | undefined,
                    error: 'Calendar sync failed',
                  })),
              ]);

              const authFailedOnSync =
                (!gmailSyncRes.success &&
                  /401|unauth|expired|invalid/i.test(gmailSyncRes.error || '')) ||
                (!calSyncRes.success &&
                  /401|unauth|expired|invalid/i.test(calSyncRes.error || ''));

              if (authFailedOnSync) {
                const retryToken = await ensureFreshGoogleAccessTokenRef.current(true);
                if (retryToken) {
                  refreshedGoogleToken = retryToken;
                  const [retryGmail, retryCal] = await Promise.all([
                    !gmailSyncRes.success
                      ? syncGmailMessagesRef
                          .current({ accessToken: retryToken })
                          .catch(() => gmailSyncRes)
                      : Promise.resolve(gmailSyncRes),
                    !calSyncRes.success
                      ? syncGoogleCalendarEventsRef
                          .current({ accessToken: retryToken })
                          .catch(() => calSyncRes)
                      : Promise.resolve(calSyncRes),
                  ]);
                  if (retryGmail.success && retryGmail.messages) {
                    syncedGmailMessages = retryGmail.messages;
                  }
                  if (retryCal.success && retryCal.events) {
                    syncedCalendarEvents = retryCal.events;
                  }
                }
              } else {
                if (gmailSyncRes.success && gmailSyncRes.messages) {
                  syncedGmailMessages = gmailSyncRes.messages;
                }
                if (calSyncRes.success && calSyncRes.events) {
                  syncedCalendarEvents = calSyncRes.events;
                }
              }
            }
          } catch (err) {
            console.warn('Pre-routine Google reconnect/sync warning:', err);
          }
        }

        const latestState = stateRef.current;
        const effectiveState: WorkspaceState = {
          ...latestState,
          gmailMessages: syncedGmailMessages ?? latestState.gmailMessages,
          calendarEvents: syncedCalendarEvents ?? latestState.calendarEvents,
          settings: {
            ...latestState.settings,
            googleAccount: refreshedGoogleToken
              ? {
                  ...latestState.settings.googleAccount,
                  accessToken: refreshedGoogleToken,
                }
              : latestState.settings.googleAccount,
            ...(routine.modelId && routine.modelId.trim()
              ? { selectedModelId: routine.modelId.trim() }
              : {}),
          },
        };

        const routinePrompt = buildRoutineExecutionPrompt(routine, {
          scheduledFor,
          triggerSource,
          lateByMinutes,
        });

        const routineExecutors: AgentToolExecutors = {
          createTask: (input) =>
            createTask({
              projectId: input.projectId,
              title: input.title,
              description: input.description,
              priority: input.priority,
              dueDate: input.dueDate,
              dueTime: input.dueTime,
              sourceType: 'routine',
              sourceId: routine.id,
              sourceTitle: routine.name,
            }),
          editTask: (taskId, patch) => {
            const found = stateRef.current.tasks.find((t) => !t.isDeleted && t.id === taskId);
            if (!found) return null;
            updateTask(taskId, patch);
            return { ...found, ...patch };
          },
          createPage: (input) => {
            const blocks: PageBlock[] = input.blocks.map((b, idx) => ({
              id: `blk-routine-${Date.now()}-${idx}`,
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
              '⚡',
              blocks,
              true
            );
          },
          renameFile: (fileId, newName) => {
            const found = stateRef.current.files.find((f) => !f.isDeleted && f.id === fileId);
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
            const exists = (stateRef.current.agentMemories || []).some(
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
          deleteEmail: (emailId) => deleteGmailMessageRef.current(emailId, 'agent'),
          updateMeetingNote: (meetingId, patch) => {
            const found = stateRef.current.meetings.find((m) => !m.isDeleted && m.id === meetingId);
            if (!found) return null;
            updateMeetingNote(meetingId, patch);
            return { ...found, ...patch };
          },
          renameMeetingSpeaker: (meetingId, speakerId, newLabel) => {
            const exists = stateRef.current.meetings.some((m) => !m.isDeleted && m.id === meetingId);
            if (!exists) return false;
            renameMeetingSpeaker(meetingId, speakerId, newLabel);
            return true;
          },
          applyMeetingTaskSuggestion: (meetingId, suggestionId, decision, editedTitle) => {
            const found = stateRef.current.meetings.find((m) => !m.isDeleted && m.id === meetingId);
            if (!found || !found.taskSuggestions.some((s) => s.id === suggestionId)) return false;
            handleMeetingTaskSuggestion(meetingId, suggestionId, decision, editedTitle);
            return true;
          },
          retranscribeMeeting: (meetingId) => retranscribeMeeting(meetingId),
        };

        const turnResult = await runAgentTurn(
          effectiveState,
          routinePrompt,
          routine.targetProjectId || null,
          routineExecutors
        );

        const finishedAt = new Date().toISOString();
        const durationMs = Date.now() - startedMs;

        // Tag every file edit/creation proposal as coming from this Routine so it appears in Review Inbox
        const taggedProposals: AgentEditProposal[] = turnResult.editProposals.map((p) => ({
          ...p,
          origin: 'routine',
          routineId: routine.id,
          routineName: routine.name,
        }));

        for (const prop of taggedProposals) {
          queueSyncMutation('edit_proposals', prop.id, 'upsert', prop);
        }

        const createdItems = turnResult.assistantMessage.createdItems || [];
        const createdTaskIds = createdItems
          .filter((item) => item.type === 'task' && item.action !== 'edited')
          .map((item) => item.id);
        const proposedEditIds = taggedProposals.map((p) => p.id);

        const content = turnResult.assistantMessage.content || '';
        const isProviderError = content.startsWith('❌ AI provider error') || content.includes('API key is missing');

        const summaryParts: string[] = [];
        if (wasLate) {
          summaryParts.push(`Ran late (+${formatLateDuration(lateByMinutes)} catch-up)`);
        }
        if (createdTaskIds.length > 0) {
          summaryParts.push(
            `created ${createdTaskIds.length} task${createdTaskIds.length === 1 ? '' : 's'}`
          );
        }
        const otherCreated = createdItems.filter((i) => i.type !== 'task').length;
        if (otherCreated > 0) {
          summaryParts.push(`${otherCreated} workspace action${otherCreated === 1 ? '' : 's'}`);
        }
        if (proposedEditIds.length > 0) {
          summaryParts.push(
            `queued ${proposedEditIds.length} file change${
              proposedEditIds.length === 1 ? '' : 's'
            } in Review Inbox`
          );
        }
        const firstLineSummary = content
          .split('\n')
          .map((l) => l.replace(/^[#*\-\s]+/, '').trim())
          .find(Boolean);
        const actionsSummary = isProviderError
          ? firstLineSummary || 'AI provider error while executing routine.'
          : summaryParts.length > 0
          ? `${summaryParts.join(', ')}.${firstLineSummary ? ` ${firstLineSummary.slice(0, 140)}` : ''}`
          : firstLineSummary?.slice(0, 180) || 'Completed routine run with no pending changes.';

        const runLog: RoutineRunLog = {
          id: `rlog-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          routineId: routine.id,
          routineName: routine.name,
          slotKey,
          triggerSource,
          scheduledFor,
          executedAt: finishedAt,
          wasLate,
          lateByMinutes,
          deviceId,
          deviceName,
          status: isProviderError ? 'error' : 'success',
          actionsSummary,
          aiResponseText: content,
          toolCalls: turnResult.assistantMessage.toolCalls,
          createdItems,
          createdTaskIds,
          proposedEditIds,
          modelUsed: turnResult.assistantMessage.modelUsed,
          durationMs,
          tokenUsage: turnResult.assistantMessage.tokenUsage,
          errorMessage: isProviderError ? content : undefined,
        };

        let updatedRoutineForSync: Routine | null = null;
        setState((prev) => ({
          ...prev,
          aiTokenUsage: accumulateTokenUsageState(
            prev.aiTokenUsage,
            turnResult.assistantMessage.tokenUsage,
            turnResult.assistantMessage.modelUsed
          ),
          routines: prev.routines.map((r) => {
            if (r.id !== routine.id) return r;
            const next: Routine = {
              ...r,
              lastRunAt: finishedAt,
              lastRunStatus: runLog.status,
              lastSlotClaimed: createdClaim ? createdClaim.slotKey : r.lastSlotClaimed,
              updatedAt: finishedAt,
            };
            updatedRoutineForSync = next;
            return next;
          }),
          routineLogs: [runLog, ...prev.routineLogs].slice(0, 150),
          editProposals: [...taggedProposals, ...prev.editProposals],
        }));

        if (updatedRoutineForSync) {
          queueSyncMutation('routines', routine.id, 'upsert', updatedRoutineForSync);
        }
        queueSyncMutation('routine_logs', runLog.id, 'upsert', runLog);

        if (routine.notifyOnComplete !== false) {
          const notifTitle = isProviderError
            ? `Routine failed: ${routine.name}`
            : proposedEditIds.length > 0
            ? `⚡ ${routine.name} — ${proposedEditIds.length} change${
                proposedEditIds.length === 1 ? '' : 's'
              } in Review Inbox`
            : `⚡ Routine finished: ${routine.name}`;
          sendRoutineDesktopNotification(notifTitle, actionsSummary);
        }

        return runLog;
      } catch (err: any) {
        const finishedAt = new Date().toISOString();
        const errMsg = err?.message || 'Unexpected error executing routine.';
        const errorLog: RoutineRunLog = {
          id: `rlog-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          routineId: routine.id,
          routineName: routine.name,
          slotKey,
          triggerSource,
          scheduledFor,
          executedAt: finishedAt,
          wasLate,
          lateByMinutes,
          deviceId,
          deviceName,
          status: 'error',
          actionsSummary: `Execution failed: ${errMsg}`,
          errorMessage: errMsg,
          createdTaskIds: [],
          proposedEditIds: [],
          durationMs: Date.now() - startedMs,
        };
        setState((prev) => ({
          ...prev,
          routines: prev.routines.map((r) =>
            r.id === routine.id
              ? { ...r, lastRunAt: finishedAt, lastRunStatus: 'error', updatedAt: finishedAt }
              : r
          ),
          routineLogs: [errorLog, ...prev.routineLogs].slice(0, 150),
        }));
        queueSyncMutation('routine_logs', errorLog.id, 'upsert', errorLog);
        if (routine.notifyOnComplete !== false) {
          sendRoutineDesktopNotification(`Routine failed: ${routine.name}`, errMsg);
        }
        return errorLog;
      } finally {
        runningRoutineIdsRef.current.delete(routineId);
        setRunningRoutineIds(Array.from(runningRoutineIdsRef.current));
      }
    },
    [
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
      updateMeetingNote,
      renameMeetingSpeaker,
      handleMeetingTaskSuggestion,
      retranscribeMeeting,
      queueSyncMutation,
    ]
  );

  // Background On-Device Routine Scheduler: checks on startup, every 30s (including Windows Tray),
  // and when returning online or regaining window visibility.
  useEffect(() => {
    if (!isLoaded) return;

    let cancelled = false;
    const runSchedulerCheck = async () => {
      if (cancelled) return;
      const curr = stateRef.current;
      const dueList = evaluateAllDueRoutines(curr.routines, curr.routineClaims, new Date());
      if (dueList.length === 0) return;

      for (const item of dueList) {
        if (cancelled) break;
        if (inFlightRoutineSlotsRef.current.has(item.slotKey)) continue;
        inFlightRoutineSlotsRef.current.add(item.slotKey);

        try {
          if (item.action === 'skip_missed') {
            const nowIso = new Date().toISOString();
            const skipClaim: RoutineClaim = {
              slotKey: item.slotKey,
              routineId: item.routine.id,
              claimedByDeviceId: curr.settings.deviceId,
              claimedByDeviceName: curr.settings.deviceName,
              claimedAt: nowIso,
              outcome: 'skipped_missed_offline',
            };
            const fbConfig = curr.settings.firebaseConfig;
            if (fbConfig.enabled && fbConfig.connected && fbConfig.projectId && fbConfig.apiKey) {
              await tryClaimRoutineSlotInFirestore(fbConfig, skipClaim);
            } else {
              queueSyncMutation('routine_claims', skipClaim.slotKey, 'upsert', skipClaim);
            }
            const skipLog: RoutineRunLog = {
              id: `rlog-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
              routineId: item.routine.id,
              routineName: item.routine.name,
              slotKey: item.slotKey,
              triggerSource: 'scheduled',
              scheduledFor: item.scheduledFor,
              executedAt: nowIso,
              wasLate: true,
              lateByMinutes: item.lateByMinutes,
              deviceId: curr.settings.deviceId,
              deviceName: curr.settings.deviceName,
              status: 'skipped_missed_offline',
              actionsSummary: `Skipped missed slot (${item.scheduledFor}, +${formatLateDuration(
                item.lateByMinutes
              )} past due) per routine's "Skip if missed" offline policy.`,
              createdTaskIds: [],
              proposedEditIds: [],
            };
            setState((prev) => ({
              ...prev,
              routines: prev.routines.map((r) =>
                r.id === item.routine.id
                  ? {
                      ...r,
                      lastSlotClaimed: item.slotKey,
                      lastRunStatus: 'skipped_missed_offline',
                    }
                  : r
              ),
              routineClaims: [
                skipClaim,
                ...prev.routineClaims.filter((c) => c.slotKey !== item.slotKey),
              ].slice(0, 200),
              routineLogs: [skipLog, ...prev.routineLogs].slice(0, 150),
            }));
            queueSyncMutation('routine_logs', skipLog.id, 'upsert', skipLog);
          } else {
            await executeRoutineNow(item.routine.id, {
              triggerSource: item.action === 'run_catch_up' ? 'catch_up' : 'scheduled',
              slotKey: item.slotKey,
              scheduledFor: item.scheduledFor,
              lateByMinutes: item.lateByMinutes,
            });
          }
        } finally {
          inFlightRoutineSlotsRef.current.delete(item.slotKey);
        }
      }
    };

    // Wait 4s after hydration so initial Firestore pull can sync remote routine claims first
    const startupTimer = window.setTimeout(() => {
      runSchedulerCheck();
    }, 4000);

    const intervalId = window.setInterval(() => {
      runSchedulerCheck();
    }, 30_000);

    const onOnlineOrFocus = () => {
      if (document.visibilityState === 'visible') {
        runSchedulerCheck();
      }
    };
    window.addEventListener('online', onOnlineOrFocus);
    document.addEventListener('visibilitychange', onOnlineOrFocus);

    return () => {
      cancelled = true;
      window.clearTimeout(startupTimer);
      window.clearInterval(intervalId);
      window.removeEventListener('online', onOnlineOrFocus);
      document.removeEventListener('visibilitychange', onOnlineOrFocus);
    };
  }, [isLoaded, executeRoutineNow, queueSyncMutation]);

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
      const now = new Date().toISOString();
      if (itemType === 'file') {
        const targetFile = state.files.find((f) => f.id === id);
        if (
          targetFile?.driveFileId &&
          state.settings.googleAccount.connected &&
          state.settings.googleAccount.accessToken
        ) {
          untrashFileInDrive(
            state.settings.googleAccount.accessToken,
            targetFile.driveFileId
          ).catch((err) => console.warn('Failed to restore file in Google Drive:', err));
        }
      }

      setState((prev) => {
        const restoreSingle = <
          T extends { id: string; isDeleted: boolean; deletedAt?: string; updatedAt?: string }
        >(
          arr: T[],
          collectionName: string
        ): T[] =>
          arr.map((x) => {
            if (x.id !== id) return x;
            const restored: T = {
              ...x,
              isDeleted: false,
              deletedAt: undefined,
              ...(x.updatedAt !== undefined ? { updatedAt: now } : {}),
              ...(collectionName === 'tasks'
                ? {
                    fieldUpdatedAt: {
                      ...((x as unknown as Task).fieldUpdatedAt || {}),
                      isDeleted: now,
                      deletedAt: now,
                    },
                  }
                : {}),
            };
            const syncPayload =
              collectionName === 'files'
                ? { ...restored, dataUrl: undefined }
                : collectionName === 'meetings'
                ? { ...restored, audioDataUrl: undefined }
                : restored;
            queueSyncMutation(collectionName, id, 'upsert', syncPayload, { immediate: true });
            return restored;
          });

        if (itemType === 'project') {
          const targetProj = prev.projects.find((p) => p.id === id);
          const projDeletedAt = targetProj?.deletedAt;
          const restoreCascade = <
            T extends {
              id: string;
              projectId: string;
              isDeleted: boolean;
              deletedAt?: string;
              updatedAt?: string;
            }
          >(
            arr: T[],
            collectionName: string
          ): T[] =>
            arr.map((item) => {
              if (
                item.projectId !== id ||
                !item.isDeleted ||
                (projDeletedAt && item.deletedAt !== projDeletedAt)
              ) {
                return item;
              }
              const restored: T = {
                ...item,
                isDeleted: false,
                deletedAt: undefined,
                ...(item.updatedAt !== undefined ? { updatedAt: now } : {}),
                ...(collectionName === 'tasks'
                  ? {
                      fieldUpdatedAt: {
                        ...((item as unknown as Task).fieldUpdatedAt || {}),
                        isDeleted: now,
                        deletedAt: now,
                      },
                    }
                  : {}),
              };
              const syncPayload =
                collectionName === 'files'
                  ? { ...restored, dataUrl: undefined }
                  : collectionName === 'meetings'
                  ? { ...restored, audioDataUrl: undefined }
                  : restored;
              queueSyncMutation(collectionName, item.id, 'upsert', syncPayload, { immediate: true });
              return restored;
            });

          if (
            prev.settings.googleAccount.connected &&
            prev.settings.googleAccount.accessToken
          ) {
            const token = prev.settings.googleAccount.accessToken;
            prev.files
              .filter(
                (f) =>
                  f.projectId === id &&
                  f.isDeleted &&
                  (!projDeletedAt || f.deletedAt === projDeletedAt) &&
                  f.driveFileId
              )
              .forEach((f) => {
                untrashFileInDrive(token, f.driveFileId!).catch((err) =>
                  console.warn('Failed to restore project file in Google Drive:', err)
                );
              });
          }

          return {
            ...prev,
            projects: restoreSingle(prev.projects, 'projects'),
            subfolders: restoreCascade(prev.subfolders, 'subfolders'),
            tasks: restoreCascade(prev.tasks, 'tasks'),
            pages: restoreCascade(prev.pages, 'pages'),
            files: restoreCascade(prev.files, 'files'),
            canvases: restoreCascade(prev.canvases, 'canvases'),
            meetings: restoreCascade(prev.meetings, 'meetings'),
          };
        }
        if (itemType === 'subfolder')
          return { ...prev, subfolders: restoreSingle(prev.subfolders, 'subfolders') };
        if (itemType === 'task') return { ...prev, tasks: restoreSingle(prev.tasks, 'tasks') };
        if (itemType === 'page') return { ...prev, pages: restoreSingle(prev.pages, 'pages') };
        if (itemType === 'file') return { ...prev, files: restoreSingle(prev.files, 'files') };
        if (itemType === 'canvas')
          return { ...prev, canvases: restoreSingle(prev.canvases, 'canvases') };
        if (itemType === 'meeting')
          return { ...prev, meetings: restoreSingle(prev.meetings, 'meetings') };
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

      if (
        itemType === 'project' &&
        state.settings.googleAccount.connected &&
        state.settings.googleAccount.accessToken
      ) {
        const token = state.settings.googleAccount.accessToken;
        state.files
          .filter((f) => f.projectId === id && f.driveFileId)
          .forEach((f) => {
            deleteFilePermanentlyFromDrive(token, f.driveFileId!).catch((err) =>
              console.warn('Failed to permanently delete project file from Drive:', err)
            );
          });
        state.meetings
          .filter((m) => m.projectId === id && m.driveAudioFileId)
          .forEach((m) => {
            deleteFilePermanentlyFromDrive(token, m.driveAudioFileId!).catch((err) =>
              console.warn('Failed to permanently delete project meeting audio from Drive:', err)
            );
          });
      }

      setState((prev) => {
        if (itemType === 'project') {
          queueSyncMutation('projects', id, 'delete', { id });
          prev.subfolders
            .filter((x) => x.projectId === id)
            .forEach((x) => queueSyncMutation('subfolders', x.id, 'delete', { id: x.id }));
          prev.tasks
            .filter((x) => x.projectId === id)
            .forEach((x) => queueSyncMutation('tasks', x.id, 'delete', { id: x.id }));
          prev.pages
            .filter((x) => x.projectId === id)
            .forEach((x) => queueSyncMutation('pages', x.id, 'delete', { id: x.id }));
          prev.files
            .filter((x) => x.projectId === id)
            .forEach((x) => queueSyncMutation('files', x.id, 'delete', { id: x.id }));
          prev.canvases
            .filter((x) => x.projectId === id)
            .forEach((x) => queueSyncMutation('canvases', x.id, 'delete', { id: x.id }));
          prev.meetings
            .filter((x) => x.projectId === id)
            .forEach((x) => queueSyncMutation('meetings', x.id, 'delete', { id: x.id }));

          return {
            ...prev,
            projects: prev.projects.filter((x) => x.id !== id),
            subfolders: prev.subfolders.filter((x) => x.projectId !== id),
            tasks: prev.tasks.filter((x) => x.projectId !== id),
            pages: prev.pages.filter((x) => x.projectId !== id),
            files: prev.files.filter((x) => x.projectId !== id),
            canvases: prev.canvases.filter((x) => x.projectId !== id),
            meetings: prev.meetings.filter((x) => x.projectId !== id),
          };
        }
        if (itemType === 'subfolder') {
          queueSyncMutation('subfolders', id, 'delete', { id }, { immediate: true });
          return { ...prev, subfolders: prev.subfolders.filter((x) => x.id !== id) };
        }
        if (itemType === 'task') {
          queueSyncMutation('tasks', id, 'delete', { id }, { immediate: true });
          return { ...prev, tasks: prev.tasks.filter((x) => x.id !== id) };
        }
        if (itemType === 'page') {
          queueSyncMutation('pages', id, 'delete', { id }, { immediate: true });
          return { ...prev, pages: prev.pages.filter((x) => x.id !== id) };
        }
        if (itemType === 'file') {
          queueSyncMutation('files', id, 'delete', { id }, { immediate: true });
          return { ...prev, files: prev.files.filter((x) => x.id !== id) };
        }
        if (itemType === 'canvas') {
          queueSyncMutation('canvases', id, 'delete', { id }, { immediate: true });
          return { ...prev, canvases: prev.canvases.filter((x) => x.id !== id) };
        }
        if (itemType === 'meeting') {
          queueSyncMutation('meetings', id, 'delete', { id }, { immediate: true });
          return { ...prev, meetings: prev.meetings.filter((x) => x.id !== id) };
        }
        return prev;
      });
    },
    [state.files, state.meetings, state.settings.googleAccount, queueSyncMutation]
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
      const token = override?.accessToken || (await ensureFreshGoogleAccessTokenRef.current());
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
          (f) => !f.isDeleted && !isPlaceholderDriveFileId(f.driveFileId) && !f.dataUrl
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
                projectId: state.projects.find((p) => !p.isDeleted)?.id || '',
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

  const googleRefreshPromiseRef = useRef<Promise<string | null> | null>(null);

  const ensureFreshGoogleAccessToken = useCallback(
    async (forceRefresh = false): Promise<string | null> => {
      const acct = stateRef.current.settings.googleAccount;
      if (!acct.connected) return null;

      if (
        acct.accessToken &&
        !forceRefresh &&
        !isGoogleTokenExpiredOrExpiringSoon(acct.tokenExpiresAt)
      ) {
        return acct.accessToken;
      }

      if (googleRefreshPromiseRef.current) {
        return googleRefreshPromiseRef.current;
      }

      const promise = (async () => {
        const res = await refreshGoogleAccessToken({
          clientId: acct.clientId,
          clientSecret: acct.clientSecret,
          androidClientId: acct.androidClientId,
          refreshToken: acct.refreshToken,
          loginHint: acct.email,
          scopes: acct.scopes,
        });

        if (res.success && res.accessToken) {
          const latestAcct = stateRef.current.settings.googleAccount;
          const nextGoogleAccount = {
            ...latestAcct,
            connected: true,
            accessToken: res.accessToken,
            refreshToken: res.refreshToken || latestAcct.refreshToken,
            tokenExpiresAt: res.tokenExpiresAt,
            scopes: res.scopes || latestAcct.scopes,
          };
          // Update ref synchronously so back-to-back calls inside routines/syncs see the fresh token immediately
          stateRef.current = {
            ...stateRef.current,
            settings: {
              ...stateRef.current.settings,
              googleAccount: nextGoogleAccount,
            },
          };
          updateSettings({
            googleAccount: nextGoogleAccount,
          });
          return res.accessToken;
        }

        if (
          acct.accessToken &&
          (!acct.tokenExpiresAt || Date.now() < acct.tokenExpiresAt)
        ) {
          return acct.accessToken;
        }
        return null;
      })().finally(() => {
        googleRefreshPromiseRef.current = null;
      });

      googleRefreshPromiseRef.current = promise;
      return promise;
    },
    [updateSettings]
  );

  const ensureFreshGoogleAccessTokenRef = useRef(ensureFreshGoogleAccessToken);
  ensureFreshGoogleAccessTokenRef.current = ensureFreshGoogleAccessToken;

  // Proactive background Google token refresh (startup, 5 min before expiry, focus/wake/online, Android resume)
  useEffect(() => {
    if (!isLoaded || !state.settings.googleAccount.connected) return;

    const maybeRefresh = () => {
      const acct = stateRef.current.settings.googleAccount;
      if (!acct.connected) return;
      if (!acct.accessToken || isGoogleTokenExpiredOrExpiringSoon(acct.tokenExpiresAt)) {
        void ensureFreshGoogleAccessTokenRef.current();
      }
    };

    maybeRefresh();

    const expiresAt = state.settings.googleAccount.tokenExpiresAt;
    const delayMs =
      typeof expiresAt === 'number' && expiresAt > 0
        ? Math.max(5_000, expiresAt - Date.now() - 5 * 60 * 1000)
        : 50 * 60 * 1000;
    const timer = window.setTimeout(maybeRefresh, Math.min(delayMs, 55 * 60 * 1000));
    // Periodic check every 5 minutes catches system sleep/hibernate while minimized in Windows tray
    const intervalTimer = window.setInterval(maybeRefresh, 5 * 60 * 1000);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') maybeRefresh();
    };
    window.addEventListener('focus', maybeRefresh);
    window.addEventListener('online', maybeRefresh);
    document.addEventListener('visibilitychange', handleVisibility);

    let capHandle: { remove: () => Promise<void> } | null = null;
    if (Capacitor.isNativePlatform()) {
      CapacitorApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive) maybeRefresh();
      })
        .then((h) => {
          capHandle = h;
        })
        .catch(() => {});
    }

    return () => {
      window.clearTimeout(timer);
      window.clearInterval(intervalTimer);
      window.removeEventListener('focus', maybeRefresh);
      window.removeEventListener('online', maybeRefresh);
      document.removeEventListener('visibilitychange', handleVisibility);
      capHandle?.remove().catch(() => {});
    };
  }, [
    isLoaded,
    state.settings.googleAccount.connected,
    state.settings.googleAccount.tokenExpiresAt,
    state.settings.googleAccount.refreshToken,
  ]);

  const signInWithGoogle = useCallback(
    async (customClientId?: string) => {
      const currentAcct = stateRef.current.settings.googleAccount;
      const rawClientId = customClientId || currentAcct.clientId;
      const clientId = extractGoogleClientId(rawClientId) || rawClientId?.trim();
      const hasAndroidId = Boolean(currentAcct.androidClientId?.trim());
      if (!clientId && !(Capacitor.isNativePlatform() && hasAndroidId)) {
        return {
          success: false,
          error: 'Please enter your Google OAuth Client ID in Settings first.',
        };
      }

      const res = await signInWithGoogleOAuth(clientId || '', undefined, {
        clientSecret: currentAcct.clientSecret,
        androidClientId: currentAcct.androidClientId,
        loginHint: currentAcct.email || undefined,
      });
      if (!res.success || !res.accessToken) {
        return { success: false, error: res.error || 'Google Sign-In failed.' };
      }

      const folderName = currentAcct.driveFolderName || 'MemoryHub';
      let folderId = currentAcct.driveFolderId;
      let driveInitError: string | undefined;
      try {
        folderId = await getOrCreateDriveFolder(res.accessToken, folderName);
      } catch (fErr: any) {
        driveInitError = fErr?.message || 'Could not initialize Google Drive folder.';
        console.warn('Could not initialize Google Drive folder:', fErr);
      }

      const updatedGoogleAccount = {
        ...currentAcct,
        connected: true,
        email: res.user?.email || currentAcct.email || 'google-user@memoryhub.app',
        displayName: res.user?.name || currentAcct.displayName || 'Google Account Owner',
        avatarUrl: res.user?.picture || currentAcct.avatarUrl,
        clientId: clientId || currentAcct.clientId,
        accessToken: res.accessToken,
        refreshToken: res.refreshToken || currentAcct.refreshToken,
        tokenExpiresAt: res.tokenExpiresAt,
        driveFolderId: folderId,
        driveFolderName: folderName,
        scopes: res.scopes,
      };

      updateSettings({ googleAccount: updatedGoogleAccount });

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
    [updateSettings, syncDriveFiles]
  );

  const deleteGmailMessage = useCallback(
    (emailId: string, trashedBy: 'user' | 'agent' = 'user'): boolean => {
      const targetEmail = stateRef.current.gmailMessages.find((em) => em.id === emailId);
      const nowIso = new Date().toISOString();
      setState((prev) => {
        const found = prev.gmailMessages.find((em) => em.id === emailId);
        const existingDismissed = prev.settings.gmailAllowlist.dismissedGmailIds || [];
        const nextDismissed = existingDismissed.includes(emailId)
          ? existingDismissed
          : [...existingDismissed, emailId];

        const existingTrash = prev.trashedGmailMessages || [];
        const nextTrashed: TrashedGmailMessage[] = found
          ? [
              { ...found, trashedAt: nowIso, trashedBy },
              ...existingTrash.filter((em) => em.id !== emailId),
            ]
          : existingTrash;

        return {
          ...prev,
          gmailMessages: prev.gmailMessages.filter((em) => em.id !== emailId),
          trashedGmailMessages: nextTrashed,
          settings: {
            ...prev.settings,
            gmailAllowlist: {
              ...prev.settings.gmailAllowlist,
              dismissedGmailIds: nextDismissed,
            },
          },
        };
      });
      return Boolean(targetEmail);
    },
    []
  );
  deleteGmailMessageRef.current = deleteGmailMessage;

  const restoreTrashedGmailMessage = useCallback((emailId: string) => {
    setState((prev) => {
      const existingTrash = prev.trashedGmailMessages || [];
      const found = existingTrash.find((em) => em.id === emailId);
      const existingDismissed = prev.settings.gmailAllowlist.dismissedGmailIds || [];
      const nextDismissed = existingDismissed.filter((id) => id !== emailId);

      if (!found) {
        return {
          ...prev,
          settings: {
            ...prev.settings,
            gmailAllowlist: {
              ...prev.settings.gmailAllowlist,
              dismissedGmailIds: nextDismissed,
            },
          },
        };
      }

      const { trashedAt: _trashedAt, trashedBy: _trashedBy, ...restoredEmail } = found;
      const nextMessages = [
        restoredEmail,
        ...prev.gmailMessages.filter((em) => em.id !== emailId),
      ].sort((a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime());

      return {
        ...prev,
        gmailMessages: nextMessages,
        trashedGmailMessages: existingTrash.filter((em) => em.id !== emailId),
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

  const permanentlyDeleteTrashedGmailMessage = useCallback((emailId: string) => {
    setState((prev) => {
      const existingDismissed = prev.settings.gmailAllowlist.dismissedGmailIds || [];
      const nextDismissed = existingDismissed.includes(emailId)
        ? existingDismissed
        : [...existingDismissed, emailId];
      return {
        ...prev,
        trashedGmailMessages: (prev.trashedGmailMessages || []).filter((em) => em.id !== emailId),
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

  const emptyGmailTrash = useCallback(() => {
    setState((prev) => {
      const existingTrash = prev.trashedGmailMessages || [];
      const existingDismissed = new Set(prev.settings.gmailAllowlist.dismissedGmailIds || []);
      for (const em of existingTrash) {
        existingDismissed.add(em.id);
      }
      return {
        ...prev,
        trashedGmailMessages: [],
        settings: {
          ...prev.settings,
          gmailAllowlist: {
            ...prev.settings.gmailAllowlist,
            dismissedGmailIds: Array.from(existingDismissed),
          },
        },
      };
    });
  }, []);

  const restoreDismissedGmailMessages = useCallback(() => {
    setState((prev) => {
      const existingTrash = prev.trashedGmailMessages || [];
      const restoredFromTrash = existingTrash.map(
        ({ trashedAt: _trashedAt, trashedBy: _trashedBy, ...rest }) => rest
      );
      const mergedMap = new Map(prev.gmailMessages.map((em) => [em.id, em]));
      for (const em of restoredFromTrash) {
        mergedMap.set(em.id, em);
      }
      const nextMessages = Array.from(mergedMap.values()).sort(
        (a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime()
      );
      return {
        ...prev,
        gmailMessages: nextMessages,
        trashedGmailMessages: [],
        settings: {
          ...prev.settings,
          gmailAllowlist: {
            ...prev.settings.gmailAllowlist,
            dismissedGmailIds: [],
          },
        },
      };
    });
  }, []);

  // Automatically purge trashed emails older than 30 days on startup & hourly while open
  useEffect(() => {
    if (!isLoaded) return;
    const runPurge = () => {
      setState((prev) => {
        const { remaining, purgedCount } = purgeExpiredTrashedEmails(prev.trashedGmailMessages);
        if (purgedCount === 0) return prev;
        return {
          ...prev,
          trashedGmailMessages: remaining,
        };
      });
    };
    runPurge();
    const timer = window.setInterval(runPurge, 60 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [isLoaded]);

  const syncGmailMessages = useCallback(
    async (override?: {
      accessToken?: string;
      allowedLabels?: string[];
      allowedSenders?: string[];
    }): Promise<{
      success: boolean;
      count: number;
      availableLabels: string[];
      messages?: GmailMessage[];
      error?: string;
    }> => {
      const token = override?.accessToken || (await ensureFreshGoogleAccessToken());
      if (!token) {
        return {
          success: false,
          count: 0,
          availableLabels: [],
          error: 'Google Account is not connected. Sign in with Google in Settings first.',
        };
      }

      const allowlist = stateRef.current.settings.gmailAllowlist;
      const allowedLabels = override?.allowedLabels ?? allowlist.allowedLabels;
      const allowedSenders = override?.allowedSenders ?? allowlist.allowedSenders;
      const dismissedIds = allowlist.dismissedGmailIds || [];

      let res = await fetchAllowedGmailMessages({
        accessToken: token,
        allowedLabels,
        allowedSenders,
        dismissedIds,
      });
      if (!res.success && !override?.accessToken && /401|unauth|expired|invalid/i.test(res.error || '')) {
        const fresh = await ensureFreshGoogleAccessToken(true);
        if (fresh) {
          res = await fetchAllowedGmailMessages({
            accessToken: fresh,
            allowedLabels,
            allowedSenders,
            dismissedIds,
          });
        }
      }

      if (res.success) {
        stateRef.current = {
          ...stateRef.current,
          gmailMessages: res.messages,
        };
        setState((prev) => ({
          ...prev,
          gmailMessages: res.messages,
        }));
      }

      return {
        success: res.success,
        count: res.messages.length,
        availableLabels: res.availableLabels,
        messages: res.success ? res.messages : undefined,
        error: res.error,
      };
    },
    [ensureFreshGoogleAccessToken]
  );
  syncGmailMessagesRef.current = syncGmailMessages;

  const syncGoogleCalendarEvents = useCallback(
    async (options?: {
      accessToken?: string;
      centerDate?: Date;
    }): Promise<{
      success: boolean;
      count: number;
      calendarsCount: number;
      events?: CalendarEvent[];
      error?: string;
    }> => {
      const token = options?.accessToken || (await ensureFreshGoogleAccessToken());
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

      let res = await fetchGoogleCalendarEvents({
        accessToken: token,
        timeMinIso: timeMin.toISOString(),
        timeMaxIso: timeMax.toISOString(),
      });
      if (!res.success && !options?.accessToken && /401|unauth|expired|invalid/i.test(res.error || '')) {
        const fresh = await ensureFreshGoogleAccessToken(true);
        if (fresh) {
          res = await fetchGoogleCalendarEvents({
            accessToken: fresh,
            timeMinIso: timeMin.toISOString(),
            timeMaxIso: timeMax.toISOString(),
          });
        }
      }

      let mergedEvents: CalendarEvent[] | undefined;
      if (res.success) {
        const fetchedGcalIds = new Set(
          res.events.map((ev) => ev.googleEventId).filter(Boolean)
        );
        const fetchedSignatures = new Set(
          res.events.map(
            (ev) => `${ev.title.trim().toLowerCase()}|${ev.startIso.slice(0, 16)}`
          )
        );

        const mergeWithLocal = (existing: CalendarEvent[]) => {
          const localPendingAppEvents = existing.filter((ev) => {
            if (!ev.createdInApp) return false;
            if (ev.googleEventId && !ev.googleEventId.startsWith('local-evt-')) return false;
            if (ev.googleEventId && fetchedGcalIds.has(ev.googleEventId)) return false;
            const sig = `${ev.title.trim().toLowerCase()}|${ev.startIso.slice(0, 16)}`;
            if (fetchedSignatures.has(sig)) return false;
            return true;
          });
          return [...res.events, ...localPendingAppEvents];
        };

        mergedEvents = mergeWithLocal(stateRef.current.calendarEvents);
        stateRef.current = {
          ...stateRef.current,
          calendarEvents: mergedEvents,
        };
        setState((prev) => ({
          ...prev,
          calendarEvents: mergeWithLocal(prev.calendarEvents),
        }));
      }

      return {
        success: res.success,
        count: res.events.length,
        calendarsCount: res.calendarsCount,
        events: mergedEvents,
        error: res.error,
      };
    },
    [ensureFreshGoogleAccessToken]
  );
  syncGoogleCalendarEventsRef.current = syncGoogleCalendarEvents;

  const deleteCalendarEvent = useCallback(
    async (eventId: string): Promise<{ success: boolean; error?: string }> => {
      const target = stateRef.current.calendarEvents.find((ev) => ev.id === eventId);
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
        stateRef.current.settings.googleAccount.connected
      ) {
        let token = await ensureFreshGoogleAccessTokenRef.current();
        if (!token) token = await ensureFreshGoogleAccessTokenRef.current(true);
        if (!token) {
          return {
            success: false,
            error: 'Google Calendar session expired. Please reconnect Google in Settings.',
          };
        }
        let res = await deleteGoogleCalendarEvent({
          accessToken: token,
          googleEventId: target.googleEventId,
          calendarId: target.calendarId || 'primary',
        });
        if (!res.success && /401|unauth|expired|invalid/i.test(res.error || '')) {
          const fresh = await ensureFreshGoogleAccessTokenRef.current(true);
          if (fresh) {
            res = await deleteGoogleCalendarEvent({
              accessToken: fresh,
              googleEventId: target.googleEventId,
              calendarId: target.calendarId || 'primary',
            });
          }
        }
        return res;
      }

      return { success: true };
    },
    []
  );

  const signOutGoogle = useCallback(async () => {
    const acct = stateRef.current.settings.googleAccount;
    if (acct.refreshToken || acct.accessToken) {
      await revokeGoogleAccessToken(acct.refreshToken || acct.accessToken);
    }
    updateSettings({
      googleAccount: {
        ...acct,
        connected: false,
        accessToken: '',
        refreshToken: undefined,
        avatarUrl: undefined,
        tokenExpiresAt: undefined,
      },
    });
  }, [updateSettings]);

  const testGoogleDrive = useCallback(async () => {
    const token = await ensureFreshGoogleAccessToken();
    if (!token) {
      return { success: false, error: 'Google Account is not connected or token is missing.' };
    }
    let res = await testGoogleDriveConnection(
      token,
      stateRef.current.settings.googleAccount.driveFolderName || 'MemoryHub'
    );
    if (!res.success && /401|unauth|expired|invalid/i.test(res.error || '')) {
      const fresh = await ensureFreshGoogleAccessToken(true);
      if (fresh) {
        res = await testGoogleDriveConnection(
          fresh,
          stateRef.current.settings.googleAccount.driveFolderName || 'MemoryHub'
        );
      }
    }
    if (res.success && res.folderId) {
      updateSettings({
        googleAccount: {
          ...stateRef.current.settings.googleAccount,
          driveFolderId: res.folderId,
        },
      });
    }
    return res;
  }, [ensureFreshGoogleAccessToken, updateSettings]);

  const testFirestore = useCallback(async () => {
    if (!state.settings.firebaseConfig.projectId || !state.settings.firebaseConfig.apiKey) {
      return { success: false, error: 'Please enter your Firebase Project ID and API Key.' };
    }
    const res = await testFirestoreConnection(state.settings.firebaseConfig);
    if (res.success) {
      updateSettings({
        firebaseConfig: {
          ...state.settings.firebaseConfig,
          enabled: true,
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
    const curr = stateRef.current;
    if (!curr.settings.firebaseConfig.projectId || !curr.settings.firebaseConfig.apiKey) {
      return { success: false, writesCount: 0, error: 'Firebase Firestore is not configured.' };
    }
    await flushPendingCloudMutations(curr.settings.firebaseConfig);
    const res = await pushFullWorkspaceToFirestore(curr.settings.firebaseConfig, stateRef.current);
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
  }, [flushPendingCloudMutations]);

  const pullWorkspaceFromFirestore = useCallback(async () => {
    const curr = stateRef.current;
    if (!curr.settings.firebaseConfig.projectId || !curr.settings.firebaseConfig.apiKey) {
      return { success: false, readsCount: 0, error: 'Firebase Firestore is not configured.' };
    }
    await flushPendingCloudMutations(curr.settings.firebaseConfig);
    const res = await pullAllWorkspaceFromFirestore(curr.settings.firebaseConfig);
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
  }, [flushPendingCloudMutations]);

  const connectAndSyncFirestore = useCallback(
    async (overrideConfig?: Partial<AppSettings['firebaseConfig']>) => {
      const targetConfig = {
        ...stateRef.current.settings.firebaseConfig,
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

      // 0. Flush any pending local deletes/edits first so purges or recent deletes reach Firestore before pulling
      await flushPendingCloudMutations(connectedConfig);

      // 1. Pull & merge any existing cloud data first
      const pullRes = await pullAllWorkspaceFromFirestore(connectedConfig);
      const latestLocal = stateRef.current;
      const mergedState =
        pullRes.success && pullRes.data
          ? mergeWorkspaceWithRemote(latestLocal, pullRes.data)
          : latestLocal;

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
            pendingBatchWrites: pendingMutationsRef.current.length,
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
    [updateSettings, flushPendingCloudMutations]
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
      goBackNav,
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
      quickCaptureLaunchedFromWidget,
      setQuickCaptureLaunchedFromWidget,
      focusedTaskId,
      setFocusedTaskId,
      agentAutoStartVoice,
      setAgentAutoStartVoice,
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
      deleteTag,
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
      meetingTranscriptionProgress,
      createMeetingNote,
      retranscribeMeeting,
      updateMeetingNote,
      renameMeetingSpeaker,
      deleteMeetingOriginalAudio,
      handleMeetingTaskSuggestion,
      deleteMeetingToTrash,
      saveSpeakerProfile,
      deleteSpeakerProfile,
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
      runningRoutineIds,
      createRoutine,
      updateRoutine,
      deleteRoutine,
      executeRoutineNow,
      clearRoutineLogs,
      extractTaskFromGmailMessage,
      deleteGmailMessage,
      restoreTrashedGmailMessage,
      permanentlyDeleteTrashedGmailMessage,
      emptyGmailTrash,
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
      ensureFreshGoogleAccessToken,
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
      setActiveNav,
      goBackNav,
      selectedProjectId,
      selectedFolderId,
      projectSubTab,
      selectedPageId,
      selectedCanvasId,
      selectedMeetingId,
      selectedFileId,
      activeProjectFile,
      quickCaptureMode,
      quickCaptureLaunchedFromWidget,
      focusedTaskId,
      agentAutoStartVoice,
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
      deleteTag,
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
      meetingTranscriptionProgress,
      createMeetingNote,
      retranscribeMeeting,
      updateMeetingNote,
      renameMeetingSpeaker,
      deleteMeetingOriginalAudio,
      handleMeetingTaskSuggestion,
      deleteMeetingToTrash,
      saveSpeakerProfile,
      deleteSpeakerProfile,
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
      runningRoutineIds,
      createRoutine,
      updateRoutine,
      deleteRoutine,
      executeRoutineNow,
      clearRoutineLogs,
      extractTaskFromGmailMessage,
      deleteGmailMessage,
      restoreTrashedGmailMessage,
      permanentlyDeleteTrashedGmailMessage,
      emptyGmailTrash,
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
      ensureFreshGoogleAccessToken,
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
