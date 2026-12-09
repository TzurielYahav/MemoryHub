/**
 * Standard Turn-Based Voice Chat Fallback Service
 *
 * Used automatically when Gemini Live (WebSocket BidiGenerateContent) is unavailable
 * for the user's API key (e.g. free-tier Live quota limits, network/WebSocket restrictions,
 * or when using OpenAI / Claude without a Gemini Live key).
 *
 * Pipeline:
 * 1. Capture spoken turn via MediaRecorder + automatic silence detection (or manual Send button),
 *    transcribing with Groq Whisper v3 (free) or Gemini REST Audio.
 *    Falls back to browser SpeechRecognition if no Groq/Gemini key is configured.
 * 2. Runs the normal Memory Hub AI Agent turn (`sendPrompt`) with full workspace tools,
 *    guardrails, memories, and provider support (Gemini REST, Claude, OpenAI).
 * 3. Reads the assistant response aloud via Web SpeechSynthesis (auto Hebrew/English).
 */

import { AppSettings } from '../types/domain';
import { GeminiLiveStatus } from './geminiLiveService';
import { getActiveLiveTranscriptionEngine, transcribeLiveAudioChunk } from './mediaAiService';

export interface StandardVoiceCallbacks {
  onStatusChange: (status: GeminiLiveStatus, detail?: string) => void;
  onLiveTranscript?: (info: { userText: string; assistantText: string }) => void;
  onError: (message: string) => void;
}

/**
 * Strips Markdown formatting so browser Text-to-Speech sounds natural.
 */
export function stripMarkdownForSpeech(markdown: string): string {
  if (!markdown) return '';
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/(\*\*|__|\*|_)/g, '')
    .replace(/^>\s?/gm, '')
    .replace(/\|/g, ' ')
    .replace(/\n{2,}/g, '. ')
    .replace(/\n/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function pickBestMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const c of candidates) {
    if (MediaRecorder.isTypeSupported(c)) return c;
  }
  return '';
}

function speakTextAloud(
  rawText: string,
  onDone: () => void
): { cancel: () => void } {
  const cleanText = stripMarkdownForSpeech(rawText);
  if (
    !cleanText ||
    typeof window === 'undefined' ||
    !('speechSynthesis' in window) ||
    typeof SpeechSynthesisUtterance === 'undefined'
  ) {
    onDone();
    return { cancel: () => {} };
  }

  let finished = false;
  const finishOnce = () => {
    if (!finished) {
      finished = true;
      onDone();
    }
  };

  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(cleanText);
    const isHebrew = /[\u0590-\u05FF]/.test(cleanText);
    utterance.lang = isHebrew ? 'he-IL' : 'en-US';
    utterance.rate = 1.04;

    const voices = window.speechSynthesis.getVoices();
    if (voices.length > 0) {
      const langPrefix = isHebrew ? 'he' : 'en';
      const preferred =
        voices.find((v) => v.lang.toLowerCase().startsWith(langPrefix) && v.localService) ||
        voices.find((v) => v.lang.toLowerCase().startsWith(langPrefix));
      if (preferred) {
        utterance.voice = preferred;
      }
    }

    utterance.onend = finishOnce;
    utterance.onerror = finishOnce;
    window.speechSynthesis.speak(utterance);
  } catch {
    finishOnce();
  }

  return {
    cancel: () => {
      finished = true;
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    },
  };
}

export class StandardVoiceChatSession {
  private getSettings: () => AppSettings;
  private sendPrompt: (text: string) => Promise<string | null>;
  private callbacks: StandardVoiceCallbacks;

  private isStopped = false;
  private isMuted = false;
  private isProcessingTurn = false;

  // MediaRecorder + VAD state
  private micStream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private recorder: MediaRecorder | null = null;
  private recordedChunks: Blob[] = [];
  private vadTimer: ReturnType<typeof globalThis.setInterval> | null = null;
  private hasDetectedSpeech = false;
  private speechStartedAt = 0;
  private lastLoudAt = 0;
  private forceSendRequested = false;

