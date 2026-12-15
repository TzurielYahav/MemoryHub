import { get, set } from 'idb-keyval';
import { Capacitor } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import {
  PageBlock,
  PageDocument,
  PageVersionSnapshot,
  RoutineClaim,
  Task,
  TrashedGmailMessage,
  WorkspaceState,
} from '../types/domain';
import { createEmptyWorkspaceState } from './seedData';

export const EMAIL_TRASH_RETENTION_DAYS = 30;
export const EMAIL_TRASH_RETENTION_MS = EMAIL_TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;
export const MAX_PAGE_AUTOSAVES = 5;

/**
 * Game-style page saves:
 * - Keeps at most `maxAutosaves` (default 5) `'autosave'` slots, overwriting the oldest autosave.
 * - Preserves all `'manual_snapshot'`, `'agent_edit'`, and `'conflict_backup'` saves intact.
 */
export function appendPageSaveSnapshot(
  existingHistory: PageVersionSnapshot[] | undefined,
  snapshot: PageVersionSnapshot,
  maxAutosaves: number = MAX_PAGE_AUTOSAVES
): PageVersionSnapshot[] {
  const next = [snapshot, ...(existingHistory || [])];
  if (snapshot.reason !== 'autosave') {
    return next;
  }

  const autosavesNewestFirst = next
    .filter((entry) => entry.reason === 'autosave')
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

  const keepAutosaveIds = new Set(
    autosavesNewestFirst.slice(0, maxAutosaves).map((entry) => entry.id)
  );

  return next.filter((entry) => entry.reason !== 'autosave' || keepAutosaveIds.has(entry.id));
}

export function serializePageContentForCompare(title: string, blocks: PageBlock[]): string {
  return JSON.stringify({
    title,
    blocks: blocks.map((b) => ({
      id: b.id,
      type: b.type,
      content: b.content,
      checked: b.checked,
      checklistItems: b.checklistItems,
      codeLanguage: b.codeLanguage,
      linkUrl: b.linkUrl,
      linkTitle: b.linkTitle,
      fileId: b.fileId,
      imageUrl: b.imageUrl,
      tableData: b.tableData,
      dir: b.dir,
    })),
  });
}

/**
 * Filters out trashed emails that have exceeded the 30-day retention window.
 * Their IDs remain in `dismissedGmailIds` so future Gmail syncs do not re-import them.
 */
export function purgeExpiredTrashedEmails(
  trashed: TrashedGmailMessage[] | undefined,
  nowMs: number = Date.now()
): { remaining: TrashedGmailMessage[]; purgedCount: number } {
  const list = Array.isArray(trashed) ? trashed : [];
  const remaining = list.filter((em) => {
    const trashedMs = new Date(em.trashedAt).getTime();
    if (Number.isNaN(trashedMs)) return true;
    return nowMs - trashedMs < EMAIL_TRASH_RETENTION_MS;
  });
  return { remaining, purgedCount: list.length - remaining.length };
}

export function getDaysRemainingInEmailTrash(
  trashedAt: string,
  nowMs: number = Date.now()
): number {
  const trashedMs = new Date(trashedAt).getTime();
  if (Number.isNaN(trashedMs)) return EMAIL_TRASH_RETENTION_DAYS;
  const remainingMs = EMAIL_TRASH_RETENTION_MS - (nowMs - trashedMs);
  return Math.max(0, Math.ceil(remainingMs / (24 * 60 * 60 * 1000)));
}

const STORAGE_KEY = 'memory_hub_workspace_v1';

const ALLOWED_GEMINI_MODEL_IDS = new Set([
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-3.5-flash-lite',
]);

/**
 * Fixed IDs from the legacy demo seed dataset (`createInitialWorkspaceState`).
 * Used to strip pre-populated dummy projects/items from existing local or cloud workspaces
 * without touching any real user-created records.
 */
