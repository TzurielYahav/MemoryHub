import { describe, it, expect, vi } from 'vitest';
import {
  extractGoogleClientId,
  extractGoogleOAuthCredentials,
  GOOGLE_SCOPES,
  isGoogleTokenExpiredOrExpiringSoon,
  refreshGoogleAccessToken,
} from '../googleAuthService';
import { dataUrlToBlob, blobToDataUrl } from '../googleDriveService';
import { hydrateFromFirestore, sanitizePayloadForFirestore } from '../firestoreSyncService';
import { buildGmailAllowlistQuery } from '../googleWorkspaceService';
import { AGENT_TOOL_DEFINITIONS, buildAllowedWorkspaceContext } from '../aiAgentService';
import { createInitialWorkspaceState } from '../seedData';
import {
  resolvePageConflict,
  resolveTaskConflict,
  stripLegacySeedPlaceholders,
} from '../syncEngine';
import type { PageDocument, Task } from '../../types/domain';

describe('Google Authentication & Scopes', () => {
  it('includes required Drive, Calendar, and Gmail scopes according to PRD', () => {
    expect(GOOGLE_SCOPES).toContain('https://www.googleapis.com/auth/drive.file');
    expect(GOOGLE_SCOPES).toContain('https://www.googleapis.com/auth/drive');
    expect(GOOGLE_SCOPES).toContain('https://www.googleapis.com/auth/calendar.readonly');
    expect(GOOGLE_SCOPES).toContain('https://www.googleapis.com/auth/calendar.events');
    expect(GOOGLE_SCOPES).toContain('https://www.googleapis.com/auth/gmail.readonly');
    expect(GOOGLE_SCOPES).toContain('openid');
    expect(GOOGLE_SCOPES).toContain('https://www.googleapis.com/auth/userinfo.email');
  });

  it('extracts Google Web Client ID from plain strings or pasted OAuth JSON', () => {
    const plain = '1234567890-abcDef123.apps.googleusercontent.com';
    expect(extractGoogleClientId(plain)).toBe(plain);

    const oauthJson = JSON.stringify({
      web: {
        client_id: '987654321-xyz789.apps.googleusercontent.com',
        project_id: 'memoryhub',
      },
    });
    expect(extractGoogleClientId(oauthJson)).toBe('987654321-xyz789.apps.googleusercontent.com');
    expect(extractGoogleClientId('')).toBeNull();
  });

  it('builds strict Gmail allowlist search queries from allowed labels and senders', () => {
    expect(buildGmailAllowlistQuery([], [])).toBe('');
    expect(buildGmailAllowlistQuery(['MemoryHub'], [])).toBe('label:"MemoryHub"');
    expect(
      buildGmailAllowlistQuery(['Work', 'MemoryHub'], ['boss@company.com', '*@client.io'])
    ).toBe('(label:"Work" OR label:"MemoryHub" OR from:boss@company.com OR from:client.io)');
  });
});

describe('Google Drive Service (Cross-Device Storage)', () => {
  it('converts base64 Data URLs to Blob with correct MIME type', () => {
    const sampleDataUrl = 'data:text/plain;base64,TWVtb3J5SHViVGVzdA==';
    const { blob, mimeType } = dataUrlToBlob(sampleDataUrl);
    expect(mimeType).toBe('text/plain');
    expect(blob.size).toBeGreaterThan(0);
  });

  it('converts Blob back to Data URL for local IndexedDB caching', async () => {
    const text = 'Hello Memory Hub';
    const blob = new Blob([text], { type: 'text/plain' });
    const dataUrl = await blobToDataUrl(blob);
    expect(dataUrl).toContain('data:text/plain;base64,');
  });
});

