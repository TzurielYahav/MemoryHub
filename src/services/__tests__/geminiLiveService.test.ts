import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  buildLiveFunctionDeclarations,
  discoverGeminiLiveModelsWithDetails,
  sanitizeLiveSchema,
  FALLBACK_LIVE_MODELS,
} from '../geminiLiveService';
import { AGENT_TOOL_DEFINITIONS } from '../agentTools';
import { stripMarkdownForSpeech } from '../voiceFallbackService';

describe('Gemini Live API schema sanitization', () => {
  it('omits parameters for zero-argument tools so BidiGenerateContentSetup never triggers 1007', () => {
    const declarations = buildLiveFunctionDeclarations(AGENT_TOOL_DEFINITIONS);
    expect(declarations.length).toBe(AGENT_TOOL_DEFINITIONS.length);

    const zeroArgTools = [
      'list_projects',
      'list_allowed_email_senders',
      'list_allowed_email_labels',
      'list_memories',
    ];
    for (const name of zeroArgTools) {
      const decl = declarations.find((d) => d.name === name);
      expect(decl).toBeDefined();
      expect(decl?.parameters).toBeUndefined();
    }
  });

  it('ensures no OBJECT schema anywhere in functionDeclarations has empty properties', () => {
    const declarations = buildLiveFunctionDeclarations(AGENT_TOOL_DEFINITIONS);

    const assertNoEmptyObjects = (node: any, path: string) => {
      if (!node || typeof node !== 'object') return;
      if (node.type === 'OBJECT') {
        expect(
          node.properties && Object.keys(node.properties).length > 0,
          `Empty OBJECT properties at ${path}`
        ).toBe(true);
        for (const [k, v] of Object.entries(node.properties)) {
          assertNoEmptyObjects(v, `${path}.${k}`);
        }
      }
      if (node.type === 'ARRAY') {
        expect(node.items, `Missing ARRAY items at ${path}`).toBeDefined();
        assertNoEmptyObjects(node.items, `${path}[]`);
      }
    };

    for (const decl of declarations) {
      if (decl.parameters) {
        expect(decl.parameters.type).toBe('OBJECT');
        assertNoEmptyObjects(decl.parameters, decl.name);
      }
    }
  });

  it('normalizes schema types to uppercase and strips invalid required keys', () => {
    const cleaned = sanitizeLiveSchema({
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Task title' },
        tags: { type: 'array', items: { type: 'string' } },
      },
      required: ['title', 'nonexistent_key'],
    });

    expect(cleaned).toEqual({
      type: 'OBJECT',
      properties: {
        title: { type: 'STRING', description: 'Task title' },
        tags: { type: 'ARRAY', items: { type: 'STRING' } },
      },
      required: ['title'],
    });
  });
});

describe('Gemini Live model discovery', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('paginates ListModels, filters out translation-only Live models, and prioritizes newest conversational Live models', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          models: [
            {
              name: 'models/gemini-4-live-translate',
              supportedGenerationMethods: ['bidiGenerateContent'],
            },
            {
              name: 'models/gemini-2.5-flash',
              supportedGenerationMethods: ['generateContent'],
            },
          ],
          nextPageToken: 'page-2',
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          models: [
            {
              name: 'models/gemini-2.5-flash-native-audio-preview-12-2025',
              supportedGenerationMethods: ['bidiGenerateContent'],
            },
            {
              name: 'models/gemini-4-live',
              supportedGenerationMethods: ['bidiGenerateContent'],
            },
          ],
        }),
      });

    globalThis.fetch = fetchMock as any;

    const result = await discoverGeminiLiveModelsWithDetails('test-key');
    expect(result.authError).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0][0])).toContain('pageSize=1000');
    expect(String(fetchMock.mock.calls[1][0])).toContain('pageToken=page-2');

    // gemini-4-live should be #1, translate model excluded
    expect(result.candidates[0]).toEqual({ modelId: 'gemini-4-live', apiVersion: 'v1beta' });
    expect(result.candidates.some((c) => c.modelId.includes('translate'))).toBe(false);
    expect(
      result.candidates.some((c) => c.modelId === 'gemini-2.5-flash-native-audio-preview-12-2025')
    ).toBe(true);
  });

  it('returns authError immediately on 401/403 API key rejection', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 403,
      json: async () => ({ error: { message: 'API key not valid.' } }),
    }) as any;

    const result = await discoverGeminiLiveModelsWithDetails('bad-key');
    expect(result.candidates).toHaveLength(0);
    expect(result.authError).toContain('403');
    expect(result.authError).toContain('API key not valid');
  });

  it('falls back to curated Live models including gemini-4-live and gemini-3.1-flash-live-preview when ListModels fails', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('network error')) as any;

    const result = await discoverGeminiLiveModelsWithDetails('test-key');
    expect(result.candidates.map((c) => c.modelId)).toEqual(
      FALLBACK_LIVE_MODELS.map((m) => m.modelId)
    );
    expect(result.candidates.some((c) => c.modelId === 'gemini-4-live')).toBe(true);
    expect(result.candidates.some((c) => c.modelId === 'gemini-3.1-flash-live-preview')).toBe(true);
  });
});

describe('Standard voice fallback helpers', () => {
  it('strips markdown syntax cleanly for spoken TTS playback', () => {
    const input = `## Summary\n- Created **Review Q2** task\n- See [Project Plan](https://example.com)\n\`\`\`ts\nconst x = 1;\n\`\`\``;
    const spoken = stripMarkdownForSpeech(input);
    expect(spoken).not.toContain('**');
    expect(spoken).not.toContain('##');
    expect(spoken).not.toContain('https://');
    expect(spoken).not.toContain('const x = 1');
    expect(spoken).toContain('Summary');
    expect(spoken).toContain('Created Review Q2 task');
    expect(spoken).toContain('See Project Plan');
  });
});
