/**
 * Memory Hub — Unified Cross-Platform Meeting Audio Recorder Service
 *
 * Built from scratch for:
 * - Windows Desktop (Electron): WASAPI system audio loopback + microphone merged into
 *   true Stereo Dual-Channel Opus (Left = Mic / "Me", Right = Device Audio / "Remote")
 * - Web Browser: Tab/System display audio + microphone merged into Stereo Dual-Channel Opus
 * - Android (Capacitor Native): Delegates to `MeetingAudioService` foreground service
 *   supporting both Mic-Only (Mono AAC .m4a) and Mic + Device Internal Audio via
 *   MediaProjection + AudioPlaybackCapture (Stereo AAC .m4a, Android 10+)
 *
 * Includes real-time dual audio meters (micLevel + systemLevel), pause/resume,
 * and automatic IndexedDB crash-recovery checkpoints every 10 seconds.
 */

import { get, set, del } from 'idb-keyval';
import { Capacitor } from '@capacitor/core';
import { MeetingBookmark } from '../types/domain';

export type MeetingCaptureMode = 'mic_only' | 'mic_and_system_audio';

export type RecorderStatus = 'idle' | 'starting' | 'recording' | 'paused' | 'stopping';

export interface RecorderMeters {
  micLevel: number; // 0..1
  systemLevel: number; // 0..1
  elapsedSec: number;
}

export interface RecordedMeetingAudio {
  audioDataUrl: string;
  audioMimeType: string;
  durationSec: number;
  sizeBytes: number;
  captureMode: MeetingCaptureMode;
  capturedSystemAudio: boolean;
}

export interface MeetingRecordingDraft {
  id: string;
  projectId: string;
  folderId: string | null;
  title: string;
  captureMode: MeetingCaptureMode;
  startedAt: string;
  durationSec: number;
  mimeType: string;
  chunks: Blob[];
  userLiveNotes: string;
  bookmarks: MeetingBookmark[];
}

const DRAFT_STORAGE_KEY = 'memoryhub_meeting_recording_draft_v2';
const NATIVE_READ_CHUNK_BYTES = 512 * 1024; // 512 KB safe WebView bridge slice

interface NativeMeetingBridge {
  isNativeMeetingRecorderAvailable?: () => boolean;
  supportsAndroidInternalAudio?: () => boolean;
  startNativeMeetingRecording?: (mode: string) => void;
  pauseNativeMeetingRecording?: () => void;
  resumeNativeMeetingRecording?: () => void;
  stopNativeMeetingRecording?: () => void;
  readMeetingAudioChunkBase64?: (filePath: string, offset: number, length: number) => string;
  deleteMeetingAudioFile?: (filePath: string) => void;
}

function getAndroidBridge(): NativeMeetingBridge | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as { MemoryHubAndroidBridge?: NativeMeetingBridge };
  return win.MemoryHubAndroidBridge || null;
}

export function getRecorderPlatformCapabilities(): {
  isAndroidNative: boolean;
  isElectronDesktop: boolean;
  supportsSystemAudio: boolean;
  systemAudioNote: string;
} {
  const isNative = Capacitor.isNativePlatform();
  const bridge = getAndroidBridge();
  const isAndroidNative = Boolean(isNative && bridge?.isNativeMeetingRecorderAvailable?.());
  const isElectronDesktop = Boolean(
    typeof window !== 'undefined' &&
      (window as unknown as { electronAPI?: unknown }).electronAPI
  );

  if (isAndroidNative) {
    const supportsInternal = Boolean(bridge?.supportsAndroidInternalAudio?.());
    return {
      isAndroidNative: true,
      isElectronDesktop: false,
      supportsSystemAudio: supportsInternal,
      systemAudioNote: supportsInternal
        ? 'Captures Microphone (Left) + Device Audio (Right) via Android foreground recording service. Requires Android screen/audio capture permission.'
        : 'Android 10+ is required for internal device audio capture. Mic-only mode is available.',
    };
  }

  if (isElectronDesktop) {
    return {
      isAndroidNative: false,
      isElectronDesktop: true,
      supportsSystemAudio: true,
      systemAudioNote:
        'Captures Windows System Audio (WASAPI loopback, Right channel) + Microphone (Left channel) automatically with zero virtual cables.',
    };
  }

  const hasDisplayMedia = Boolean(
    typeof navigator !== 'undefined' && navigator.mediaDevices?.getDisplayMedia
  );
  return {
    isAndroidNative: false,
    isElectronDesktop: false,
    supportsSystemAudio: hasDisplayMedia,
    systemAudioNote: hasDisplayMedia
      ? 'Select a browser tab or screen and enable "Share audio" to capture device audio alongside your microphone.'
      : 'This browser does not support system audio capture. Microphone-only mode will be used.',
  };
}

