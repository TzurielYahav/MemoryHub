/**
 * Firebase Firestore Database Integration Service for Memory Hub
 *
 * Implements PRD Section 6.1, 6.2, 6.4 (Spark Free-Tier Discipline), and 6.5 (Conflict Resolution).
 * - Stores structured workspace data (projects, tasks, pages, subfolders, files metadata, canvases, meetings, routines, settings) in Firebase Firestore.
 * - Enforces offline-first local cache with debounced batched writes to protect the free tier (50K reads / 20K writes / day).
 * - Offloads heavy media/files to Google Drive (stripping binary dataUrls from Firestore documents).
 * - Supports real-time snapshot listeners for multi-device sync between Windows and Android.
 */

import { initializeApp, getApps, FirebaseApp } from 'firebase/app';
import {
  getFirestore,
  Firestore,
  doc,
  setDoc,
  getDoc,
  deleteDoc,
  collection,
  getDocs,
  writeBatch,
  onSnapshot,
  runTransaction,
  Unsubscribe,
} from 'firebase/firestore';
import {
  AgentConversation,
  AgentEditProposal,
  AgentMemoryItem,
  CanvasBoard,
  MeetingNote,
  PageDocument,
  Project,
  Routine,
  RoutineClaim,
  RoutineRunLog,
  SpeakerVoiceProfile,
  Subfolder,
  Task,
  WorkspaceFile,
  WorkspaceState,
} from '../types/domain';
import { LEGACY_SEED_PLACEHOLDER_IDS, SyncMutation } from './syncEngine';

export interface FirebaseConfigInput {
  projectId: string;
  apiKey: string;
  authDomain?: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId?: string;
}

let activeFirebaseApp: FirebaseApp | null = null;
let activeFirestore: Firestore | null = null;
let lastConfigHash: string = '';

/**
 * Initializes or reconfigures the Firebase app instance.
 * Uses a named app per config hash so updating credentials in Settings takes effect immediately.
 */
export function getOrInitFirestore(config: FirebaseConfigInput): Firestore | null {
  const projectId = config.projectId?.trim();
  const apiKey = config.apiKey?.trim();
  if (!projectId || !apiKey) {
    return null;
  }

  const appId = config.appId?.trim() || '';
  const configHash = `mh_${projectId}_${apiKey.slice(-6)}_${appId.slice(-6)}`;
  if (activeFirestore && lastConfigHash === configHash) {
    return activeFirestore;
  }

  try {
    const existingApp = getApps().find((a) => a.name === configHash);
    const app =
      existingApp ||
      initializeApp(
        {
          projectId,
          apiKey,
          authDomain: config.authDomain?.trim() || `${projectId}.firebaseapp.com`,
          storageBucket: config.storageBucket?.trim() || `${projectId}.appspot.com`,
          messagingSenderId: config.messagingSenderId?.trim() || undefined,
          appId: appId || `1:${projectId}:web:personal`,
        },
        configHash
      );

    activeFirebaseApp = app;
    activeFirestore = getFirestore(app);
    lastConfigHash = configHash;
    return activeFirestore;
  } catch (err) {
    console.error('Failed to initialize Firebase Firestore:', err);
    return null;
  }
}

/**
 * Recursively removes `undefined` values (Firestore throws on `undefined`)
 * and wraps nested arrays (arrays directly inside arrays, e.g. Page table `rows: string[][]`)
 * into `{ __fsNestedArray: true, items: [...] }` objects because Firestore does not support nested arrays.
 */
function encodeForFirestore(value: unknown, insideArray = false): unknown {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== 'object') return value;

  if (Array.isArray(value)) {
    const encodedItems = value
      .map((item) => encodeForFirestore(item, true))
      .filter((item) => item !== undefined);
    if (insideArray) {
      return { __fsNestedArray: true, items: encodedItems };
    }
    return encodedItems;
  }

  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v !== undefined) {
      const cleanedVal = encodeForFirestore(v, false);
      if (cleanedVal !== undefined) {
        clean[k] = cleanedVal;
      }
    }
  }
  return clean;
}

