/**
 * Dual-Layer Memory Service for the Memory Hub AI Agent
 *
 * Layer 1 (Short-Term Rolling Summary):
 *   Bounds the verbatim message window to the latest 8 messages and compresses older
 *   conversation turns into a concise `rollingSummary` once unsummarized messages exceed 12.
 *
 * Layer 2 (Long-Term Persistent Agent Memory):
 *   Formats durable user preferences, workflows, and project facts (`AgentMemoryItem[]`)
 *   synced via Firestore so the agent remembers them across all chats and devices.
 */

import {
  AIProviderId,
  AgentConversation,
  AgentMemoryItem,
  AgentMessage,
} from '../types/domain';
import { callGeminiGenerateContent } from './mediaAiService';

export const RECENT_MESSAGE_WINDOW = 8;
export const ROLLING_SUMMARY_TRIGGER_THRESHOLD = 12;

export function getActiveAgentMemories(memories: AgentMemoryItem[] | undefined): AgentMemoryItem[] {
  if (!Array.isArray(memories)) return [];
  return memories.filter((m) => !m.isDeleted && m.content.trim().length > 0);
}

export function formatMemoriesForSystemPrompt(memories: AgentMemoryItem[] | undefined): string {
  const active = getActiveAgentMemories(memories);
  if (active.length === 0) {
    return '(No saved long-term memories yet. Call save_memory if the user shares a durable preference or rule.)';
  }

  return active
    .slice(0, 40)
    .map((m) => `- [id: ${m.id} | ${m.category}] ${m.content}`)
    .join('\n');
}

export function buildConversationWindow(
  conversation: Pick<AgentConversation, 'messages' | 'rollingSummary' | 'summarizedUpToIndex'> | undefined,
  windowSize: number = RECENT_MESSAGE_WINDOW
): {
  rollingSummary?: string;
  recentMessages: AgentMessage[];
} {
  if (!conversation) {
    return { rollingSummary: undefined, recentMessages: [] };
  }

  const msgs = conversation.messages || [];
  const recentMessages = msgs.slice(-windowSize);
  const rollingSummary = conversation.rollingSummary?.trim() || undefined;

  return { rollingSummary, recentMessages };
}

async function generateSummaryText(
  provider: AIProviderId,
  modelId: string,
  apiKey: string,
  prompt: string
): Promise<string | null> {
  if (!apiKey || (typeof navigator !== 'undefined' && !navigator.onLine)) return null;

  try {
    if (provider === 'gemini') {
      const res = await callGeminiGenerateContent(
        apiKey,
        {
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.2 },
        },
        modelId
      );
      if (!res.ok || !res.data) return null;
      const parts: any[] = res.data?.candidates?.[0]?.content?.parts || [];
      return parts.map((p) => p.text).filter(Boolean).join('\n').trim() || null;
    }

    if (provider === 'openai') {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: modelId,
          messages: [{ role: 'user', content: prompt }],
          temperature: 0.2,
        }),
      });
      if (!res.ok) return null;
      const data = await res.json();
      return (data?.choices?.[0]?.message?.content || '').trim() || null;
    }

    if (provider === 'claude') {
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
          max_tokens: 600,
          messages: [{ role: 'user', content: prompt }],
        }),
      });
      if (!res.ok) return null;
      const data = await res.json();
      const blocks: any[] = data?.content || [];
      return (
        blocks
          .filter((b) => b.type === 'text')
          .map((b) => b.text)
          .join('\n')
          .trim() || null
      );
    }
  } catch {
    return null;
  }

  return null;
}

/**
 * Checks whether a conversation has accumulated enough older messages to fold them
 * into `rollingSummary` (keeping the latest `RECENT_MESSAGE_WINDOW` messages verbatim).
 */
export async function maybeSummarizeConversationHistory(options: {
  conversation: AgentConversation;
  provider: AIProviderId;
  modelId: string;
  apiKey: string;
}): Promise<{ rollingSummary: string; summarizedUpToIndex: number } | null> {
  const { conversation, provider, modelId, apiKey } = options;
  const total = conversation.messages.length;
  const alreadySummarized = conversation.summarizedUpToIndex || 0;
  const unsummarizedCount = total - alreadySummarized;

  if (unsummarizedCount <= ROLLING_SUMMARY_TRIGGER_THRESHOLD) {
    return null;
  }

  const nextSummarizeEnd = Math.max(alreadySummarized, total - RECENT_MESSAGE_WINDOW);
  if (nextSummarizeEnd <= alreadySummarized) {
    return null;
  }

  const chunkToSummarize = conversation.messages.slice(alreadySummarized, nextSummarizeEnd);
  const formattedTurns = chunkToSummarize
    .map((m) => `${m.role.toUpperCase()}: ${m.content.slice(0, 800)}`)
    .join('\n\n');

  const summaryPrompt = `Summarize the key context, decisions, entity IDs, and user requests from this conversation history into 4-7 concise bullet points (preserve original language names/IDs where useful).

${conversation.rollingSummary ? `EXISTING SUMMARY OF EARLIER TURNS:\n${conversation.rollingSummary}\n\n` : ''}NEW TURNS TO FOLD INTO SUMMARY:
${formattedTurns}

Return ONLY the updated concise bullet-point summary.`;

  const summaryText = await generateSummaryText(provider, modelId, apiKey, summaryPrompt);
  if (!summaryText) return null;

  return {
    rollingSummary: summaryText,
    summarizedUpToIndex: nextSummarizeEnd,
  };
}
