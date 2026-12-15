/**
 * Gemini Live API (BidiGenerateContent) Real-Time Voice Chat Service
 *
 * - Auto-discovers the best available `bidiGenerateContent` Live model for the user's API key
 *   (paginating ListModels across v1beta and v1alpha, excluding translation-only models).
 * - Sanitizes `functionDeclarations` for strict Live API schema validation (omitting empty
 *   `parameters` objects that otherwise trigger immediate WebSocket 1007 Invalid Argument).
 * - Streams 16kHz 16-bit PCM microphone audio via the current `realtimeInput.audio` format
 *   (not deprecated `mediaChunks`).
 * - Plays back 24kHz 16-bit PCM native audio responses with instant barge-in interruption.
 * - Executes Memory Hub workspace tools with deterministic guardrails mid-conversation.
 * - Captures and surfaces real WebSocket close codes / API reasons instead of swallowing them.
 */

import {
  AgentConversation,
  AgentEditProposal,
  AgentMessage,
  AgentSourceCitation,
  AgentTokenUsage,
  WorkspaceState,
} from '../types/domain';
import {
  AGENT_TOOL_DEFINITIONS,
  AgentToolExecutors,
  ToolSchemaDef,
  executeAgentToolWithGuardrails,
} from './agentTools';
import { buildMinimalSystemContext } from './aiAgentService';

export type GeminiLiveStatus =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'speaking'
  | 'tool_running'
  | 'error';

export type GeminiLiveErrorKind =
  | 'missing_key'
  | 'mic_denied'
  | 'auth_error'
  | 'api_error'
  | 'network_error';

export interface GeminiLiveTurnPayload {
  userText: string;
  assistantText: string;
  modelUsed: string;
  tokenUsage?: AgentTokenUsage;
  editProposals: AgentEditProposal[];
  toolCalls: NonNullable<AgentMessage['toolCalls']>;
  citations: AgentSourceCitation[];
  createdItems: NonNullable<AgentMessage['createdItems']>;
  deletionSuggestion?: AgentMessage['deletionSuggestion'];
}

export interface GeminiLiveCallbacks {
  onStatusChange: (status: GeminiLiveStatus, detail?: string) => void;
  onModelResolved?: (modelId: string) => void;
  onLiveTranscript?: (info: { userText: string; assistantText: string }) => void;
  onToolActivity?: (label: string) => void;
  onAudioLevel?: (level: number, source: 'user' | 'assistant') => void;
  onTurnComplete: (turn: GeminiLiveTurnPayload) => void;
  onError: (message: string, kind?: GeminiLiveErrorKind) => void;
}

export interface DiscoveredLiveModelCandidate {
  modelId: string;
  apiVersion: 'v1beta' | 'v1alpha';
}

export interface LiveModelDiscoveryResult {
  candidates: DiscoveredLiveModelCandidate[];
  authError?: string;
}

export const FALLBACK_LIVE_MODELS: DiscoveredLiveModelCandidate[] = [
  { modelId: 'gemini-4-live', apiVersion: 'v1beta' },
  { modelId: 'gemini-3.1-flash-live-preview', apiVersion: 'v1beta' },
  { modelId: 'gemini-3.8-live', apiVersion: 'v1beta' },
  { modelId: 'gemini-2.5-flash-native-audio-latest', apiVersion: 'v1beta' },
  { modelId: 'gemini-2.5-flash-native-audio-preview-12-2025', apiVersion: 'v1beta' },
  { modelId: 'gemini-2.5-flash-native-audio-preview-09-2025', apiVersion: 'v1beta' },
];

const SCHEMA_TYPE_MAP: Record<string, string> = {
  object: 'OBJECT',
  string: 'STRING',
  number: 'NUMBER',
  integer: 'INTEGER',
  boolean: 'BOOLEAN',
  array: 'ARRAY',
};

/**
 * Recursively converts a JSON-Schema-like tool parameter definition into Gemini Live's
 * strict protobuf Schema format:
 * - Uppercases type tokens (`OBJECT`, `STRING`, `NUMBER`, `BOOLEAN`, `ARRAY`)
 * - Removes empty `properties: {}` objects (which trigger WebSocket 1007 Invalid Argument)
 * - Removes empty `required: []` arrays and filters `required` to existing property keys
 */
