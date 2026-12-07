import { describe, it, expect, vi } from 'vitest';
import { createInitialWorkspaceState } from '../seedData';
import { buildMinimalSystemContext } from '../aiAgentService';
import {
  AgentToolExecutors,
  ToolExecutionContext,
  executeAgentToolWithGuardrails,
} from '../agentTools';
import {
  RECENT_MESSAGE_WINDOW,
  buildConversationWindow,
} from '../agentMemoryService';
import {
  MAX_PAGE_AUTOSAVES,
  appendPageSaveSnapshot,
  getDaysRemainingInEmailTrash,
  purgeExpiredTrashedEmails,
} from '../syncEngine';
import { AgentMessage, PageVersionSnapshot, TrashedGmailMessage } from '../../types/domain';

function createMockToolContext() {
  const state = createInitialWorkspaceState();
  state.agentMemories = [
    {
      id: 'mem-1',
      content: 'Always schedule Deep Work in Grape color (colorId 3)',
      category: 'preference',
      source: 'user',
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T10:00:00Z',
    },
  ];

  const { allowedProjectIds, excludedProjectIds, defaultProjectId } =
    buildMinimalSystemContext(state, null, state.agentMemories);

  const executors: AgentToolExecutors = {
    createTask: vi.fn((input) => ({
      id: 'task-created-1',
      projectId: input.projectId,
      folderId: null,
      taskListId: 'list-default',
      title: input.title,
      description: input.description || '',
      completed: false,
      priority: input.priority || 'medium',
      dueDate: input.dueDate,
      dueTime: input.dueTime,
      recurrence: { frequency: 'none' as const },
      sourceType: 'agent' as const,
      tagIds: [],
      attachmentFileIds: [],
      syncToGoogleCalendar: false,
      isDeleted: false,
      createdAt: '2026-12-02T10:00:00Z',
      updatedAt: '2026-12-02T10:00:00Z',
    })),
    editTask: vi.fn(() => null),
    createPage: vi.fn((input) => ({
      id: 'page-created-1',
      projectId: input.projectId,
      folderId: input.folderId ?? null,
      title: input.title,
      icon: '✨',
      blocks: [],
      versionHistory: [],
      isDeleted: false,
      createdAt: '2026-12-02T10:00:00Z',
      updatedAt: '2026-12-02T10:00:00Z',
    })),
    renameFile: vi.fn(() => null),
    createEvent: vi.fn(async (input) => ({
      success: true,
      event: {
        id: 'evt-created-1',
        title: input.title,
        startIso: `${input.date}T${input.startTime}:00`,
        endIso: `${input.date}T${input.endTime || '11:00'}:00`,
        allDay: false,
        color: '#3f51b5',
        source: 'google_calendar' as const,
      },
    })),
    editEvent: vi.fn(async () => ({ success: true })),
    saveMemory: vi.fn((input) => ({
      id: 'mem-new',
      content: input.content,
      category: input.category,
      source: 'agent' as const,
      createdAt: '2026-12-02T10:00:00Z',
      updatedAt: '2026-12-02T10:00:00Z',
    })),
    removeMemory: vi.fn(() => true),
    createFolder: vi.fn((input) => ({
      id: 'sf-created-1',
      projectId: input.projectId,
      parentId: input.parentId ?? null,
      name: input.name,
      icon: input.icon || '📁',
      order: 0,
      isDeleted: false,
      createdAt: '2026-12-02T10:00:00Z',
      updatedAt: '2026-12-02T10:00:00Z',
    })),
    createCanvas: vi.fn((input) => ({
      id: 'canvas-created-1',
      projectId: input.projectId,
      folderId: input.folderId ?? null,
      title: input.title,
      nodes: input.nodes,
      connectors: input.connectors,
      versionHistory: [],
      viewport: { x: 40, y: 40, zoom: 1 },
      isDeleted: false,
      createdAt: '2026-12-02T10:00:00Z',
      updatedAt: '2026-12-02T10:00:00Z',
    })),
    moveItem: vi.fn(() => true),
    deleteEmail: vi.fn(() => true),
  };

  let recordedPlan: string[] = [];
  let recordedDeletion: AgentMessage['deletionSuggestion'] | undefined;

  const ctx: ToolExecutionContext = {
    state,
    allowedProjectIds,
    excludedProjectIds,
    defaultProjectId,
    executors,
    citations: [],
    createdItems: [],
    editProposals: [],
    seenToolSignatures: new Set<string>(),
    onPlanCreated: (steps) => {
      recordedPlan = steps;
    },
    setDeletionSuggestion: (s) => {
      recordedDeletion = s;
    },
  };

  return {
    ctx,
    getRecordedPlan: () => recordedPlan,
    getRecordedDeletion: () => recordedDeletion,
  };
}

