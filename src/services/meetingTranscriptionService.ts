/**
 * Memory Hub — Gemini Native Audio Meeting Transcription & Intelligence Service
 *
 * Built from scratch exclusively around Gemini Native Audio:
 * - Preserves mid-sentence multilingual code-switching (e.g. Hebrew + English in the same sentence)
 * - Understands dual-channel stereo recordings (Left = Microphone / "Me", Right = Device / Remote speakers)
 * - Uploads audio once via the Gemini Files API (resumable upload, up to 2 GB) with seamless
 *   inlineData fallback for smaller clips (< 14 MB)
 * - Automatically splits long meetings (> 12 min) into 10-minute windowed transcription passes
 *   over the same uploaded file URI while carrying forward speaker labels for consistency
 * - Extracts structured summary, key points, decisions, and actionable task suggestions
 *   incorporating the user's live notes and timestamped bookmarks
 */

import {
  AgentTokenUsage,
  AppSettings,
  MeetingBookmark,
  MeetingTaskSuggestion,
  PriorityLevel,
  SpeakerVoiceProfile,
  TranscriptSegment,
} from '../types/domain';
import { discoverAvailableGeminiModels } from './mediaAiService';

export type MeetingTranscriptionStage =
  | 'uploading'
  | 'transcribing'
  | 'summarizing'
  | 'completed';

export interface MeetingTranscriptionProgress {
  stage: MeetingTranscriptionStage;
  message: string;
  chunkIndex?: number;
  totalChunks?: number;
}

export interface MeetingTranscriptionOutput {
  speakerLabels: Record<string, string>;
  segments: TranscriptSegment[];
  summary: string;
  keyPoints: string[];
  decisions: string[];
  taskSuggestions: MeetingTaskSuggestion[];
  modelUsed: string;
  tokenUsage?: AgentTokenUsage;
}

const GEMINI_AUDIO_PREFERRED_MODELS = [
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
  'gemini-3-flash-preview',
  'gemini-2.5-flash',
  'gemini-2.5-pro',
  'gemini-2.0-flash',
];

const WINDOW_DURATION_SEC = 600; // 10 minutes per pass for long meetings
const LONG_MEETING_THRESHOLD_SEC = 720; // > 12 minutes triggers windowed passes
const INLINE_AUDIO_MAX_BYTES = 14 * 1024 * 1024; // ~14 MB safe inlineData threshold

export function detectTextLanguageTag(text: string): 'he' | 'en' | 'mixed' {
  const hebrewMatches = text.match(/[\u0590-\u05FF]/g) || [];
  const latinMatches = text.match(/[A-Za-z]/g) || [];
  const heCount = hebrewMatches.length;
  const enCount = latinMatches.length;

  if (heCount >= 2 && enCount >= 2) return 'mixed';
  if (heCount > enCount) return 'he';
  if (enCount > 0) return 'en';
  return 'en';
}