export const LEGACY_SEED_PLACEHOLDER_IDS = {
  projects: new Set(['proj-product-2026', 'proj-hebrew-ops', 'proj-private-vault']),
  subfolders: new Set(['folder-specs', 'folder-specs-sync', 'folder-hebrew-sprint']),
  taskLists: new Set(['list-main-product', 'list-hebrew-ops', 'list-private-vault']),
  tags: new Set(['tag-urgent', 'tag-arch', 'tag-ai', 'tag-mobile', 'tag-meeting']),
  tasks: new Set(['task-1', 'task-2', 'task-3', 'task-4', 'task-5']),
  pages: new Set(['page-arch-overview', 'page-hebrew-roadmap']),
  files: new Set(['file-spec-pdf', 'file-ocr-whiteboard']),
  canvases: new Set(['canvas-system-flow']),
  meetings: new Set(['meeting-bilingual-sync']),
  conversations: new Set(['conv-default']),
  editProposals: new Set(['prop-demo-1']),
  calendarEvents: new Set(['gcal-evt-101', 'gcal-evt-102', 'gcal-evt-103']),
  gmailMessages: new Set(['gmail-msg-1', 'gmail-msg-2', 'gmail-msg-blocked-demo']),
  routines: new Set(['routine-morning-brief', 'routine-weekly-review']),
  routineLogs: new Set(['rlog-1', 'rlog-2']),
} as const;

export function stripLegacySeedPlaceholders(ws: WorkspaceState): {
  cleaned: WorkspaceState;
  changed: boolean;
} {
  let changed = false;
  const dummyProj = LEGACY_SEED_PLACEHOLDER_IDS.projects;
  const dummyFolder = LEGACY_SEED_PLACEHOLDER_IDS.subfolders;
  const dummyList = LEGACY_SEED_PLACEHOLDER_IDS.taskLists;
  const dummyTag = LEGACY_SEED_PLACEHOLDER_IDS.tags;

  const filterList = <T extends { id: string }>(arr: T[] | undefined, blocked: Set<string>): T[] => {
    const list = Array.isArray(arr) ? arr : [];
    const next = list.filter((item) => !blocked.has(item.id));
    if (next.length !== list.length) changed = true;
    return next;
  };

  const projects = filterList(ws.projects, dummyProj);
  const subfolders = filterList(ws.subfolders, dummyFolder).filter((f) => {
    if (dummyProj.has(f.projectId)) {
      changed = true;
      return false;
    }
    return true;
  });
  const taskLists = filterList(ws.taskLists, dummyList).filter((l) => {
    if (dummyProj.has(l.projectId)) {
      changed = true;
      return false;
    }
    return true;
  });
  const tags = filterList(ws.tags, dummyTag);

  const tasks = filterList(ws.tasks, LEGACY_SEED_PLACEHOLDER_IDS.tasks).map((task) => {
    const needsProjClear = !!task.projectId && dummyProj.has(task.projectId);
    const needsFolderClear = !!task.folderId && dummyFolder.has(task.folderId);
    const needsListClear = !!task.taskListId && dummyList.has(task.taskListId);
    const nextTags = (task.tagIds || []).filter((id) => !dummyTag.has(id));
    const needsTagClear = nextTags.length !== (task.tagIds || []).length;
    if (!needsProjClear && !needsFolderClear && !needsListClear && !needsTagClear) return task;
    changed = true;
    return {
      ...task,
      projectId: needsProjClear ? '' : task.projectId,
      folderId: needsFolderClear || needsProjClear ? null : task.folderId,
      taskListId: needsListClear ? '' : task.taskListId,
      tagIds: nextTags,
    };
  });

  const pages = filterList(ws.pages, LEGACY_SEED_PLACEHOLDER_IDS.pages).map((p) => {
    if (!dummyProj.has(p.projectId) && !(p.folderId && dummyFolder.has(p.folderId))) return p;
    changed = true;
    return { ...p, projectId: dummyProj.has(p.projectId) ? '' : p.projectId, folderId: null };
  });

  const files = filterList(ws.files, LEGACY_SEED_PLACEHOLDER_IDS.files).map((f) => {
    if (!dummyProj.has(f.projectId) && !(f.folderId && dummyFolder.has(f.folderId))) return f;
    changed = true;
    return { ...f, projectId: dummyProj.has(f.projectId) ? '' : f.projectId, folderId: null };
  });

  const canvases = filterList(ws.canvases, LEGACY_SEED_PLACEHOLDER_IDS.canvases).map((c) => {
    if (!dummyProj.has(c.projectId) && !(c.folderId && dummyFolder.has(c.folderId))) return c;
    changed = true;
    return { ...c, projectId: dummyProj.has(c.projectId) ? '' : c.projectId, folderId: null };
  });

  const meetings = filterList(ws.meetings, LEGACY_SEED_PLACEHOLDER_IDS.meetings).map((m) => {
    if (!dummyProj.has(m.projectId) && !(m.folderId && dummyFolder.has(m.folderId))) return m;
    changed = true;
    return { ...m, projectId: dummyProj.has(m.projectId) ? '' : m.projectId, folderId: null };
  });

  const conversations = filterList(ws.conversations, LEGACY_SEED_PLACEHOLDER_IDS.conversations);
  const editProposals = filterList(ws.editProposals, LEGACY_SEED_PLACEHOLDER_IDS.editProposals);
  const calendarEvents = filterList(ws.calendarEvents, LEGACY_SEED_PLACEHOLDER_IDS.calendarEvents);
  const gmailMessages = filterList(ws.gmailMessages, LEGACY_SEED_PLACEHOLDER_IDS.gmailMessages);
  const routines = filterList(ws.routines, LEGACY_SEED_PLACEHOLDER_IDS.routines).map((r) => {
    if (!r.targetProjectId || !dummyProj.has(r.targetProjectId)) return r;
    changed = true;
    return { ...r, targetProjectId: null };
  });
  const routineLogs = filterList(ws.routineLogs, LEGACY_SEED_PLACEHOLDER_IDS.routineLogs);

  const selectedLists = ws.settings?.androidWidgetSettings?.selectedTaskListIds || [];
  const cleanedSelectedLists = selectedLists.filter((id) => !dummyList.has(id));
  let settings = ws.settings;
  if (cleanedSelectedLists.length !== selectedLists.length && settings?.androidWidgetSettings) {
    changed = true;
    settings = {
      ...settings,
      androidWidgetSettings: {
        ...settings.androidWidgetSettings,
        selectedTaskListIds: cleanedSelectedLists,
      },
    };
  }

  return {
    changed,
    cleaned: {
      ...ws,
      projects,
      subfolders,
      taskLists,
      tags,
      tasks,
      pages,
      files,
      canvases,
      meetings,
      conversations,
      editProposals,
      calendarEvents,
      gmailMessages,
      routines,
      routineLogs,
      settings,
    },
  };
}