export async function saveMeetingRecordingDraft(draft: MeetingRecordingDraft): Promise<void> {
  try {
    await set(DRAFT_STORAGE_KEY, draft);
  } catch {
    // Ignore IndexedDB quota errors during background checkpoint
  }
}

export async function loadMeetingRecordingDraft(): Promise<MeetingRecordingDraft | null> {
  try {
    const draft = await get<MeetingRecordingDraft>(DRAFT_STORAGE_KEY);
    if (draft && Array.isArray(draft.chunks) && draft.chunks.length > 0) {
      return draft;
    }
    return null;
  } catch {
    return null;
  }
}

export async function clearMeetingRecordingDraft(): Promise<void> {
  try {
    await del(DRAFT_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function blobToAudioDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to encode recorded audio.'));
      }
    };
    reader.onerror = () => reject(reader.error || new Error('Failed to read recorded audio.'));
    reader.readAsDataURL(blob);
  });
}

function base64ToUint8Array(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function selectPreferredMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return 'audio/webm';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4;codecs=mp4a.40.2',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return 'audio/webm';
}

function computeAnalyserRms(analyser: AnalyserNode | null, buffer: Uint8Array): number {
  if (!analyser) return 0;
  analyser.getByteTimeDomainData(buffer);
  let sumSq = 0;
  for (let i = 0; i < buffer.length; i++) {
    const normalized = (buffer[i] - 128) / 128;
    sumSq += normalized * normalized;
  }
  const rms = Math.sqrt(sumSq / buffer.length);
  return Math.min(1, rms * 3.2);
}

export interface MeetingRecorderCallbacks {
  onStatusChange?: (status: RecorderStatus) => void;
  onMeters?: (meters: RecorderMeters) => void;
  onWarning?: (message: string) => void;
  onDraftContext?: () => {
    projectId: string;
    folderId: string | null;
    title: string;
    userLiveNotes: string;
    bookmarks: MeetingBookmark[];
  };
}

/**
 * Stateful controller for a single meeting recording session (Windows/Web OR Native Android).
 */
export class MeetingRecorderController {
  private callbacks: MeetingRecorderCallbacks;
  private status: RecorderStatus = 'idle';
  private captureMode: MeetingCaptureMode = 'mic_and_system_audio';
  private capturedSystemAudio = false;
  private usingNativeAndroid = false;

  // Web / Electron MediaRecorder resources
  private micStream: MediaStream | null = null;
  private systemStream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private micAnalyser: AnalyserNode | null = null;
  private systemAnalyser: AnalyserNode | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private mimeType = 'audio/webm';

  // Timing & meters
  private activeSegmentStartMs = 0;
  private accumulatedMs = 0;
  private startedAtIso = '';
  private draftId = '';
  private meterTimer: number | null = null;

  // Native Android event listeners
  private nativeStateListener: ((e: Event) => void) | null = null;
  private nativeMeterListener: ((e: Event) => void) | null = null;
  private nativeStopListener: ((e: Event) => void) | null = null;

  constructor(callbacks: MeetingRecorderCallbacks = {}) {
    this.callbacks = callbacks;
  }

  getStatus(): RecorderStatus {
    return this.status;
  }

  getElapsedSec(): number {
    if (this.status === 'recording' && this.activeSegmentStartMs > 0) {
      return Math.floor((this.accumulatedMs + (Date.now() - this.activeSegmentStartMs)) / 1000);
    }
    return Math.floor(this.accumulatedMs / 1000);
  }

  private setStatus(next: RecorderStatus) {
    this.status = next;
    this.callbacks.onStatusChange?.(next);
  }