describe('Tool-First System Context & Dual-Layer Memory', () => {
  it('builds a compact system prompt with project directory and memories without raw task/email dumps', () => {
    const { ctx } = createMockToolContext();
    const { contextText, allowedProjectIds, excludedProjectIds } = buildMinimalSystemContext(
      ctx.state,
      null,
      ctx.state.agentMemories,
      '- Earlier user discussed Q1 roadmap'
    );

    expect(contextText.length).toBeLessThan(3500);
    expect(contextText).toContain('=== ALLOWED PROJECTS ===');
    expect(contextText).toContain('Always schedule Deep Work in Grape color');
    expect(contextText).toContain('=== EARLIER CONVERSATION SUMMARY ===');
    expect(allowedProjectIds.size).toBeGreaterThan(0);
    expect(excludedProjectIds.size).toBeGreaterThan(0);

    // Raw task titles from seed data should NOT be dumped into the minimal system prompt
    const sampleTask = ctx.state.tasks[0];
    if (sampleTask) {
      expect(contextText).not.toContain(`id: ${sampleTask.id}`);
    }
  });

  it('bounds conversation window to RECENT_MESSAGE_WINDOW and preserves rollingSummary', () => {
    const messages: AgentMessage[] = Array.from({ length: 14 }, (_, i) => ({
      id: `m-${i}`,
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `Turn ${i}`,
      timestamp: '2026-12-02T10:00:00Z',
    }));

    const windowRes = buildConversationWindow({
      messages,
      rollingSummary: 'Summary of turns 0..5',
      summarizedUpToIndex: 6,
    });

    expect(windowRes.rollingSummary).toBe('Summary of turns 0..5');
    expect(windowRes.recentMessages).toHaveLength(RECENT_MESSAGE_WINDOW);
    expect(windowRes.recentMessages[0].id).toBe(`m-${14 - RECENT_MESSAGE_WINDOW}`);
    expect(windowRes.recentMessages[RECENT_MESSAGE_WINDOW - 1].id).toBe('m-13');
  });
});