  // Browser SpeechRecognition fallback state
  private speechRecognition: any = null;

  // Active TTS controller
  private activeSpeechCancel: (() => void) | null = null;

  constructor(options: {
    getSettings: () => AppSettings;
    sendPrompt: (text: string) => Promise<string | null>;
    callbacks: StandardVoiceCallbacks;
  }) {
    this.getSettings = options.getSettings;
    this.sendPrompt = options.sendPrompt;
    this.callbacks = options.callbacks;
  }

  public setMuted(muted: boolean) {
    this.isMuted = muted;
    if (this.micStream) {
      this.micStream.getAudioTracks().forEach((t) => {
        t.enabled = !muted;
      });
    }
    if (muted && this.speechRecognition) {
      try {
        this.speechRecognition.stop();
      } catch {
        // ignore
      }
    } else if (!muted && !this.isStopped && !this.isProcessingTurn && !this.activeSpeechCancel) {
      this.startListeningTurn();
    }
  }

  /**
   * Manually finalizes the currently recorded spoken utterance and sends it immediately.
   */
  public sendNow() {
    if (this.isStopped || this.isProcessingTurn) return;
    if (this.recorder && this.recorder.state === 'recording') {
      this.forceSendRequested = true;
      this.stopVadMonitor();
      try {
        this.recorder.stop();
      } catch {
        // ignore
      }
    } else if (this.speechRecognition) {
      try {
        this.speechRecognition.stop();
      } catch {
        // ignore
      }
    }
  }

  /**
   * Stops AI TTS playback (barge-in) and immediately resumes listening.
   */
  public interruptSpeaking() {
    if (this.activeSpeechCancel) {
      const cancel = this.activeSpeechCancel;
      this.activeSpeechCancel = null;
      cancel();
      if (!this.isStopped) {
        this.startListeningTurn();
      }
    }
  }

  public async start(): Promise<void> {
    this.isStopped = false;
    const settings = this.getSettings();
    const activeProviderKey = (settings.apiKeys[settings.selectedProvider] || '').trim();

    if (!activeProviderKey) {
      this.callbacks.onStatusChange('error', 'Missing API key');
      this.callbacks.onError(
        `Add your ${settings.selectedProvider.toUpperCase()} API key in Settings → AI API Keys to use Voice Chat.`
      );
      return;
    }

    const transcriptionEngine = getActiveLiveTranscriptionEngine(settings);
    const canUseMediaRecorder =
      transcriptionEngine !== 'none' &&
      typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices?.getUserMedia) &&
      typeof MediaRecorder !== 'undefined';