  async start(mode: MeetingCaptureMode): Promise<{
    captureMode: MeetingCaptureMode;
    capturedSystemAudio: boolean;
  }> {
    if (this.status !== 'idle') {
      throw new Error('A recording is already active.');
    }

    this.captureMode = mode;
    this.capturedSystemAudio = false;
    this.chunks = [];
    this.accumulatedMs = 0;
    this.activeSegmentStartMs = 0;
    this.startedAtIso = new Date().toISOString();
    this.draftId = `draft-${Date.now()}`;
    this.setStatus('starting');

    const caps = getRecorderPlatformCapabilities();
    if (caps.isAndroidNative) {
      return this.startNativeAndroid(mode);
    }
    return this.startWebOrElectron(mode);
  }

  private startNativeAndroid(mode: MeetingCaptureMode): Promise<{
    captureMode: MeetingCaptureMode;
    capturedSystemAudio: boolean;
  }> {
    const bridge = getAndroidBridge();
    if (!bridge?.startNativeMeetingRecording) {
      this.setStatus('idle');
      return Promise.reject(new Error('Native Android meeting recorder bridge is unavailable.'));
    }

    const effectiveMode: MeetingCaptureMode =
      mode === 'mic_and_system_audio' && !bridge.supportsAndroidInternalAudio?.()
        ? 'mic_only'
        : mode;

    if (effectiveMode !== mode) {
      this.callbacks.onWarning?.(
        'Device audio capture requires Android 10+. Recording with Microphone only.'
      );
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      const timeout = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          this.cleanupNativeListeners();
          this.setStatus('idle');
          reject(new Error('Timed out waiting for Android recording permission.'));
        }
      }, 45_000);

      this.nativeMeterListener = (ev: Event) => {
        const detail = (ev as CustomEvent).detail || {};
        const micLevel = Number(detail.micLevel || 0);
        const systemLevel = Number(detail.systemLevel || 0);
        const elapsedSec =
          typeof detail.elapsedSec === 'number' ? detail.elapsedSec : this.getElapsedSec();
        this.callbacks.onMeters?.({ micLevel, systemLevel, elapsedSec });
      };
      window.addEventListener('memoryhub-android-meeting-meter', this.nativeMeterListener);

      this.nativeStateListener = (ev: Event) => {
        const detail = (ev as CustomEvent).detail || {};
        const stateStr = String(detail.status || '');

        if (stateStr === 'recording') {
          if (!settled) {
            settled = true;
            window.clearTimeout(timeout);
            this.usingNativeAndroid = true;
            this.captureMode =
              detail.captureMode === 'mic_and_system_audio' ? 'mic_and_system_audio' : 'mic_only';
            this.capturedSystemAudio = this.captureMode === 'mic_and_system_audio';
            this.activeSegmentStartMs = Date.now();
            this.setStatus('recording');
            if (detail.warning) {
              this.callbacks.onWarning?.(String(detail.warning));
            }
            resolve({
              captureMode: this.captureMode,
              capturedSystemAudio: this.capturedSystemAudio,
            });
          } else {
            this.activeSegmentStartMs = Date.now();
            this.setStatus('recording');
          }
        } else if (stateStr === 'paused') {
          if (this.activeSegmentStartMs > 0) {
            this.accumulatedMs += Date.now() - this.activeSegmentStartMs;
            this.activeSegmentStartMs = 0;
          }
          this.setStatus('paused');
        } else if (stateStr === 'cancelled' || stateStr === 'error') {
          if (!settled) {
            settled = true;
            window.clearTimeout(timeout);
            this.cleanupNativeListeners();
            this.setStatus('idle');
            reject(
              new Error(
                detail.error ||
                  (stateStr === 'cancelled'
                    ? 'Recording permission was cancelled.'
                    : 'Android meeting recorder failed to start.')
              )
            );
          }
        }
      };
      window.addEventListener('memoryhub-android-meeting-state', this.nativeStateListener);

      try {
        bridge.startNativeMeetingRecording?.(effectiveMode);
      } catch (err: any) {
        if (!settled) {
          settled = true;
          window.clearTimeout(timeout);
          this.cleanupNativeListeners();
          this.setStatus('idle');
          reject(new Error(err?.message || 'Could not start Android meeting recorder.'));
        }
      }
    });
  }

  private async startWebOrElectron(mode: MeetingCaptureMode): Promise<{
    captureMode: MeetingCaptureMode;
    capturedSystemAudio: boolean;
  }> {
    this.usingNativeAndroid = false;

    try {
      // 1. Capture microphone
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });

      // 2. Capture system / device audio when requested
      if (mode === 'mic_and_system_audio' && navigator.mediaDevices?.getDisplayMedia) {
        try {
          const displayStream = await navigator.mediaDevices.getDisplayMedia({
            video: true,
            audio: true,
          });
          // Stop dummy video track immediately — we only need the loopback audio track
          displayStream.getVideoTracks().forEach((track) => track.stop());
          const sysAudioTracks = displayStream.getAudioTracks();
          if (sysAudioTracks.length > 0) {
            this.systemStream = new MediaStream(sysAudioTracks);
            this.capturedSystemAudio = true;
          } else {
            this.callbacks.onWarning?.(
              'No system/device audio track was shared — continuing with Microphone only.'
            );
          }
        } catch {
          this.callbacks.onWarning?.(
            'System audio capture was not granted — continuing with Microphone only.'
          );
        }
      }

      // 3. Build Web Audio graph:
      //    When both Mic + Device audio are active, route into true Stereo Dual-Channel:
      //    Left (0) = Microphone ("Me"), Right (1) = Device/System Audio ("Remote")
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.audioCtx = new AudioCtx();
      if (this.audioCtx.state === 'suspended') {
        await this.audioCtx.resume();
      }

      const micSource = this.audioCtx.createMediaStreamSource(this.micStream);
      this.micAnalyser = this.audioCtx.createAnalyser();
      this.micAnalyser.fftSize = 512;
      micSource.connect(this.micAnalyser);

      const dest = this.audioCtx.createMediaStreamDestination();

      if (this.systemStream && this.capturedSystemAudio) {
        const sysSource = this.audioCtx.createMediaStreamSource(this.systemStream);
        this.systemAnalyser = this.audioCtx.createAnalyser();
        this.systemAnalyser.fftSize = 512;
        sysSource.connect(this.systemAnalyser);

        // Downmix each source to mono cleanly, then pan Mic -> Left (0) and System -> Right (1)
        const merger = this.audioCtx.createChannelMerger(2);
        const micGain = this.audioCtx.createGain();
        micGain.channelCount = 1;
        micGain.channelCountMode = 'explicit';
        micGain.gain.value = 1.0;

        const sysGain = this.audioCtx.createGain();
        sysGain.channelCount = 1;
        sysGain.channelCountMode = 'explicit';
        sysGain.gain.value = 1.0;

        micSource.connect(micGain);
        sysSource.connect(sysGain);
        micGain.connect(merger, 0, 0); // Left channel = Mic
        sysGain.connect(merger, 0, 1); // Right channel = Device Audio
        merger.connect(dest);
      } else {
        micSource.connect(dest);
      }

      this.mimeType = selectPreferredMimeType();
      const recorder = new MediaRecorder(dest.stream, {
        mimeType: this.mimeType,
        audioBitsPerSecond: this.capturedSystemAudio ? 64000 : 48000,
      });

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          this.chunks.push(ev.data);
          // Persist crash-recovery checkpoint every 10s
          const ctx = this.callbacks.onDraftContext?.();
          if (ctx) {
            void saveMeetingRecordingDraft({
              id: this.draftId,
              projectId: ctx.projectId,
              folderId: ctx.folderId,
              title: ctx.title,
              captureMode: this.capturedSystemAudio ? 'mic_and_system_audio' : 'mic_only',
              startedAt: this.startedAtIso,
              durationSec: this.getElapsedSec(),
              mimeType: this.mimeType,
              chunks: [...this.chunks],
              userLiveNotes: ctx.userLiveNotes,
              bookmarks: ctx.bookmarks,
            });
          }
        }
      };

      this.mediaRecorder = recorder;
      recorder.start(10_000); // Emit resilient chunks every 10s
      this.activeSegmentStartMs = Date.now();
      this.captureMode = this.capturedSystemAudio ? 'mic_and_system_audio' : 'mic_only';
      this.setStatus('recording');

      // Dual audio level meter loop (~15 fps)
      const micBuf = new Uint8Array(new ArrayBuffer(this.micAnalyser.fftSize));
      const sysBuf = new Uint8Array(new ArrayBuffer(this.systemAnalyser?.fftSize || 512));
      this.meterTimer = window.setInterval(() => {
        const isRec = this.status === 'recording';
        this.callbacks.onMeters?.({
          micLevel: isRec ? computeAnalyserRms(this.micAnalyser, micBuf) : 0,
          systemLevel: isRec ? computeAnalyserRms(this.systemAnalyser, sysBuf) : 0,
          elapsedSec: this.getElapsedSec(),
        });
      }, 70);

      return {
        captureMode: this.captureMode,
        capturedSystemAudio: this.capturedSystemAudio,
      };
    } catch (err) {
      this.cleanupWebResources();
      this.setStatus('idle');
      throw err;
    }
  }

  pause(): void {
    if (this.status !== 'recording') return;
    if (this.activeSegmentStartMs > 0) {
      this.accumulatedMs += Date.now() - this.activeSegmentStartMs;
      this.activeSegmentStartMs = 0;
    }

    if (this.usingNativeAndroid) {
      getAndroidBridge()?.pauseNativeMeetingRecording?.();
      this.setStatus('paused');
      return;
    }

    if (this.mediaRecorder && this.mediaRecorder.state === 'recording') {
      try {
        this.mediaRecorder.pause();
      } catch {
        // Some browsers don't support pause
      }
    }
    this.setStatus('paused');
  }

  resume(): void {
    if (this.status !== 'paused') return;
    this.activeSegmentStartMs = Date.now();

    if (this.usingNativeAndroid) {
      getAndroidBridge()?.resumeNativeMeetingRecording?.();
      this.setStatus('recording');
      return;
    }

    if (this.mediaRecorder && this.mediaRecorder.state === 'paused') {
      try {
        this.mediaRecorder.resume();
      } catch {
        // ignore
      }
    }
    this.setStatus('recording');
  }

  async stop(): Promise<RecordedMeetingAudio> {
    if (this.status !== 'recording' && this.status !== 'paused') {
      throw new Error('No active recording to stop.');
    }
    if (this.activeSegmentStartMs > 0) {
      this.accumulatedMs += Date.now() - this.activeSegmentStartMs;
      this.activeSegmentStartMs = 0;
    }
    const finalDurationSec = Math.max(1, Math.round(this.accumulatedMs / 1000));
    this.setStatus('stopping');

    if (this.usingNativeAndroid) {
      return this.stopNativeAndroid(finalDurationSec);
    }
    return this.stopWebOrElectron(finalDurationSec);
  }

  private stopNativeAndroid(fallbackDurationSec: number): Promise<RecordedMeetingAudio> {
    const bridge = getAndroidBridge();
    if (!bridge?.stopNativeMeetingRecording) {
      this.cleanupNativeListeners();
      this.setStatus('idle');
      return Promise.reject(new Error('Native Android recorder stop bridge unavailable.'));
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      const timeout = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          this.cleanupNativeListeners();
          this.setStatus('idle');
          reject(new Error('Timed out waiting for Android recording file to finalize.'));
        }
      }, 20_000);

      this.nativeStopListener = async (ev: Event) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        this.cleanupNativeListeners();

        const detail = (ev as CustomEvent).detail || {};
        try {
          if (!detail.success || !detail.filePath) {
            throw new Error(detail.error || 'Android recorder failed to save audio file.');
          }

          const filePath = String(detail.filePath);
          const sizeBytes = Number(detail.sizeBytes || 0);
          const mimeType = String(detail.mimeType || 'audio/mp4');
          const durationSec = Math.max(
            1,
            Math.round(Number(detail.durationSec || fallbackDurationSec))
          );
          const mode: MeetingCaptureMode =
            detail.captureMode === 'mic_and_system_audio' ? 'mic_and_system_audio' : 'mic_only';

          // Read the recorded .m4a file in 512 KB slices via the JS bridge into a clean Blob
          const byteParts: BlobPart[] = [];
          let offset = 0;
          while (offset < sizeBytes || (sizeBytes === 0 && offset === 0)) {
            const b64Chunk = bridge.readMeetingAudioChunkBase64?.(
              filePath,
              offset,
              NATIVE_READ_CHUNK_BYTES
            );
            if (!b64Chunk) break;
            const arr = base64ToUint8Array(b64Chunk);
            if (arr.byteLength === 0) break;
            byteParts.push(arr.buffer.slice(arr.byteOffset, arr.byteOffset + arr.byteLength) as ArrayBuffer);
            offset += arr.byteLength;
            if (arr.byteLength < NATIVE_READ_CHUNK_BYTES) break;
          }

          // Clean up temp cache file on Android
          try {
            bridge.deleteMeetingAudioFile?.(filePath);
          } catch {
            // ignore
          }

          const blob = new Blob(byteParts, { type: mimeType });
          if (blob.size === 0) {
            throw new Error('Recorded audio file was empty.');
          }
          const audioDataUrl = await blobToAudioDataUrl(blob);
          this.setStatus('idle');
          resolve({
            audioDataUrl,
            audioMimeType: mimeType,
            durationSec,
            sizeBytes: blob.size,
            captureMode: mode,
            capturedSystemAudio: mode === 'mic_and_system_audio',
          });
        } catch (err) {
          this.setStatus('idle');
          reject(err);
        }
      };

      window.addEventListener('memoryhub-android-meeting-stopped', this.nativeStopListener);
      try {
        bridge.stopNativeMeetingRecording?.();
      } catch (err) {
        if (!settled) {
          settled = true;
          window.clearTimeout(timeout);
          this.cleanupNativeListeners();
          this.setStatus('idle');
          reject(err);
        }
      }
    });
  }

  private async stopWebOrElectron(finalDurationSec: number): Promise<RecordedMeetingAudio> {
    const recorder = this.mediaRecorder;
    if (recorder && recorder.state !== 'inactive') {
      await new Promise<void>((resolve) => {
        const prevOnStop = recorder.onstop;
        recorder.onstop = (ev) => {
          prevOnStop?.call(recorder, ev);
          resolve();
        };
        try {
          recorder.requestData();
        } catch {
          // ignore
        }
        recorder.stop();
      });
    }

    const blob = new Blob(this.chunks, { type: this.mimeType });
    const mode = this.captureMode;
    const hadSys = this.capturedSystemAudio;

    this.cleanupWebResources();
    await clearMeetingRecordingDraft();
    this.setStatus('idle');

    if (blob.size === 0) {
      throw new Error('No audio data was captured. Check your microphone permissions.');
    }

    const audioDataUrl = await blobToAudioDataUrl(blob);
    return {
      audioDataUrl,
      audioMimeType: this.mimeType,
      durationSec: finalDurationSec,
      sizeBytes: blob.size,
      captureMode: mode,
      capturedSystemAudio: hadSys,
    };
  }

  cancel(): void {
    if (this.usingNativeAndroid) {
      try {
        getAndroidBridge()?.stopNativeMeetingRecording?.();
      } catch {
        // ignore
      }
      this.cleanupNativeListeners();
    } else {
      if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
        try {
          this.mediaRecorder.stop();
        } catch {
          // ignore
        }
      }
      this.cleanupWebResources();
      void clearMeetingRecordingDraft();
    }
    this.chunks = [];
    this.accumulatedMs = 0;
    this.activeSegmentStartMs = 0;
    this.setStatus('idle');
  }

  private cleanupNativeListeners(): void {
    if (this.nativeStateListener) {
      window.removeEventListener('memoryhub-android-meeting-state', this.nativeStateListener);
      this.nativeStateListener = null;
    }
    if (this.nativeMeterListener) {
      window.removeEventListener('memoryhub-android-meeting-meter', this.nativeMeterListener);
      this.nativeMeterListener = null;
    }
    if (this.nativeStopListener) {
      window.removeEventListener('memoryhub-android-meeting-stopped', this.nativeStopListener);
      this.nativeStopListener = null;
    }
  }

  private cleanupWebResources(): void {
    if (this.meterTimer !== null) {
      window.clearInterval(this.meterTimer);
      this.meterTimer = null;
    }
    this.micStream?.getTracks().forEach((t) => t.stop());
    this.systemStream?.getTracks().forEach((t) => t.stop());
    this.micStream = null;
    this.systemStream = null;
    this.micAnalyser = null;
    this.systemAnalyser = null;
    this.mediaRecorder = null;
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
  }
}