export function formatMmSs(sec: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function dataUrlToBytes(dataUrl: string): { bytes: Uint8Array; mimeType: string; base64: string } {
  const match = /^data:([^;,]+)(?:;[^,]*)?,(.*)$/s.exec(dataUrl);
  const rawMime = (match?.[1] || 'audio/webm').split(';')[0].trim().toLowerCase();
  const base64 = (match?.[2] || dataUrl).replace(/\s+/g, '');

  const normalizedMime = normalizeGeminiAudioMime(rawMime);

  if (typeof atob === 'function') {
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return { bytes, mimeType: normalizedMime, base64 };
  }

  // Node / Vitest fallback
  const buf = Buffer.from(base64, 'base64');
  return { bytes: new Uint8Array(buf), mimeType: normalizedMime, base64 };
}

export function normalizeGeminiAudioMime(rawMime: string): string {
  const base = (rawMime || 'audio/webm').split(';')[0].trim().toLowerCase();
  if (base === 'audio/m4a' || base === 'audio/x-m4a') return 'audio/mp4';
  if (base === 'audio/wave' || base === 'audio/x-wav') return 'audio/wav';
  if (base === 'audio/mp3') return 'audio/mpeg';
  if (base === 'video/webm') return 'audio/webm';
  return base || 'audio/webm';
}

function parseJsonSafe<T>(rawText: string): T | null {
  if (!rawText) return null;
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : trimmed).trim();

  try {
    return JSON.parse(candidate) as T;
  } catch {
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(candidate.slice(firstBrace, lastBrace + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function addTokenUsage(a: AgentTokenUsage | undefined, b: AgentTokenUsage | undefined): AgentTokenUsage | undefined {
  if (!a && !b) return undefined;
  return {
    promptTokens: (a?.promptTokens || 0) + (b?.promptTokens || 0),
    completionTokens: (a?.completionTokens || 0) + (b?.completionTokens || 0),
    thoughtsTokens: (a?.thoughtsTokens || 0) + (b?.thoughtsTokens || 0),
    totalTokens: (a?.totalTokens || 0) + (b?.totalTokens || 0),
  };
}

function extractGeminiUsage(data: any): AgentTokenUsage | undefined {
  const u = data?.usageMetadata;
  if (!u) return undefined;
  const promptTokens = Number(u.promptTokenCount || 0);
  const completionTokens = Number(u.candidatesTokenCount || 0);
  const thoughtsTokens = Number(u.thoughtsTokenCount || 0);
  const totalTokens = Number(u.totalTokenCount || promptTokens + completionTokens + thoughtsTokens);
  if (totalTokens <= 0) return undefined;
  return { promptTokens, completionTokens, thoughtsTokens, totalTokens };
}

/**
 * Uploads an audio buffer once to the Gemini Files API using resumable upload
 * so multi-minute / multi-hour meetings do not hit inlineData size limits.
 */
async function uploadAudioToGeminiFilesApi(
  apiKey: string,
  bytes: Uint8Array,
  mimeType: string,
  displayName: string
): Promise<{ fileUri: string; fileName: string } | null> {
  try {
    const startRes = await fetch(
      `https://generativelanguage.googleapis.com/upload/v1beta/files?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: {
          'X-Goog-Upload-Protocol': 'resumable',
          'X-Goog-Upload-Command': 'start',
          'X-Goog-Upload-Header-Content-Length': String(bytes.byteLength),
          'X-Goog-Upload-Header-Content-Type': mimeType,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ file: { display_name: displayName } }),
      }
    );

    if (!startRes.ok) return null;
    const uploadUrl = startRes.headers.get('x-goog-upload-url');
    if (!uploadUrl) return null;

    const uploadBody = new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
      type: mimeType,
    });

    const uploadRes = await fetch(uploadUrl, {
      method: 'POST',
      headers: {
        'Content-Length': String(bytes.byteLength),
        'X-Goog-Upload-Offset': '0',
        'X-Goog-Upload-Command': 'upload, finalize',
      },
      body: uploadBody,
    });

    if (!uploadRes.ok) return null;
    const json = await uploadRes.json();
    const fileObj = json?.file || json;
    const fileUri: string | undefined = fileObj?.uri;
    const fileName: string | undefined = fileObj?.name;
    if (!fileUri || !fileName) return null;

    // Wait briefly if file is still in PROCESSING state
    let stateStr: string = fileObj?.state || 'ACTIVE';
    for (let attempt = 0; attempt < 20 && stateStr === 'PROCESSING'; attempt++) {
      await new Promise((r) => setTimeout(r, 1500));
      const pollRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/${fileName}?key=${encodeURIComponent(apiKey)}`
      );
      if (!pollRes.ok) break;
      const pollJson = await pollRes.json();
      stateStr = pollJson?.state || 'ACTIVE';
      if (stateStr === 'FAILED') return null;
    }

    return { fileUri, fileName };
  } catch {
    return null;
  }
}

async function deleteGeminiUploadedFile(apiKey: string, fileName: string): Promise<void> {
  try {
    await fetch(
      `https://generativelanguage.googleapis.com/v1beta/${fileName}?key=${encodeURIComponent(apiKey)}`,
      { method: 'DELETE' }
    );
  } catch {
    // Best-effort cleanup
  }
}

async function resolveAudioModelCandidates(
  apiKey: string,
  preferredModelId?: string
): Promise<{ apiVersion: 'v1beta' | 'v1'; models: string[] }> {
  const ordered: string[] = [];
  if (preferredModelId && preferredModelId.trim().startsWith('gemini')) {
    ordered.push(preferredModelId.trim());
  }

  try {
    const discovery = await discoverAvailableGeminiModels(apiKey);
    for (const m of GEMINI_AUDIO_PREFERRED_MODELS) {
      if (discovery.models.includes(m) && !ordered.includes(m)) {
        ordered.push(m);
      }
    }
    for (const m of discovery.models) {
      if (!ordered.includes(m)) ordered.push(m);
    }
    if (ordered.length > 0) {
      return { apiVersion: discovery.apiVersion, models: ordered.slice(0, 6) };
    }
  } catch {
    // Fallback to static candidates
  }

  for (const m of GEMINI_AUDIO_PREFERRED_MODELS) {
    if (!ordered.includes(m)) ordered.push(m);
  }
  return { apiVersion: 'v1beta', models: ordered.slice(0, 6) };
}

async function callGeminiAudioJson<T>(params: {
  apiKey: string;
  apiVersion: 'v1beta' | 'v1';
  models: string[];
  audioPart: Record<string, unknown>;
  referenceParts?: Array<Record<string, unknown>>;
  prompt: string;
}): Promise<{ data: T; modelUsed: string; tokenUsage?: AgentTokenUsage }> {
  let lastError = 'Gemini audio request failed.';

  for (const model of params.models) {
    const endpoint = `https://generativelanguage.googleapis.com/${params.apiVersion}/models/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(params.apiKey)}`;

    try {
      const requestParts: Array<Record<string, unknown>> = [
        ...(params.referenceParts || []),
        params.audioPart,
        { text: params.prompt },
      ];

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: requestParts,
            },
          ],
          generationConfig: {
            temperature: 0.1,
            responseMimeType: 'application/json',
          },
        }),
      });

      if (!res.ok) {
        let detail = '';
        try {
          const errBody = await res.json();
          detail = errBody?.error?.message || '';
        } catch {
          // ignore
        }
        lastError = `Gemini (${model}) returned HTTP ${res.status}${detail ? `: ${detail}` : ''}`;
        if (res.status === 401 || res.status === 403) {
          throw new Error(`Invalid Gemini API key (${res.status})${detail ? `: ${detail}` : ''}`);
        }
        // Try next candidate model on 404/429/5xx/unsupported audio
        continue;
      }

      const json = await res.json();
      const rawText =
        json?.candidates?.[0]?.content?.parts
          ?.map((p: any) => (typeof p?.text === 'string' ? p.text : ''))
          .join('\n') || '';
      const parsed = parseJsonSafe<T>(rawText);
      if (!parsed) {
        lastError = `Gemini (${model}) returned non-JSON transcription output.`;
        continue;
      }

      return {
        data: parsed,
        modelUsed: `gemini:${model}`,
        tokenUsage: extractGeminiUsage(json),
      };
    } catch (err: any) {
      if (err?.message?.startsWith('Invalid Gemini API key')) throw err;
      lastError = err?.message || lastError;
    }
  }

  throw new Error(lastError);
}