describe('Firebase Firestore Spark Free-Tier Discipline (PRD Section 6.4)', () => {
  it('strips heavy dataUrl from files before sending to Firestore', () => {
    const filePayload = {
      id: 'file-123',
      name: 'design.png',
      mimeType: 'image/png',
      dataUrl: 'data:image/png;base64,iVBORw0KGgo...',
      driveFileId: 'drive-999',
      driveSyncStatus: 'synced',
    };

    const sanitized = sanitizePayloadForFirestore('files', filePayload);
    expect(sanitized.id).toBe('file-123');
    expect(sanitized.dataUrl).toBeUndefined();
    expect(sanitized.driveFileId).toBe('drive-999');
  });

  it('strips heavy audioDataUrl from meeting notes before sending to Firestore', () => {
    const meetingPayload = {
      id: 'meeting-456',
      title: 'Sprint Planning',
      audioDataUrl: 'data:audio/webm;base64,GkXfo59Cho...',
      summary: 'Discussed goals',
      driveAudioFileId: 'drive-audio-777',
    };

    const sanitized = sanitizePayloadForFirestore('meetings', meetingPayload);
    expect(sanitized.id).toBe('meeting-456');
    expect(sanitized.audioDataUrl).toBeUndefined();
    expect(sanitized.summary).toBe('Discussed goals');
    expect(sanitized.driveAudioFileId).toBe('drive-audio-777');
  });

  it('recursively strips undefined fields so Firestore batch writes do not throw', () => {
    const taskPayload = {
      id: 'task-1',
      title: 'Test task',
      dueDate: undefined,
      meta: {
        tag: 'work',
        notes: undefined,
      },
      items: ['a', undefined, 'b'],
    };

    const sanitized = sanitizePayloadForFirestore('tasks', taskPayload);
    expect('dueDate' in sanitized).toBe(false);
    expect('notes' in sanitized.meta).toBe(false);
    expect(sanitized.meta.tag).toBe('work');
    expect(sanitized.items).toEqual(['a', 'b']);
  });

  it('encodes nested arrays (like page table rows) for Firestore and restores them losslessly', () => {
    const pagePayload = {
      id: 'page-table-1',
      title: 'Architecture Spec',
      blocks: [
        {
          id: 'blk-1',
          type: 'table',
          content: '',
          tableData: {
            headers: ['Layer', 'Storage'],
            rows: [
              ['Projects & Tasks', 'Firestore'],
              ['Binary Files', 'Google Drive'],
            ],
          },
        },
      ],
    };

    const sanitized = sanitizePayloadForFirestore('pages', pagePayload);
    const encodedRows = sanitized.blocks[0].tableData.rows;
    // Must not contain direct nested arrays
    expect(Array.isArray(encodedRows)).toBe(true);
    expect(Array.isArray(encodedRows[0])).toBe(false);
    expect(encodedRows[0]).toEqual({
      __fsNestedArray: true,
      items: ['Projects & Tasks', 'Firestore'],
    });

    // Hydrating back must match the original nested array structure
    const restored = hydrateFromFirestore(sanitized);
    expect(restored).toEqual(pagePayload);
  });
});

describe('Custom AI Agent Context Privacy & Tools', () => {
  it('excludes projects marked excludeFromAgent and includes allowed projects and calendar events', () => {
    const state = createInitialWorkspaceState();
    const excludedProj = state.projects.find((p) => p.excludeFromAgent);
    const allowedProj = state.projects.find((p) => !p.excludeFromAgent && !p.isDeleted);

    const { allowedProjectIds, contextText } = buildAllowedWorkspaceContext(state, null);

    expect(allowedProj).toBeDefined();
    expect(allowedProjectIds.has(allowedProj!.id)).toBe(true);
    if (excludedProj) {
      expect(allowedProjectIds.has(excludedProj.id)).toBe(false);
    }
    expect(contextText).toContain('=== ALLOWED PROJECTS ===');
    expect(contextText).toContain('=== WORKSPACE ITEM COUNTS');
  });

  it('exposes tools to list/read workspace items, propose page diffs, and create/edit tasks and events', () => {
    const toolNames = AGENT_TOOL_DEFINITIONS.map((t) => t.name);
    expect(toolNames).toContain('create_plan');
    expect(toolNames).toContain('list_tasks');
    expect(toolNames).toContain('list_events');
    expect(toolNames).toContain('search_workspace');
    expect(toolNames).toContain('read_page');
    expect(toolNames).toContain('read_file');
    expect(toolNames).toContain('create_task');
    expect(toolNames).toContain('edit_task');
    expect(toolNames).toContain('create_page');
    expect(toolNames).toContain('propose_page_edit');
    expect(toolNames).toContain('rename_file');
    expect(toolNames).toContain('create_event');
    expect(toolNames).toContain('edit_event');
    expect(toolNames).toContain('save_memory');
  });
});