    if (canUseMediaRecorder) {
      this.callbacks.onStatusChange('connecting', 'Opening microphone...');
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
          err?.message || 'Microphone permission was denied. Allow microphone access to use voice chat.'
        );
        return;
      }

      if (this.isStopped) {
        this.stop();
        return;
      }

      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioCtx) {
        this.audioCtx = new AudioCtx();
        if (this.audioCtx.state === 'suspended') {
          this.audioCtx.resume().catch(() => {});
        }
        const source = this.audioCtx.createMediaStreamSource(this.micStream);
        this.analyser = this.audioCtx.createAnalyser();
        this.analyser.fftSize = 1024;
        source.connect(this.analyser);
      }

      this.startListeningTurn();
      return;
    }

    // Fallback to browser SpeechRecognition if no Groq/Gemini key for audio transcription
    const SpeechRec =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      this.callbacks.onStatusChange('error', 'Voice capture unavailable');
      this.callbacks.onError(
        'Standard Voice Chat requires either a Groq/Gemini API key for speech transcription or a browser with SpeechRecognition support.'
      );
      return;
    }

    this.startListeningTurn();
  }

  private startListeningTurn() {
    if (this.isStopped || this.isProcessingTurn) return;

    const settings = this.getSettings();
    const engine = getActiveLiveTranscriptionEngine(settings);

    if (this.micStream && engine !== 'none' && typeof MediaRecorder !== 'undefined') {
      const engineLabel = engine === 'groq' ? 'Groq Whisper' : 'Gemini Audio';
      this.callbacks.onStatusChange(
        'listening',
        `Standard Voice (${engineLabel}) — speak, then pause or click Send`
      );
      this.startMediaRecorderTurn();
      return;
    }

    this.callbacks.onStatusChange(
      'listening',
      'Standard Voice (Browser Speech) — speak now'
    );
    this.startBrowserSpeechRecognitionTurn();
  }

  private startMediaRecorderTurn() {
    if (!this.micStream || this.isStopped) return;

    this.recordedChunks = [];
    this.hasDetectedSpeech = false;
    this.speechStartedAt = 0;
    this.lastLoudAt = Date.now();
    this.forceSendRequested = false;

    const mimeType = pickBestMimeType();
    let rec: MediaRecorder;
    try {
      rec = mimeType
        ? new MediaRecorder(this.micStream, { mimeType })
        : new MediaRecorder(this.micStream);
    } catch {
      rec = new MediaRecorder(this.micStream);
    }
    this.recorder = rec;

    rec.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        this.recordedChunks.push(ev.data);
      }
    };

    rec.onstop = () => {
      this.stopVadMonitor();
      if (this.isStopped) return;

      const blob = new Blob(this.recordedChunks, {
        type: rec.mimeType || mimeType || 'audio/webm',
      });
      this.recordedChunks = [];

      if ((!this.hasDetectedSpeech && !this.forceSendRequested) || blob.size < 1500) {
        // Nothing spoken yet; restart listening cleanly
        if (!this.isStopped) {
          this.startListeningTurn();
        }
        return;
      }

      void this.handleRecordedAudioTurn(blob);
    };

    rec.start(250);
    this.startVadMonitor(rec);
  }

  private startVadMonitor(rec: MediaRecorder) {
    this.stopVadMonitor();
    if (!this.analyser) return;

    const data = new Uint8Array(this.analyser.fftSize);
    const SPEECH_THRESHOLD = 0.022;
    const SILENCE_AFTER_SPEECH_MS = 1500;
    const MAX_TURN_MS = 30000;

    this.vadTimer = globalThis.setInterval(() => {
      if (this.isStopped || this.isMuted || rec.state !== 'recording' || !this.analyser) {
        return;
      }

      this.analyser.getByteTimeDomainData(data);
      let sumSq = 0;
      for (let i = 0; i < data.length; i++) {
        const v = (data[i] - 128) / 128;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / data.length);
      const now = Date.now();

      if (rms >= SPEECH_THRESHOLD) {
        if (!this.hasDetectedSpeech) {
          this.hasDetectedSpeech = true;
          this.speechStartedAt = now;
          this.callbacks.onStatusChange('listening', 'Hearing you... (pause to send)');
        }
        this.lastLoudAt = now;
      } else if (this.hasDetectedSpeech) {
        const silentFor = now - this.lastLoudAt;
        const spokenFor = now - this.speechStartedAt;
        if (silentFor >= SILENCE_AFTER_SPEECH_MS || spokenFor >= MAX_TURN_MS) {
          this.stopVadMonitor();
          try {
            rec.stop();
          } catch {
            // ignore
          }
        }
      }
    }, 120);
  }

  private stopVadMonitor() {
    if (this.vadTimer) {
      globalThis.clearInterval(this.vadTimer);
      this.vadTimer = null;
    }
  }

  private async handleRecordedAudioTurn(blob: Blob) {
    if (this.isStopped) return;
    this.isProcessingTurn = true;
    this.callbacks.onStatusChange('tool_running', 'Transcribing voice...');

    try {
      const settings = this.getSettings();
      const result = await transcribeLiveAudioChunk(blob, 0, 10, 'speaker_1', settings);
      if (this.isStopped) return;

      const text = result.segments
        .map((s) => s.text)
        .join(' ')
        .trim();

      if (!text) {
        if (result.error && result.engine === 'none') {
          this.callbacks.onError(`Voice transcription failed: ${result.error}`);
          this.stop();
          return;
        }
        // Silence / noise only — resume listening
        this.isProcessingTurn = false;
        this.startListeningTurn();
        return;
      }

      await this.dispatchTranscriptToAgent(text);
    } catch (err: any) {
      if (!this.isStopped) {
        this.callbacks.onError(err?.message || 'Voice transcription failed.');
        this.stop();
      }
    }
  }

  private startBrowserSpeechRecognitionTurn() {
    if (this.isStopped || this.isMuted) return;

    const SpeechRec =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) return;

    const rec = new SpeechRec();
    this.speechRecognition = rec;
    const settings = this.getSettings();
    rec.lang = settings.language === 'he' ? 'he-IL' : 'en-US';
    rec.interimResults = true;
    rec.continuous = false;

    let finalTranscript = '';

    rec.onresult = (event: any) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        if (res.isFinal) {
          finalTranscript += res[0].transcript + ' ';
        } else {
          interim += res[0].transcript;
        }
      }
      const preview = `${finalTranscript}${interim}`.trim();
      if (preview) {
        this.callbacks.onLiveTranscript?.({ userText: preview, assistantText: '' });
      }
    };

    rec.onerror = (ev: any) => {
      if (this.isStopped) return;
      if (ev.error === 'no-speech' || ev.error === 'aborted') {
        return;
      }
      this.callbacks.onError(`Browser speech recognition error: ${ev.error}`);
      this.stop();
    };

    rec.onend = () => {
      this.speechRecognition = null;
      if (this.isStopped) return;
      const clean = finalTranscript.trim();
      if (clean) {
        this.isProcessingTurn = true;
        void this.dispatchTranscriptToAgent(clean);
      } else if (!this.isMuted && !this.isProcessingTurn) {
        this.startListeningTurn();
      }
    };

    try {
      rec.start();
    } catch {
      // ignore if already started
    }
  }

  private async dispatchTranscriptToAgent(userText: string) {
    if (this.isStopped) return;
    this.callbacks.onLiveTranscript?.({ userText, assistantText: '' });
    this.callbacks.onStatusChange('tool_running', 'Agent is thinking...');

    try {
      const assistantReply = await this.sendPrompt(userText);
      if (this.isStopped) return;

      const replyText = (assistantReply || '').trim();
      this.callbacks.onLiveTranscript?.({ userText, assistantText: replyText });

      if (!replyText) {
        this.isProcessingTurn = false;
        this.callbacks.onLiveTranscript?.({ userText: '', assistantText: '' });
        this.startListeningTurn();
        return;
      }

      this.callbacks.onStatusChange('speaking', 'AI is speaking...');
      const speechHandle = speakTextAloud(replyText, () => {
        this.activeSpeechCancel = null;
        this.isProcessingTurn = false;
        if (!this.isStopped) {
          this.callbacks.onLiveTranscript?.({ userText: '', assistantText: '' });
          this.startListeningTurn();
        }
      });
      this.activeSpeechCancel = speechHandle.cancel;
    } catch (err: any) {
      this.isProcessingTurn = false;
      if (!this.isStopped) {
        this.callbacks.onError(err?.message || 'Agent request failed during voice chat.');
        this.stop();
      }
    }
  }

  public stop() {
    if (this.isStopped) return;
    this.isStopped = true;
    this.isProcessingTurn = false;
    this.stopVadMonitor();

    if (this.activeSpeechCancel) {
      this.activeSpeechCancel();
      this.activeSpeechCancel = null;
    }

    if (this.recorder) {
      try {
        if (this.recorder.state !== 'inactive') {
          this.recorder.stop();
        }
      } catch {
        // ignore
      }
      this.recorder = null;
    }

    if (this.speechRecognition) {
      try {
        this.speechRecognition.abort();
      } catch {
        // ignore
      }
      this.speechRecognition = null;
    }

    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }

    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.analyser = null;

    this.callbacks.onLiveTranscript?.({ userText: '', assistantText: '' });
    this.callbacks.onStatusChange('idle');
  }
}