interface RawSegmentDto {
  speakerId?: string;
  speakerLabel?: string;
  startTimeSec?: number;
  endTimeSec?: number;
  text?: string;
}

interface SinglePassResponseDto {
  speakerLabels?: Record<string, string>;
  segments?: RawSegmentDto[];
  summary?: string;
  keyPoints?: string[];
  decisions?: string[];
  taskSuggestions?: Array<{
    title?: string;
    description?: string;
    priority?: string;
    dueDate?: string;
  }>;
}

interface WindowTranscriptDto {
  speakerLabels?: Record<string, string>;
  segments?: RawSegmentDto[];
}

interface SummaryOnlyDto {
  summary?: string;
  keyPoints?: string[];
  decisions?: string[];
  taskSuggestions?: Array<{
    title?: string;
    description?: string;
    priority?: string;
    dueDate?: string;
  }>;
}

function buildCaptureChannelInstructions(captureMode: 'mic_only' | 'mic_and_system_audio'): string {
  if (captureMode === 'mic_and_system_audio') {
    return [
      'AUDIO CHANNEL LAYOUT (STEREO DUAL-CHANNEL):',
      '- This recording captures BOTH the user microphone (Left channel) and device/system audio from remote speakers or video/lecture playback (Right channel).',
      '- Label the local microphone speaker as speakerId "speaker_me" with speakerLabels["speaker_me"] = "Me".',
      '- Label distinct remote/device speakers as "speaker_1", "speaker_2", "speaker_3", etc. (or use their real name if clearly stated in the conversation).',
    ].join('\n');
  }
  return [
    'AUDIO CHANNEL LAYOUT (MICROPHONE):',
    '- Separate distinct voices into consistent speaker IDs ("speaker_1", "speaker_2", etc.) and provide readable labels in speakerLabels (or real names if introduced in the audio).',
  ].join('\n');
}

