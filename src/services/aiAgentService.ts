/**
 * Stateful Orchestration Graph Engine (Plan-and-Execute + ReAct) for the Memory Hub AI Agent
 *
 * Architecture:
 * 1. Tool-First Minimal System Context (~450 tokens): injects only current date/time,
 *    allowed Project & Subfolder directory, aggregate item counts, persistent Agent Memories,
 *    and optional rolling conversation summary — never dumping raw item lists into the prompt.
 * 2. Multi-round Stateful Graph (up to 6 rounds) across Gemini, OpenAI, and Anthropic Claude:
 *    - Plan node (`create_plan`) for multi-step requests
 *    - Parallel Read Execution (`Promise.all`) for `parallelSafe` list/read tools
 *    - Sequential Guardrailed Execution for mutations (`create_*`, `edit_*`, `propose_page_edit`, `suggest_deletion`, `save_memory`)
 *    - Error & Self-Correction Reflection (`recoveryHint` returned to model on validation failures)
 * 3. Live UI Telemetry (`onProgress`) streaming `AgentRunStep[]` and `planSteps[]` to the chat view.
 */

import {
  AIProviderId,
  AgentChatAttachment,
  AgentConversation,
  AgentEditProposal,
  AgentMemoryItem,
  AgentMessage,
  AgentRunStep,
  AgentSourceCitation,
  AgentTokenUsage,
  WorkspaceState,
} from '../types/domain';
import { isEmailAllowedByPolicy } from './searchEngine';
import { callGeminiStreamGenerateContent } from './mediaAiService';
import { GOOGLE_CALENDAR_EVENT_COLORS } from './googleWorkspaceService';
import {
  AGENT_TOOL_DEFINITIONS,
  AgentToolExecutors,
  ExecutedToolOutcome,
  executeAgentToolWithGuardrails,
  getToolDefinition,
} from './agentTools';
import {
  buildConversationWindow,
  formatMemoriesForSystemPrompt,
} from './agentMemoryService';

export { AGENT_TOOL_DEFINITIONS };
export type { AgentToolExecutors };

export const GEMINI_AGENT_MODELS = [
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-3.5-flash-lite',
] as const;

