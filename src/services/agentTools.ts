/**
 * Tool-First Schemas & Deterministic Guardrail Interceptor for the Memory Hub AI Agent
 *
 * - Provides structured on-demand `list_*` and `read_*` tools so the system prompt stays tiny
 *   even when the workspace grows to thousands of items.
 * - Enforces strict privacy firewalls (`excludeFromAgent` projects and Gmail allowlist).
 * - Enforces Diff-Review Guardrail (`propose_page_edit` -> `AgentEditProposal` for `DiffReviewCard`).
 * - Enforces Non-Deletion Guardrail (`suggest_deletion` -> manual confirmation card).
 * - Validates arguments (ISO dates, 24h times, valid blockIds) and prevents duplicate tool loops.
 */

import {
  AgentDiffBlockChange,
  AgentEditProposal,
  AgentMemoryCategory,
  AgentMemoryItem,
  AgentMessage,
  AgentRunStep,
  AgentSourceCitation,
  BlockType,
  CalendarEvent,
  PageBlock,
  PageDocument,
  PriorityLevel,
  Subfolder,
  Task,
  WorkspaceFile,
  WorkspaceState,
} from '../types/domain';
import { isEmailAllowedByPolicy, searchWorkspace } from './searchEngine';

export interface AgentToolExecutors {
  createTask: (input: {
    projectId: string;
    title: string;
    description?: string;
    priority?: PriorityLevel;
    dueDate?: string;
    dueTime?: string;
  }) => Task;
  editTask: (
    taskId: string,
    patch: Partial<Pick<Task, 'title' | 'description' | 'priority' | 'dueDate' | 'dueTime' | 'completed'>>
  ) => Task | null;
  createPage: (input: {
    projectId: string;
    folderId?: string | null;
    title: string;
    blocks: Array<{ type: BlockType; content: string; checked?: boolean }>;
  }) => PageDocument;
  renameFile: (fileId: string, newName: string) => WorkspaceFile | null;
  createEvent: (input: {
    title: string;
    date: string;
    startTime: string;
    endTime?: string;
    colorId?: string;
    description?: string;
  }) => Promise<{ success: boolean; event?: CalendarEvent; error?: string }>;
  editEvent: (input: {
    eventId: string;
    title?: string;
    date?: string;
    startTime?: string;
    endTime?: string;
    colorId?: string;
    description?: string;
  }) => Promise<{ success: boolean; event?: CalendarEvent; error?: string }>;
  saveMemory: (input: { content: string; category: AgentMemoryCategory }) => AgentMemoryItem;
  removeMemory: (memoryId: string) => boolean;
  createFolder?: (input: {
    projectId: string;
    parentId?: string | null;
    name: string;
    icon?: string;
  }) => Subfolder;
  moveItem?: (input: {
    itemType: 'task' | 'page' | 'file' | 'canvas' | 'meeting' | 'subfolder';
    itemId: string;
    targetProjectId: string;
    targetFolderId: string | null;
  }) => boolean;
}

export interface ToolSchemaDef {
  name: string;
  description: string;
  phase: AgentRunStep['phase'];
  parallelSafe: boolean; // True for pure read/plan tools that can execute concurrently via Promise.all
  parameters: {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
  };
}