function buildCodeSwitchingRules(): string {
  return [
    'STRICT MULTILINGUAL & CODE-SWITCHING RULES:',
    '- Speakers may freely mix multiple languages WITHIN THE SAME SENTENCE (especially Hebrew + English, e.g. "תעשה refactor ל-auth service לפני ה-deploy").',
    '- Transcribe EVERY word verbatim in its ORIGINAL spoken language and script (Hebrew in Hebrew script, English in Latin script, etc.).',
    '- NEVER translate English words into Hebrew or Hebrew words into English.',
    '- NEVER phonetically transliterate English technical/borrowed terms into Hebrew letters (write "deploy", "backend", "API", "deadline", not "דיפלוי").',
    '- Keep natural punctuation and clear turn boundaries.',
    '- Do NOT hallucinate speech during silence or background noise.',
  ].join('\n');
}

function formatBookmarksAndNotesContext(
  userLiveNotes: string,
  bookmarks?: MeetingBookmark[]
): string {
  const lines: string[] = [];
  if (bookmarks && bookmarks.length > 0) {
    lines.push('USER TIMESTAMP BOOKMARKS MARKED DURING RECORDING:');
    for (const bm of bookmarks) {
      lines.push(`- [${formatMmSs(bm.timeSec)}] ${bm.label || 'Important moment'}`);
    }
  }
  if (userLiveNotes.trim()) {
    lines.push('USER LIVE NOTES WRITTEN DURING MEETING:');
    lines.push(userLiveNotes.trim());
  }
  return lines.join('\n');
}

function normalizePriority(raw?: string): PriorityLevel {
  const v = (raw || '').toLowerCase().trim();
  if (v === 'high' || v === 'medium' || v === 'low' || v === 'none') return v;
  return 'medium';
}