export const AVAILABLE_AI_MODELS: Array<{
  provider: AIProviderId;
  modelId: string;
  label: string;
}> = [
  { provider: 'gemini', modelId: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (Default)' },
  { provider: 'gemini', modelId: 'gemini-4-neon', label: 'Gemini 4 Neon' },
  { provider: 'gemini', modelId: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
  { provider: 'gemini', modelId: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite' },
  { provider: 'claude', modelId: 'claude-3-7-sonnet-latest', label: 'Anthropic Claude 3.7 Sonnet' },
  { provider: 'claude', modelId: 'claude-3-5-haiku-latest', label: 'Anthropic Claude 3.5 Haiku' },
  { provider: 'openai', modelId: 'gpt-4o', label: 'OpenAI GPT-4o' },
  { provider: 'openai', modelId: 'gpt-4o-mini', label: 'OpenAI GPT-4o Mini' },
];

export interface LiveAgentProgress {
  currentLabel: string;
  diagnosticStatus?: string;
  startedAt: number;
  planSteps: string[];
  steps: AgentRunStep[];
  streamingThought?: string;
  streamingText?: string;
  tokenUsage?: AgentTokenUsage;
}

export interface AgentTurnResult {
  assistantMessage: AgentMessage;
  editProposals: AgentEditProposal[];
}

// ============================================================================
// MINIMAL SYSTEM CONTEXT BUILDER (TOOL-FIRST ARCHITECTURE)
// ============================================================================

export function buildMinimalSystemContext(
  state: WorkspaceState,
  scopeProjectId: string | null,
  memories: AgentMemoryItem[] = state.agentMemories || [],
  rollingSummary?: string
): {
  allowedProjectIds: Set<string>;
  excludedProjectIds: Set<string>;
  contextText: string;
  defaultProjectId: string;
} {
  const allowedProjects = state.projects.filter(
    (p) => !p.isDeleted && !p.excludeFromAgent && (!scopeProjectId || p.id === scopeProjectId)
  );
  const excludedProjects = state.projects.filter((p) => !p.isDeleted && p.excludeFromAgent);
  const allowedProjectIds = new Set(allowedProjects.map((p) => p.id));
  const excludedProjectIds = new Set(excludedProjects.map((p) => p.id));
  const defaultProjectId = allowedProjects[0]?.id || '';

  const now = new Date();
  const todayStr = now.toISOString().slice(0, 10);
  const localTimeStr = now.toLocaleString(undefined, {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  const projectsText =
    allowedProjects
      .map(
        (p) =>
          `- ${p.name} (id: ${p.id})${
            p.description ? ` — ${p.description}` : ''
          }`
      )
      .join('\n') || '(none)';

  const folders = state.subfolders.filter(
    (sf) => !sf.isDeleted && allowedProjectIds.has(sf.projectId)
  );
  const foldersText =
    folders.length > 0
      ? folders.map((sf) => `- ${sf.name} (id: ${sf.id}, projectId: ${sf.projectId})`).join('\n')
      : '(none)';

  const openTasksCount = state.tasks.filter(
    (t) => !t.isDeleted && !t.completed && (!t.projectId || allowedProjectIds.has(t.projectId))
  ).length;
  const completedTasksCount = state.tasks.filter(
    (t) => !t.isDeleted && t.completed && (!t.projectId || allowedProjectIds.has(t.projectId))
  ).length;
  const pagesCount = state.pages.filter(
    (p) => !p.isDeleted && allowedProjectIds.has(p.projectId)
  ).length;
  const filesCount = state.files.filter(
    (f) => !f.isDeleted && allowedProjectIds.has(f.projectId)
  ).length;
  const meetingsCount = state.meetings.filter(
    (m) => !m.isDeleted && allowedProjectIds.has(m.projectId)
  ).length;
  const eventsCount = state.calendarEvents.length;
  const allowedEmailsCount = state.gmailMessages.filter((em) =>
    isEmailAllowedByPolicy(
      em,
      state.settings.gmailAllowlist.allowedLabels,
      state.settings.gmailAllowlist.allowedSenders
    )
  ).length;

  const colorList = GOOGLE_CALENDAR_EVENT_COLORS.map((c) => `${c.id}=${c.name}`).join(', ');
  const memoriesBlock = formatMemoriesForSystemPrompt(memories);
  const summarySection = rollingSummary
    ? `\n=== EARLIER CONVERSATION SUMMARY ===\n${rollingSummary}\n`
    : '';

  const contextText = `You are the Memory Hub Personal AI Agent running in a Tool-First Stateful Orchestration Graph.
Current local date/time: ${localTimeStr} (ISO date: ${todayStr}).
Respond in the same language as the user (Hebrew RTL or English LTR). Keep answers grounded, concise, and helpful.

ORCHESTRATION & SAFETY RULES:
1. TOOL-FIRST DISCOVERY: Workspace items are NOT dumped here. Call \`list_*\` or \`search_workspace\` to discover exact IDs before answering or acting. Organize items with \`create_folder\` and \`move_item\`.
2. PLAN & PARALLEL BATCHING: For 2+ step requests, call \`create_plan\` first (batch it with read-only \`list_*\`/\`read_*\` calls so they run in parallel).
3. DEEP GROUNDING: Call \`read_page\`, \`read_canvas\`, \`read_meeting\`, \`read_file\`, or \`read_email\` before answering details or editing.
4. PAGE & CANVAS REVIEW GUARDRAIL: Creating or editing pages/canvases emits a "Review Changes" preview card for user approval before saving. Always \`read_page\`/\`read_canvas\` before proposing edits. For flowcharts/mindmaps in \`create_canvas\`, include \`connectors\` linking node IDs.
5. SEPARATE TASKS & EVENTS: Use \`create_task\`/\`edit_task\` for project tasks, and \`create_event\`/\`edit_event\` for Google Calendar events (colorIds: ${colorList}; default 9=Blueberry).
6. NON-DELETION GUARDRAIL: Never delete tasks/pages/files/events directly (use \`suggest_deletion\`). For emails, \`delete_email\` safely moves allowlisted items to Memory Hub's 30-day Email Trash without touching Gmail.
7. PERSISTENT MEMORY: When the user states a lasting preference, personal rule, or recurring workflow, call \`save_memory\` so you remember it across future chats.
8. PRIVACY FIREWALL: Excluded projects (${
    excludedProjects.map((p) => p.name).join(', ') || 'None'
  }) are strictly off-limits. Default projectId when unspecified: "${defaultProjectId}".

=== ALLOWED PROJECTS ===
${projectsText}

=== SUBFOLDERS ===
${foldersText}

=== WORKSPACE ITEM COUNTS (QUERY VIA TOOLS) ===
- Open Tasks: ${openTasksCount} (Completed: ${completedTasksCount}) -> use list_tasks
- Pages (Documents): ${pagesCount} | Uploaded Files: ${filesCount} -> use list_pages_and_files / read_page / read_file
- Meeting Notes: ${meetingsCount} -> use list_meetings / search_meetings / read_meeting / update_meeting_notes / rename_meeting_speaker / apply_meeting_task_suggestion / retranscribe_meeting
- Calendar Events: ${eventsCount} -> use list_events
- Allowed Gmail Messages: ${allowedEmailsCount} -> use list_emails / read_email

=== PERSISTENT AGENT MEMORY ===
${memoriesBlock}${summarySection}`;

  return { allowedProjectIds, excludedProjectIds, contextText, defaultProjectId };
}

/**
 * Alias kept for backward compatibility with existing callers/tests.
 */
export function buildAllowedWorkspaceContext(
  state: WorkspaceState,
  scopeProjectId: string | null
): {
  allowedProjectIds: Set<string>;
  contextText: string;
  defaultProjectId: string;
} {
  const { allowedProjectIds, contextText, defaultProjectId } = buildMinimalSystemContext(
    state,
    scopeProjectId
  );
  return { allowedProjectIds, contextText, defaultProjectId };
}

// ============================================================================
// STATEFUL GRAPH EXECUTION HELPERS (PARALLEL READS + SEQUENTIAL WRITES)
// ============================================================================

const MAX_GRAPH_ROUNDS = 6;

interface RequestedToolCall {
  id: string;
  name: string;
  args: Record<string, any>;
}

function describeRunningTool(name: string, args: Record<string, any>): string {
  switch (name) {
    case 'create_plan':
      return 'Drafting execution plan...';
    case 'list_projects':
      return 'Listing allowed projects...';
    case 'list_folders':
      return 'Listing workspace folders...';
    case 'list_allowed_email_senders':
      return 'Checking allowed email senders...';
    case 'list_allowed_email_labels':
      return 'Checking allowed email labels...';
    case 'list_task_lists_and_tags':
      return 'Listing task lists & tags...';
    case 'list_memories':
      return 'Reading persistent Agent Memories...';
    case 'list_tasks':
      return 'Listing workspace tasks...';
    case 'list_events':
      return 'Checking calendar events...';
    case 'list_pages_and_files':
      return 'Listing pages & files...';
    case 'list_meetings':
      return 'Listing meeting notes...';
    case 'search_meetings':
      return `Searching meetings for "${String(args.query || '')}"...`;
    case 'list_emails':
      return 'Checking allowlisted emails...';
    case 'search_workspace':
      return `Searching workspace for "${String(args.query || '')}"...`;
    case 'read_page':
      return 'Reading page blocks...';
    case 'read_meeting':
      return 'Reading meeting notes...';
    case 'read_file':
      return 'Inspecting uploaded file...';
    case 'read_email':
      return 'Reading email message...';
    case 'create_task':
      return `Creating task "${String(args.title || '')}"...`;
    case 'edit_task':
      return 'Updating task...';
    case 'create_page':
      return `Creating page "${String(args.title || '')}"...`;
    case 'propose_page_edit':
      return 'Preparing page diff proposal for review...';
    case 'rename_file':
      return `Renaming file to "${String(args.newName || '')}"...`;
    case 'create_event':
      return `Scheduling calendar event "${String(args.title || '')}"...`;
    case 'edit_event':
      return 'Updating calendar event...';
    case 'suggest_deletion':
      return 'Preparing manual deletion confirmation...';
    case 'save_memory':
      return 'Saving to persistent Agent Memory...';
    case 'remove_memory':
      return 'Updating persistent Agent Memory...';
    case 'create_folder':
      return `Creating folder "${String(args.name || '')}"...`;
    case 'move_item':
      return `Moving ${String(args.itemType || 'item')}...`;
    case 'read_canvas':
      return 'Reading canvas nodes & connectors...';
    case 'create_canvas':
      return `Creating canvas "${String(args.title || '')}"...`;
    case 'propose_canvas_edit':
      return 'Preparing visual canvas diff proposal...';
    case 'rename_meeting_speaker':
      return `Renaming speaker to "${String(args.newName || '')}"...`;
    case 'update_meeting_notes':
      return 'Updating meeting notes...';
    case 'apply_meeting_task_suggestion':
      return args.decision === 'reject'
        ? 'Dismissing meeting action item...'
        : 'Adding meeting action item to tasks...';
    case 'retranscribe_meeting':
      return 'Transcribing meeting with Gemini Native Audio...';
    default:
      return `Running ${name}...`;
  }
}

type BatchExecutorFn = (
  calls: RequestedToolCall[]
) => Promise<Map<string, ExecutedToolOutcome>>;

interface RoundTokenDelta {
  promptTokens: number;
  completionTokens: number;
  thoughtsTokens?: number;
  totalTokens: number;
}

interface GraphLifecycleCallbacks {
  onRoundStart: (round: number) => void;
  onDiagnosticStatus?: (status: string) => void;
  onThoughtDelta?: (delta: string) => void;
  onTextDelta?: (delta: string) => void;
  onRoundComplete: (info: {
    round: number;
    toolCallNames: string[];
    thoughtSummary?: string;
    usage?: RoundTokenDelta;
  }) => void;
}

function supportsGeminiThinkingConfig(modelId: string): boolean {
  const lower = (modelId || '').toLowerCase();
  return !lower.startsWith('gemini-1.5') && !lower.startsWith('gemini-2.0');
}

function splitBase64DataUrl(dataUrl: string): { mimeType: string; data: string } | null {
  const m = /^data:([^;,]+);base64,(.+)$/s.exec(dataUrl);
  if (!m) return null;
  return { mimeType: m[1], data: m[2] };
}

function buildTextWithAttachments(
  userPrompt: string,
  attachments?: AgentChatAttachment[]
): string {
  if (!attachments || attachments.length === 0) return userPrompt;
  const notes: string[] = [];
  for (const att of attachments) {
    if (att.textContent && att.textContent.trim()) {
      notes.push(
        `[Attached file: ${att.name} (${att.mimeType})]\n${att.textContent.slice(0, 12000)}`
      );
    } else {
      notes.push(`[Attached file: ${att.name} (${att.mimeType})]`);
    }
  }
  return `${userPrompt}\n\n${notes.join('\n\n')}`;
}

async function runGeminiGraph(
  apiKey: string,
  modelId: string,
  systemPrompt: string,
  recentMessages: AgentMessage[],
  userPrompt: string,
  executeBatch: BatchExecutorFn,
  lifecycle: GraphLifecycleCallbacks,
  signal?: AbortSignal,
  attachments?: AgentChatAttachment[]
): Promise<{ reply: string; modelUsed: string; error?: string }> {
  const contents: any[] = recentMessages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));
  const userParts: any[] = [{ text: buildTextWithAttachments(userPrompt, attachments) }];
  for (const att of attachments || []) {
    if (!att.dataUrl) continue;
    const isBinarySupported =
      att.mimeType.startsWith('image/') ||
      att.mimeType === 'application/pdf' ||
      att.mimeType.startsWith('audio/');
    if (!isBinarySupported) continue;
    const parsed = splitBase64DataUrl(att.dataUrl);
    if (parsed) {
      userParts.push({ inlineData: { mimeType: parsed.mimeType, data: parsed.data } });
    }
  }
  contents.push({ role: 'user', parts: userParts });

  const tools = [
    {
      functionDeclarations: AGENT_TOOL_DEFINITIONS.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      })),
    },
  ];

  let usedModel = modelId;

  for (let round = 0; round < MAX_GRAPH_ROUNDS; round++) {
    if (signal?.aborted) {
      return { reply: '', modelUsed: usedModel, error: 'Request cancelled by user.' };
    }

    lifecycle.onRoundStart(round);

    const generationConfig: Record<string, any> = { temperature: 0.2 };
    if (supportsGeminiThinkingConfig(modelId)) {
      generationConfig.thinkingConfig = { includeThoughts: true };
    }

    const res = await callGeminiStreamGenerateContent(
      apiKey,
      {
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents,
        tools,
        generationConfig,
      },
      modelId,
      {
        signal,
        timeoutMs: 45000,
        onStatus: (status) => lifecycle.onDiagnosticStatus?.(status),
        onThoughtDelta: (delta) => lifecycle.onThoughtDelta?.(delta),
        onTextDelta: (delta) => lifecycle.onTextDelta?.(delta),
      }
    );

    if (!res.ok || !res.data) {
      return { reply: '', modelUsed: usedModel, error: res.error || 'Gemini request failed.' };
    }
    if (res.modelUsed) usedModel = res.modelUsed;

    const um = res.data?.usageMetadata;
    const usage: RoundTokenDelta | undefined = um
      ? {
          promptTokens: Number(um.promptTokenCount) || 0,
          completionTokens: Number(um.candidatesTokenCount) || 0,
          thoughtsTokens: Number(um.thoughtsTokenCount) || 0,
          totalTokens:
            Number(um.totalTokenCount) ||
            (Number(um.promptTokenCount) || 0) +
              (Number(um.candidatesTokenCount) || 0) +
              (Number(um.thoughtsTokenCount) || 0),
        }
      : undefined;

    const candidateContent = res.data?.candidates?.[0]?.content;
    const parts: any[] = candidateContent?.parts || [];
    const fnCallParts = parts.filter((p) => p.functionCall);
    const thoughtSummary = parts
      .filter((p) => p.thought && p.text)
      .map((p) => String(p.text).trim())
      .filter(Boolean)
      .join('\n')
      .slice(0, 420);

    lifecycle.onRoundComplete({
      round,
      toolCallNames: fnCallParts.map((p) => String(p.functionCall?.name || '')),
      thoughtSummary: thoughtSummary || undefined,
      usage,
    });

    if (fnCallParts.length === 0) {
      const textReply = parts
        .filter((p) => !p.thought && p.text)
        .map((p) => p.text)
        .filter(Boolean)
        .join('\n')
        .trim();
      return { reply: textReply || 'Done.', modelUsed: usedModel };
    }

    // Preserve exact model parts (including any thought signatures)
    contents.push({ role: 'model', parts });

    const requestedCalls: RequestedToolCall[] = fnCallParts.map((part, idx) => ({
      id: `gem-call-${round}-${idx}`,
      name: part.functionCall.name,
      args: part.functionCall.args || {},
    }));

    const outcomesById = await executeBatch(requestedCalls);

    const responseParts: any[] = [];
    const extraBinaryParts: any[] = [];

    requestedCalls.forEach((call) => {
      const outcome = outcomesById.get(call.id)!;
      responseParts.push({
        functionResponse: {
          name: call.name,
          response: outcome.result,
        },
      });
      if (outcome.inlineAttachment) {
        extraBinaryParts.push({
          text: `[Attached file binary for "${outcome.inlineAttachment.fileName}" — inspect its content directly to answer the user's question:]`,
        });
        extraBinaryParts.push({
          inlineData: {
            mimeType: outcome.inlineAttachment.mimeType,
            data: outcome.inlineAttachment.base64Data,
          },
        });
      }
    });

    contents.push({ role: 'user', parts: responseParts });
    if (extraBinaryParts.length > 0) {
      contents.push({ role: 'user', parts: extraBinaryParts });
    }
  }

  return { reply: 'Completed the requested workspace actions.', modelUsed: usedModel };
}

