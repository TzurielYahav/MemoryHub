/**
 * Memory Hub — Long-Term Speaker Voice Profile Service
 *
 * Extracts clean ~8-10 second mono 16 kHz WAV reference clips of individual speakers
 * from recorded meetings (respecting stereo Left = Mic / Right = Device channel separation)
 * and selects the most relevant profiles to attach when transcribing future meetings with
 * Gemini Native Audio.
 */

import { SpeakerVoiceProfile, TranscriptSegment } from '../types/domain';

const TARGET_SAMPLE_RATE = 16000;
const MAX_SAMPLE_DURATION_SEC = 10;

/**
 * Downsamples a mono Float32Array PCM buffer to `targetRate` using linear interpolation.
 */
export function downsampleMonoPcm(
  samples: Float32Array,
  sourceRate: number,
  targetRate: number = TARGET_SAMPLE_RATE
): Float32Array {
  if (sourceRate <= 0 || samples.length === 0) return new Float32Array(0);
  if (sourceRate === targetRate) return new Float32Array(samples);

  const ratio = sourceRate / targetRate;
  const outLength = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(outLength);

  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = samples[idx] ?? 0;
    const s1 = samples[Math.min(idx + 1, samples.length - 1)] ?? s0;
    out[i] = s0 + (s1 - s0) * frac;
  }
  return out;
}

/**
 * Encodes mono Float32Array PCM (-1..1) into a standard 44-byte RIFF PCM 16-bit WAV file.
 */
export function encodeMonoPcmToWav(
  samples: Float32Array,
  sampleRate: number = TARGET_SAMPLE_RATE
): Uint8Array {
  const numSamples = samples.length;
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // Byte rate
  view.setUint16(32, 2, true); // Block align
  view.setUint16(34, 16, true); // Bits per sample
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof btoa === 'function') {
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }
  return Buffer.from(bytes).toString('base64');
}

/**
 * Picks up to `maxDurationSec` of the cleanest segments spoken by `speakerId`
 * and slices them from the meeting audio into a compact 16 kHz mono WAV data URL.
 */
export async function extractSpeakerVoiceSampleFromMeeting(params: {
  audioDataUrl: string;
  segments: TranscriptSegment[];
  speakerId: string;
  captureMode: 'mic_only' | 'mic_and_system_audio';
  maxDurationSec?: number;
}): Promise<{ audioDataUrl: string; audioMimeType: string; durationSec: number }> {
  const maxDuration = params.maxDurationSec ?? MAX_SAMPLE_DURATION_SEC;
  const speakerSegs = params.segments
    .filter((s) => s.speakerId === params.speakerId && s.endTimeSec > s.startTimeSec)
    .sort((a, b) => b.endTimeSec - b.startTimeSec - (a.endTimeSec - a.startTimeSec));

  if (speakerSegs.length === 0) {
    throw new Error('No timestamped speech segments found for this speaker.');
  }

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) {
    throw new Error('Audio decoding is not available on this browser.');
  }

  const res = await fetch(params.audioDataUrl);
  const rawBuf = await res.arrayBuffer();
  const ctx = new AudioCtx();

  try {
    const decoded = await ctx.decodeAudioData(rawBuf.slice(0));
    const sampleRate = decoded.sampleRate;
    const totalSamples = decoded.length;

    // For stereo Mic+Device recordings, pick the exact isolated channel so there is zero bleed:
    // Left (0) = speaker_me (Microphone), Right (1) = Remote/Device speaker
    let sourceMono: Float32Array;
    if (params.captureMode === 'mic_and_system_audio' && decoded.numberOfChannels >= 2) {
      sourceMono =
        params.speakerId === 'speaker_me'
          ? decoded.getChannelData(0)
          : decoded.getChannelData(1);
    } else if (decoded.numberOfChannels === 1) {
      sourceMono = decoded.getChannelData(0);
    } else {
      const ch0 = decoded.getChannelData(0);
      const ch1 = decoded.getChannelData(1);
      sourceMono = new Float32Array(totalSamples);
      for (let i = 0; i < totalSamples; i++) {
        sourceMono[i] = (ch0[i] + ch1[i]) * 0.5;
      }
    }

    // Collect up to maxDuration seconds of the speaker's longest segments
    const slices: Float32Array[] = [];
    let collectedSec = 0;

    for (const seg of speakerSegs) {
      if (collectedSec >= maxDuration) break;
      const segDur = seg.endTimeSec - seg.startTimeSec;
      const trimEdge = segDur > 2.5 ? 0.15 : 0;
      const startSec = Math.max(0, seg.startTimeSec + trimEdge);
      const remainingSec = maxDuration - collectedSec;
      const endSec = Math.min(decoded.duration, seg.endTimeSec - trimEdge, startSec + remainingSec);
      if (endSec <= startSec + 0.3) continue;

      const startSample = Math.max(0, Math.floor(startSec * sampleRate));
      const endSample = Math.min(totalSamples, Math.floor(endSec * sampleRate));
      if (endSample > startSample) {
        slices.push(sourceMono.subarray(startSample, endSample));
        collectedSec += (endSample - startSample) / sampleRate;
      }
    }

    if (slices.length === 0 || collectedSec < 0.5) {
      throw new Error('Could not extract a clean audio sample for this speaker.');
    }

    const combinedLen = slices.reduce((sum, s) => sum + s.length, 0);
    const combined = new Float32Array(combinedLen);
    let offset = 0;
    for (const slice of slices) {
      combined.set(slice, offset);
      offset += slice.length;
    }

    const downsampled = downsampleMonoPcm(combined, sampleRate, TARGET_SAMPLE_RATE);
    const wavBytes = encodeMonoPcmToWav(downsampled, TARGET_SAMPLE_RATE);
    const base64 = uint8ToBase64(wavBytes);

    return {
      audioDataUrl: `data:audio/wav;base64,${base64}`,
      audioMimeType: 'audio/wav',
      durationSec: Math.max(1, Math.round(downsampled.length / TARGET_SAMPLE_RATE)),
    };
  } finally {
    await ctx.close().catch(() => {});
  }
}

/**
 * Selects the most relevant saved voice profiles for a meeting in `projectId`:
 * 1) Profiles scoped to this project (most recently updated first)
 * 2) Global profiles (`projectIds.length === 0`)
 * Capped at `maxProfiles` (default 6) to keep Gemini accuracy high and token usage low.
 */
export function selectVoiceProfilesForProject(
  allProfiles: SpeakerVoiceProfile[] | undefined,
  projectId: string,
  maxProfiles = 6
): SpeakerVoiceProfile[] {
  if (!allProfiles || allProfiles.length === 0) return [];

  const withAudio = allProfiles.filter((p) => Boolean(p.sampleAudioDataUrl || p.driveFileId));
  const sortRecent = (a: SpeakerVoiceProfile, b: SpeakerVoiceProfile) =>
    (b.updatedAt || '').localeCompare(a.updatedAt || '');

  const projectScoped = withAudio
    .filter((p) => Array.isArray(p.projectIds) && p.projectIds.includes(projectId))
    .sort(sortRecent);

  const globalScoped = withAudio
    .filter((p) => !Array.isArray(p.projectIds) || p.projectIds.length === 0)
    .sort(sortRecent);

  const seenNames = new Set<string>();
  const picked: SpeakerVoiceProfile[] = [];
  for (const prof of [...projectScoped, ...globalScoped]) {
    if (picked.length >= maxProfiles) break;
    const key = prof.name.trim().toLowerCase();
    if (!key || seenNames.has(key)) continue;
    seenNames.add(key);
    picked.push(prof);
  }
  return picked;
}