export function sanitizeLiveSchema(schema: any): Record<string, any> | undefined {
  if (!schema || typeof schema !== 'object') return undefined;

  const rawType = typeof schema.type === 'string' ? schema.type.toLowerCase() : '';
  const mappedType = SCHEMA_TYPE_MAP[rawType] || (schema.type ? String(schema.type).toUpperCase() : undefined);

  const out: Record<string, any> = {};
  if (mappedType) out.type = mappedType;
  if (typeof schema.description === 'string' && schema.description.trim()) {
    out.description = schema.description.trim();
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    out.enum = schema.enum.map((v: any) => String(v));
  }

  if (mappedType === 'OBJECT') {
    const rawProps = schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
    const sanitizedProps: Record<string, any> = {};
    for (const [key, propVal] of Object.entries(rawProps)) {
      const cleaned = sanitizeLiveSchema(propVal);
      if (cleaned) {
        sanitizedProps[key] = cleaned;
      }
    }
    const propKeys = Object.keys(sanitizedProps);
    if (propKeys.length === 0) {
      // Gemini Live rejects OBJECT schemas with empty properties
      return undefined;
    }
    out.properties = sanitizedProps;
    if (Array.isArray(schema.required) && schema.required.length > 0) {
      const validRequired = schema.required.filter((k: any) => typeof k === 'string' && k in sanitizedProps);
      if (validRequired.length > 0) {
        out.required = validRequired;
      }
    }
  } else if (mappedType === 'ARRAY') {
    const cleanedItems = sanitizeLiveSchema(schema.items) || { type: 'STRING' };
    out.items = cleanedItems;
  }

  return out;
}

/**
 * Builds strict Gemini Live `functionDeclarations` from `AGENT_TOOL_DEFINITIONS`.
 * Zero-argument tools omit `parameters` entirely so Live setup never fails with 1007.
 */
export function buildLiveFunctionDeclarations(
  definitions: ToolSchemaDef[] = AGENT_TOOL_DEFINITIONS
): Array<Record<string, any>> {
  return definitions.map((def) => {
    const decl: Record<string, any> = {
      name: def.name,
      description: def.description,
    };
    const sanitizedParams = sanitizeLiveSchema(def.parameters);
    if (sanitizedParams) {
      decl.parameters = sanitizedParams;
    }
    return decl;
  });
}

function scoreLiveModel(name: string): number {
  const l = name.toLowerCase();
  let s = 0;
  if (l.startsWith('gemini-4')) s += 320;
  else if (l.startsWith('gemini-3.8')) s += 280;
  else if (l.startsWith('gemini-3.1')) s += 270;
  else if (l.startsWith('gemini-3')) s += 250;
  else if (l.startsWith('gemini-2.5')) s += 210;
  else if (l.startsWith('gemini-2.0')) s += 120;

  if (l.includes('native-audio')) s += 55;
  if (l.includes('live')) s += 45;
  if (l.includes('latest')) s += 20;
  if (l.includes('flash')) s += 15;
  if (l.includes('12-2025')) s += 10;
  if (l.includes('preview')) s -= 5;
  if (l.includes('exp')) s -= 40;
  if (l.includes('deprecated')) s -= 150;
  return -s;
}

function isDisallowedLiveModel(name: string): boolean {
  const l = name.toLowerCase();
  // Exclude translation-only or deprecated/non-conversational models
  return l.includes('translate') || l.includes('embedding') || l.includes('imagen');
}