export const AGENT_TOOL_DEFINITIONS: ToolSchemaDef[] = [
  {
    name: 'create_plan',
    phase: 'plan',
    parallelSafe: true,
    description:
      'Use at the start of a multi-step request (e.g. combining multiple reads and writes) to publish a concise 2-5 step execution checklist to the user UI.',
    parameters: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: 'One-sentence goal of the multi-step plan.' },
        steps: {
          type: 'array',
          items: { type: 'string' },
          description: 'Ordered list of 2-5 short action steps.',
        },
      },
      required: ['goal', 'steps'],
    },
  },
  {
    name: 'list_projects',
    phase: 'tool_read',
    parallelSafe: true,
    description:
      'List all allowed workspace projects (excluding privacy-locked projects) along with their IDs, descriptions, and item counts.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'list_folders',
    phase: 'tool_read',
    parallelSafe: true,
    description:
      'List all subfolders across allowed projects, optionally filtered by projectId or parentId.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional allowed project ID filter.' },
        parentId: { type: 'string', description: 'Optional parent subfolder ID filter.' },
      },
    },
  },
  {
    name: 'list_allowed_email_senders',
    phase: 'tool_read',
    parallelSafe: true,
    description:
      'List all Gmail senders configured in the user allowlist plus unique senders currently present in allowlisted emails.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'list_allowed_email_labels',
    phase: 'tool_read',
    parallelSafe: true,
    description:
      'List all Gmail labels configured in the user allowlist plus message counts per label across allowlisted emails.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'list_task_lists_and_tags',
    phase: 'tool_read',
    parallelSafe: true,
    description:
      'List available task lists (in allowed projects) and workspace tags to understand how tasks are organized.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional allowed project ID filter for task lists.' },
      },
    },
  },
  {
    name: 'list_memories',
    phase: 'memory',
    parallelSafe: true,
    description:
      'List all saved persistent Agent Memories with their IDs, categories, and content.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'list_tasks',
    phase: 'tool_read',
    parallelSafe: true,
    description:
      'List and filter tasks in allowed projects by status (open/completed/all), priority, project, or due date range.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID filter.' },
        status: {
          type: 'string',
          enum: ['open', 'completed', 'all'],
          description: 'Defaults to "open".',
        },
        priority: {
          type: 'string',
          enum: ['high', 'medium', 'low', 'none'],
          description: 'Optional priority filter.',
        },
        dueFrom: { type: 'string', description: 'Optional start due date (YYYY-MM-DD).' },
        dueTo: { type: 'string', description: 'Optional end due date (YYYY-MM-DD).' },
        limit: { type: 'number', description: 'Max tasks to return (default 30, max 100).' },
      },
    },
  },
  {
    name: 'list_events',
    phase: 'tool_read',
    parallelSafe: true,
    description:
      'List calendar events within a date range (YYYY-MM-DD) or matching an optional search query.',
    parameters: {
      type: 'object',
      properties: {
        fromDate: {
          type: 'string',
          description: 'Start date in YYYY-MM-DD format (defaults to 7 days ago).',
        },
        toDate: {
          type: 'string',
          description: 'End date in YYYY-MM-DD format (defaults to 30 days ahead).',
        },
        query: { type: 'string', description: 'Optional keyword filter on event title/location.' },
        limit: { type: 'number', description: 'Max events to return (default 40).' },
      },
    },
  },
  {
    name: 'list_pages_and_files',
    phase: 'tool_read',
    parallelSafe: true,
    description:
      'List pages (documents), uploaded files (PDFs/images/docs), and canvases in allowed projects.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID filter.' },
        folderId: { type: 'string', description: 'Optional subfolder ID filter.' },
        itemType: {
          type: 'string',
          enum: ['page', 'file', 'canvas', 'all'],
          description: 'Defaults to "all".',
        },
        limit: { type: 'number', description: 'Max items per category (default 30).' },
      },
    },
  },
  {
    name: 'list_meetings',
    phase: 'tool_read',
    parallelSafe: true,
    description: 'List recorded meeting notes (titles, dates, short summaries) in allowed projects.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID filter.' },
        limit: { type: 'number', description: 'Max meetings to return (default 20).' },
      },
    },
  },
  {
    name: 'list_emails',
    phase: 'tool_read',
    parallelSafe: true,
    description:
      'List Gmail messages that pass the user allowlist (allowed labels & senders), optionally filtered by keyword, sender, or label.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional keyword in subject/body.' },
        from: { type: 'string', description: 'Optional sender name or email filter.' },
        label: { type: 'string', description: 'Optional Gmail label filter.' },
        limit: { type: 'number', description: 'Max emails to return (default 20).' },
      },
    },
  },
  {
    name: 'search_workspace',
    phase: 'tool_read',
    parallelSafe: true,
    description:
      'Keyword search across all allowed workspace items (pages, tasks, meetings, uploaded files, canvases, emails, and calendar events).',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search keywords or phrase (English or Hebrew).' },
        projectId: { type: 'string', description: 'Optional allowed project ID filter.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'read_page',
    phase: 'tool_read',
    parallelSafe: true,
    description:
      'Read the full block-by-block contents (including exact blockIds) of an allowed Page document. MUST be called before propose_page_edit.',
    parameters: {
      type: 'object',
      properties: {
        pageId: { type: 'string', description: 'ID of the page to read.' },
      },
      required: ['pageId'],
    },
  },
  {
    name: 'read_meeting',
    phase: 'tool_read',
    parallelSafe: true,
    description:
      'Read the full summary, key points, decisions, live notes, and transcript of an allowed meeting note.',
    parameters: {
      type: 'object',
      properties: {
        meetingId: { type: 'string', description: 'ID of the meeting note to read.' },
      },
      required: ['meetingId'],
    },
  },
  {
    name: 'read_file',
    phase: 'tool_read',
    parallelSafe: true,
    description:
      'Inspect an allowed uploaded file (PDF, image, or text document). Returns text content or attaches binary for direct multimodal reading.',
    parameters: {
      type: 'object',
      properties: {
        fileId: { type: 'string', description: 'ID of the uploaded file to read.' },
      },
      required: ['fileId'],
    },
  },
  {
    name: 'read_email',
    phase: 'tool_read',
    parallelSafe: true,
    description: 'Read the full body text of an allowlisted Gmail message.',
    parameters: {
      type: 'object',
      properties: {
        emailId: { type: 'string', description: 'ID of the allowed email to read.' },
      },
      required: ['emailId'],
    },
  },
  {
    name: 'create_task',
    phase: 'tool_write',
    parallelSafe: false,
    description: 'Create a new task immediately in an allowed project.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Clear task title.' },
        projectId: { type: 'string', description: 'Optional allowed project ID.' },
        description: { type: 'string', description: 'Optional detailed task description.' },
        priority: { type: 'string', enum: ['high', 'medium', 'low', 'none'] },
        dueDate: { type: 'string', description: 'Optional due date in YYYY-MM-DD format.' },
        dueTime: { type: 'string', description: 'Optional due time in HH:mm (24h) format.' },
      },
      required: ['title'],
    },
  },
  {
    name: 'edit_task',
    phase: 'tool_write',
    parallelSafe: false,
    description:
      'Update an existing task immediately (title, description, priority, dueDate, dueTime, or completed status).',
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'ID of the task to edit.' },
        title: { type: 'string' },
        description: { type: 'string' },
        priority: { type: 'string', enum: ['high', 'medium', 'low', 'none'] },
        dueDate: { type: 'string', description: 'YYYY-MM-DD format.' },
        dueTime: { type: 'string', description: 'HH:mm (24h) format.' },
        completed: { type: 'boolean' },
      },
      required: ['taskId'],
    },
  },
  {
    name: 'create_page',
    phase: 'tool_write',
    parallelSafe: false,
    description: 'Create a brand-new Page document immediately in an allowed project.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Title of the new page.' },
        projectId: { type: 'string', description: 'Optional allowed project ID.' },
        folderId: { type: 'string', description: 'Optional subfolder ID.' },
        blocks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              type: {
                type: 'string',
                enum: ['heading1', 'heading2', 'heading3', 'paragraph', 'bullet', 'numbered', 'todo', 'callout', 'code'],
              },
              content: { type: 'string' },
              checked: { type: 'boolean' },
            },
            required: ['type', 'content'],
          },
        },
      },
      required: ['title', 'blocks'],
    },
  },
  {
    name: 'propose_page_edit',
    phase: 'guardrail',
    parallelSafe: false,
    description:
      'Propose edits to an existing Page document. Per safety guardrails, existing pages are never overwritten silently: this creates an interactive Before/After Diff Review card for the user to approve. Always call read_page first to obtain valid blockIds.',
    parameters: {
      type: 'object',
      properties: {
        pageId: { type: 'string', description: 'ID of the existing page to edit.' },
        summaryOfChanges: {
          type: 'string',
          description: 'Concise 1-sentence summary of what is changing and why.',
        },
        operations: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['update_block', 'add_block'] },
              blockId: {
                type: 'string',
                description: 'Exact blockId from read_page (required when action is update_block).',
              },
              blockType: {
                type: 'string',
                enum: ['heading1', 'heading2', 'heading3', 'paragraph', 'bullet', 'numbered', 'todo', 'callout', 'code'],
              },
              content: { type: 'string', description: 'Proposed new content for this block.' },
            },
            required: ['action', 'content'],
          },
        },
      },
      required: ['pageId', 'summaryOfChanges', 'operations'],
    },
  },
  {
    name: 'rename_file',
    phase: 'tool_write',
    parallelSafe: false,
    description: 'Rename an uploaded file (PDF, image, or document) in the workspace and Google Drive.',
    parameters: {
      type: 'object',
      properties: {
        fileId: { type: 'string', description: 'ID of the uploaded file.' },
        newName: { type: 'string', description: 'New filename including extension.' },
      },
      required: ['fileId', 'newName'],
    },
  },
  {
    name: 'create_event',
    phase: 'tool_write',
    parallelSafe: false,
    description:
      'Create a standalone calendar event immediately in Google Calendar and Memory Hub (separate from tasks).',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Title of the calendar event.' },
        date: { type: 'string', description: 'Date in YYYY-MM-DD format.' },
        startTime: { type: 'string', description: 'Start time in 24h HH:mm format (e.g. 14:00).' },
        endTime: { type: 'string', description: 'Optional end time in 24h HH:mm format.' },
        colorId: {
          type: 'string',
          description:
            'Optional Google Calendar colorId: "9" Blueberry (default), "3" Grape, "6" Tangerine, "4" Flamingo, "11" Tomato, "5" Banana, "2" Sage, "7" Peacock, "8" Graphite.',
        },
        description: { type: 'string', description: 'Optional event description.' },
      },
      required: ['title', 'date', 'startTime'],
    },
  },
  {
    name: 'edit_event',
    phase: 'tool_write',
    parallelSafe: false,
    description:
      'Update an existing calendar event immediately (title, date, startTime, endTime, colorId, or description).',
    parameters: {
      type: 'object',
      properties: {
        eventId: { type: 'string', description: 'ID of the calendar event to edit.' },
        title: { type: 'string' },
        date: { type: 'string', description: 'YYYY-MM-DD format.' },
        startTime: { type: 'string', description: 'HH:mm (24h) format.' },
        endTime: { type: 'string', description: 'HH:mm (24h) format.' },
        colorId: { type: 'string' },
        description: { type: 'string' },
      },
      required: ['eventId'],
    },
  },
  {
    name: 'suggest_deletion',
    phase: 'guardrail',
    parallelSafe: false,
    description:
      'Use ONLY when the user asks to delete an item. Never delete items directly — attaches a manual confirmation button for the user.',
    parameters: {
      type: 'object',
      properties: {
        itemType: {
          type: 'string',
          enum: ['task', 'page', 'file', 'meeting', 'canvas', 'calendar_event'],
        },
        itemId: { type: 'string' },
        itemTitle: { type: 'string' },
        reason: { type: 'string' },
      },
      required: ['itemType', 'itemId', 'itemTitle', 'reason'],
    },
  },
  {
    name: 'save_memory',
    phase: 'memory',
    parallelSafe: false,
    description:
      'Save a durable user preference, personal workflow rule, or recurring project fact to persistent Agent Memory so you remember it across all future conversations.',
    parameters: {
      type: 'object',
      properties: {
        content: {
          type: 'string',
          description: 'Clear, standalone statement to remember (e.g. "Schedule deep work in Grape color (colorId 3)").',
        },
        category: {
          type: 'string',
          enum: ['preference', 'workflow', 'project_fact', 'personal'],
        },
      },
      required: ['content', 'category'],
    },
  },
  {
    name: 'remove_memory',
    phase: 'memory',
    parallelSafe: false,
    description: 'Remove an outdated or incorrect persistent Agent Memory fact by its memoryId.',
    parameters: {
      type: 'object',
      properties: {
        memoryId: { type: 'string', description: 'ID of the memory item to remove.' },
      },
      required: ['memoryId'],
    },
  },
  {
    name: 'create_folder',
    phase: 'tool_write',
    parallelSafe: false,
    description: 'Create a new subfolder inside an allowed project (optionally nested inside a parent folder).',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Target allowed project ID.' },
        parentId: { type: 'string', description: 'Optional parent subfolder ID (omit for project root).' },
        name: { type: 'string', description: 'Name of the new folder.' },
        icon: { type: 'string', description: 'Optional emoji icon (default 📁).' },
      },
      required: ['name'],
    },
  },
  {
    name: 'move_item',
    phase: 'tool_write',
    parallelSafe: false,
    description:
      'Move an existing task, page, uploaded file, canvas, meeting, or subfolder into another allowed project and/or folder.',
    parameters: {
      type: 'object',
      properties: {
        itemType: {
          type: 'string',
          enum: ['task', 'page', 'file', 'canvas', 'meeting', 'subfolder'],
        },
        itemId: { type: 'string', description: 'ID of the item to move.' },
        targetProjectId: { type: 'string', description: 'Destination allowed project ID.' },
        targetFolderId: {
          type: 'string',
          description: 'Destination subfolder ID, or empty/omitted for project root.',
        },
      },
      required: ['itemType', 'itemId', 'targetProjectId'],
    },
  },
];