function normalizeSegmentsAndLabels(
  rawSegments: RawSegmentDto[] | undefined,
  rawLabels: Record<string, string> | undefined,
  captureMode: 'mic_only' | 'mic_and_system_audio',
  minSec = 0,
  maxSec?: number
): { segments: TranscriptSegment[]; speakerLabels: Record<string, string> } {
  const speakerLabels: Record<string, string> = { ...(rawLabels || {}) };
  const segments: TranscriptSegment[] = [];

  for (let i = 0; i < (rawSegments || []).length; i++) {
    const item = rawSegments![i];
    const text = (item?.text || '').trim();
    if (!text) continue;

    const rawId = (item?.speakerId || '').trim();
    const speakerId =
      rawId ||
      (captureMode === 'mic_and_system_audio' ? 'speaker_1' : 'speaker_1');

    if (!speakerLabels[speakerId]) {
      if (item?.speakerLabel?.trim()) {
        speakerLabels[speakerId] = item.speakerLabel.trim();
      } else if (speakerId === 'speaker_me') {
        speakerLabels[speakerId] = 'Me';
      } else {
        const numMatch = speakerId.match(/(\d+)$/);
        speakerLabels[speakerId] = numMatch ? `Speaker ${numMatch[1]}` : speakerId;
      }
    }

    let start = Number(item?.startTimeSec);
    let end = Number(item?.endTimeSec);
    if (!Number.isFinite(start) || start < 0) start = minSec;
    if (maxSec !== undefined && start > maxSec) start = maxSec;
    if (!Number.isFinite(end) || end < start) end = start + 3;
    if (maxSec !== undefined && end > maxSec) end = maxSec;

    segments.push({
      id: `seg-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 5)}`,
      speakerId,
      startTimeSec: Math.round(start),
      endTimeSec: Math.round(end),
      text,
      language: detectTextLanguageTag(text),
    });
  }

  segments.sort((a, b) => a.startTimeSec - b.startTimeSec);
  return { segments, speakerLabels };
}

function normalizeTaskSuggestions(
  raw: SinglePassResponseDto['taskSuggestions']
): MeetingTaskSuggestion[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item, idx) => {
      const title = (item?.title || '').trim();
      if (!title) return null;
      return {
        id: `mtask-${Date.now()}-${idx}`,
        title,
        description: (item?.description || '').trim(),
        priority: normalizePriority(item?.priority),
        dueDate:
          item?.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(item.dueDate.trim())
            ? item.dueDate.trim()
            : undefined,
        status: 'pending' as const,
      };
    })
    .filter(Boolean) as MeetingTaskSuggestion[];
}

function buildVoiceProfileReferenceParts(
  profiles?: SpeakerVoiceProfile[]
): { parts: Array<Record<string, unknown>>; instructions: string } {
  const usable = (profiles || []).filter((p) => Boolean(p.sampleAudioDataUrl)).slice(0, 6);
  if (usable.length === 0) {
    return { parts: [], instructions: '' };
  }

  const parts: Array<Record<string, unknown>> = [
    {
      text: 'KNOWN SPEAKER REFERENCE VOICE SAMPLES (listen to these short voice samples first to identify matching voices in the main meeting recording that follows):',
    },
  ];
  const namesList: string[] = [];

  for (const prof of usable) {
    const { base64, mimeType } = dataUrlToBytes(prof.sampleAudioDataUrl!);
    const desc = prof.roleOrNotes ? ` (${prof.roleOrNotes})` : '';
    namesList.push(`"${prof.name}"${desc}`);
    parts.push({ text: `Voice sample for known speaker "${prof.name}"${desc}:` });
    parts.push({
      inlineData: {
        mimeType: normalizeGeminiAudioMime(prof.sampleAudioMimeType || mimeType),
        data: base64,
      },
    });
  }

  parts.push({ text: 'MAIN MEETING RECORDING TO TRANSCRIBE:' });

  const instructions = [
    'LONG-TERM SPEAKER VOICE IDENTIFICATION:',
    `- You were provided reference voice samples for: ${namesList.join(', ')}.`,
    '- Whenever a speaker in the main meeting recording clearly matches one of these reference voices, use that EXACT name in speakerLabels (e.g. speakerLabels["speaker_1"] = "Dani").',
    '- Only assign a known profile name when the voice genuinely matches; keep unrecognized voices labeled as "Speaker 1", "Speaker 2", etc.',
  ].join('\n');

  return { parts, instructions };
}

/**
 * Main entry point: transcribes & summarizes a recorded meeting using Gemini Native Audio.
 */