/**
 * Restores Firestore documents back to native workspace structures by unwrapping
 * any `{ __fsNestedArray: true, items: [...] }` wrappers created by `encodeForFirestore`.
 */
export function hydrateFromFirestore(value: unknown): any {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => hydrateFromFirestore(item));
  }

  const obj = value as Record<string, unknown>;
  if (obj.__fsNestedArray === true && Array.isArray(obj.items)) {
    return obj.items.map((item) => hydrateFromFirestore(item));
  }

  const restored: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    restored[k] = hydrateFromFirestore(v);
  }
  return restored;
}

/**
 * Strips heavy binary fields (dataUrl, audioDataUrl), removes undefined values,
 * and encodes nested arrays before saving to Firestore,
 * ensuring documents stay tiny (< 10 KB) and valid under Firestore rules & Spark 1 MB doc limit.
 */
export function sanitizePayloadForFirestore(collectionName: string, payload: any): any {
  if (!payload || typeof payload !== 'object') return payload;

  const sanitized = { ...payload };

  if (collectionName === 'files') {
    delete sanitized.dataUrl; // Files are stored in Google Drive
  }

  if (collectionName === 'meetings') {
    delete sanitized.audioDataUrl; // Audio is stored in Google Drive
  }

  if (collectionName === 'speaker_profiles') {
    delete sanitized.sampleAudioDataUrl; // Voice sample clip is stored in Google Drive
  }

  if (collectionName === 'conversations' && Array.isArray(sanitized.messages)) {
    // Strip heavy base64 attachment dataUrls so conversation docs stay lightweight (<1 MiB) in Firestore
    sanitized.messages = sanitized.messages.slice(-80).map((msg: any) => {
      if (!msg || typeof msg !== 'object') return msg;
      if (!Array.isArray(msg.attachments)) return msg;
      return {
        ...msg,
        attachments: msg.attachments.map((att: any) => ({
          id: att.id,
          name: att.name,
          mimeType: att.mimeType,
          sizeBytes: att.sizeBytes,
          textContent: typeof att.textContent === 'string' ? att.textContent.slice(0, 4000) : undefined,
        })),
      };
    });
  }

  return encodeForFirestore(sanitized, false);
}

/**
 * Pushes batched mutations using Firestore writeBatch, obeying free-tier limits
 */
export async function pushBatchMutationsToFirestore(
  config: FirebaseConfigInput,
  mutations: SyncMutation[]
): Promise<{ success: boolean; writesCount: number; error?: string }> {
  const db = getOrInitFirestore(config);
  if (!db) {
    return { success: false, writesCount: 0, error: 'Firebase Firestore is not configured.' };
  }

  if (mutations.length === 0) {
    return { success: true, writesCount: 0 };
  }

  // Deduplicate mutations by collection + docId
  const deduped = new Map<string, SyncMutation>();
  for (const m of mutations) {
    deduped.set(`${m.collection}:${m.docId}`, m);
  }
  const uniqueMutations = Array.from(deduped.values());

  try {
    const batch = writeBatch(db);

    for (const m of uniqueMutations) {
      const docRef = doc(db, m.collection, m.docId);
      if (m.operation === 'delete') {
        batch.delete(docRef);
      } else {
        const cleanPayload = sanitizePayloadForFirestore(m.collection, m.payload);
        batch.set(
          docRef,
          {
            ...cleanPayload,
            _syncedAt: new Date().toISOString(),
          },
          { merge: true }
        );
      }
    }

    await batch.commit();
    return { success: true, writesCount: uniqueMutations.length };
  } catch (err: any) {
    console.error('Firestore batch commit error:', err);
    return {
      success: false,
      writesCount: 0,
      error: err?.message || 'Failed to commit batched mutations to Firestore.',
    };
  }
}

/**
 * Tests connection to Firebase Firestore by reading and writing a ping document
 */