async function listLiveModelsForVersion(
  apiKey: string,
  apiVersion: 'v1beta' | 'v1alpha'
): Promise<{ models: string[]; authError?: string }> {
  const discovered: string[] = [];
  let pageToken = '';

  for (let page = 0; page < 5; page++) {
    const controller = new AbortController();
    const timer = globalThis.setTimeout(() => controller.abort(), 7000);
    const params = new URLSearchParams({
      key: apiKey,
      pageSize: '1000',
    });
    if (pageToken) {
      params.set('pageToken', pageToken);
    }

    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/${apiVersion}/models?${params.toString()}`,
        { signal: controller.signal }
      );
      globalThis.clearTimeout(timer);

      if (!res.ok) {
        let detail = '';
        try {
          const errBody = await res.json();
          detail = errBody?.error?.message || '';
        } catch {
          // ignore
        }
        if (
          res.status === 401 ||
          res.status === 403 ||
          (res.status === 400 && /api key|invalid/i.test(detail))
        ) {
          return {
            models: [],
            authError: `Gemini API key rejected (${res.status})${detail ? `: ${detail}` : ''}`,
          };
        }
        break;
      }

      const data = await res.json();
      const rawModels: any[] = Array.isArray(data?.models) ? data.models : [];
      for (const m of rawModels) {
        const methods: string[] = Array.isArray(m?.supportedGenerationMethods)
          ? m.supportedGenerationMethods
          : [];
        if (!methods.includes('bidiGenerateContent')) continue;
        const cleanName = String(m.name || '').replace(/^models\//, '').trim();
        if (cleanName && !isDisallowedLiveModel(cleanName) && !discovered.includes(cleanName)) {
          discovered.push(cleanName);
        }
      }

      pageToken = typeof data?.nextPageToken === 'string' ? data.nextPageToken : '';
      if (!pageToken) break;
    } catch {
      globalThis.clearTimeout(timer);
      break;
    }
  }

  discovered.sort((a, b) => scoreLiveModel(a) - scoreLiveModel(b));
  return { models: discovered };
}

/**
 * Discovers Live models supporting `bidiGenerateContent` for the given Gemini API key.
 * Paginates ListModels across `v1beta` and `v1alpha`, then appends deduplicated curated fallbacks.
 */
export async function discoverGeminiLiveModelsWithDetails(
  apiKey: string
): Promise<LiveModelDiscoveryResult> {
  const candidates: DiscoveredLiveModelCandidate[] = [];
  const seen = new Set<string>();

  const pushCandidate = (modelId: string, apiVersion: 'v1beta' | 'v1alpha') => {
    const key = `${apiVersion}:${modelId}`;
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push({ modelId, apiVersion });
    }
  };

  for (const apiVersion of ['v1beta', 'v1alpha'] as const) {
    const res = await listLiveModelsForVersion(apiKey, apiVersion);
    if (res.authError) {
      return { candidates: [], authError: res.authError };
    }
    for (const modelId of res.models) {
      pushCandidate(modelId, apiVersion);
    }
    if (candidates.length > 0) {
      // We found live models on v1beta; no need to hammer v1alpha unless needed later
      break;
    }
  }

  // Append curated fallbacks not already discovered (capped so we don't try too many)
  for (const fb of FALLBACK_LIVE_MODELS) {
    pushCandidate(fb.modelId, fb.apiVersion);
  }

  return { candidates };
}

/**
 * Backwards-compatible helper returning prioritized Live model IDs.
 */
export async function discoverGeminiLiveModels(apiKey: string): Promise<string[]> {
  const res = await discoverGeminiLiveModelsWithDetails(apiKey);
  return Array.from(new Set(res.candidates.map((c) => c.modelId)));
}

function downsampleTo16kPcmBase64(input: Float32Array, inputSampleRate: number): string {
  const targetRate = 16000;
  let samples: Float32Array;

  if (inputSampleRate === targetRate) {
    samples = input;
  } else {
    const ratio = inputSampleRate / targetRate;
    const newLength = Math.max(1, Math.round(input.length / ratio));
    samples = new Float32Array(newLength);
    for (let i = 0; i < newLength; i++) {
      const start = Math.floor(i * ratio);
      const end = Math.min(input.length, Math.floor((i + 1) * ratio));
      let sum = 0;
      let count = 0;
      for (let j = start; j < end; j++) {
        sum += input[j];
        count++;
      }
      samples[i] = count > 0 ? sum / count : 0;
    }
  }

  const pcm16 = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }

  const bytes = new Uint8Array(pcm16.buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function decodeBase64Pcm24kToFloat32(base64: string): Float32Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const pcm16 = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
  const float32 = new Float32Array(pcm16.length);
  for (let i = 0; i < pcm16.length; i++) {
    float32[i] = pcm16[i] / 32768;
  }
  return float32;
}

interface ConnectAttemptResult {
  connected: boolean;
  closeCode?: number;
  reason?: string;
}

type SetupMode = 'full' | 'no_speech_config' | 'minimal';

export class GeminiLiveVoiceSession {
  private ws: WebSocket | null = null;
  private micStream: MediaStream | null = null;
  private inputAudioCtx: AudioContext | null = null;
  private inputProcessor: ScriptProcessorNode | null = null;
  private inputSource: MediaStreamAudioSourceNode | null = null;
  private inputMuteGain: GainNode | null = null;
  private playbackAudioCtx: AudioContext | null = null;
  private nextPlaybackTime = 0;
  private activePlaybackSources: Set<AudioBufferSourceNode> = new Set();

  private isMuted = false;
  private isStopped = false;
  private setupCompleted = false;
  private activeModelId = '';

  // Per-turn buffers
  private userTranscript = '';
  private assistantTranscript = '';
  private citations: AgentSourceCitation[] = [];
  private createdItems: NonNullable<AgentMessage['createdItems']> = [];
  private editProposals: AgentEditProposal[] = [];
  private toolCalls: NonNullable<AgentMessage['toolCalls']> = [];
  private seenToolSignatures = new Set<string>();
  private deletionSuggestion: AgentMessage['deletionSuggestion'] | undefined;
  private turnTokenUsage: AgentTokenUsage = {
    promptTokens: 0,
    completionTokens: 0,
    thoughtsTokens: 0,
    totalTokens: 0,
    rounds: 0,
  };

  private getState: () => WorkspaceState;
  private getExecutors: () => AgentToolExecutors;
  private conversation?: AgentConversation;
  private callbacks: GeminiLiveCallbacks;

  constructor(options: {
    getState: () => WorkspaceState;
    getExecutors: () => AgentToolExecutors;
    conversation?: AgentConversation;
    callbacks: GeminiLiveCallbacks;
  }) {
    this.getState = options.getState;
    this.getExecutors = options.getExecutors;
    this.conversation = options.conversation;
    this.callbacks = options.callbacks;
  }

  public setMuted(muted: boolean) {
    this.isMuted = muted;
  }

  public async start(): Promise<void> {
    this.isStopped = false;
    this.setupCompleted = false;

    const state = this.getState();
    const apiKey = (state.settings.apiKeys.gemini || '').trim();
    if (!apiKey) {
      this.callbacks.onStatusChange('error', 'Missing Gemini API key');
      this.callbacks.onError(
        'Gemini Live voice chat requires a Gemini API key. Add it in Settings → AI API Keys.',
        'missing_key'
      );
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      this.callbacks.onStatusChange('error', 'Microphone unavailable');
      this.callbacks.onError('Your browser does not support microphone capture.', 'mic_denied');
      return;
    }

    // Pre-warm playback AudioContext synchronously inside user gesture so Chrome/Android WebView allows audio
    this.ensurePlaybackAudioContext();

    this.callbacks.onStatusChange('connecting', 'Discovering Gemini Live model...');

    const discovery = await discoverGeminiLiveModelsWithDetails(apiKey);
    if (this.isStopped) return;

    if (discovery.authError) {
      this.callbacks.onStatusChange('error', 'Invalid Gemini API key');
      this.callbacks.onError(discovery.authError, 'auth_error');
      return;
    }

    // Request microphone access before opening socket so permission prompt happens immediately
    try {
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (err: any) {
      this.callbacks.onStatusChange('error', 'Microphone access denied');
      this.callbacks.onError(
        err?.message || 'Microphone permission was denied. Allow microphone access to use voice chat.',
        'mic_denied'
      );
      return;
    }

    if (this.isStopped) {
      this.stop();
      return;
    }

    const attemptErrors: string[] = [];
    const maxCandidates = Math.min(discovery.candidates.length, 6);

    for (let i = 0; i < maxCandidates; i++) {
      const candidate = discovery.candidates[i];
      if (this.isStopped) return;

      const firstAttempt = await this.connectWithModel(
        apiKey,
        candidate.modelId,
        candidate.apiVersion,
        'full'
      );
      if (firstAttempt.connected || this.isStopped) {
        return;
      }

      if (firstAttempt.reason || firstAttempt.closeCode) {
        const msg = `${candidate.modelId} [${candidate.apiVersion}]: ${
          firstAttempt.closeCode ? `code ${firstAttempt.closeCode}` : 'failed'
        }${firstAttempt.reason ? ` (${firstAttempt.reason})` : ''}`;
        console.warn('[MemoryHub][GeminiLive] Attempt failed:', msg);
        attemptErrors.push(msg);
      }

      // If API key itself is unauthorized/blocked, stop retrying other models
      if (
        firstAttempt.reason &&
        /api key|unauthenticated|permission denied|billing/i.test(firstAttempt.reason)
      ) {
        break;
      }

      // If 1007 (Invalid Argument), retry this model with a simplified setup payload
      // (e.g., some models reject speechConfig or transcription/tools combinations)
      if (firstAttempt.closeCode === 1007 && !this.isStopped) {
        const noSpeech = await this.connectWithModel(
          apiKey,
          candidate.modelId,
          candidate.apiVersion,
          'no_speech_config'
        );
        if (noSpeech.connected || this.isStopped) return;

        if (noSpeech.closeCode === 1007 && !this.isStopped) {
          const minimal = await this.connectWithModel(
            apiKey,
            candidate.modelId,
            candidate.apiVersion,
            'minimal'
          );
          if (minimal.connected || this.isStopped) return;
          if (minimal.reason) {
            attemptErrors.push(`${candidate.modelId} [minimal]: ${minimal.reason}`);
          }
        } else if (noSpeech.reason) {
          attemptErrors.push(`${candidate.modelId} [no_speech]: ${noSpeech.reason}`);
        }
      }
    }

    if (!this.isStopped) {
      const summary =
        attemptErrors.length > 0
          ? attemptErrors[0]
          : 'WebSocket connection timed out or closed before setup completed.';
      const isAuth = /api key|unauthenticated|permission denied/i.test(summary);
      this.callbacks.onStatusChange('error', 'Gemini Live API unavailable');
      this.callbacks.onError(
        `Gemini Live API failed — ${summary}`,
        isAuth ? 'auth_error' : 'api_error'
      );
      this.stop();
    }
  }

  private ensurePlaybackAudioContext(): AudioContext | null {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.playbackAudioCtx || this.playbackAudioCtx.state === 'closed') {
      try {
        this.playbackAudioCtx = new AudioCtx({ sampleRate: 24000 });
      } catch {
        // Fallback for Android WebView / devices that reject non-native sampleRate
        this.playbackAudioCtx = new AudioCtx();
      }
    }
    if (this.playbackAudioCtx.state === 'suspended') {
      this.playbackAudioCtx.resume().catch(() => {});
    }
    return this.playbackAudioCtx;
  }

  private buildSetupPayload(modelId: string, mode: SetupMode): Record<string, any> {
    const state = this.getState();
    const { contextText } = buildMinimalSystemContext(
      state,
      null,
      state.agentMemories || [],
      this.conversation?.rollingSummary
    );

    const liveSystemText = `${contextText}

LIVE VOICE MODE INSTRUCTIONS:
- You are in a real-time spoken voice conversation via Gemini Live.
- Automatically detect and respond in the exact language the user speaks (Hebrew or English).
- Keep spoken answers natural, warm, and concise (2-4 sentences unless the user asks for details).
- You can call all Memory Hub workspace tools during this voice conversation to check calendar events, tasks, pages, files, folders, emails, or to create/update items.`;

    const generationConfig: Record<string, any> = {
      responseModalities: ['AUDIO'],
    };

    if (mode === 'full') {
      generationConfig.speechConfig = {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: 'Kore',
          },
        },
      };
    }

    const setup: Record<string, any> = {
      model: `models/${modelId}`,
      generationConfig,
      systemInstruction: {
        parts: [{ text: liveSystemText }],
      },
    };

    if (mode !== 'minimal') {
      setup.inputAudioTranscription = {};
      setup.outputAudioTranscription = {};
      setup.tools = [
        {
          functionDeclarations: buildLiveFunctionDeclarations(AGENT_TOOL_DEFINITIONS),
        },
      ];
    }

    return { setup };
  }

  private connectWithModel(
    apiKey: string,
    modelId: string,
    apiVersion: 'v1beta' | 'v1alpha',
    setupMode: SetupMode
  ): Promise<ConnectAttemptResult> {
    return new Promise((resolve) => {
      let resolved = false;
      const settle = (result: ConnectAttemptResult) => {
        if (!resolved) {
          resolved = true;
          resolve(result);
        }
      };

      this.activeModelId = modelId;
      this.callbacks.onStatusChange(
        'connecting',
        `Connecting to ${modelId}${setupMode !== 'full' ? ` (${setupMode})` : ''}...`
      );

      const wsUrl = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.${apiVersion}.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(
        apiKey
      )}`;

      let ws: WebSocket;
      try {
        ws = new WebSocket(wsUrl);
      } catch (err: any) {
        settle({
          connected: false,
          reason: err?.message || 'Failed to open WebSocket',
        });
        return;
      }
      this.ws = ws;

      const setupTimeout = globalThis.setTimeout(() => {
        if (!this.setupCompleted) {
          try {
            ws.close();
          } catch {
            // ignore
          }
          settle({ connected: false, reason: 'Setup handshake timed out (8s)' });
        }
      }, 8000);

      ws.onopen = () => {
        const setupPayload = this.buildSetupPayload(modelId, setupMode);
        try {
          ws.send(JSON.stringify(setupPayload));
        } catch (err: any) {
          globalThis.clearTimeout(setupTimeout);
          settle({ connected: false, reason: err?.message || 'Failed to send setup payload' });
        }
      };

      ws.onmessage = async (event) => {
        let rawText = '';
        if (typeof event.data === 'string') {
          rawText = event.data;
        } else if (event.data instanceof Blob) {
          rawText = await event.data.text();
        } else if (event.data instanceof ArrayBuffer) {
          rawText = new TextDecoder('utf-8').decode(event.data);
        } else {
          return;
        }

        let msg: any;
        try {
          msg = JSON.parse(rawText);
        } catch {
          return;
        }

        if (msg.error) {
          const errMsg = msg.error?.message || JSON.stringify(msg.error);
          if (!this.setupCompleted) {
            globalThis.clearTimeout(setupTimeout);
            try {
              ws.close();
            } catch {
              // ignore
            }
            settle({ connected: false, closeCode: msg.error?.code, reason: errMsg });
            return;
          }
          this.callbacks.onStatusChange('error', 'Gemini Live API error');
          this.callbacks.onError(`Gemini Live error: ${errMsg}`, 'api_error');
          return;
        }

        if (msg.setupComplete) {
          globalThis.clearTimeout(setupTimeout);
          this.setupCompleted = true;
          this.callbacks.onModelResolved?.(modelId);
          this.startMicStreaming();
          this.callbacks.onStatusChange('listening', `Live (${modelId}) — speak naturally`);
          settle({ connected: true });
          return;
        }

        this.handleServerMessage(msg);
      };

      ws.onerror = () => {
        // Note: browser fires onclose immediately after onerror with the actual close code & reason,
        // so only settle immediately if socket didn't complete setup and won't deliver a close reason.
        if (this.setupCompleted && !this.isStopped) {
          this.callbacks.onStatusChange('error', 'Live connection interrupted');
          this.callbacks.onError('Gemini Live connection encountered a network error.', 'network_error');
        }
      };

      ws.onclose = (ev) => {
        globalThis.clearTimeout(setupTimeout);
        if (!this.setupCompleted) {
          settle({
            connected: false,
            closeCode: ev.code,
            reason: ev.reason || (ev.code === 1006 ? 'Connection closed abnormally (network or blocked)' : ''),
          });
        } else if (!this.isStopped) {
          this.flushTurnIfAny();
          this.stop();
          if (ev.code !== 1000) {
            this.callbacks.onError(
              `Gemini Live session closed (${ev.code})${ev.reason ? `: ${ev.reason}` : ''}`,
              'api_error'
            );
          }
        }
      };
    });
  }

  private startMicStreaming() {
    if (!this.micStream) return;

    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    this.inputAudioCtx = new AudioCtx();
    if (this.inputAudioCtx.state === 'suspended') {
      this.inputAudioCtx.resume().catch(() => {});
    }

    this.inputSource = this.inputAudioCtx.createMediaStreamSource(this.micStream);
    this.inputProcessor = this.inputAudioCtx.createScriptProcessor(4096, 1, 1);

    // Connect through a zero-gain node so onaudioprocess runs without ever echoing mic audio to speakers
    this.inputMuteGain = this.inputAudioCtx.createGain();
    this.inputMuteGain.gain.value = 0;

    this.inputProcessor.onaudioprocess = (ev) => {
      if (this.isStopped || this.isMuted || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
        if (this.isMuted) {
          this.callbacks.onAudioLevel?.(0, 'user');
        }
        return;
      }
      const inputData = ev.inputBuffer.getChannelData(0);

      // Compute normalized RMS voice activity level (0..1) for the Live Voice glow indicator
      if (this.callbacks.onAudioLevel && this.activePlaybackSources.size === 0) {
        let sumSq = 0;
        for (let i = 0; i < inputData.length; i += 4) {
          const s = inputData[i];
          sumSq += s * s;
        }
        const rms = Math.sqrt(sumSq / (inputData.length / 4));
        const normalized = Math.min(1, Math.max(0, (rms - 0.008) * 7.5));
        this.callbacks.onAudioLevel(normalized, 'user');
      }

      const base64Pcm = downsampleTo16kPcmBase64(inputData, this.inputAudioCtx!.sampleRate);

      try {
        // Use current `realtimeInput.audio` schema (replaces deprecated `mediaChunks`)
        this.ws.send(
          JSON.stringify({
            realtimeInput: {
              audio: {
                mimeType: 'audio/pcm;rate=16000',
                data: base64Pcm,
              },
            },
          })
        );
      } catch {
        // ignore transient send failure
      }
    };

    this.inputSource.connect(this.inputProcessor);
    this.inputProcessor.connect(this.inputMuteGain);
    this.inputMuteGain.connect(this.inputAudioCtx.destination);
  }

  private enqueueAudioChunk(base64Pcm: string) {
    const ctx = this.ensurePlaybackAudioContext();
    if (!ctx) return;

    const floatSamples = decodeBase64Pcm24kToFloat32(base64Pcm);
    if (floatSamples.length === 0) return;

    if (this.callbacks.onAudioLevel) {
      let sumSq = 0;
      for (let i = 0; i < floatSamples.length; i += 4) {
        const s = floatSamples[i];
        sumSq += s * s;
      }
      const rms = Math.sqrt(sumSq / (floatSamples.length / 4));
      const normalized = Math.min(1, Math.max(0.18, rms * 4.5));
      this.callbacks.onAudioLevel(normalized, 'assistant');
    }

    const buffer = ctx.createBuffer(1, floatSamples.length, 24000);
    buffer.getChannelData(0).set(floatSamples);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);

    const now = ctx.currentTime;
    const startAt = Math.max(now, this.nextPlaybackTime);
    this.nextPlaybackTime = startAt + buffer.duration;

    this.activePlaybackSources.add(source);
    source.onended = () => {
      this.activePlaybackSources.delete(source);
      if (this.activePlaybackSources.size === 0 && !this.isStopped) {
        this.callbacks.onStatusChange('listening', `Live (${this.activeModelId}) — listening`);
      }
    };

    this.callbacks.onStatusChange('speaking', 'AI is speaking...');
    source.start(startAt);
  }

  private stopPlaybackQueue() {
    for (const src of this.activePlaybackSources) {
      try {
        src.stop();
      } catch {
        // ignore
      }
    }
    this.activePlaybackSources.clear();
    this.nextPlaybackTime = 0;
  }

  private async handleServerMessage(msg: any) {
    // 1. Token usage metadata
    if (msg.usageMetadata) {
      const um = msg.usageMetadata;
      const prompt = Number(um.promptTokenCount) || 0;
      const completion = Number(um.candidatesTokenCount || um.responseTokenCount) || 0;
      const thoughts = Number(um.thoughtsTokenCount) || 0;
      const total = Number(um.totalTokenCount) || prompt + completion + thoughts;
      this.turnTokenUsage = {
        promptTokens: prompt,
        completionTokens: completion,
        thoughtsTokens: thoughts,
        totalTokens: total,
        rounds: (this.turnTokenUsage.rounds || 0) + 1,
      };
    }

    // 2. Native Tool Calling mid-voice-conversation
    if (msg.toolCall?.functionCalls && Array.isArray(msg.toolCall.functionCalls)) {
      await this.handleLiveToolCalls(msg.toolCall.functionCalls);
      return;
    }

    // 3. Server Content (audio, transcripts, interruption, turn completion)
    const sc = msg.serverContent;
    if (!sc) return;

    if (sc.interrupted) {
      this.stopPlaybackQueue();
      this.callbacks.onStatusChange('listening', `Live (${this.activeModelId}) — listening`);
    }

    if (sc.inputTranscription?.text) {
      this.userTranscript += sc.inputTranscription.text;
      this.callbacks.onLiveTranscript?.({
        userText: this.userTranscript.trim(),
        assistantText: this.assistantTranscript.trim(),
      });
    }

    if (sc.outputTranscription?.text) {
      this.assistantTranscript += sc.outputTranscription.text;
      this.callbacks.onLiveTranscript?.({
        userText: this.userTranscript.trim(),
        assistantText: this.assistantTranscript.trim(),
      });
    }

    const parts: any[] = sc.modelTurn?.parts || [];
    for (const part of parts) {
      if (part.inlineData?.data && String(part.inlineData?.mimeType || '').includes('audio/pcm')) {
        this.enqueueAudioChunk(part.inlineData.data);
      } else if (part.text && !part.thought && !sc.outputTranscription?.text) {
        this.assistantTranscript += part.text;
        this.callbacks.onLiveTranscript?.({
          userText: this.userTranscript.trim(),
          assistantText: this.assistantTranscript.trim(),
        });
      }
    }

    if (sc.turnComplete) {
      this.flushTurnIfAny();
    }
  }

  private async handleLiveToolCalls(
    functionCalls: Array<{ id?: string; name: string; args?: Record<string, any> }>
  ) {
    this.callbacks.onStatusChange('tool_running', 'Running workspace tools...');

    const state = this.getState();
    const { allowedProjectIds, excludedProjectIds, defaultProjectId } =
      buildMinimalSystemContext(state, null, state.agentMemories || []);

    const toolCtx = {
      state,
      allowedProjectIds,
      excludedProjectIds,
      defaultProjectId,
      executors: this.getExecutors(),
      citations: this.citations,
      createdItems: this.createdItems,
      editProposals: this.editProposals,
      seenToolSignatures: this.seenToolSignatures,
      onPlanCreated: () => {},
      setDeletionSuggestion: (s: NonNullable<AgentMessage['deletionSuggestion']>) => {
        this.deletionSuggestion = s;
      },
    };

    const functionResponses: Array<{ id?: string; name: string; response: Record<string, unknown> }> =
      [];

    for (const fc of functionCalls) {
      this.callbacks.onToolActivity?.(`Running ${fc.name}...`);
      const outcome = await executeAgentToolWithGuardrails(fc.name, fc.args || {}, toolCtx);
      this.toolCalls.push({
        name: fc.name,
        summary: outcome.logSummary,
        ok: outcome.ok,
      });
      this.callbacks.onToolActivity?.(outcome.logSummary);
      functionResponses.push({
        id: fc.id,
        name: fc.name,
        response: { output: outcome.result },
      });
    }

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(
        JSON.stringify({
          toolResponse: {
            functionResponses,
          },
        })
      );
    }
  }

  private flushTurnIfAny() {
    const userText = this.userTranscript.trim();
    const assistantText = this.assistantTranscript.trim();
    const hasSideEffects =
      this.toolCalls.length > 0 ||
      this.editProposals.length > 0 ||
      this.createdItems.length > 0 ||
      Boolean(this.deletionSuggestion);

    if (userText || assistantText || hasSideEffects) {
      this.callbacks.onTurnComplete({
        userText,
        assistantText,
        modelUsed: `gemini-live:${this.activeModelId}`,
        tokenUsage:
          this.turnTokenUsage.totalTokens > 0 ? { ...this.turnTokenUsage } : undefined,
        editProposals: [...this.editProposals],
        toolCalls: [...this.toolCalls],
        citations: [...this.citations],
        createdItems: [...this.createdItems],
        deletionSuggestion: this.deletionSuggestion,
      });
    }

    // Reset per-turn buffers for the next spoken turn in the same live session
    this.userTranscript = '';
    this.assistantTranscript = '';
    this.citations = [];
    this.createdItems = [];
    this.editProposals = [];
    this.toolCalls = [];
    this.seenToolSignatures.clear();
    this.deletionSuggestion = undefined;
    this.turnTokenUsage = {
      promptTokens: 0,
      completionTokens: 0,
      thoughtsTokens: 0,
      totalTokens: 0,
      rounds: 0,
    };
    this.callbacks.onLiveTranscript?.({ userText: '', assistantText: '' });
  }

  public stop() {
    if (this.isStopped) return;
    this.isStopped = true;
    this.stopPlaybackQueue();

    if (this.inputProcessor) {
      try {
        this.inputProcessor.disconnect();
      } catch {
        // ignore
      }
      this.inputProcessor = null;
    }

    if (this.inputSource) {
      try {
        this.inputSource.disconnect();
      } catch {
        // ignore
      }
      this.inputSource = null;
    }

    if (this.inputMuteGain) {
      try {
        this.inputMuteGain.disconnect();
      } catch {
        // ignore
      }
      this.inputMuteGain = null;
    }

    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }

    if (this.inputAudioCtx) {
      this.inputAudioCtx.close().catch(() => {});
      this.inputAudioCtx = null;
    }

    if (this.playbackAudioCtx) {
      this.playbackAudioCtx.close().catch(() => {});
      this.playbackAudioCtx = null;
    }

    if (this.ws) {
      try {
        if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
          this.ws.close(1000, 'User ended Gemini Live session');
        }
      } catch {
        // ignore
      }
      this.ws = null;
    }

    this.callbacks.onStatusChange('idle');
  }
}