describe('Deterministic Guardrails & Tool Interceptor', () => {
  it('blocks access to excluded projects across read and list tools', async () => {
    const { ctx } = createMockToolContext();
    const excludedId = Array.from(ctx.excludedProjectIds)[0];
    expect(excludedId).toBeDefined();

    const outcome = await executeAgentToolWithGuardrails(
      'list_tasks',
      { projectId: excludedId },
      ctx
    );

    expect(outcome.ok).toBe(false);
    expect(outcome.status).toBe('blocked');
    expect(outcome.phase).toBe('guardrail');
    expect(String(outcome.result.error)).toContain('Excluded from AI Agent');
  });

  it('validates malformed dates and times and returns a self-correction recoveryHint', async () => {
    const { ctx } = createMockToolContext();

    const badDate = await executeAgentToolWithGuardrails(
      'create_event',
      { title: 'Sync', date: '12/05/2026', startTime: '14:00' },
      ctx
    );
    expect(badDate.ok).toBe(false);
    expect(badDate.phase).toBe('reflect');
    expect(badDate.result.recoveryHint).toBeDefined();

    const badTime = await executeAgentToolWithGuardrails(
      'create_event',
      { title: 'Sync', date: '2026-12-05', startTime: '2:00 PM' },
      ctx
    );
    expect(badTime.ok).toBe(false);
    expect(badTime.phase).toBe('reflect');
    expect(badTime.result.recoveryHint).toBeDefined();
  });

  it('enforces Diff-Review Guardrail on propose_page_edit without mutating state.pages directly', async () => {
    const { ctx } = createMockToolContext();
    const targetPage = ctx.state.pages.find(
      (p) => !p.isDeleted && ctx.allowedProjectIds.has(p.projectId)
    )!;
    const originalFirstBlockText = targetPage.blocks[0].content;

    // 1. Hallucinated blockId triggers reflection recoveryHint
    const badBlock = await executeAgentToolWithGuardrails(
      'propose_page_edit',
      {
        pageId: targetPage.id,
        summaryOfChanges: 'Update intro',
        operations: [
          { action: 'update_block', blockId: 'non-existent-block', content: 'Updated' },
        ],
      },
      ctx
    );
    expect(badBlock.ok).toBe(false);
    expect(badBlock.phase).toBe('reflect');
    expect(String(badBlock.result.recoveryHint)).toContain(targetPage.blocks[0].id);

    // 2. Valid blockId creates a pending AgentEditProposal without mutating targetPage
    const goodProposal = await executeAgentToolWithGuardrails(
      'propose_page_edit',
      {
        pageId: targetPage.id,
        summaryOfChanges: 'Refine architecture intro and append checklist item',
        operations: [
          {
            action: 'update_block',
            blockId: targetPage.blocks[0].id,
            content: 'Refined Heading Title',
          },
          {
            action: 'add_block',
            blockType: 'todo',
            content: 'Verify guardrail tests',
          },
        ],
      },
      ctx
    );

    expect(goodProposal.ok).toBe(true);
    expect(goodProposal.phase).toBe('guardrail');
    expect(ctx.editProposals).toHaveLength(1);
    expect(ctx.editProposals[0].status).toBe('pending');
    expect(ctx.editProposals[0].blockChanges).toHaveLength(2);
    expect(ctx.editProposals[0].blockChanges[0].beforeText).toBe(originalFirstBlockText);
    expect(ctx.editProposals[0].blockChanges[0].afterText).toBe('Refined Heading Title');
    // Original page in state remains untouched until user clicks Accept in DiffReviewCard!
    expect(targetPage.blocks[0].content).toBe(originalFirstBlockText);
  });

  it('blocks duplicate identical tool calls within the same turn via loop protection', async () => {
    const { ctx } = createMockToolContext();

    const first = await executeAgentToolWithGuardrails('list_tasks', { status: 'open' }, ctx);
    expect(first.ok).toBe(true);

    const duplicate = await executeAgentToolWithGuardrails('list_tasks', { status: 'open' }, ctx);
    expect(duplicate.ok).toBe(false);
    expect(duplicate.status).toBe('blocked');
    expect(String(duplicate.result.error)).toContain('Duplicate tool call');
  });

  it('enforces Gmail allowlist on list_emails and read_email and supports plan & memory tools', async () => {
    const { ctx, getRecordedPlan } = createMockToolContext();

    // Add a non-allowlisted email and verify it is blocked
    ctx.state.gmailMessages.push({
      id: 'blocked-spam-email',
      threadId: 'th-spam',
      subject: 'Secret Blocked Promo',
      fromName: 'Spammer',
      fromEmail: 'spammer@unknown-domain.example',
      snippet: 'Should never be visible to agent',
      bodyText: 'Hidden body',
      labels: ['PROMOTIONS'],
      receivedAt: '2026-12-02T08:00:00Z',
      gmailWebUrl: 'https://mail.google.com/mail/u/0/#inbox/blocked-spam-email',
    });

    const listEmailsOutcome = await executeAgentToolWithGuardrails('list_emails', {}, ctx);
    expect(listEmailsOutcome.ok).toBe(true);
    const listedEmails = (listEmailsOutcome.result.emails as Array<{ id: string }>) || [];
    expect(listedEmails.some((e) => e.id === 'blocked-spam-email')).toBe(false);

    const readBlockedOutcome = await executeAgentToolWithGuardrails(
      'read_email',
      { emailId: 'blocked-spam-email' },
      ctx
    );
    expect(readBlockedOutcome.ok).toBe(false);
    expect(readBlockedOutcome.status).toBe('blocked');

    // Plan tool records checklist
    const planOutcome = await executeAgentToolWithGuardrails(
      'create_plan',
      { goal: 'Weekly review', steps: ['List open tasks', 'Check calendar events'] },
      ctx
    );
    expect(planOutcome.ok).toBe(true);
    expect(getRecordedPlan()).toEqual(['List open tasks', 'Check calendar events']);

    // Memory tool saves fact
    const memOutcome = await executeAgentToolWithGuardrails(
      'save_memory',
      { content: 'Prefer morning standups at 09:00', category: 'workflow' },
      ctx
    );
    expect(memOutcome.ok).toBe(true);
    expect(ctx.executors.saveMemory).toHaveBeenCalledWith({
      content: 'Prefer morning standups at 09:00',
      category: 'workflow',
    });
  });

  it('lists allowed projects, folders, email senders/labels, task lists, memories, and supports folder/move organization', async () => {
    const { ctx } = createMockToolContext();
    const excludedId = Array.from(ctx.excludedProjectIds)[0];
    const allowedId = Array.from(ctx.allowedProjectIds)[0];

    // list_projects excludes privacy-locked projects
    const projectsRes = await executeAgentToolWithGuardrails('list_projects', {}, ctx);
    expect(projectsRes.ok).toBe(true);
    const listedProjects = projectsRes.result.projects as Array<{ id: string }>;
    expect(listedProjects.some((p) => p.id === allowedId)).toBe(true);
    expect(listedProjects.some((p) => p.id === excludedId)).toBe(false);

    // list_folders lists allowed folders and blocks excluded projects
    const foldersRes = await executeAgentToolWithGuardrails('list_folders', {}, ctx);
    expect(foldersRes.ok).toBe(true);
    const blockedFoldersRes = await executeAgentToolWithGuardrails(
      'list_folders',
      { projectId: excludedId },
      ctx
    );
    expect(blockedFoldersRes.ok).toBe(false);
    expect(blockedFoldersRes.status).toBe('blocked');

    // list_allowed_email_senders & list_allowed_email_labels
    const sendersRes = await executeAgentToolWithGuardrails('list_allowed_email_senders', {}, ctx);
    expect(sendersRes.ok).toBe(true);
    expect(Array.isArray(sendersRes.result.configuredAllowedSenders)).toBe(true);

    const labelsRes = await executeAgentToolWithGuardrails('list_allowed_email_labels', {}, ctx);
    expect(labelsRes.ok).toBe(true);
    expect(Array.isArray(labelsRes.result.configuredAllowedLabels)).toBe(true);

    // list_task_lists_and_tags & list_memories
    const listsTagsRes = await executeAgentToolWithGuardrails('list_task_lists_and_tags', {}, ctx);
    expect(listsTagsRes.ok).toBe(true);
    const memoriesRes = await executeAgentToolWithGuardrails('list_memories', {}, ctx);
    expect(memoriesRes.ok).toBe(true);
    expect(memoriesRes.result.count).toBe(1);

    // create_folder works in allowed project
    const createFolderRes = await executeAgentToolWithGuardrails(
      'create_folder',
      { projectId: allowedId, name: 'Specs' },
      ctx
    );
    expect(createFolderRes.ok).toBe(true);
    expect(ctx.executors.createFolder).toHaveBeenCalledWith({
      projectId: allowedId,
      parentId: null,
      name: 'Specs',
      icon: undefined,
    });

    // move_item blocks moving into an excluded project and succeeds for allowed project
    const samplePage = ctx.state.pages.find(
      (p) => !p.isDeleted && ctx.allowedProjectIds.has(p.projectId)
    )!;
    const blockedMove = await executeAgentToolWithGuardrails(
      'move_item',
      { itemType: 'page', itemId: samplePage.id, targetProjectId: excludedId },
      ctx
    );
    expect(blockedMove.ok).toBe(false);
    expect(blockedMove.status).toBe('blocked');

    const okMove = await executeAgentToolWithGuardrails(
      'move_item',
      { itemType: 'page', itemId: samplePage.id, targetProjectId: allowedId },
      ctx
    );
    expect(okMove.ok).toBe(true);
    expect(ctx.executors.moveItem).toHaveBeenCalledWith({
      itemType: 'page',
      itemId: samplePage.id,
      targetProjectId: allowedId,
      targetFolderId: null,
    });
  });

  it('creates and lists standalone ("No Project") tasks when projectId is omitted or "none"', async () => {
    const { ctx } = createMockToolContext();

    const createRes = await executeAgentToolWithGuardrails(
      'create_task',
      { title: 'Buy groceries', priority: 'low' },
      ctx
    );
    expect(createRes.ok).toBe(true);
    expect(createRes.result.projectId).toBe('none');
    expect(ctx.executors.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: '',
        title: 'Buy groceries',
      })
    );

    // Add a standalone task into state and verify list_tasks({ projectId: 'none' }) finds it
    ctx.state.tasks.unshift({
      id: 'task-standalone-1',
      projectId: '',
      folderId: null,
      taskListId: 'list-main-product',
      title: 'Standalone Errand',
      description: '',
      completed: false,
      priority: 'low',
      recurrence: { frequency: 'none' },
      sourceType: 'agent',
      tagIds: [],
      attachmentFileIds: [],
      syncToGoogleCalendar: false,
      isDeleted: false,
      createdAt: '2026-12-03T10:00:00Z',
      updatedAt: '2026-12-03T10:00:00Z',
    });

    const listNoneRes = await executeAgentToolWithGuardrails(
      'list_tasks',
      { projectId: 'none', status: 'open' },
      ctx
    );
    expect(listNoneRes.ok).toBe(true);
    const listed = listNoneRes.result.tasks as Array<{ id: string; projectId: string }>;
    expect(listed.some((t) => t.id === 'task-standalone-1' && t.projectId === 'none')).toBe(true);
    expect(listed.every((t) => t.projectId === 'none')).toBe(true);
  });

  it('supports delete_block, afterBlockId insertion, and newTitle in propose_page_edit', async () => {
    const { ctx } = createMockToolContext();
    const targetPage = ctx.state.pages.find(
      (p) => !p.isDeleted && ctx.allowedProjectIds.has(p.projectId) && p.blocks.length >= 2
    )!;
    const firstId = targetPage.blocks[0].id;
    const secondId = targetPage.blocks[1].id;

    const res = await executeAgentToolWithGuardrails(
      'propose_page_edit',
      {
        pageId: targetPage.id,
        newTitle: 'Updated Page Title',
        summaryOfChanges: 'Rename page, insert summary block, and remove outdated block',
        operations: [
          {
            action: 'add_block',
            afterBlockId: firstId,
            blockType: 'callout',
            content: 'Inserted right after block 1',
          },
          {
            action: 'delete_block',
            blockId: secondId,
          },
        ],
      },
      ctx
    );

    expect(res.ok).toBe(true);
    expect(ctx.editProposals).toHaveLength(1);
    const prop = ctx.editProposals[0];
    expect(prop.proposedTitle).toBe('Updated Page Title');
    expect(prop.previousTitle).toBe(targetPage.title);
    expect(prop.blockChanges[0].changeType).toBe('added');
    expect(prop.blockChanges[0].insertAfterBlockId).toBe(firstId);
    expect(prop.blockChanges[1].changeType).toBe('deleted');
    expect(prop.blockChanges[1].blockId).toBe(secondId);
  });

  it('routes create_canvas and create_page through Review Changes proposals, auto-chains omitted flowchart arrows, and allows same-turn read/edit on pending proposals', async () => {
    const { ctx } = createMockToolContext();
    const allowedId = Array.from(ctx.allowedProjectIds)[0];

    // 1. create_canvas emits a pending Review Changes proposal (isNewFile: true) without mutating state.canvases
    const createRes = await executeAgentToolWithGuardrails(
      'create_canvas',
      {
        title: 'API Flow',
        projectId: allowedId,
        layout: 'flowchart_lr',
        nodes: [
          { id: 'client', type: 'rounded_rect', text: 'Web Client', colorTheme: 'sky' },
          { id: 'api', type: 'rounded_rect', text: 'API Gateway', colorTheme: 'indigo' },
          { id: 'db', type: 'circle', text: 'Firestore', colorTheme: 'emerald' },
        ],
        connectors: [
          { fromNodeId: 'client', toNodeId: 'api', label: 'HTTPS' },
          { fromNodeId: 'api', toNodeId: 'db', label: 'Read/Write' },
        ],
      },
      ctx
    );
    expect(createRes.ok).toBe(true);
    expect(createRes.phase).toBe('guardrail');
    expect(createRes.result.nodesCount).toBe(3);
    expect(createRes.result.connectorsCount).toBe(2);
    expect(ctx.executors.createCanvas).not.toHaveBeenCalled();
    expect(ctx.editProposals).toHaveLength(1);
    const createdCanvasProposal = ctx.editProposals[0];
    expect(createdCanvasProposal.isNewFile).toBe(true);
    expect(createdCanvasProposal.targetType).toBe('canvas');
    expect(createdCanvasProposal.beforeCanvasState?.nodes).toHaveLength(0);
    expect(createdCanvasProposal.afterCanvasState?.nodes).toHaveLength(3);
    expect(createdCanvasProposal.afterCanvasState?.connectors).toHaveLength(2);

    // 2. read_canvas on the newly proposed canvasId in the same turn succeeds (no "Canvas not found")
    const pendingCanvasId = String(createRes.result.canvasId);
    const readPendingRes = await executeAgentToolWithGuardrails(
      'read_canvas',
      { canvasId: pendingCanvasId },
      ctx
    );
    expect(readPendingRes.ok).toBe(true);
    expect((readPendingRes.result.nodes as any[]).length).toBe(3);
    expect((readPendingRes.result.connectors as any[]).length).toBe(2);

    // 3. propose_canvas_edit on that pending canvasId updates the proposal in place (no duplicate proposal)
    const refinePendingRes = await executeAgentToolWithGuardrails(
      'propose_canvas_edit',
      {
        canvasId: pendingCanvasId,
        summaryOfChanges: 'Add CDN node before Web Client',
        operations: [
          { action: 'add_node', nodeId: 'cdn', type: 'rounded_rect', text: 'Cloud CDN' },
          { action: 'add_connector', fromNodeId: 'cdn', toNodeId: 'Web Client', label: 'Edge' },
        ],
      },
      ctx
    );
    expect(refinePendingRes.ok).toBe(true);
    expect(ctx.editProposals).toHaveLength(1);
    expect(ctx.editProposals[0].afterCanvasState?.nodes).toHaveLength(4);
    expect(ctx.editProposals[0].afterCanvasState?.connectors).toHaveLength(3);

    // 4. create_canvas auto-chains consecutive arrows when connectors are omitted on a flowchart
    const autoChainRes = await executeAgentToolWithGuardrails(
      'create_canvas',
      {
        title: 'GCC Compilation',
        projectId: allowedId,
        layout: 'flowchart_lr',
        nodes: [
          { text: 'source.c' },
          { text: 'Preprocessor (cpp)' },
          { text: 'Compiler (cc1)' },
          { text: 'Linker (ld)' },
        ],
      },
      ctx
    );
    expect(autoChainRes.ok).toBe(true);
    expect(autoChainRes.result.nodesCount).toBe(4);
    expect(autoChainRes.result.connectorsCount).toBe(3);

    // 5. create_page emits a pending Review Changes proposal (isNewFile: true) and read_page reads it
    const createPageRes = await executeAgentToolWithGuardrails(
      'create_page',
      {
        title: 'GCC Notes',
        projectId: allowedId,
        blocks: [
          { type: 'heading1', content: 'GCC Compilation Stages' },
          { type: 'paragraph', content: 'Preprocess -> Compile -> Assemble -> Link' },
        ],
      },
      ctx
    );
    expect(createPageRes.ok).toBe(true);
    expect(createPageRes.phase).toBe('guardrail');
    expect(ctx.executors.createPage).not.toHaveBeenCalled();
    const pendingPageId = String(createPageRes.result.pageId);
    const readPendingPage = await executeAgentToolWithGuardrails(
      'read_page',
      { pageId: pendingPageId },
      ctx
    );
    expect(readPendingPage.ok).toBe(true);
    expect((readPendingPage.result.blocks as any[]).length).toBe(2);

    // 6. Existing canvas: read_canvas + propose_canvas_edit creates visual Before/After proposal without mutating state.canvases
    const existingCanvas = ctx.state.canvases.find(
      (c) => !c.isDeleted && ctx.allowedProjectIds.has(c.projectId)
    )!;
    const originalNodeCount = existingCanvas.nodes.length;
    const readRes = await executeAgentToolWithGuardrails(
      'read_canvas',
      { canvasId: existingCanvas.id },
      ctx
    );
    expect(readRes.ok).toBe(true);
    expect((readRes.result.nodes as any[]).length).toBe(originalNodeCount);

    const firstNodeId = existingCanvas.nodes[0].id;
    const editRes = await executeAgentToolWithGuardrails(
      'propose_canvas_edit',
      {
        canvasId: existingCanvas.id,
        summaryOfChanges: 'Add cache node and link from first node',
        operations: [
          { action: 'add_node', nodeId: 'cache', type: 'sticky_note', text: 'Redis Cache', nearNodeId: firstNodeId },
          { action: 'add_connector', fromNodeId: firstNodeId, toNodeId: 'cache', label: 'Cache Lookup' },
        ],
      },
      ctx
    );
    expect(editRes.ok).toBe(true);
    expect(editRes.phase).toBe('guardrail');
    const existingEditProp = ctx.editProposals.find((p) => p.targetId === existingCanvas.id)!;
    expect(existingEditProp).toBeDefined();
    expect(existingEditProp.isNewFile).toBeUndefined();
    expect(existingEditProp.targetType).toBe('canvas');
    expect(existingEditProp.beforeCanvasState?.nodes).toHaveLength(originalNodeCount);
    expect(existingEditProp.afterCanvasState?.nodes).toHaveLength(originalNodeCount + 1);
    expect(existingEditProp.canvasChangeSummary).toHaveLength(2);
    // Original canvas in state stays untouched until user approves!
    expect(existingCanvas.nodes).toHaveLength(originalNodeCount);
  });

  it('moves allowlisted emails to 30-day Email Trash via delete_email while blocking non-allowlisted emails', async () => {
    const { ctx } = createMockToolContext();

    // Blocked promotional email cannot be deleted by the agent
    const blockedRes = await executeAgentToolWithGuardrails(
      'delete_email',
      { emailId: 'gmail-msg-blocked-demo' },
      ctx
    );
    expect(blockedRes.ok).toBe(false);
    expect(blockedRes.status).toBe('blocked');
    expect(ctx.executors.deleteEmail).not.toHaveBeenCalled();

    // Allowlisted email succeeds and disappears from same-turn list_emails
    const listBefore = await executeAgentToolWithGuardrails('list_emails', {}, ctx);
    const allowedBefore = listBefore.result.emails as Array<{ id: string; subject: string }>;
    expect(allowedBefore.length).toBeGreaterThanOrEqual(2);
    const targetEmail = allowedBefore[0];

    const delRes = await executeAgentToolWithGuardrails(
      'delete_email',
      { emailId: targetEmail.id, reason: 'Already converted to task' },
      ctx
    );
    expect(delRes.ok).toBe(true);
    expect(delRes.result.trashedCount).toBe(1);
    expect(ctx.executors.deleteEmail).toHaveBeenCalledWith(targetEmail.id);
    expect(ctx.createdItems.some((c) => c.type === 'email' && c.id === targetEmail.id && c.action === 'trashed')).toBe(true);

    const listAfter = await executeAgentToolWithGuardrails('list_emails', { query: '' }, ctx);
    const allowedAfter = listAfter.result.emails as Array<{ id: string }>;
    expect(allowedAfter.some((e) => e.id === targetEmail.id)).toBe(false);
  });

  it('auto-purges trashed emails after 30 days while retaining recent ones with accurate day countdown', () => {
    const nowMs = new Date('2026-12-06T12:00:00Z').getTime();
    const baseEmail = createInitialWorkspaceState().gmailMessages[0];

    const trashed: TrashedGmailMessage[] = [
      {
        ...baseEmail,
        id: 'em-recent',
        trashedAt: new Date(nowMs - 5 * 24 * 60 * 60 * 1000).toISOString(), // 5 days ago
        trashedBy: 'user',
      },
      {
        ...baseEmail,
        id: 'em-expired',
        trashedAt: new Date(nowMs - 31 * 24 * 60 * 60 * 1000).toISOString(), // 31 days ago
        trashedBy: 'agent',
      },
    ];

    const { remaining, purgedCount } = purgeExpiredTrashedEmails(trashed, nowMs);
    expect(purgedCount).toBe(1);
    expect(remaining).toHaveLength(1);
    expect(remaining[0].id).toBe('em-recent');
    expect(getDaysRemainingInEmailTrash(remaining[0].trashedAt, nowMs)).toBe(25);
  });

  it('caps page autosaves at 5 (overwriting oldest) while preserving all manual and agent saves', () => {
    let history: PageVersionSnapshot[] = [];
    const makeSnap = (
      id: string,
      reason: PageVersionSnapshot['reason'],
      minute: number
    ): PageVersionSnapshot => ({
      id,
      pageId: 'page-1',
      timestamp: `2026-12-06T10:${String(minute).padStart(2, '0')}:00.000Z`,
      reason,
      summary: id,
      title: 'Test Page',
      blocks: [],
    });

    // Add 1 manual save, 1 agent save, and 7 autosaves
    history = appendPageSaveSnapshot(history, makeSnap('manual-1', 'manual_snapshot', 1));
    history = appendPageSaveSnapshot(history, makeSnap('auto-1', 'autosave', 2));
    history = appendPageSaveSnapshot(history, makeSnap('auto-2', 'autosave', 3));
    history = appendPageSaveSnapshot(history, makeSnap('agent-1', 'agent_edit', 4));
    history = appendPageSaveSnapshot(history, makeSnap('auto-3', 'autosave', 5));
    history = appendPageSaveSnapshot(history, makeSnap('auto-4', 'autosave', 6));
    history = appendPageSaveSnapshot(history, makeSnap('auto-5', 'autosave', 7));
    history = appendPageSaveSnapshot(history, makeSnap('auto-6', 'autosave', 8));
    history = appendPageSaveSnapshot(history, makeSnap('auto-7', 'autosave', 9));

    const autosaves = history.filter((s) => s.reason === 'autosave');
    expect(autosaves).toHaveLength(MAX_PAGE_AUTOSAVES);
    expect(autosaves.map((s) => s.id)).toEqual(['auto-7', 'auto-6', 'auto-5', 'auto-4', 'auto-3']);

    // Manual and agent saves are untouched
    expect(history.some((s) => s.id === 'manual-1')).toBe(true);
    expect(history.some((s) => s.id === 'agent-1')).toBe(true);
    expect(history).toHaveLength(7);
  });
});