export async function testFirestoreConnection(
  config: FirebaseConfigInput
): Promise<{ success: boolean; latencyMs?: number; error?: string }> {
  const startTime = Date.now();
  const db = getOrInitFirestore(config);

  if (!db) {
    return {
      success: false,
      error: 'Please enter a valid Firebase Project ID and API Key.',
    };
  }

  try {
    const testDocRef = doc(db, '_memory_hub_meta', 'connectivity_check');
    await setDoc(
      testDocRef,
      {
        lastPing: new Date().toISOString(),
        client: 'Memory Hub Multi-Device Sync',
      },
      { merge: true }
    );

    const snapshot = await getDoc(testDocRef);
    if (!snapshot.exists()) {
      return { success: false, error: 'Ping document was not found after write.' };
    }

    const latencyMs = Date.now() - startTime;
    return { success: true, latencyMs };
  } catch (err: any) {
    const code = err?.code || '';
    const msg = err?.message || '';
    let friendlyError =
      msg ||
      'Could not connect to Firestore. Please check your Project ID, API Key, and Firestore Security Rules.';
    if (code === 'permission-denied' || msg.includes('PERMISSION_DENIED') || msg.includes('Missing or insufficient permissions')) {
      friendlyError =
        'Permission denied by Firestore Security Rules. In Firebase Console → Firestore Database → Rules, make sure Test Mode (or open read/write rules) is published.';
    } else if (code === 'not-found' || msg.includes('NOT_FOUND') || msg.includes('database (default) does not exist')) {
      friendlyError =
        'Firestore database not found for this Project ID. In Firebase Console → Build → Firestore Database, click "Create database" first.';
    }
    return {
      success: false,
      error: friendlyError,
    };
  }
}

/**
 * Pulls all workspace collections from Firestore for cloud restore or initial multi-device sync
 */