async function runOpenAIGraph(
  apiKey: string,
  modelId: string,
  systemPrompt: string,
  recentMessages: AgentMessage[],
  userPrompt: string,
  executeBatch: BatchExecutorFn,
  lifecycle: GraphLifecycleCallbacks,
  attachments?: AgentChatAttachment[]
): Promise<{ reply: string; modelUsed: string; error?: string }> {
  const promptWithText = buildTextWithAttachments(userPrompt, attachments);
  const imageAttachments = (attachments || []).filter(
    (att) => att.dataUrl && att.mimeType.startsWith('image/')
  );
  const userContent: any =
    imageAttachments.length > 0
      ? [
          { type: 'text', text: promptWithText },
          ...imageAttachments.map((img) => ({
            type: 'image_url',
            image_url: { url: img.dataUrl },
          })),
        ]
      : promptWithText;

  const messages: any[] = [
    { role: 'system', content: systemPrompt },
    ...recentMessages.map((m) => ({
      role: m.role,
      content: m.content,
    })),
    { role: 'user', content: userContent },
  ];

  const tools = AGENT_TOOL_DEFINITIONS.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));

  for (let round = 0; round < MAX_GRAPH_ROUNDS; round++) {
    lifecycle.onRoundStart(round);

    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: modelId,
        messages,
        tools,
        tool_choice: 'auto',
        temperature: 0.2,
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      return { reply: '', modelUsed: modelId, error: `OpenAI error (${res.status}): ${errText}` };
    }

    const data = await res.json();
    const assistantMsg = data?.choices?.[0]?.message;
    if (!assistantMsg) {
      return { reply: '', modelUsed: modelId, error: 'Empty response from OpenAI.' };
    }

    const rawUsage = data?.usage;
    const usage: RoundTokenDelta | undefined = rawUsage
      ? {
          promptTokens: Number(rawUsage.prompt_tokens) || 0,
          completionTokens: Number(rawUsage.completion_tokens) || 0,
          thoughtsTokens: Number(rawUsage.completion_tokens_details?.reasoning_tokens) || 0,
          totalTokens:
            Number(rawUsage.total_tokens) ||
            (Number(rawUsage.prompt_tokens) || 0) + (Number(rawUsage.completion_tokens) || 0),
        }
      : undefined;

    const rawToolCalls: any[] = assistantMsg.tool_calls || [];
    lifecycle.onRoundComplete({
      round,
      toolCallNames: rawToolCalls.map((tc) => String(tc.function?.name || '')),
      usage,
    });

    if (rawToolCalls.length === 0) {
      return { reply: (assistantMsg.content || 'Done.').trim(), modelUsed: modelId };
    }

    messages.push(assistantMsg);

    const requestedCalls: RequestedToolCall[] = rawToolCalls.map((tc, idx) => {
      let parsedArgs: Record<string, any> = {};
      try {
        parsedArgs = JSON.parse(tc.function?.arguments || '{}');
      } catch {
        parsedArgs = {};
      }
      return {
        id: tc.id || `oai-call-${round}-${idx}`,
        name: tc.function?.name || '',
        args: parsedArgs,
      };
    });

    const outcomesById = await executeBatch(requestedCalls);

    for (const tc of rawToolCalls) {
      const outcome = outcomesById.get(tc.id)!;
      messages.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: JSON.stringify(outcome.result),
      });
    }
  }

  return { reply: 'Completed the requested workspace actions.', modelUsed: modelId };
}