// ============================================================================
// VALIDATION & GUARDRAIL INTERCEPTOR
// ============================================================================

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_24H_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface ExecutedToolOutcome {
  result: Record<string, unknown>;
  logSummary: string;
  phase: AgentRunStep['phase'];
  status: 'done' | 'blocked' | 'error';
  ok: boolean;
  inlineAttachment?: { mimeType: string; base64Data: string; fileName: string };
}

export interface ToolExecutionContext {
  state: WorkspaceState;
  allowedProjectIds: Set<string>;
  excludedProjectIds: Set<string>;
  defaultProjectId: string;
  executors: AgentToolExecutors;
  citations: AgentSourceCitation[];
  createdItems: NonNullable<AgentMessage['createdItems']>;
  editProposals: AgentEditProposal[];
  seenToolSignatures: Set<string>;
  onPlanCreated: (steps: string[]) => void;
  setDeletionSuggestion: (s: NonNullable<AgentMessage['deletionSuggestion']>) => void;
}

export function getToolDefinition(name: string): ToolSchemaDef | undefined {
  return AGENT_TOOL_DEFINITIONS.find((t) => t.name === name);
}

export async function executeAgentToolWithGuardrails(
  toolName: string,
  rawArgs: Record<string, any>,
  ctx: ToolExecutionContext
): Promise<ExecutedToolOutcome> {
  const args = rawArgs || {};
  const def = getToolDefinition(toolName);
  const phase: AgentRunStep['phase'] = def?.phase || 'tool_read';

  // 1. Loop-protection guardrail: block identical repeated calls within the same turn
  const signature = `${toolName}:${JSON.stringify(args)}`;
  if (ctx.seenToolSignatures.has(signature)) {
    return {
      ok: false,
      phase: 'guardrail',
      status: 'blocked',
      logSummary: `Skipped duplicate ${toolName} call`,
      result: {
        ok: false,
        error: `Duplicate tool call "${toolName}" with identical arguments was blocked by loop protection.`,
        recoveryHint: 'Use the result you already received earlier in this turn instead of calling the exact same tool again.',
      },
    };
  }
  ctx.seenToolSignatures.add(signature);

  // 2. Project Privacy Firewall: reject explicit requests targeting an excluded project
  for (const projField of ['projectId', 'targetProjectId'] as const) {
    if (args[projField] && ctx.excludedProjectIds.has(String(args[projField]))) {
      return {
        ok: false,
        phase: 'guardrail',
        status: 'blocked',
        logSummary: `Blocked access to excluded project`,
        result: {
          ok: false,
          error: `Project "${args[projField]}" is marked "Excluded from AI Agent" by the user's privacy settings.`,
          recoveryHint: 'Only access allowed projects listed via list_projects.',
        },
      };
    }
  }

  // 3. Date & Time format validation guardrail
  for (const dateField of ['date', 'dueDate', 'fromDate', 'toDate', 'dueFrom', 'dueTo']) {
    if (args[dateField] !== undefined && String(args[dateField]).trim() !== '') {
      const val = String(args[dateField]).trim();
      if (!ISO_DATE_RE.test(val)) {
        return {
          ok: false,
          phase: 'reflect',
          status: 'error',
          logSummary: `Invalid date "${val}" in ${toolName}`,
          result: {
            ok: false,
            error: `Invalid date format "${val}" for "${dateField}". Expected YYYY-MM-DD.`,
            recoveryHint: 'Convert the date to strict YYYY-MM-DD format and retry.',
          },
        };
      }
    }
  }

  for (const timeField of ['startTime', 'endTime', 'dueTime']) {
    if (args[timeField] !== undefined && String(args[timeField]).trim() !== '') {
      const val = String(args[timeField]).trim();
      if (!TIME_24H_RE.test(val)) {
        return {
          ok: false,
          phase: 'reflect',
          status: 'error',
          logSummary: `Invalid time "${val}" in ${toolName}`,
          result: {
            ok: false,
            error: `Invalid time format "${val}" for "${timeField}". Expected 24-hour HH:mm (e.g. 09:30 or 14:00).`,
            recoveryHint: 'Convert the time to 24-hour HH:mm format and retry.',
          },
        };
      }
    }
  }

  const pushCitation = (cit: Omit<AgentSourceCitation, 'id' | 'score'>) => {
    if (!ctx.citations.some((c) => c.itemType === cit.itemType && c.itemId === cit.itemId)) {
      ctx.citations.push({
        id: `cit-${cit.itemType}-${cit.itemId}`,
        score: 10,
        ...cit,
      });
    }
  };

  const { state, allowedProjectIds, defaultProjectId, executors, createdItems, editProposals } = ctx;

  try {
    switch (toolName) {
      case 'create_plan': {
        const steps = Array.isArray(args.steps)
          ? args.steps.map((s: any) => String(s || '').trim()).filter(Boolean).slice(0, 6)
          : [];
        ctx.onPlanCreated(steps);
        return {
          ok: true,
          phase: 'plan',
          status: 'done',
          logSummary: `Planned ${steps.length} step${steps.length === 1 ? '' : 's'}`,
          result: { ok: true, stepsRecorded: steps.length, steps },
        };
      }

      case 'list_projects': {
        const projects = state.projects
          .filter((p) => !p.isDeleted && allowedProjectIds.has(p.id))
          .map((p) => ({
            id: p.id,
            name: p.name,
            icon: p.icon,
            description: p.description,
            color: p.color,
            counts: {
              openTasks: state.tasks.filter(
                (t) => !t.isDeleted && !t.completed && t.projectId === p.id
              ).length,
              pages: state.pages.filter((pg) => !pg.isDeleted && pg.projectId === p.id).length,
              files: state.files.filter((f) => !f.isDeleted && f.projectId === p.id).length,
              folders: state.subfolders.filter((sf) => !sf.isDeleted && sf.projectId === p.id)
                .length,
              meetings: state.meetings.filter((m) => !m.isDeleted && m.projectId === p.id).length,
            },
          }));

        return {
          ok: true,
          phase: 'tool_read',
          status: 'done',
          logSummary: `Listed ${projects.length} allowed project${projects.length === 1 ? '' : 's'}`,
          result: { count: projects.length, projects },
        };
      }

      case 'list_folders': {
        const projFilter =
          args.projectId && allowedProjectIds.has(String(args.projectId))
            ? String(args.projectId)
            : null;
        const parentFilter = args.parentId !== undefined ? String(args.parentId) : null;

        const folders = state.subfolders
          .filter((sf) => {
            if (sf.isDeleted || !allowedProjectIds.has(sf.projectId)) return false;
            if (projFilter && sf.projectId !== projFilter) return false;
            if (parentFilter !== null && (sf.parentId || '') !== parentFilter) return false;
            return true;
          })
          .map((sf) => {
            const proj = state.projects.find((p) => p.id === sf.projectId);
            return {
              id: sf.id,
              name: sf.name,
              icon: sf.icon,
              projectId: sf.projectId,
              projectName: proj?.name,
              parentId: sf.parentId,
            };
          });

        return {
          ok: true,
          phase: 'tool_read',
          status: 'done',
          logSummary: `Listed ${folders.length} folder${folders.length === 1 ? '' : 's'}`,
          result: { count: folders.length, folders },
        };
      }

      case 'list_allowed_email_senders': {
        const configuredSenders = [...(state.settings.gmailAllowlist.allowedSenders || [])];
        const allowedEmails = state.gmailMessages.filter((em) =>
          isEmailAllowedByPolicy(
            em,
            state.settings.gmailAllowlist.allowedLabels,
            state.settings.gmailAllowlist.allowedSenders
          )
        );
        const senderMap = new Map<string, { email: string; name: string; messageCount: number }>();
        for (const em of allowedEmails) {
          const key = em.fromEmail.toLowerCase();
          const existing = senderMap.get(key);
          if (existing) {
            existing.messageCount += 1;
          } else {
            senderMap.set(key, {
              email: em.fromEmail,
              name: em.fromName,
              messageCount: 1,
            });
          }
        }
        const activeSenders = Array.from(senderMap.values()).sort(
          (a, b) => b.messageCount - a.messageCount
        );

        return {
          ok: true,
          phase: 'tool_read',
          status: 'done',
          logSummary: `Listed ${configuredSenders.length} allowed email sender rule${
            configuredSenders.length === 1 ? '' : 's'
          }`,
          result: {
            configuredAllowedSenders: configuredSenders,
            activeSendersInInbox: activeSenders,
            totalAllowedEmails: allowedEmails.length,
          },
        };
      }

      case 'list_allowed_email_labels': {
        const configuredLabels = [...(state.settings.gmailAllowlist.allowedLabels || [])];
        const allowedEmails = state.gmailMessages.filter((em) =>
          isEmailAllowedByPolicy(
            em,
            state.settings.gmailAllowlist.allowedLabels,
            state.settings.gmailAllowlist.allowedSenders
          )
        );
        const labelCounts: Record<string, number> = {};
        for (const lbl of configuredLabels) {
          labelCounts[lbl] = 0;
        }
        for (const em of allowedEmails) {
          for (const lbl of em.labels || []) {
            labelCounts[lbl] = (labelCounts[lbl] || 0) + 1;
          }
        }

        return {
          ok: true,
          phase: 'tool_read',
          status: 'done',
          logSummary: `Listed ${configuredLabels.length} allowed email label${
            configuredLabels.length === 1 ? '' : 's'
          }`,
          result: {
            configuredAllowedLabels: configuredLabels,
            labelCounts,
            totalAllowedEmails: allowedEmails.length,
          },
        };
      }

      case 'list_task_lists_and_tags': {
        const projFilter =
          args.projectId && allowedProjectIds.has(String(args.projectId))
            ? String(args.projectId)
            : null;
        const taskLists = state.taskLists
          .filter(
            (tl) =>
              allowedProjectIds.has(tl.projectId) && (!projFilter || tl.projectId === projFilter)
          )
          .map((tl) => ({
            id: tl.id,
            name: tl.name,
            projectId: tl.projectId,
            showInAndroidWidget: tl.showInAndroidWidget,
          }));
        const tags = state.tags.map((tg) => ({
          id: tg.id,
          name: tg.name,
          color: tg.color,
        }));

        return {
          ok: true,
          phase: 'tool_read',
          status: 'done',
          logSummary: `Listed ${taskLists.length} task lists & ${tags.length} tags`,
          result: { taskLists, tags },
        };
      }

      case 'list_memories': {
        const memories = (state.agentMemories || [])
          .filter((m) => !m.isDeleted && m.content.trim().length > 0)
          .map((m) => ({
            id: m.id,
            category: m.category,
            content: m.content,
            source: m.source,
            updatedAt: m.updatedAt,
          }));

        return {
          ok: true,
          phase: 'memory',
          status: 'done',
          logSummary: `Listed ${memories.length} persistent memor${memories.length === 1 ? 'y' : 'ies'}`,
          result: { count: memories.length, memories },
        };
      }

      case 'list_tasks': {
        const statusFilter = args.status || 'open';
        const limit = Math.min(100, Math.max(1, Number(args.limit) || 30));
        const projFilter =
          args.projectId && allowedProjectIds.has(String(args.projectId))
            ? String(args.projectId)
            : null;

        const tasks = state.tasks
          .filter((t) => {
            if (t.isDeleted || !allowedProjectIds.has(t.projectId)) return false;
            if (projFilter && t.projectId !== projFilter) return false;
            if (statusFilter === 'open' && t.completed) return false;
            if (statusFilter === 'completed' && !t.completed) return false;
            if (args.priority && t.priority !== args.priority) return false;
            if (args.dueFrom && (!t.dueDate || t.dueDate < String(args.dueFrom))) return false;
            if (args.dueTo && (!t.dueDate || t.dueDate > String(args.dueTo))) return false;
            return true;
          })
          .slice(0, limit)
          .map((t) => ({
            id: t.id,
            title: t.title,
            projectId: t.projectId,
            completed: t.completed,
            priority: t.priority,
            dueDate: t.dueDate,
            dueTime: t.dueTime,
            description: t.description ? t.description.slice(0, 140) : undefined,
          }));

        return {
          ok: true,
          phase: 'tool_read',
          status: 'done',
          logSummary: `Listed ${tasks.length} ${statusFilter} task${tasks.length === 1 ? '' : 's'}`,
          result: { count: tasks.length, tasks },
        };
      }

      case 'list_events': {
        const now = new Date();
        const fromDate = args.fromDate
          ? String(args.fromDate)
          : new Date(now.getTime() - 7 * 86400000).toISOString().slice(0, 10);
        const toDate = args.toDate
          ? String(args.toDate)
          : new Date(now.getTime() + 30 * 86400000).toISOString().slice(0, 10);
        const q = args.query ? String(args.query).toLowerCase() : '';
        const limit = Math.min(100, Math.max(1, Number(args.limit) || 40));

        const events = state.calendarEvents
          .filter((ev) => {
            const d = ev.startIso.slice(0, 10);
            if (d < fromDate || d > toDate) return false;
            if (
              q &&
              !ev.title.toLowerCase().includes(q) &&
              !(ev.description || '').toLowerCase().includes(q) &&
              !(ev.location || '').toLowerCase().includes(q)
            ) {
              return false;
            }
            return true;
          })
          .sort((a, b) => (a.startIso > b.startIso ? 1 : -1))
          .slice(0, limit)
          .map((ev) => ({
            id: ev.id,
            title: ev.title,
            startIso: ev.startIso,
            endIso: ev.endIso,
            allDay: ev.allDay,
            calendarName: ev.calendarName,
            colorId: ev.colorId,
            createdInApp: ev.createdInApp,
            location: ev.location,
          }));

        return {
          ok: true,
          phase: 'tool_read',
          status: 'done',
          logSummary: `Listed ${events.length} calendar event${events.length === 1 ? '' : 's'} (${fromDate} → ${toDate})`,
          result: { fromDate, toDate, count: events.length, events },
        };
      }

      case 'list_pages_and_files': {
        const itemType = args.itemType || 'all';
        const limit = Math.min(60, Math.max(1, Number(args.limit) || 30));
        const projFilter =
          args.projectId && allowedProjectIds.has(String(args.projectId))
            ? String(args.projectId)
            : null;
        const folderFilter = args.folderId ? String(args.folderId) : null;

        const pages =
          itemType === 'all' || itemType === 'page'
            ? state.pages
                .filter(
                  (p) =>
                    !p.isDeleted &&
                    allowedProjectIds.has(p.projectId) &&
                    (!projFilter || p.projectId === projFilter) &&
                    (!folderFilter || p.folderId === folderFilter)
                )
                .slice(0, limit)
                .map((p) => ({
                  id: p.id,
                  title: p.title,
                  projectId: p.projectId,
                  folderId: p.folderId,
                  blocksCount: p.blocks.length,
                  updatedAt: p.updatedAt,
                }))
            : [];

        const files =
          itemType === 'all' || itemType === 'file'
            ? state.files
                .filter(
                  (f) =>
                    !f.isDeleted &&
                    allowedProjectIds.has(f.projectId) &&
                    (!projFilter || f.projectId === projFilter) &&
                    (!folderFilter || f.folderId === folderFilter)
                )
                .slice(0, limit)
                .map((f) => ({
                  id: f.id,
                  name: f.name,
                  mimeType: f.mimeType,
                  sizeBytes: f.sizeBytes,
                  projectId: f.projectId,
                  folderId: f.folderId,
                  cachedLocally: Boolean(f.dataUrl),
                }))
            : [];

        const canvases =
          itemType === 'all' || itemType === 'canvas'
            ? state.canvases
                .filter(
                  (c) =>
                    !c.isDeleted &&
                    allowedProjectIds.has(c.projectId) &&
                    (!projFilter || c.projectId === projFilter) &&
                    (!folderFilter || c.folderId === folderFilter)
                )
                .slice(0, limit)
                .map((c) => ({
                  id: c.id,
                  title: c.title,
                  projectId: c.projectId,
                  nodesCount: c.nodes.length,
                }))
            : [];

        const total = pages.length + files.length + canvases.length;
        return {
          ok: true,
          phase: 'tool_read',
          status: 'done',
          logSummary: `Listed ${pages.length} pages, ${files.length} files, ${canvases.length} canvases`,
          result: { total, pages, files, canvases },
        };
      }

      case 'list_meetings': {
        const limit = Math.min(50, Math.max(1, Number(args.limit) || 20));
        const projFilter =
          args.projectId && allowedProjectIds.has(String(args.projectId))
            ? String(args.projectId)
            : null;

        const meetings = state.meetings
          .filter(
            (m) =>
              !m.isDeleted &&
              allowedProjectIds.has(m.projectId) &&
              (!projFilter || m.projectId === projFilter)
          )
          .slice(0, limit)
          .map((m) => ({
            id: m.id,
            title: m.title,
            projectId: m.projectId,
            recordedAt: m.recordedAt,
            summaryPreview: m.summary ? m.summary.slice(0, 180) : '',
            decisionsCount: m.decisions.length,
          }));

        return {
          ok: true,
          phase: 'tool_read',
          status: 'done',
          logSummary: `Listed ${meetings.length} meeting note${meetings.length === 1 ? '' : 's'}`,
          result: { count: meetings.length, meetings },
        };
      }

      case 'list_emails': {
        const limit = Math.min(50, Math.max(1, Number(args.limit) || 20));
        const q = args.query ? String(args.query).toLowerCase() : '';
        const fromFilter = args.from ? String(args.from).toLowerCase() : '';
        const labelFilter = args.label ? String(args.label).toLowerCase() : '';

        const emails = state.gmailMessages
          .filter((em) => {
            if (
              !isEmailAllowedByPolicy(
                em,
                state.settings.gmailAllowlist.allowedLabels,
                state.settings.gmailAllowlist.allowedSenders
              )
            ) {
              return false;
            }
            if (
              q &&
              !em.subject.toLowerCase().includes(q) &&
              !em.snippet.toLowerCase().includes(q) &&
              !em.bodyText.toLowerCase().includes(q)
            ) {
              return false;
            }
            if (
              fromFilter &&
              !em.fromEmail.toLowerCase().includes(fromFilter) &&
              !em.fromName.toLowerCase().includes(fromFilter)
            ) {
              return false;
            }
            if (
              labelFilter &&
              !em.labels.some((l) => l.toLowerCase().includes(labelFilter))
            ) {
              return false;
            }
            return true;
          })
          .slice(0, limit)
          .map((em) => ({
            id: em.id,
            subject: em.subject,
            fromName: em.fromName,
            fromEmail: em.fromEmail,
            receivedAt: em.receivedAt,
            labels: em.labels,
            snippet: em.snippet,
          }));

        return {
          ok: true,
          phase: 'tool_read',
          status: 'done',
          logSummary: `Listed ${emails.length} allowlisted email${emails.length === 1 ? '' : 's'}`,
          result: { count: emails.length, emails },
        };
      }

      case 'search_workspace': {
        const query = String(args.query || '').trim();
        const projectIdFilter =
          args.projectId && allowedProjectIds.has(String(args.projectId))
            ? String(args.projectId)
            : null;
        const hits = searchWorkspace(state, { query, forAgent: true, projectIdFilter }).slice(0, 12);
        const lower = query.toLowerCase();
        const calHits = state.calendarEvents
          .filter(
            (ev) =>
              ev.title.toLowerCase().includes(lower) ||
              (ev.description || '').toLowerCase().includes(lower) ||
              (ev.location || '').toLowerCase().includes(lower)
          )
          .slice(0, 6)
          .map((ev) => ({
            itemType: 'calendar_event',
            id: ev.id,
            title: ev.title,
            startIso: ev.startIso,
            endIso: ev.endIso,
            calendarName: ev.calendarName,
          }));

        for (const h of hits.slice(0, 5)) {
          if (h.itemType !== 'project') {
            pushCitation({
              itemType: h.itemType,
              itemId: h.id,
              projectId: h.projectId,
              title: h.title,
              snippet: h.snippet,
            });
          }
        }

        return {
          ok: true,
          phase: 'tool_read',
          status: 'done',
          logSummary: `Searched "${query}" (${hits.length + calHits.length} hits)`,
          result: {
            workspaceHits: hits.map((h) => ({
              itemType: h.itemType,
              itemId: h.id,
              title: h.title,
              projectId: h.projectId,
              snippet: h.snippet,
            })),
            calendarHits: calHits,
          },
        };
      }

      case 'read_page': {
        const page = state.pages.find(
          (p) => !p.isDeleted && p.id === String(args.pageId) && allowedProjectIds.has(p.projectId)
        );
        if (!page) {
          return {
            ok: false,
            phase: 'reflect',
            status: 'error',
            logSummary: `Page not found (${args.pageId})`,
            result: {
              ok: false,
              error: `Page "${args.pageId}" was not found or belongs to an excluded project.`,
              recoveryHint: 'Call list_pages_and_files first to find the exact pageId.',
            },
          };
        }
        pushCitation({
          itemType: 'page',
          itemId: page.id,
          projectId: page.projectId,
          title: page.title,
          snippet: page.blocks.map((b) => b.content).filter(Boolean).join(' ').slice(0, 160),
        });
        return {
          ok: true,
          phase: 'tool_read',
          status: 'done',
          logSummary: `Read page "${page.title}"`,
          result: {
            id: page.id,
            title: page.title,
            projectId: page.projectId,
            blocks: page.blocks.map((b) => ({
              id: b.id,
              type: b.type,
              content: b.content,
              checked: b.checked,
              tableData: b.tableData,
            })),
          },
        };
      }

      case 'read_meeting': {
        const meeting = state.meetings.find(
          (m) =>
            !m.isDeleted && m.id === String(args.meetingId) && allowedProjectIds.has(m.projectId)
        );
        if (!meeting) {
          return {
            ok: false,
            phase: 'reflect',
            status: 'error',
            logSummary: `Meeting not found (${args.meetingId})`,
            result: {
              ok: false,
              error: `Meeting "${args.meetingId}" was not found or belongs to an excluded project.`,
              recoveryHint: 'Call list_meetings first to find valid meetingIds.',
            },
          };
        }
        pushCitation({
          itemType: 'meeting',
          itemId: meeting.id,
          projectId: meeting.projectId,
          title: meeting.title,
          snippet: meeting.summary || meeting.userLiveNotes.slice(0, 160),
        });
        return {
          ok: true,
          phase: 'tool_read',
          status: 'done',
          logSummary: `Read meeting "${meeting.title}"`,
          result: {
            id: meeting.id,
            title: meeting.title,
            recordedAt: meeting.recordedAt,
            summary: meeting.summary,
            keyPoints: meeting.keyPoints,
            decisions: meeting.decisions,
            userLiveNotes: meeting.userLiveNotes,
            transcript: meeting.segments
              .map((s) => `${meeting.speakerLabels[s.speakerId] || s.speakerId}: ${s.text}`)
              .join('\n')
              .slice(0, 6000),
          },
        };
      }

      case 'read_file': {
        const file = state.files.find(
          (f) => !f.isDeleted && f.id === String(args.fileId) && allowedProjectIds.has(f.projectId)
        );
        if (!file) {
          return {
            ok: false,
            phase: 'reflect',
            status: 'error',
            logSummary: `File not found (${args.fileId})`,
            result: {
              ok: false,
              error: `File "${args.fileId}" was not found or belongs to an excluded project.`,
              recoveryHint: 'Call list_pages_and_files first to find valid fileIds.',
            },
          };
        }
        pushCitation({
          itemType: 'file',
          itemId: file.id,
          projectId: file.projectId,
          title: file.name,
          snippet: file.extractedText?.slice(0, 160) || `${file.mimeType} (${file.sizeBytes} bytes)`,
        });

        let inlineAttachment: ExecutedToolOutcome['inlineAttachment'];
        if (
          file.dataUrl &&
          (file.mimeType === 'application/pdf' || file.mimeType.startsWith('image/')) &&
          file.sizeBytes <= 8 * 1024 * 1024
        ) {
          const base64Data = file.dataUrl.split(',')[1] || '';
          if (base64Data) {
            inlineAttachment = {
              mimeType: file.mimeType,
              base64Data,
              fileName: file.name,
            };
          }
        }

        return {
          ok: true,
          phase: 'tool_read',
          status: 'done',
          logSummary: `Read file "${file.name}"`,
          inlineAttachment,
          result: {
            id: file.id,
            name: file.name,
            mimeType: file.mimeType,
            sizeBytes: file.sizeBytes,
            projectId: file.projectId,
            textContent: file.extractedText || undefined,
            binaryAttached: Boolean(inlineAttachment),
            note: inlineAttachment
              ? 'The PDF/image binary is attached directly for you to inspect.'
              : file.extractedText
              ? 'Text content returned above.'
              : 'File binary is not cached locally yet. Open the file once to cache it from Google Drive.',
          },
        };
      }

      case 'read_email': {
        const email = state.gmailMessages.find(
          (em) =>
            em.id === String(args.emailId) &&
            isEmailAllowedByPolicy(
              em,
              state.settings.gmailAllowlist.allowedLabels,
              state.settings.gmailAllowlist.allowedSenders
            )
        );
        if (!email) {
          return {
            ok: false,
            phase: 'guardrail',
            status: 'blocked',
            logSummary: `Email not found or blocked by allowlist`,
            result: {
              ok: false,
              error: `Email "${args.emailId}" was not found or is blocked by the Gmail allowlist.`,
              recoveryHint: 'Call list_emails to view allowlisted emails.',
            },
          };
        }
        pushCitation({
          itemType: 'email',
          itemId: email.id,
          title: email.subject,
          snippet: email.snippet,
        });
        return {
          ok: true,
          phase: 'tool_read',
          status: 'done',
          logSummary: `Read email "${email.subject}"`,
          result: {
            id: email.id,
            subject: email.subject,
            fromName: email.fromName,
            fromEmail: email.fromEmail,
            receivedAt: email.receivedAt,
            labels: email.labels,
            bodyText: email.bodyText.slice(0, 6000),
          },
        };
      }

      case 'create_task': {
        const title = String(args.title || '').trim();
        if (!title) {
          return {
            ok: false,
            phase: 'reflect',
            status: 'error',
            logSummary: 'Missing task title',
            result: { ok: false, error: 'Task title cannot be empty.' },
          };
        }
        const projectId =
          args.projectId && allowedProjectIds.has(String(args.projectId))
            ? String(args.projectId)
            : defaultProjectId;
        const created = executors.createTask({
          projectId,
          title,
          description: args.description ? String(args.description) : '',
          priority: (['high', 'medium', 'low', 'none'].includes(args.priority)
            ? args.priority
            : 'medium') as PriorityLevel,
          dueDate: args.dueDate ? String(args.dueDate) : undefined,
          dueTime: args.dueTime ? String(args.dueTime) : undefined,
        });
        createdItems.push({
          type: 'task',
          id: created.id,
          title: created.title,
          projectId: created.projectId,
          action: 'created',
        });
        return {
          ok: true,
          phase: 'tool_write',
          status: 'done',
          logSummary: `Created task "${created.title}"`,
          result: { ok: true, taskId: created.id, title: created.title, projectId },
        };
      }

      case 'edit_task': {
        const existing = state.tasks.find(
          (t) => !t.isDeleted && t.id === String(args.taskId) && allowedProjectIds.has(t.projectId)
        );
        if (!existing) {
          return {
            ok: false,
            phase: 'reflect',
            status: 'error',
            logSummary: `Task not found (${args.taskId})`,
            result: {
              ok: false,
              error: `Task "${args.taskId}" not found or belongs to an excluded project.`,
              recoveryHint: 'Call list_tasks first to get the exact taskId.',
            },
          };
        }
        const patch: Partial<Task> = {};
        if (args.title !== undefined) patch.title = String(args.title);
        if (args.description !== undefined) patch.description = String(args.description);
        if (['high', 'medium', 'low', 'none'].includes(args.priority)) {
          patch.priority = args.priority as PriorityLevel;
        }
        if (args.dueDate !== undefined) patch.dueDate = String(args.dueDate);
        if (args.dueTime !== undefined) patch.dueTime = String(args.dueTime);
        if (typeof args.completed === 'boolean') patch.completed = args.completed;

        const updated = executors.editTask(existing.id, patch);
        createdItems.push({
          type: 'task',
          id: existing.id,
          title: updated?.title || existing.title,
          projectId: existing.projectId,
          action: 'edited',
        });
        return {
          ok: true,
          phase: 'tool_write',
          status: 'done',
          logSummary: `Edited task "${updated?.title || existing.title}"`,
          result: { ok: true, taskId: existing.id, updatedFields: Object.keys(patch) },
        };
      }

      case 'create_page': {
        const title = String(args.title || '').trim() || 'Untitled Page';
        const projectId =
          args.projectId && allowedProjectIds.has(String(args.projectId))
            ? String(args.projectId)
            : defaultProjectId;
        const blocks: Array<{ type: BlockType; content: string; checked?: boolean }> =
          Array.isArray(args.blocks) && args.blocks.length > 0
            ? args.blocks.map((b: any) => ({
                type: (b.type || 'paragraph') as BlockType,
                content: String(b.content || ''),
                checked: typeof b.checked === 'boolean' ? b.checked : undefined,
              }))
            : [{ type: 'paragraph', content: '' }];

        const created = executors.createPage({
          projectId,
          folderId: args.folderId ? String(args.folderId) : null,
          title,
          blocks,
        });
        createdItems.push({
          type: 'page',
          id: created.id,
          title: created.title,
          projectId: created.projectId,
          action: 'created',
        });
        return {
          ok: true,
          phase: 'tool_write',
          status: 'done',
          logSummary: `Created page "${created.title}"`,
          result: { ok: true, pageId: created.id, title: created.title, projectId },
        };
      }

      case 'propose_page_edit': {
        // GUARDRAIL: Never mutate existing pages directly — validate blockIds and build an AgentEditProposal!
        const page = state.pages.find(
          (p) => !p.isDeleted && p.id === String(args.pageId) && allowedProjectIds.has(p.projectId)
        );
        if (!page) {
          return {
            ok: false,
            phase: 'reflect',
            status: 'error',
            logSummary: `Page not found (${args.pageId})`,
            result: {
              ok: false,
              error: `Page "${args.pageId}" not found or belongs to an excluded project.`,
              recoveryHint: 'Call list_pages_and_files and read_page first to obtain the valid pageId and blockIds.',
            },
          };
        }

        const ops: any[] = Array.isArray(args.operations) ? args.operations : [];
        if (ops.length === 0) {
          return {
            ok: false,
            phase: 'reflect',
            status: 'error',
            logSummary: 'No edit operations provided',
            result: {
              ok: false,
              error: 'operations array cannot be empty.',
              recoveryHint: 'Provide at least one update_block or add_block operation.',
            },
          };
        }

        const blockChanges: AgentDiffBlockChange[] = [];
        const now = new Date().toISOString();

        for (let i = 0; i < ops.length; i++) {
          const op = ops[i];
          const content = String(op.content ?? '');
          if (op.action === 'update_block') {
            const existingBlock = page.blocks.find((b) => b.id === String(op.blockId || ''));
            if (!existingBlock) {
              return {
                ok: false,
                phase: 'reflect',
                status: 'error',
                logSummary: `Invalid blockId "${op.blockId}" on "${page.title}"`,
                result: {
                  ok: false,
                  error: `Block ID "${op.blockId}" does not exist on page "${page.title}".`,
                  recoveryHint: `Call read_page({ pageId: "${page.id}" }) first to get the exact blockIds (${page.blocks
                    .slice(0, 5)
                    .map((b) => b.id)
                    .join(', ')}) before calling propose_page_edit.`,
                },
              };
            }
            const nextBlock: PageBlock = {
              ...existingBlock,
              type: (op.blockType || existingBlock.type) as BlockType,
              content,
              updatedAt: now,
            };
            blockChanges.push({
              blockId: existingBlock.id,
              changeType: 'modified',
              beforeText: existingBlock.content,
              afterText: content,
              beforeBlock: existingBlock,
              afterBlock: nextBlock,
              accepted: true,
            });
          } else {
            const newId = `blk-prop-${Date.now()}-${i}`;
            const addedBlock: PageBlock = {
              id: newId,
              type: (op.blockType || 'paragraph') as BlockType,
              content,
              dir: 'auto',
              updatedAt: now,
            };
            blockChanges.push({
              blockId: newId,
              changeType: 'added',
              beforeText: '',
              afterText: content,
              afterBlock: addedBlock,
              accepted: true,
            });
          }
        }

        const proposal: AgentEditProposal = {
          id: `prop-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          targetType: 'page',
          targetId: page.id,
          targetTitle: page.title,
          projectId: page.projectId,
          summaryOfChanges: String(args.summaryOfChanges || `Proposed edits to "${page.title}"`),
          createdAt: now,
          origin: 'chat',
          status: 'pending',
          blockChanges,
        };

        editProposals.push(proposal);
        pushCitation({
          itemType: 'page',
          itemId: page.id,
          projectId: page.projectId,
          title: page.title,
          snippet: proposal.summaryOfChanges,
        });

        return {
          ok: true,
          phase: 'guardrail',
          status: 'done',
          logSummary: `Created Diff Review proposal for "${page.title}" (${blockChanges.length} block${
            blockChanges.length === 1 ? '' : 's'
          })`,
          result: {
            ok: true,
            proposalId: proposal.id,
            pageTitle: page.title,
            changesCount: blockChanges.length,
            note: 'Before/After Diff Review card shown to user. Changes will apply once the user clicks Accept.',
          },
        };
      }

      case 'rename_file': {
        const existing = state.files.find(
          (f) => !f.isDeleted && f.id === String(args.fileId) && allowedProjectIds.has(f.projectId)
        );
        if (!existing) {
          return {
            ok: false,
            phase: 'reflect',
            status: 'error',
            logSummary: `File not found (${args.fileId})`,
            result: {
              ok: false,
              error: `File "${args.fileId}" not found or belongs to an excluded project.`,
              recoveryHint: 'Call list_pages_and_files first to get the exact fileId.',
            },
          };
        }
        const newName = String(args.newName || '').trim();
        if (!newName) {
          return {
            ok: false,
            phase: 'reflect',
            status: 'error',
            logSummary: 'Missing newName',
            result: { ok: false, error: 'newName cannot be empty.' },
          };
        }
        executors.renameFile(existing.id, newName);
        createdItems.push({
          type: 'file',
          id: existing.id,
          title: newName,
          projectId: existing.projectId,
          action: 'edited',
        });
        return {
          ok: true,
          phase: 'tool_write',
          status: 'done',
          logSummary: `Renamed file to "${newName}"`,
          result: { ok: true, fileId: existing.id, oldName: existing.name, newName },
        };
      }

      case 'create_event': {
        const res = await executors.createEvent({
          title: String(args.title || 'New Event'),
          date: String(args.date),
          startTime: String(args.startTime),
          endTime: args.endTime ? String(args.endTime) : undefined,
          colorId: args.colorId ? String(args.colorId) : undefined,
          description: args.description ? String(args.description) : undefined,
        });
        if (res.event) {
          createdItems.push({
            type: 'calendar_event',
            id: res.event.id,
            title: `${res.event.title} (${res.event.startIso.slice(0, 10)} ${res.event.startIso.slice(
              11,
              16
            )})`,
            action: 'created',
          });
        }
        return {
          ok: res.success,
          phase: 'tool_write',
          status: res.success ? 'done' : 'error',
          logSummary: res.event
            ? `Created event "${res.event.title}"`
            : `Failed to create event: ${res.error}`,
          result: res.success
            ? {
                ok: true,
                eventId: res.event?.id,
                title: res.event?.title,
                startIso: res.event?.startIso,
                endIso: res.event?.endIso,
              }
            : { ok: false, error: res.error },
        };
      }

      case 'edit_event': {
        const res = await executors.editEvent({
          eventId: String(args.eventId || ''),
          title: args.title !== undefined ? String(args.title) : undefined,
          date: args.date !== undefined ? String(args.date) : undefined,
          startTime: args.startTime !== undefined ? String(args.startTime) : undefined,
          endTime: args.endTime !== undefined ? String(args.endTime) : undefined,
          colorId: args.colorId !== undefined ? String(args.colorId) : undefined,
          description: args.description !== undefined ? String(args.description) : undefined,
        });
        if (res.success && res.event) {
          createdItems.push({
            type: 'calendar_event',
            id: res.event.id,
            title: res.event.title,
            action: 'edited',
          });
        }
        return {
          ok: res.success,
          phase: res.success ? 'tool_write' : 'reflect',
          status: res.success ? 'done' : 'error',
          logSummary: res.success
            ? `Edited event "${res.event?.title || args.eventId}"`
            : `Failed to edit event: ${res.error}`,
          result: res.success
            ? { ok: true, eventId: res.event?.id, title: res.event?.title }
            : {
                ok: false,
                error: res.error,
                recoveryHint: 'Call list_events first to verify the exact eventId.',
              },
        };
      }

      case 'suggest_deletion': {
        const validTypes = ['task', 'page', 'file', 'meeting', 'canvas', 'calendar_event'] as const;
        const itemType = validTypes.includes(args.itemType) ? args.itemType : 'task';
        const suggestion: NonNullable<AgentMessage['deletionSuggestion']> = {
          itemType,
          itemId: String(args.itemId || ''),
          itemTitle: String(args.itemTitle || 'Selected Item'),
          reason: String(args.reason || 'Requested by user.'),
        };
        ctx.setDeletionSuggestion(suggestion);
        return {
          ok: true,
          phase: 'guardrail',
          status: 'done',
          logSummary: `Deletion guardrail: "${suggestion.itemTitle}" awaits user confirmation`,
          result: {
            ok: true,
            note: 'Deletion confirmation card attached for manual user action.',
          },
        };
      }

      case 'save_memory': {
        const content = String(args.content || '').trim();
        if (!content) {
          return {
            ok: false,
            phase: 'reflect',
            status: 'error',
            logSummary: 'Empty memory content',
            result: { ok: false, error: 'Memory content cannot be empty.' },
          };
        }
        const validCats: AgentMemoryCategory[] = [
          'preference',
          'workflow',
          'project_fact',
          'personal',
        ];
        const category: AgentMemoryCategory = validCats.includes(args.category)
          ? args.category
          : 'preference';
        const saved = executors.saveMemory({ content, category });
        return {
          ok: true,
          phase: 'memory',
          status: 'done',
          logSummary: `Saved to Agent Memory: "${content.slice(0, 48)}${content.length > 48 ? '...' : ''}"`,
          result: { ok: true, memoryId: saved.id, content: saved.content, category },
        };
      }

      case 'remove_memory': {
        const removed = executors.removeMemory(String(args.memoryId || ''));
        return {
          ok: removed,
          phase: 'memory',
          status: removed ? 'done' : 'error',
          logSummary: removed
            ? `Removed memory (${args.memoryId})`
            : `Memory not found (${args.memoryId})`,
          result: removed
            ? { ok: true, memoryId: args.memoryId }
            : { ok: false, error: `Memory "${args.memoryId}" not found.` },
        };
      }

      case 'create_folder': {
        if (!executors.createFolder) {
          return {
            ok: false,
            phase: 'reflect',
            status: 'error',
            logSummary: 'Folder creation unavailable',
            result: { ok: false, error: 'createFolder executor is not configured.' },
          };
        }
        const name = String(args.name || '').trim();
        if (!name) {
          return {
            ok: false,
            phase: 'reflect',
            status: 'error',
            logSummary: 'Missing folder name',
            result: { ok: false, error: 'Folder name cannot be empty.' },
          };
        }
        const projectId =
          args.projectId && allowedProjectIds.has(String(args.projectId))
            ? String(args.projectId)
            : defaultProjectId;
        const parentId = args.parentId ? String(args.parentId) : null;
        if (parentId) {
          const parentExists = state.subfolders.some(
            (sf) => !sf.isDeleted && sf.id === parentId && sf.projectId === projectId
          );
          if (!parentExists) {
            return {
              ok: false,
              phase: 'reflect',
              status: 'error',
              logSummary: `Parent folder not found (${parentId})`,
              result: {
                ok: false,
                error: `Parent folder "${parentId}" not found in project "${projectId}".`,
                recoveryHint: 'Call list_folders first to verify valid parentId values.',
              },
            };
          }
        }
        const created = executors.createFolder({
          projectId,
          parentId,
          name,
          icon: args.icon ? String(args.icon) : undefined,
        });
        return {
          ok: true,
          phase: 'tool_write',
          status: 'done',
          logSummary: `Created folder "${created.name}"`,
          result: {
            ok: true,
            folderId: created.id,
            name: created.name,
            projectId: created.projectId,
            parentId: created.parentId,
          },
        };
      }

      case 'move_item': {
        if (!executors.moveItem) {
          return {
            ok: false,
            phase: 'reflect',
            status: 'error',
            logSummary: 'Move item unavailable',
            result: { ok: false, error: 'moveItem executor is not configured.' },
          };
        }
        const validTypes = ['task', 'page', 'file', 'canvas', 'meeting', 'subfolder'] as const;
        const itemType = args.itemType;
        if (!validTypes.includes(itemType)) {
          return {
            ok: false,
            phase: 'reflect',
            status: 'error',
            logSummary: `Invalid itemType "${itemType}"`,
            result: {
              ok: false,
              error: `Invalid itemType "${itemType}". Must be one of: ${validTypes.join(', ')}.`,
            },
          };
        }
        const targetProjectId = String(args.targetProjectId || '');
        if (!allowedProjectIds.has(targetProjectId)) {
          return {
            ok: false,
            phase: 'guardrail',
            status: 'blocked',
            logSummary: `Invalid or excluded target project (${targetProjectId})`,
            result: {
              ok: false,
              error: `Target project "${targetProjectId}" does not exist or is excluded.`,
              recoveryHint: 'Call list_projects first to get a valid allowed targetProjectId.',
            },
          };
        }
        const targetFolderId = args.targetFolderId ? String(args.targetFolderId) : null;
        if (targetFolderId) {
          const folderExists = state.subfolders.some(
            (sf) => !sf.isDeleted && sf.id === targetFolderId && sf.projectId === targetProjectId
          );
          if (!folderExists) {
            return {
              ok: false,
              phase: 'reflect',
              status: 'error',
              logSummary: `Target folder not found (${targetFolderId})`,
              result: {
                ok: false,
                error: `Target folder "${targetFolderId}" does not exist in project "${targetProjectId}".`,
                recoveryHint: 'Call list_folders first to verify the targetFolderId.',
              },
            };
          }
        }

        const itemId = String(args.itemId || '');
        const collectionMap: Record<string, Array<{ id: string; projectId: string; isDeleted?: boolean; title?: string; name?: string }>> = {
          task: state.tasks,
          page: state.pages,
          file: state.files,
          canvas: state.canvases,
          meeting: state.meetings,
          subfolder: state.subfolders,
        };
        const sourceItem = (collectionMap[itemType] || []).find(
          (it) => !it.isDeleted && it.id === itemId && allowedProjectIds.has(it.projectId)
        );
        if (!sourceItem) {
          return {
            ok: false,
            phase: 'reflect',
            status: 'error',
            logSummary: `Item not found or excluded (${itemId})`,
            result: {
              ok: false,
              error: `${itemType} "${itemId}" was not found or belongs to an excluded project.`,
              recoveryHint: 'Use the corresponding list_* tool to confirm the exact itemId.',
            },
          };
        }

        const moved = executors.moveItem({
          itemType,
          itemId,
          targetProjectId,
          targetFolderId,
        });
        const itemLabel = sourceItem.title || sourceItem.name || itemId;
        if (moved) {
          createdItems.push({
            type: 'move',
            id: itemId,
            title: `Moved ${itemType} "${itemLabel}"`,
            projectId: targetProjectId,
            action: 'edited',
          });
        }
        return {
          ok: moved,
          phase: moved ? 'tool_write' : 'reflect',
          status: moved ? 'done' : 'error',
          logSummary: moved
            ? `Moved ${itemType} "${itemLabel}"`
            : `Failed to move ${itemType} "${itemLabel}"`,
          result: {
            ok: moved,
            itemType,
            itemId,
            targetProjectId,
            targetFolderId,
          },
        };
      }

      default:
        return {
          ok: false,
          phase: 'reflect',
          status: 'error',
          logSummary: `Unknown tool "${toolName}"`,
          result: { ok: false, error: `Unknown tool: ${toolName}` },
        };
    }
  } catch (err: any) {
    return {
      ok: false,
      phase: 'reflect',
      status: 'error',
      logSummary: `Tool ${toolName} failed`,
      result: { ok: false, error: err?.message || `Tool ${toolName} failed.` },
    };
  }
}