function normalizeLoadedWorkspace(ws: WorkspaceState): {
  state: WorkspaceState;
  didStripPlaceholders: boolean;
} {
  const { cleaned: strippedWs, changed: didStripPlaceholders } = stripLegacySeedPlaceholders(ws);
  const settings = strippedWs.settings;
  const normalizedSettings =
    settings &&
    settings.selectedProvider === 'gemini' &&
    !ALLOWED_GEMINI_MODEL_IDS.has(settings.selectedModelId)
      ? { ...settings, selectedModelId: 'gemini-4-hydrogen' }
      : settings;

  const normalizedRoutines = (strippedWs.routines || []).map((rt: any) => {
    const rawFreq = rt.scheduleFrequency;
    const scheduleFrequency: 'daily' | 'weekly' | 'monthly' =
      rawFreq === 'weekly' || rawFreq === 'monthly' ? rawFreq : 'daily';
    return {
      ...rt,
      targetProjectId: rt.targetProjectId || null,
      scheduleFrequency,
      scheduleDayOfWeek:
        scheduleFrequency === 'weekly'
          ? typeof rt.scheduleDayOfWeek === 'number'
            ? rt.scheduleDayOfWeek
            : 0
          : rt.scheduleDayOfWeek,
      scheduleDayOfMonth:
        scheduleFrequency === 'monthly'
          ? typeof rt.scheduleDayOfMonth === 'number'
            ? rt.scheduleDayOfMonth
            : 1
          : rt.scheduleDayOfMonth,
      missedRunPolicy: rt.missedRunPolicy === 'skip' ? 'skip' : 'catch_up_once',
      notifyOnComplete: rt.notifyOnComplete !== false,
    };
  });

  const { remaining: activeTrashedEmails } = purgeExpiredTrashedEmails(
    strippedWs.trashedGmailMessages
  );

  return {
    didStripPlaceholders,
    state: {
      ...strippedWs,
      trashedGmailMessages: activeTrashedEmails,
      routines: normalizedRoutines,
      agentMemories: strippedWs.agentMemories || [],
      settings: normalizedSettings,
    },
  };
}
const WIDGET_SNAPSHOT_KEY = 'memory_hub_android_widget_snapshot';