async function runClaudeGraph(
  apiKey: string,
  modelId: string,
  systemPrompt: string,
  recentMessages: AgentMessage[],
  userPrompt: string,
  executeBatch: BatchExecutorFn,
  lifecycle: GraphLifecycleCallbacks,
  attachments?: AgentChatAttachment[]
): Promise<{ reply: string; modelUsed: string; error?: string }> {
  const promptWithText = buildTextWithAttachments(userPrompt, attachments);
  const imageBlocks: any[] = [];
  for (const att of attachments || []) {
    if (!att.dataUrl || !att.mimeType.startsWith('image/')) continue;
    const parsed = splitBase64DataUrl(att.dataUrl);
    if (parsed) {
      imageBlocks.push({
        type: 'image',
        source: { type: 'base64', media_type: parsed.mimeType, data: parsed.data },
      });
    }
  }
  const userContent: any =
    imageBlocks.length > 0
      ? [...imageBlocks, { type: 'text', text: promptWithText }]
      : promptWithText;

  const messages: any[] = [
    ...recentMessages.map((m) => ({
      role: m.role,
      content: m.content,
    })),
    { role: 'user', content: userContent },
  ];

  const tools = AGENT_TOOL_DEFINITIONS.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters,
  }));

  for (let round = 0; round < MAX_GRAPH_ROUNDS; round++) {
    lifecycle.onRoundStart(round);

    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model: modelId,
        max_tokens: 2048,
        system: systemPrompt,
        tools,
        messages,
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      return { reply: '', modelUsed: modelId, error: `Claude error (${res.status}): ${errText}` };
    }

    const data = await res.json();
    const rawUsage = data?.usage;
    const usage: RoundTokenDelta | undefined = rawUsage
      ? {
          promptTokens: Number(rawUsage.input_tokens) || 0,
          completionTokens: Number(rawUsage.output_tokens) || 0,
          totalTokens:
            (Number(rawUsage.input_tokens) || 0) + (Number(rawUsage.output_tokens) || 0),
        }
      : undefined;

    const contentBlocks: any[] = data?.content || [];
    const toolUses = contentBlocks.filter((b) => b.type === 'tool_use');
    lifecycle.onRoundComplete({
      round,
      toolCallNames: toolUses.map((tu) => String(tu.name || '')),
      usage,
    });

    if (toolUses.length === 0) {
      const textReply = contentBlocks
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('\n')
        .trim();
      return { reply: textReply || 'Done.', modelUsed: modelId };
    }

    messages.push({ role: 'assistant', content: contentBlocks });

    const requestedCalls: RequestedToolCall[] = toolUses.map((tu, idx) => ({
      id: tu.id || `claude-call-${round}-${idx}`,
      name: tu.name,
      args: tu.input || {},
    }));

    const outcomesById = await executeBatch(requestedCalls);

    const toolResults = toolUses.map((tu) => ({
      type: 'tool_result',
      tool_use_id: tu.id,
      content: JSON.stringify(outcomesById.get(tu.id)?.result || {}),
    }));

    messages.push({ role: 'user', content: toolResults });
  }

  return { reply: 'Completed the requested workspace actions.', modelUsed: modelId };
}