export async function pullAllWorkspaceFromFirestore(
  config: FirebaseConfigInput
): Promise<{
  success: boolean;
  data?: Partial<WorkspaceState>;
  readsCount: number;
  error?: string;
}> {
  const db = getOrInitFirestore(config);
  if (!db) {
    return { success: false, readsCount: 0, error: 'Firebase Firestore not configured.' };
  }

  let totalReads = 0;
  const result: Partial<WorkspaceState> = {};

  try {
    const collectionsToFetch = [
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

    for (const colName of collectionsToFetch) {
      const snap = await getDocs(collection(db, colName));
      totalReads += snap.size;
      const docs = snap.docs.map((d) => hydrateFromFirestore(d.data()));

      const dummyProj = LEGACY_SEED_PLACEHOLDER_IDS.projects;
      const dummyFolder = LEGACY_SEED_PLACEHOLDER_IDS.subfolders;

      switch (colName) {
        case 'projects':
          result.projects = (docs as Project[]).filter((p) => !dummyProj.has(p.id));
          break;
        case 'subfolders':
          result.subfolders = (docs as Subfolder[]).filter(
            (f) => !dummyFolder.has(f.id) && !dummyProj.has(f.projectId)
          );
          break;
        case 'tasks':
          result.tasks = (docs as Task[])
            .filter((t) => !LEGACY_SEED_PLACEHOLDER_IDS.tasks.has(t.id))
            .map((t) =>
              dummyProj.has(t.projectId) || (t.folderId && dummyFolder.has(t.folderId))
                ? {
                    ...t,
                    projectId: dummyProj.has(t.projectId) ? '' : t.projectId,
                    folderId: null,
                  }
                : t
            );
          break;
        case 'pages':
          result.pages = (docs as PageDocument[])
            .filter((p) => !LEGACY_SEED_PLACEHOLDER_IDS.pages.has(p.id))
            .map((p) =>
              dummyProj.has(p.projectId) || (p.folderId && dummyFolder.has(p.folderId))
                ? { ...p, projectId: dummyProj.has(p.projectId) ? '' : p.projectId, folderId: null }
                : p
            );
          break;
        case 'files':
          result.files = (docs as WorkspaceFile[])
            .filter((f) => !LEGACY_SEED_PLACEHOLDER_IDS.files.has(f.id))
            .map((f) =>
              dummyProj.has(f.projectId) || (f.folderId && dummyFolder.has(f.folderId))
                ? { ...f, projectId: dummyProj.has(f.projectId) ? '' : f.projectId, folderId: null }
                : f
            );
          break;
        case 'canvases':
          result.canvases = (docs as CanvasBoard[])
            .filter((c) => !LEGACY_SEED_PLACEHOLDER_IDS.canvases.has(c.id))
            .map((c) =>
              dummyProj.has(c.projectId) || (c.folderId && dummyFolder.has(c.folderId))
                ? { ...c, projectId: dummyProj.has(c.projectId) ? '' : c.projectId, folderId: null }
                : c
            );
          break;
        case 'meetings':
          result.meetings = (docs as MeetingNote[])
            .filter((m) => !LEGACY_SEED_PLACEHOLDER_IDS.meetings.has(m.id))
            .map((m) =>
              dummyProj.has(m.projectId) || (m.folderId && dummyFolder.has(m.folderId))
                ? { ...m, projectId: dummyProj.has(m.projectId) ? '' : m.projectId, folderId: null }
                : m
            );
          break;
        case 'routines':
          result.routines = (docs as Routine[])
            .filter((r) => !LEGACY_SEED_PLACEHOLDER_IDS.routines.has(r.id))
            .map((r) =>
              r.targetProjectId && dummyProj.has(r.targetProjectId)
                ? { ...r, targetProjectId: null }
                : r
            );
          break;
        case 'routine_claims':
          result.routineClaims = docs as RoutineClaim[];
          break;
        case 'routine_logs':
          result.routineLogs = (docs as RoutineRunLog[])
            .filter((l) => !LEGACY_SEED_PLACEHOLDER_IDS.routineLogs.has(l.id))
            .sort((a, b) => (b.executedAt || '').localeCompare(a.executedAt || ''));
          break;
        case 'edit_proposals':
          result.editProposals = (docs as AgentEditProposal[])
            .filter((p) => !LEGACY_SEED_PLACEHOLDER_IDS.editProposals.has(p.id))
            .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
          break;
        case 'agent_memories':
          result.agentMemories = docs as AgentMemoryItem[];
          break;
        case 'conversations':
          result.conversations = (docs as AgentConversation[])
            .filter((c) => c && typeof c.id === 'string')
            .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
          break;
        case 'speaker_profiles':
          result.speakerProfiles = (docs as SpeakerVoiceProfile[])
            .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string')
            .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
          break;
      }
    }

    return {
      success: true,
      data: result,
      readsCount: totalReads,
    };
  } catch (err: any) {
    return {
      success: false,
      readsCount: totalReads,
      error: err?.message || 'Failed to pull workspace data from Firestore.',
    };
  }
}

/**
 * Pushes the full current workspace state into Firestore (e.g. for initial cloud backup)
 */
export async function pushFullWorkspaceToFirestore(
  config: FirebaseConfigInput,
  state: WorkspaceState
): Promise<{ success: boolean; writesCount: number; error?: string }> {
  const db = getOrInitFirestore(config);
  if (!db) {
    return { success: false, writesCount: 0, error: 'Firebase Firestore not configured.' };
  }

  const collections = [
    { name: 'projects', items: state.projects, idKey: 'id' },
    { name: 'subfolders', items: state.subfolders, idKey: 'id' },
    { name: 'tasks', items: state.tasks, idKey: 'id' },
    { name: 'pages', items: state.pages, idKey: 'id' },
    { name: 'files', items: state.files, idKey: 'id' },
    { name: 'canvases', items: state.canvases, idKey: 'id' },
    { name: 'meetings', items: state.meetings, idKey: 'id' },
    { name: 'routines', items: state.routines, idKey: 'id' },
    { name: 'routine_claims', items: (state.routineClaims || []).slice(0, 120), idKey: 'slotKey' },
    { name: 'routine_logs', items: (state.routineLogs || []).slice(0, 100), idKey: 'id' },
    { name: 'edit_proposals', items: (state.editProposals || []).slice(0, 80), idKey: 'id' },
    { name: 'agent_memories', items: state.agentMemories || [], idKey: 'id' },
    { name: 'conversations', items: (state.conversations || []).slice(0, 60), idKey: 'id' },
    { name: 'speaker_profiles', items: state.speakerProfiles || [], idKey: 'id' },
  ];

  let totalWrites = 0;

  try {
    for (const col of collections) {
      if (col.items.length === 0) continue;

      // Firestore batches have max 500 operations
      const chunkSize = 400;
      for (let i = 0; i < col.items.length; i += chunkSize) {
        const chunk = col.items.slice(i, i + chunkSize);
        const batch = writeBatch(db);

        for (const item of chunk) {
          const docId = String((item as any)[col.idKey]);
          if (!docId) continue;
          const docRef = doc(db, col.name, docId);
          const sanitized = sanitizePayloadForFirestore(col.name, item);
          batch.set(docRef, { ...sanitized, _syncedAt: new Date().toISOString() }, { merge: true });
          totalWrites++;
        }

        await batch.commit();
      }
    }

    return { success: true, writesCount: totalWrites };
  } catch (err: any) {
    return {
      success: false,
      writesCount: totalWrites,
      error: err?.message || 'Failed to push workspace state to Firestore.',
    };
  }
}

/**
 * Atomically claims a routine execution slot in Firestore using a transaction so that
 * even if multiple devices (e.g. Windows PC and Android phone) wake up simultaneously,
 * ONLY the first device claims and runs the slot while all other devices skip it.
 */
export async function tryClaimRoutineSlotInFirestore(
  config: FirebaseConfigInput,
  claim: RoutineClaim
): Promise<{
  claimed: boolean;
  existingClaim?: RoutineClaim;
  usedCloudTransaction: boolean;
  error?: string;
}> {
  const db = getOrInitFirestore(config);
  if (!db) {
    return { claimed: true, usedCloudTransaction: false };
  }

  try {
    const claimRef = doc(db, 'routine_claims', claim.slotKey);
    const txResult = await runTransaction(db, async (tx) => {
      const snap = await tx.get(claimRef);
      if (snap.exists()) {
        const existing = hydrateFromFirestore(snap.data()) as RoutineClaim;
        return { claimed: false, existingClaim: existing };
      }
      const cleanClaim = sanitizePayloadForFirestore('routine_claims', claim);
      tx.set(claimRef, {
        ...cleanClaim,
        _syncedAt: new Date().toISOString(),
      });
      return { claimed: true as const };
    });

    return {
      claimed: txResult.claimed,
      existingClaim: txResult.existingClaim,
      usedCloudTransaction: true,
    };
  } catch (err: any) {
    console.warn('Firestore routine claim transaction failed, falling back to local lock:', err);
    return {
      claimed: true,
      usedCloudTransaction: false,
      error: err?.message || 'Firestore transaction unavailable',
    };
  }
}

/**
 * Sets up real-time listener for remote updates across devices
 */
export function subscribeToFirestoreSync(
  config: FirebaseConfigInput,
  collectionName: string,
  onRemoteDocChange: (docId: string, data: any, changeType: 'added' | 'modified' | 'removed') => void,
  onError?: (err: Error) => void
): Unsubscribe | null {
  const db = getOrInitFirestore(config);
  if (!db) return null;

  try {
    const colRef = collection(db, collectionName);
    return onSnapshot(
      colRef,
      (snapshot) => {
        snapshot.docChanges().forEach((change) => {
          onRemoteDocChange(change.doc.id, hydrateFromFirestore(change.doc.data()), change.type);
        });
      },
      (err) => {
        if (onError) onError(err);
      }
    );
  } catch (err: any) {
    if (onError) onError(err);
    return null;
  }
}