export interface SyncMutation {
  collection: string;
  docId: string;
  operation: 'upsert' | 'delete';
  payload: unknown;
  timestamp: string;
}

/**
 * Section 6.1: Swappable backend interface so the sync layer can move from
 * Firebase Firestore to a private self-hosted server without rewriting the app.
 */
export interface ISyncBackend {
  readonly name: string;
  pushBatchedMutations(mutations: SyncMutation[]): Promise<{ writesCount: number }>;
  pullIncrementalChanges(sinceIso: string): Promise<{ readsCount: number; changes: SyncMutation[] }>;
  tryClaimRoutineSlot(claim: RoutineClaim): Promise<boolean>;
}

export class FirestoreRestSyncBackend implements ISyncBackend {
  readonly name = 'Firebase Firestore (Spark Free-Tier Aware)';
  private projectId: string;
  private apiKey: string;

  constructor(projectId: string, apiKey: string) {
    this.projectId = projectId;
    this.apiKey = apiKey;
  }

  async pushBatchedMutations(mutations: SyncMutation[]): Promise<{ writesCount: number }> {
    if (!this.projectId || !this.apiKey || !navigator.onLine) {
      return { writesCount: 0 };
    }
    // Deduplicate mutations by collection+docId so multiple edits to the same page/task in a 2.5s window cost only 1 write
    const deduped = new Map<string, SyncMutation>();
    for (const m of mutations) {
      deduped.set(`${m.collection}:${m.docId}`, m);
    }
    const uniqueMutations = Array.from(deduped.values());

    try {
      const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
        this.projectId
      )}/databases/(default)/documents:commit?key=${encodeURIComponent(this.apiKey)}`;
      const writes = uniqueMutations.map((m) => ({
        update: {
          name: `projects/${this.projectId}/databases/(default)/documents/${m.collection}/${m.docId}`,
          fields: {
            payloadJson: { stringValue: JSON.stringify(m.payload) },
            updatedAt: { stringValue: m.timestamp },
          },
        },
      }));
      await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ writes }),
      });
    } catch {
      // Offline or unconfigured endpoint — local state remains safe in IndexedDB
    }
    return { writesCount: uniqueMutations.length };
  }

  async pullIncrementalChanges(_sinceIso: string): Promise<{ readsCount: number; changes: SyncMutation[] }> {
    if (!this.projectId || !this.apiKey || !navigator.onLine) {
      return { readsCount: 0, changes: [] };
    }
    return { readsCount: 1, changes: [] };
  }

  async tryClaimRoutineSlot(_claim: RoutineClaim): Promise<boolean> {
    return true;
  }
}

/**
 * Section 6.5: Conflict resolution helper
 * - Tasks: Last-write-wins per field
 * - Pages: Last-write-wins per block, storing the overwritten block version in versionHistory
 */
export function resolvePageConflict(localPage: PageDocument, remotePage: PageDocument): PageDocument {
  const localBlockMap = new Map<string, PageBlock>(localPage.blocks.map((b) => [b.id, b]));
  const mergedBlocks: PageBlock[] = [];
  let hadBlockConflict = false;

  for (const remoteBlock of remotePage.blocks) {
    const localBlock = localBlockMap.get(remoteBlock.id);
    if (!localBlock) {
      mergedBlocks.push(remoteBlock);
    } else {
      if (localBlock.content !== remoteBlock.content && localBlock.updatedAt !== remoteBlock.updatedAt) {
        hadBlockConflict = true;
      }
      const winner =
        new Date(remoteBlock.updatedAt).getTime() >= new Date(localBlock.updatedAt).getTime()
          ? remoteBlock
          : localBlock;
      mergedBlocks.push(winner);
      localBlockMap.delete(remoteBlock.id);
    }
  }

  for (const remainingLocal of localBlockMap.values()) {
    mergedBlocks.push(remainingLocal);
  }

  const versionHistory = [...(localPage.versionHistory || [])];
  if (hadBlockConflict) {
    versionHistory.unshift({
      id: `conflict-${Date.now()}`,
      pageId: localPage.id,
      timestamp: new Date().toISOString(),
      reason: 'conflict_backup',
      summary: 'Automatic conflict backup created during multi-device block merge',
      title: localPage.title,
      blocks: localPage.blocks,
    });
  }

  const localTime = new Date(localPage.updatedAt || 0).getTime();
  const remoteTime = new Date(remotePage.updatedAt || 0).getTime();
  const remoteIsNewer = remoteTime > localTime;
  const metaSource = remoteIsNewer ? remotePage : localPage;
  const resolvedIsDeleted = Boolean(metaSource.isDeleted);
  const resolvedDeletedAt = resolvedIsDeleted ? metaSource.deletedAt : undefined;

  return {
    ...localPage,
    title: metaSource.title,
    icon: metaSource.icon,
    projectId: metaSource.projectId,
    folderId: metaSource.folderId,
    order: metaSource.order,
    isDeleted: resolvedIsDeleted,
    deletedAt: resolvedDeletedAt,
    blocks: mergedBlocks,
    versionHistory,
    updatedAt: hadBlockConflict
      ? new Date().toISOString()
      : remoteTime >= localTime
      ? remotePage.updatedAt
      : localPage.updatedAt,
  };
}

export function resolveTaskConflict(localTask: Task, remoteTask: Task): Task {
  const merged: Task = { ...localTask };
  const localFields = localTask.fieldUpdatedAt || {};
  const remoteFields = remoteTask.fieldUpdatedAt || {};
  const mergedFields: Record<string, string> = { ...localFields, ...remoteFields };

  const keys: Array<keyof Task> = [
    'title',
    'description',
    'completed',
    'completedAt',
    'dueDate',
    'dueTime',
    'priority',
    'tagIds',
    'projectId',
    'folderId',
    'taskListId',
    'isDeleted',
    'deletedAt',
  ];

  for (const key of keys) {
    const k = key as string;
    const lIso = localFields[k] || localTask.updatedAt;
    const rIso = remoteFields[k] || remoteTask.updatedAt;
    const lTime = new Date(lIso || 0).getTime();
    const rTime = new Date(rIso || 0).getTime();
    if (rTime > lTime) {
      (merged as unknown as Record<string, unknown>)[k] = remoteTask[key];
      if (rIso) mergedFields[k] = rIso;
    } else if (lIso) {
      mergedFields[k] = lIso;
    }
  }

  if (!merged.isDeleted) {
    merged.deletedAt = undefined;
  }
  if (!merged.completed) {
    merged.completedAt = undefined;
  }

  const localTime = new Date(localTask.updatedAt || 0).getTime();
  const remoteTime = new Date(remoteTask.updatedAt || 0).getTime();
  merged.updatedAt = remoteTime >= localTime ? remoteTask.updatedAt : localTask.updatedAt;
  merged.fieldUpdatedAt = mergedFields;

  return merged;
}

/**
 * Loads the workspace state from local IndexedDB (or localStorage fallback),
 * ensuring 100% offline-first instant startup.
 */
export async function loadWorkspaceFromLocalDb(): Promise<WorkspaceState> {
  try {
    const stored = await get<WorkspaceState>(STORAGE_KEY);
    if (stored && stored.projects && stored.settings) {
      const { state, didStripPlaceholders } = normalizeLoadedWorkspace(stored);
      if (didStripPlaceholders) {
        await saveWorkspaceToLocalDb(state);
      }
      return state;
    }
  } catch {
    // Fallback to localStorage
  }

  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as WorkspaceState;
      if (parsed && parsed.projects) {
        const { state, didStripPlaceholders } = normalizeLoadedWorkspace(parsed);
        if (didStripPlaceholders) {
          await saveWorkspaceToLocalDb(state);
        }
        return state;
      }
    }
  } catch {
    // Ignore parse error
  }

  const initial = createEmptyWorkspaceState();
  await saveWorkspaceToLocalDb(initial);
  return initial;
}

/**
 * Saves the workspace state to IndexedDB (async structured clone, non-blocking)
 * + updates a lightweight localStorage fallback (without heavy base64 binaries)
 * + updates the Android Widget shared snapshot.
 */
export async function saveWorkspaceToLocalDb(state: WorkspaceState): Promise<number> {
  try {
    await set(STORAGE_KEY, state);
  } catch {
    // Fallback
  }

  // Estimate size cheaply without serializing giant base64 file/audio dataUrls on the UI thread
  let binaryBytes = 0;
  for (const f of state.files) {
    if (f.dataUrl) binaryBytes += f.dataUrl.length;
  }
  for (const m of state.meetings) {
    if (m.audioDataUrl) binaryBytes += m.audioDataUrl.length;
  }

  let metadataBytes = 0;
  try {
    const lightState: WorkspaceState = {
      ...state,
      files: state.files.map((f) => (f.dataUrl ? { ...f, dataUrl: undefined } : f)),
      meetings: state.meetings.map((m) => (m.audioDataUrl ? { ...m, audioDataUrl: undefined } : m)),
    };
    const lightSerialized = JSON.stringify(lightState);
    metadataBytes = lightSerialized.length;
    if (lightSerialized.length < 2_500_000) {
      localStorage.setItem(STORAGE_KEY, lightSerialized);
    }
  } catch {
    // Quota or storage unavailable
  }

  // Publish compact snapshot for the native Android Home-Screen Widget (FR-12.1 - FR-12.7)
  try {
    const selectedLists = new Set(state.settings.androidWidgetSettings.selectedTaskListIds);
    const widgetTasks = state.tasks
      .filter(
        (t) =>
          !t.isDeleted &&
          !t.completed &&
          (selectedLists.size === 0 || selectedLists.has(t.taskListId))
      )
      .slice(0, 15)
      .map((t) => ({
        id: t.id,
        title: t.title,
        dueDate: t.dueDate || '',
        priority: t.priority,
        completed: t.completed,
      }));

    const widgetPayload = JSON.stringify({
      updatedAt: new Date().toISOString(),
      theme: state.settings.androidWidgetSettings.widgetTheme,
      language: state.settings.language,
      tasks: widgetTasks,
    });
    localStorage.setItem(WIDGET_SNAPSHOT_KEY, widgetPayload);

    // Sync snapshot into Android CapacitorStorage SharedPreferences for MemoryHubTaskWidgetProvider
    if (Capacitor.isNativePlatform()) {
      void Preferences.set({
        key: 'memoryhub_android_widget_snapshot',
        value: widgetPayload,
      }).catch(() => {});
    }

    // If running inside Android WebView / Capacitor bridge with native widget interface:
    const win = window as unknown as {
      MemoryHubAndroidBridge?: { updateWidgetSnapshot?: (json: string) => void };
    };
    if (win.MemoryHubAndroidBridge?.updateWidgetSnapshot) {
      win.MemoryHubAndroidBridge.updateWidgetSnapshot(widgetPayload);
    }
  } catch {
    // Non-fatal
  }

  return metadataBytes + binaryBytes;
}