// ============================================================================
// MAIN STATEFUL AGENT TURN ENTRYPOINT
// ============================================================================

export async function runAgentTurn(
  state: WorkspaceState,
  userPrompt: string,
  scopeProjectId: string | null,
  executors: AgentToolExecutors,
  conversation?: AgentConversation,
  onProgress?: (progress: LiveAgentProgress) => void,
  signal?: AbortSignal,
  attachments?: AgentChatAttachment[]
): Promise<AgentTurnResult> {
  const isHebrew = /[\u0590-\u05FF]/.test(userPrompt);
  const { rollingSummary, recentMessages } = buildConversationWindow(conversation);

  const { allowedProjectIds, excludedProjectIds, contextText, defaultProjectId } =
    buildMinimalSystemContext(state, scopeProjectId, state.agentMemories || [], rollingSummary);

  const citations: AgentSourceCitation[] = [];
  const createdItems: NonNullable<AgentMessage['createdItems']> = [];
  const editProposals: AgentEditProposal[] = [];
  const toolCalls: NonNullable<AgentMessage['toolCalls']> = [];
  const seenToolSignatures = new Set<string>();
  // Maintain a live working copy of workspace arrays during this turn so items created in Round 1
  // are immediately visible to list_*/read_*/edit_* tools called in Round 2+!
  const workingState: WorkspaceState = {
    ...state,
    tasks: [...state.tasks],
    pages: [...state.pages],
    canvases: [...state.canvases],
    subfolders: [...state.subfolders],
    calendarEvents: [...state.calendarEvents],
    gmailMessages: [...state.gmailMessages],
    agentMemories: [...(state.agentMemories || [])],
  };
  let planSteps: string[] = [];
  const executionSteps: AgentRunStep[] = [];
  let deletionSuggestion: AgentMessage['deletionSuggestion'] | undefined;
  let lastBatchSummaries: string[] = [];
  let currentRoundStep: AgentRunStep | null = null;
  const startedAt = Date.now();
  let diagnosticStatus = '';
  let streamingThought = '';
  let streamingText = '';
  let lastCurrentLabel = isHebrew ? 'מנתח בקשה...' : 'Analyzing request...';
  const totalUsage: AgentTokenUsage = {
    promptTokens: 0,
    completionTokens: 0,
    thoughtsTokens: 0,
    totalTokens: 0,
    rounds: 0,
  };

  const emitProgress = (currentLabel?: string) => {
    if (currentLabel !== undefined) lastCurrentLabel = currentLabel;
    if (!onProgress) return;
    onProgress({
      currentLabel: lastCurrentLabel,
      diagnosticStatus: diagnosticStatus || undefined,
      startedAt,
      planSteps: [...planSteps],
      steps: executionSteps.map((s) => ({ ...s })),
      streamingThought: streamingThought || undefined,
      streamingText: streamingText || undefined,
      tokenUsage: totalUsage.totalTokens > 0 ? { ...totalUsage } : undefined,
    });
  };

  const { selectedProvider, selectedModelId, apiKeys } = state.settings;
  const activeKey = (apiKeys[selectedProvider] || '').trim();

  let replyContent = '';
  let modelUsed = `${selectedProvider}:${selectedModelId}`;

  if (!activeKey) {
    replyContent = isHebrew
      ? `⚠️ כדי שהסוכן החכם יעבוד עם גישה לנתונים ולכלים שלך, יש להזין מפתח API עבור **${selectedProvider.toUpperCase()}** בעמוד **הגדרות (Settings)**.\n\n*(טיפ: ניתן לקבל מפתח Gemini חינמי ב-Google AI Studio ולהדביק אותו בהגדרות.)*`
      : `⚠️ To run the AI Agent with full workspace Q&A and tool-calling, please add your **${selectedProvider.toUpperCase()}** API key in **Settings**.\n\n*(Tip: You can get a free Gemini API key from Google AI Studio and paste it in Settings → AI Provider API Keys.)*`;
  } else if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    replyContent = isHebrew
      ? '⚠️ אין חיבור אינטרנט כרגע. הסוכן יחזור לפעול ברגע שיתחדש החיבור.'
      : '⚠️ You appear to be offline. The AI Agent requires an internet connection to call the AI model.';
  } else {
    const lifecycle: GraphLifecycleCallbacks = {
      onRoundStart: (round) => {
        let label: string;
        if (round === 0) {
          label = isHebrew
            ? 'שלב 1: מנתח את הבקשה ובוחר כלים...'
            : 'Round 1: Analyzing request & choosing tools...';
        } else {
          const contextSnippet =
            lastBatchSummaries.length > 0
              ? lastBatchSummaries.slice(0, 2).join(', ')
              : isHebrew
              ? 'הנתונים שנאספו'
              : 'tool outputs';
          const trimmedContext =
            contextSnippet.length > 72 ? `${contextSnippet.slice(0, 72)}…` : contextSnippet;
          label = isHebrew
            ? `שלב ${round + 1}: מעבד תוצאות (${trimmedContext}) ומחליט על הפעולה הבאה...`
            : `Round ${round + 1}: Reviewing ${trimmedContext} & deciding next step...`;
        }

        const step: AgentRunStep = {
          id: `step-think-${round}-${Date.now()}`,
          phase: 'plan',
          label,
          status: 'running',
          timestamp: new Date().toISOString(),
        };
        currentRoundStep = step;
        streamingThought = '';
        streamingText = '';
        executionSteps.push(step);
        emitProgress(label);
      },
      onDiagnosticStatus: (status) => {
        diagnosticStatus = status;
        emitProgress();
      },
      onThoughtDelta: (delta) => {
        streamingThought += delta;
        if (currentRoundStep) {
          currentRoundStep.detail = streamingThought.slice(-600);
        }
        emitProgress();
      },
      onTextDelta: (delta) => {
        streamingText += delta;
        emitProgress();
      },
      onRoundComplete: ({ round, toolCallNames, thoughtSummary, usage }) => {
        if (usage) {
          totalUsage.promptTokens += usage.promptTokens;
          totalUsage.completionTokens += usage.completionTokens;
          totalUsage.thoughtsTokens = (totalUsage.thoughtsTokens || 0) + (usage.thoughtsTokens || 0);
          totalUsage.totalTokens += usage.totalTokens;
          totalUsage.rounds = (totalUsage.rounds || 0) + 1;
        }

        if (currentRoundStep) {
          currentRoundStep.status = 'done';
          if (thoughtSummary) {
            currentRoundStep.detail = thoughtSummary;
          }
          if (toolCallNames.length > 0) {
            const toolList = toolCallNames.join(', ');
            currentRoundStep.label = isHebrew
              ? `שלב ${round + 1}: בחר להפעיל ${toolList}`
              : `Round ${round + 1}: Decided to call ${toolList}`;
          } else {
            currentRoundStep.label = isHebrew
              ? `שלב ${round + 1}: ניסח תשובה סופית`
              : `Round ${round + 1}: Composed final answer`;
          }
          emitProgress(currentRoundStep.label);
        }
      },
    };

    const executeBatch: BatchExecutorFn = async (calls) => {
      const outcomes = new Map<string, ExecutedToolOutcome>();
      const stepByCallId = new Map<string, AgentRunStep>();
      const batchSummaries: string[] = [];

      for (const call of calls) {
        const def = getToolDefinition(call.name);
        const step: AgentRunStep = {
          id: `step-${call.id}-${Date.now()}`,
          phase: def?.phase || 'tool_read',
          toolName: call.name,
          label: describeRunningTool(call.name, call.args),
          status: 'running',
          timestamp: new Date().toISOString(),
        };
        executionSteps.push(step);
        stepByCallId.set(call.id, step);
      }

      const parallelCalls = calls.filter(
        (c) => getToolDefinition(c.name)?.parallelSafe === true
      );
      const sequentialCalls = calls.filter(
        (c) => getToolDefinition(c.name)?.parallelSafe !== true
      );

      const toolCtx = {
        state: workingState,
        allowedProjectIds,
        excludedProjectIds,
        defaultProjectId,
        executors,
        citations,
        createdItems,
        editProposals,
        seenToolSignatures,
        onPlanCreated: (steps: string[]) => {
          planSteps = steps;
        },
        setDeletionSuggestion: (s: NonNullable<AgentMessage['deletionSuggestion']>) => {
          deletionSuggestion = s;
        },
      };

      // 1. Run all read/plan tools concurrently via Promise.all
      if (parallelCalls.length > 0) {
        emitProgress(
          parallelCalls.length > 1
            ? `Running ${parallelCalls.length} tools in parallel (${parallelCalls
                .map((c) => c.name)
                .join(', ')})...`
            : describeRunningTool(parallelCalls[0].name, parallelCalls[0].args)
        );

        await Promise.all(
          parallelCalls.map(async (call) => {
            const outcome = await executeAgentToolWithGuardrails(call.name, call.args, toolCtx);
            outcomes.set(call.id, outcome);
            batchSummaries.push(outcome.logSummary);
            const step = stepByCallId.get(call.id);
            if (step) {
              step.phase = outcome.phase;
              step.status = outcome.status;
              step.label = outcome.logSummary;
            }
            toolCalls.push({
              name: call.name,
              summary: outcome.logSummary,
              ok: outcome.ok,
            });
            emitProgress(outcome.logSummary);
          })
        );
      }

      // 2. Run write / guardrail / memory tools sequentially in deterministic order
      for (const call of sequentialCalls) {
        emitProgress(describeRunningTool(call.name, call.args));
        const outcome = await executeAgentToolWithGuardrails(call.name, call.args, toolCtx);
        outcomes.set(call.id, outcome);
        batchSummaries.push(outcome.logSummary);
        const step = stepByCallId.get(call.id);
        if (step) {
          step.phase = outcome.phase;
          step.status = outcome.status;
          step.label = outcome.logSummary;
        }
        toolCalls.push({
          name: call.name,
          summary: outcome.logSummary,
          ok: outcome.ok,
        });
        emitProgress(outcome.logSummary);
      }

      lastBatchSummaries = batchSummaries;
      return outcomes;
    };

    let loopRes: { reply: string; modelUsed: string; error?: string };
    if (selectedProvider === 'gemini') {
      loopRes = await runGeminiGraph(
        activeKey,
        selectedModelId,
        contextText,
        recentMessages,
        userPrompt,
        executeBatch,
        lifecycle,
        signal,
        attachments
      );
    } else if (selectedProvider === 'openai') {
      loopRes = await runOpenAIGraph(
        activeKey,
        selectedModelId,
        contextText,
        recentMessages,
        userPrompt,
        executeBatch,
        lifecycle,
        attachments
      );
    } else {
      loopRes = await runClaudeGraph(
        activeKey,
        selectedModelId,
        contextText,
        recentMessages,
        userPrompt,
        executeBatch,
        lifecycle,
        attachments
      );
    }

    modelUsed = `${selectedProvider}:${loopRes.modelUsed}`;
    if (loopRes.error) {
      if (currentRoundStep && (currentRoundStep as AgentRunStep).status === 'running') {
        (currentRoundStep as AgentRunStep).status = 'error';
        (currentRoundStep as AgentRunStep).label = 'Provider request failed';
      }
      replyContent = isHebrew
        ? `❌ שגיאה בקריאה לספק ה-AI (${selectedProvider}):\n${loopRes.error}`
        : `❌ AI provider error (${selectedProvider}):\n${loopRes.error}`;
    } else {
      replyContent = loopRes.reply;
    }
  }

  const assistantMessage: AgentMessage = {
    id: `msg-${Date.now()}`,
    role: 'assistant',
    content: replyContent,
    timestamp: new Date().toISOString(),
    modelUsed,
    tokenUsage: totalUsage.totalTokens > 0 ? totalUsage : undefined,
    citations: citations.length > 0 ? citations : undefined,
    createdItems: createdItems.length > 0 ? createdItems : undefined,
    editProposalIds: editProposals.length > 0 ? editProposals.map((p) => p.id) : undefined,
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    planSteps: planSteps.length > 0 ? planSteps : undefined,
    executionSteps: executionSteps.length > 0 ? executionSteps : undefined,
    deletionSuggestion,
  };

  return {
    assistantMessage,
    editProposals,
  };
}