export async function transcribeMeetingWithGemini(params: {
  audioDataUrl: string;
  audioMimeType?: string;
  durationSec: number;
  captureMode: 'mic_only' | 'mic_and_system_audio';
  title: string;
  userLiveNotes: string;
  bookmarks?: MeetingBookmark[];
  speakerProfiles?: SpeakerVoiceProfile[];
  knownSpeakerNames?: string[];
  settings: AppSettings;
  onProgress?: (progress: MeetingTranscriptionProgress) => void;
}): Promise<MeetingTranscriptionOutput> {
  const apiKey = params.settings.apiKeys.gemini?.trim();
  if (!apiKey) {
    throw new Error(
      'Gemini API key is missing. Add your Gemini API key in Settings to transcribe meetings.'
    );
  }
  if (!params.audioDataUrl) {
    throw new Error('No recorded audio was found for this meeting.');
  }

  const { bytes, mimeType: detectedMime, base64 } = dataUrlToBytes(params.audioDataUrl);
  const mimeType = normalizeGeminiAudioMime(params.audioMimeType || detectedMime);
  const { apiVersion, models } = await resolveAudioModelCandidates(
    apiKey,
    params.settings.selectedProvider === 'gemini' ? params.settings.selectedModelId : undefined
  );

  // Upload via Gemini Files API for larger recordings (or long meetings that need multiple windowed passes)
  const shouldUseFilesApi =
    bytes.byteLength > INLINE_AUDIO_MAX_BYTES || params.durationSec > LONG_MEETING_THRESHOLD_SEC;

  let uploadedFile: { fileUri: string; fileName: string } | null = null;
  if (shouldUseFilesApi) {
    params.onProgress?.({
      stage: 'uploading',
      message: 'Uploading recording to Gemini Native Audio...',
    });
    uploadedFile = await uploadAudioToGeminiFilesApi(
      apiKey,
      bytes,
      mimeType,
      `memoryhub-${Date.now()}`
    );
  }

  if (!uploadedFile && bytes.byteLength > 19 * 1024 * 1024) {
    throw new Error(
      'Audio file is too large for inline upload and Gemini Files API upload did not succeed. Check your internet connection and try again.'
    );
  }

  const audioPart: Record<string, unknown> = uploadedFile
    ? { fileData: { mimeType, fileUri: uploadedFile.fileUri } }
    : { inlineData: { mimeType, data: base64 } };

  let totalUsage: AgentTokenUsage | undefined;
  let lastModelUsed = `gemini:${models[0]}`;

  try {
    const channelInstructions = buildCaptureChannelInstructions(params.captureMode);
    const codeSwitchingRules = buildCodeSwitchingRules();
    const notesContext = formatBookmarksAndNotesContext(params.userLiveNotes, params.bookmarks);
    const { parts: voiceRefParts, instructions: voiceRefInstructions } =
      buildVoiceProfileReferenceParts(params.speakerProfiles);
    const rosterHint =
      params.knownSpeakerNames && params.knownSpeakerNames.length > 0
        ? `RECENT SPEAKER NAMES IN THIS PROJECT (use exact spelling if someone introduces themselves or is addressed by name): ${params.knownSpeakerNames
            .slice(0, 12)
            .join(', ')}`
        : '';
    const durationHint =
      params.durationSec > 0
        ? `Total audio duration is approximately ${formatMmSs(params.durationSec)} (${Math.round(
            params.durationSec
          )} seconds).`
        : '';

    // -------------------------------------------------------------------------
    // PATH A: Standard meeting (<= 12 minutes) — Single clean native audio pass
    // -------------------------------------------------------------------------
    if (params.durationSec <= LONG_MEETING_THRESHOLD_SEC) {
      params.onProgress?.({
        stage: 'transcribing',
        message: 'Transcribing multilingual audio & summarizing with Gemini...',
        chunkIndex: 1,
        totalChunks: 1,
      });

      const prompt = [
        `You are an expert multilingual meeting transcription and note-taking assistant.`,
        `Meeting title: "${params.title || 'Meeting'}"`,
        durationHint,
        '',
        channelInstructions,
        voiceRefInstructions,
        rosterHint,
        '',
        codeSwitchingRules,
        '',
        notesContext,
        '',
        'TASK:',
        '1. Transcribe the entire recording with accurate speaker separation and timestamps in seconds.',
        '2. Write a concise executive summary, key points, key decisions, and actionable follow-up tasks (incorporating any user live notes and highlighted bookmarks).',
        '3. Write the summary, keyPoints, decisions, and task titles in the primary language spoken in the meeting (preserving English technical terms naturally).',
        '',
        'Return ONLY valid JSON matching this exact schema:',
        '{',
        '  "speakerLabels": { "speaker_me": "Me", "speaker_1": "Speaker 1" },',
        '  "segments": [',
        '    { "speakerId": "speaker_me", "startTimeSec": 0, "endTimeSec": 8, "text": "..." }',
        '  ],',
        '  "summary": "2-4 sentence summary",',
        '  "keyPoints": ["point 1", "point 2"],',
        '  "decisions": ["decision 1"],',
        '  "taskSuggestions": [',
        '    { "title": "Action item", "description": "Context", "priority": "high|medium|low|none", "dueDate": "YYYY-MM-DD (optional)" }',
        '  ]',
        '}',
      ]
        .filter(Boolean)
        .join('\n');

      const res = await callGeminiAudioJson<SinglePassResponseDto>({
        apiKey,
        apiVersion,
        models,
        audioPart,
        referenceParts: voiceRefParts,
        prompt,
      });

      totalUsage = addTokenUsage(totalUsage, res.tokenUsage);
      lastModelUsed = res.modelUsed;

      const { segments, speakerLabels } = normalizeSegmentsAndLabels(
        res.data.segments,
        res.data.speakerLabels,
        params.captureMode,
        0,
        params.durationSec > 0 ? params.durationSec + 5 : undefined
      );

      params.onProgress?.({ stage: 'completed', message: 'Transcription complete.' });

      return {
        speakerLabels,
        segments,
        summary: (res.data.summary || '').trim() || 'Meeting transcribed.',
        keyPoints: Array.isArray(res.data.keyPoints)
          ? res.data.keyPoints.map((x) => String(x).trim()).filter(Boolean)
          : [],
        decisions: Array.isArray(res.data.decisions)
          ? res.data.decisions.map((x) => String(x).trim()).filter(Boolean)
          : [],
        taskSuggestions: normalizeTaskSuggestions(res.data.taskSuggestions),
        modelUsed: lastModelUsed,
        tokenUsage: totalUsage,
      };
    }

    // -------------------------------------------------------------------------
    // PATH B: Long meeting (> 12 minutes) — 10-minute windowed transcription
    // passes over the same uploaded Gemini file + final executive summary pass
    // -------------------------------------------------------------------------
    const totalWindows = Math.max(1, Math.ceil(params.durationSec / WINDOW_DURATION_SEC));
    const allSegments: TranscriptSegment[] = [];
    const mergedLabels: Record<string, string> = {};

    for (let w = 0; w < totalWindows; w++) {
      const startSec = w * WINDOW_DURATION_SEC;
      const endSec = Math.min(params.durationSec, (w + 1) * WINDOW_DURATION_SEC);

      params.onProgress?.({
        stage: 'transcribing',
        message: `Transcribing part ${w + 1} of ${totalWindows} (${formatMmSs(startSec)} – ${formatMmSs(
          endSec
        )})...`,
        chunkIndex: w + 1,
        totalChunks: totalWindows,
      });

      const knownSpeakersHint =
        Object.keys(mergedLabels).length > 0
          ? `SPEAKERS IDENTIFIED SO FAR (reuse these exact speakerIds for the same voices): ${JSON.stringify(
              mergedLabels
            )}`
          : '';

      const windowPrompt = [
        `Transcribe ONLY the portion of this audio from ${formatMmSs(startSec)} (${startSec}s) to ${formatMmSs(
          endSec
        )} (${endSec}s).`,
        'Return timestamps in absolute seconds from the start of the full recording.',
        '',
        channelInstructions,
        voiceRefInstructions,
        rosterHint,
        knownSpeakersHint,
        '',
        codeSwitchingRules,
        '',
        'Return ONLY valid JSON:',
        '{',
        '  "speakerLabels": { "speaker_me": "Me", "speaker_1": "Speaker 1" },',
        '  "segments": [',
        `    { "speakerId": "speaker_1", "startTimeSec": ${startSec}, "endTimeSec": ${Math.min(
          endSec,
          startSec + 10
        )}, "text": "..." }`,
        '  ]',
        '}',
      ]
        .filter(Boolean)
        .join('\n');

      const winRes = await callGeminiAudioJson<WindowTranscriptDto>({
        apiKey,
        apiVersion,
        models,
        audioPart,
        referenceParts: voiceRefParts,
        prompt: windowPrompt,
      });

      totalUsage = addTokenUsage(totalUsage, winRes.tokenUsage);
      lastModelUsed = winRes.modelUsed;

      const normalized = normalizeSegmentsAndLabels(
        winRes.data.segments,
        winRes.data.speakerLabels,
        params.captureMode,
        startSec,
        endSec + 5
      );
      Object.assign(mergedLabels, normalized.speakerLabels);
      allSegments.push(...normalized.segments);
    }

    // Final synthesis pass (text-only over full transcript + user notes + bookmarks)
    params.onProgress?.({
      stage: 'summarizing',
      message: 'Generating summary, decisions & action items...',
    });

    const fullTranscriptText = allSegments
      .map(
        (seg) =>
          `[${formatMmSs(seg.startTimeSec)}] ${mergedLabels[seg.speakerId] || seg.speakerId}: ${
            seg.text
          }`
      )
      .join('\n');

    const summaryPrompt = [
      `Summarize this meeting transcript and extract key points, decisions, and follow-up action items.`,
      `Meeting title: "${params.title || 'Meeting'}"`,
      notesContext,
      '',
      'TRANSCRIPT:',
      fullTranscriptText.slice(0, 140_000),
      '',
      'Write in the dominant language of the meeting while preserving English technical terms naturally.',
      'Return ONLY valid JSON:',
      '{',
      '  "summary": "3-5 sentence executive summary",',
      '  "keyPoints": ["..."],',
      '  "decisions": ["..."],',
      '  "taskSuggestions": [',
      '    { "title": "...", "description": "...", "priority": "high|medium|low|none", "dueDate": "YYYY-MM-DD (optional)" }',
      '  ]',
      '}',
    ]
      .filter(Boolean)
      .join('\n');

    const sumRes = await callGeminiAudioJson<SummaryOnlyDto>({
      apiKey,
      apiVersion,
      models,
      audioPart: { text: 'Analyze the meeting transcript provided below.' },
      prompt: summaryPrompt,
    });

    totalUsage = addTokenUsage(totalUsage, sumRes.tokenUsage);
    params.onProgress?.({ stage: 'completed', message: 'Transcription complete.' });

    return {
      speakerLabels: mergedLabels,
      segments: allSegments,
      summary: (sumRes.data.summary || '').trim() || 'Meeting transcribed.',
      keyPoints: Array.isArray(sumRes.data.keyPoints)
        ? sumRes.data.keyPoints.map((x) => String(x).trim()).filter(Boolean)
        : [],
      decisions: Array.isArray(sumRes.data.decisions)
        ? sumRes.data.decisions.map((x) => String(x).trim()).filter(Boolean)
        : [],
      taskSuggestions: normalizeTaskSuggestions(sumRes.data.taskSuggestions),
      modelUsed: lastModelUsed,
      tokenUsage: totalUsage,
    };
  } finally {
    if (uploadedFile) {
      void deleteGeminiUploadedFile(apiKey, uploadedFile.fileName);
    }
  }
}
