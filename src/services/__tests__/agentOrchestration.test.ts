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
import { AgentMessage } from '../../types/domain';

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
    moveItem: vi.fn(() => true),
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
});