describe('Persistent Google OAuth Auto-Refresh', () => {
  it('extracts both clientId and clientSecret from pasted Google OAuth JSON', () => {
    const oauthJson = JSON.stringify({
      web: {
        client_id: '999-demo.apps.googleusercontent.com',
        client_secret: 'GOCSPX-demoSecret123',
      },
    });
    expect(extractGoogleOAuthCredentials(oauthJson)).toEqual({
      clientId: '999-demo.apps.googleusercontent.com',
      clientSecret: 'GOCSPX-demoSecret123',
    });
  });

  it('detects tokens within 5 minutes of expiration', () => {
    expect(isGoogleTokenExpiredOrExpiringSoon(Date.now() + 2 * 60 * 1000)).toBe(true);
    expect(isGoogleTokenExpiredOrExpiringSoon(Date.now() - 1000)).toBe(true);
    expect(isGoogleTokenExpiredOrExpiringSoon(Date.now() + 30 * 60 * 1000)).toBe(false);
  });

  it('exchanges a stored refresh_token for a fresh access_token without user interaction', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        access_token: 'ya29.fresh_access_token',
        expires_in: 3600,
        scope: 'openid email',
      }),
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const res = await refreshGoogleAccessToken({
        clientId: '999-demo.apps.googleusercontent.com',
        clientSecret: 'GOCSPX-demoSecret123',
        refreshToken: '1//0g_saved_refresh_token',
      });
      expect(res.success).toBe(true);
      expect(res.accessToken).toBe('ya29.fresh_access_token');
      expect(res.refreshToken).toBe('1//0g_saved_refresh_token');
      expect(res.tokenExpiresAt).toBeGreaterThan(Date.now() + 3000 * 1000);
      expect(fetchMock).toHaveBeenCalledWith(
        'https://oauth2.googleapis.com/token',
        expect.objectContaining({ method: 'POST' })
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('Legacy Seed Placeholder Cleanup', () => {
  it('removes all legacy demo projects and placeholder items while preserving real user tasks', () => {
    const legacyState = createInitialWorkspaceState();
    const userTask = {
      ...legacyState.tasks[0],
      id: 'task-1796598000000',
      projectId: 'proj-product-2026',
      folderId: 'folder-specs-sync',
      taskListId: 'list-main-product',
      title: 'My real user task',
      tagIds: ['tag-urgent', 'tag-custom-1'],
    };
    const userProject = {
      ...legacyState.projects[0],
      id: 'proj-1796598000001',
      name: 'My Real Project',
    };
    legacyState.tasks.push(userTask);
    legacyState.projects.push(userProject);

    const { cleaned, changed } = stripLegacySeedPlaceholders(legacyState);
    expect(changed).toBe(true);
    expect(cleaned.projects.map((p) => p.id)).toEqual(['proj-1796598000001']);
    expect(cleaned.subfolders).toHaveLength(0);
    expect(cleaned.pages).toHaveLength(0);
    expect(cleaned.files).toHaveLength(0);
    expect(cleaned.canvases).toHaveLength(0);
    expect(cleaned.meetings).toHaveLength(0);
    expect(cleaned.conversations).toHaveLength(0);
    expect(cleaned.routines).toHaveLength(0);
    expect(cleaned.tasks).toHaveLength(1);
    expect(cleaned.tasks[0].id).toBe('task-1796598000000');
    expect(cleaned.tasks[0].projectId).toBe('');
    expect(cleaned.tasks[0].folderId).toBeNull();
    expect(cleaned.tasks[0].tagIds).toEqual(['tag-custom-1']);
  });
});

describe('Cross-Device Soft-Delete & Restore Conflict Resolution', () => {
  const makePage = (overrides: Partial<PageDocument> = {}): PageDocument => ({
    id: 'page-sync-1',
    projectId: 'proj-1',
    folderId: null,
    title: 'Meeting Notes',
    icon: '📄',
    blocks: [
      {
        id: 'blk-1',
        type: 'paragraph',
        content: 'Initial notes',
        updatedAt: '2026-12-15T10:00:00.000Z',
      },
    ],
    versionHistory: [],
    isDeleted: false,
    createdAt: '2026-12-15T10:00:00.000Z',
    updatedAt: '2026-12-15T10:00:00.000Z',
    ...overrides,
  });

  const makeTask = (overrides: Partial<Task> = {}): Task => ({
    id: 'task-sync-1',
    projectId: 'proj-1',
    folderId: null,
    taskListId: 'list-1',
    title: 'Buy milk',
    description: '',
    completed: false,
    priority: 'medium',
    recurrence: { frequency: 'none' },
    tagIds: [],
    attachmentFileIds: [],
    sourceType: 'user',
    isDeleted: false,
    createdAt: '2026-12-15T10:00:00.000Z',
    updatedAt: '2026-12-15T10:00:00.000Z',
    ...overrides,
  });

  it('propagates a newer remote soft-delete of a page to a local device without bumping updatedAt', () => {
    const localPage = makePage({
      isDeleted: false,
      updatedAt: '2026-12-15T10:00:00.000Z',
    });
    const remoteDeleted = makePage({
      isDeleted: true,
      deletedAt: '2026-12-15T12:00:00.000Z',
      updatedAt: '2026-12-15T12:00:00.000Z',
    });

    const merged = resolvePageConflict(localPage, remoteDeleted);
    expect(merged.isDeleted).toBe(true);
    expect(merged.deletedAt).toBe('2026-12-15T12:00:00.000Z');
    expect(merged.updatedAt).toBe('2026-12-15T12:00:00.000Z');
  });

  it('preserves a newer local soft-delete against an older remote non-deleted page', () => {
    const localDeleted = makePage({
      isDeleted: true,
      deletedAt: '2026-12-15T14:00:00.000Z',
      updatedAt: '2026-12-15T14:00:00.000Z',
    });
    const remoteOlder = makePage({
      isDeleted: false,
      updatedAt: '2026-12-15T10:00:00.000Z',
    });

    const merged = resolvePageConflict(localDeleted, remoteOlder);
    expect(merged.isDeleted).toBe(true);
    expect(merged.deletedAt).toBe('2026-12-15T14:00:00.000Z');
    expect(merged.updatedAt).toBe('2026-12-15T14:00:00.000Z');
  });

  it('propagates a newer remote restore and location move for a page', () => {
    const localDeleted = makePage({
      isDeleted: true,
      deletedAt: '2026-12-15T12:00:00.000Z',
      updatedAt: '2026-12-15T12:00:00.000Z',
    });
    const remoteRestored = makePage({
      isDeleted: false,
      deletedAt: undefined,
      projectId: 'proj-2',
      folderId: 'folder-9',
      title: 'Restored Notes',
      updatedAt: '2026-12-15T15:00:00.000Z',
    });

    const merged = resolvePageConflict(localDeleted, remoteRestored);
    expect(merged.isDeleted).toBe(false);
    expect(merged.deletedAt).toBeUndefined();
    expect(merged.projectId).toBe('proj-2');
    expect(merged.folderId).toBe('folder-9');
    expect(merged.title).toBe('Restored Notes');
    expect(merged.updatedAt).toBe('2026-12-15T15:00:00.000Z');
  });

  it('propagates remote soft-delete and restore for tasks via resolveTaskConflict', () => {
    const localTask = makeTask({
      isDeleted: false,
      updatedAt: '2026-12-15T10:00:00.000Z',
    });
    const remoteDeleted = makeTask({
      isDeleted: true,
      deletedAt: '2026-12-15T12:00:00.000Z',
      updatedAt: '2026-12-15T12:00:00.000Z',
      fieldUpdatedAt: {
        isDeleted: '2026-12-15T12:00:00.000Z',
        deletedAt: '2026-12-15T12:00:00.000Z',
      },
    });

    const deletedMerged = resolveTaskConflict(localTask, remoteDeleted);
    expect(deletedMerged.isDeleted).toBe(true);
    expect(deletedMerged.deletedAt).toBe('2026-12-15T12:00:00.000Z');
    expect(deletedMerged.updatedAt).toBe('2026-12-15T12:00:00.000Z');

    const remoteRestored = makeTask({
      isDeleted: false,
      deletedAt: undefined,
      updatedAt: '2026-12-15T13:00:00.000Z',
      fieldUpdatedAt: {
        isDeleted: '2026-12-15T13:00:00.000Z',
        deletedAt: '2026-12-15T13:00:00.000Z',
      },
    });

    const restoredMerged = resolveTaskConflict(deletedMerged, remoteRestored);
    expect(restoredMerged.isDeleted).toBe(false);
    expect(restoredMerged.deletedAt).toBeUndefined();
    expect(restoredMerged.updatedAt).toBe('2026-12-15T13:00:00.000Z');
  });
});
