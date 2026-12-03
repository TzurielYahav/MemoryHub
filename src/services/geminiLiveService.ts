/**
 * Gemini Live API (BidiGenerateContent) Real-Time Voice Chat Service
 *
 * - Auto-discovers the best available `bidiGenerateContent` Live model for the user's API key.
 * - Streams 16kHz 16-bit PCM microphone audio over WebSocket (`wss://`).
 * - Plays back 24kHz 16-bit PCM native audio responses with instant barge-in interruption.
 * - Executes Memory Hub workspace tools with deterministic guardrails mid-conversation.
 * - Streams live input/output transcripts & token usage back to the chat UI.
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
  onTurnComplete: (turn: GeminiLiveTurnPayload) => void;
  onError: (message: string) => void;
}

const FALLBACK_LIVE_MODELS = [
  'gemini-3.8-live',
  'gemini-2.5-flash-native-audio-preview-12-2025',
  'gemini-2.5-flash-native-audio-preview-09-2025',
  'gemini-2.0-flash-live-001',
];

/**
 * Discovers Live models supporting `bidiGenerateContent` for the given Gemini API key.
 */
export async function discoverGeminiLiveModels(apiKey: string): Promise<string[]> {
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 6000);
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
      { signal: controller.signal }
    );
    window.clearTimeout(timer);

    if (res.ok) {
      const data = await res.json();
      const rawModels: any[] = Array.isArray(data?.models) ? data.models : [];
      const liveModels = rawModels
        .filter((m) => {
          const methods: string[] = Array.isArray(m?.supportedGenerationMethods)
            ? m.supportedGenerationMethods
            : [];
          return methods.includes('bidiGenerateContent');
        })
        .map((m) => String(m.name || '').replace(/^models\//, '').trim())
        .filter(Boolean);

      if (liveModels.length > 0) {
        liveModels.sort((a, b) => {
          const score = (name: string) => {
            const l = name.toLowerCase();
            let s = 0;
            if (l.startsWith('gemini-4')) s += 300;
            else if (l.startsWith('gemini-3')) s += 250;
            else if (l.startsWith('gemini-2.5')) s += 200;
            else if (l.startsWith('gemini-2.0')) s += 150;
            if (l.includes('native-audio')) s += 50;
            if (l.includes('live')) s += 40;
            if (l.includes('exp')) s -= 20;
            return -s;
          };
          return score(a) - score(b);
        });
        return liveModels;
      }
    }
  } catch {
    // Fall back to curated Live model candidates
  }
  return [...FALLBACK_LIVE_MODELS];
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

export class GeminiLiveVoiceSession {
  private ws: WebSocket | null = null;
  private micStream: MediaStream | null = null;
  private inputAudioCtx: AudioContext | null = null;
  private inputProcessor: ScriptProcessorNode | null = null;
  private inputSource: MediaStreamAudioSourceNode | null = null;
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
        'Gemini Live voice chat requires a Gemini API key. Add it in Settings → AI Provider API Keys.'
      );
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      this.callbacks.onStatusChange('error', 'Microphone unavailable');
      this.callbacks.onError('Your browser does not support microphone capture.');
      return;
    }

    this.callbacks.onStatusChange('connecting', 'Discovering Gemini Live model...');

    const candidateModels = await discoverGeminiLiveModels(apiKey);
    if (this.isStopped) return;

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
        err?.message || 'Microphone permission was denied. Allow microphone access to use Gemini Live.'
      );
      return;
    }

    if (this.isStopped) {
      this.stop();
      return;
    }

    // Try candidate live models until setup succeeds
    for (let i = 0; i < candidateModels.length; i++) {
      const modelId = candidateModels[i];
      const connected = await this.connectWithModel(apiKey, modelId);
      if (connected || this.isStopped) {
        return;
      }
    }

    if (!this.isStopped) {
      this.callbacks.onStatusChange('error', 'Could not connect to Gemini Live');
      this.callbacks.onError(
        'Could not open a Gemini Live session with your API key. Check your internet connection and Gemini API key permissions.'
      );
      this.stop();
    }
  }

  private connectWithModel(apiKey: string, modelId: string): Promise<boolean> {
    return new Promise((resolve) => {
      let resolved = false;
      const settle = (ok: boolean) => {
        if (!resolved) {
          resolved = true;
          resolve(ok);
        }
      };

      this.activeModelId = modelId;
      this.callbacks.onStatusChange('connecting', `Connecting to ${modelId}...`);

      const wsUrl = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(
        apiKey
      )}`;

      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      const setupTimeout = window.setTimeout(() => {
        if (!this.setupCompleted) {
          try {
            ws.close();
          } catch {
            // ignore
          }
          settle(false);
        }
      }, 8000);

      ws.onopen = () => {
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

        const setupPayload = {
          setup: {
            model: `models/${modelId}`,
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: {
                    voiceName: 'Kore',
                  },
                },
              },
            },
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            systemInstruction: {
              parts: [{ text: liveSystemText }],
            },
            tools: [
              {
                functionDeclarations: AGENT_TOOL_DEFINITIONS.map((t) => ({
                  name: t.name,
                  description: t.description,
                  parameters: t.parameters,
                })),
              },
            ],
          },
        };

        ws.send(JSON.stringify(setupPayload));
      };

      ws.onmessage = async (event) => {
        let rawText = '';
        if (typeof event.data === 'string') {
          rawText = event.data;
        } else if (event.data instanceof Blob) {
          rawText = await event.data.text();
        } else {
          return;
        }

        let msg: any;
        try {
          msg = JSON.parse(rawText);
        } catch {
          return;
        }

        if (msg.setupComplete) {
          window.clearTimeout(setupTimeout);
          this.setupCompleted = true;
          this.callbacks.onModelResolved?.(modelId);
          this.startMicStreaming();
          this.callbacks.onStatusChange('listening', `Live (${modelId}) — speak naturally`);
          settle(true);
          return;
        }

        this.handleServerMessage(msg);
      };

      ws.onerror = () => {
        window.clearTimeout(setupTimeout);
        if (!this.setupCompleted) {
          settle(false);
        } else if (!this.isStopped) {
          this.callbacks.onStatusChange('error', 'Live connection interrupted');
          this.callbacks.onError('Gemini Live connection encountered a network error.');
        }
      };

      ws.onclose = (ev) => {
        window.clearTimeout(setupTimeout);
        if (!this.setupCompleted) {
          settle(false);
        } else if (!this.isStopped) {
          this.flushTurnIfAny();
          this.stop();
          if (ev.code !== 1000 && ev.reason) {
            this.callbacks.onError(`Gemini Live session closed: ${ev.reason}`);
          }
        }
      };
    });
  }

  private startMicStreaming() {
    if (!this.micStream) return;

    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    this.inputAudioCtx = new AudioCtx();
    this.inputSource = this.inputAudioCtx.createMediaStreamSource(this.micStream);
    this.inputProcessor = this.inputAudioCtx.createScriptProcessor(4096, 1, 1);

    this.inputProcessor.onaudioprocess = (ev) => {
      if (this.isStopped || this.isMuted || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
        return;
      }
      const inputData = ev.inputBuffer.getChannelData(0);
      const base64Pcm = downsampleTo16kPcmBase64(inputData, this.inputAudioCtx!.sampleRate);

      try {
        this.ws.send(
          JSON.stringify({
            realtimeInput: {
              mediaChunks: [
                {
                  mimeType: 'audio/pcm;rate=16000',
                  data: base64Pcm,
                },
              ],
            },
          })
        );
      } catch {
        // ignore transient send failure
      }
    };

    this.inputSource.connect(this.inputProcessor);
    this.inputProcessor.connect(this.inputAudioCtx.destination);
  }

  private enqueueAudioChunk(base64Pcm: string) {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!this.playbackAudioCtx) {
      this.playbackAudioCtx = new AudioCtx({ sampleRate: 24000 });
    }
    if (this.playbackAudioCtx.state === 'suspended') {
      this.playbackAudioCtx.resume().catch(() => {});
    }

    const floatSamples = decodeBase64Pcm24kToFloat32(base64Pcm);
    if (floatSamples.length === 0) return;

    const buffer = this.playbackAudioCtx.createBuffer(1, floatSamples.length, 24000);
    buffer.getChannelData(0).set(floatSamples);

    const source = this.playbackAudioCtx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.playbackAudioCtx.destination);

    const now = this.playbackAudioCtx.currentTime;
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
        response: outcome.result,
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
