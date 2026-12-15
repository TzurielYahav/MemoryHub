import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bookmark,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileAudio,
  Loader2,
  Mic,
  MonitorSpeaker,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  Trash2,
  Upload,
  UserCheck,
  UserPlus,
  Volume2,
  VolumeX,
  WifiOff,
  X,
} from 'lucide-react';
import { MeetingBookmark, MeetingNote, TranscriptSegment } from '../types/domain';
import { useWorkspace } from '../context/WorkspaceContext';
import { detectTextDirection } from '../i18n/translations';
import {
  MeetingCaptureMode,
  MeetingRecorderController,
  MeetingRecordingDraft,
  RecorderMeters,
  RecorderStatus,
  blobToAudioDataUrl,
  clearMeetingRecordingDraft,
  getRecorderPlatformCapabilities,
  loadMeetingRecordingDraft,
} from '../services/meetingRecorderService';
import { formatMmSs } from '../services/meetingTranscriptionService';
import { extractSpeakerVoiceSampleFromMeeting } from '../services/speakerProfileService';

interface MeetingNotesViewProps {
  projectId: string;
  folderId: string | null;
  meetingId?: string;
  isNewRecordingMode?: boolean;
}

const SPEAKER_COLORS = [
  'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/80 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800',
  'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
  'bg-amber-100 text-amber-800 dark:bg-amber-950/80 dark:text-amber-300 border-amber-200 dark:border-amber-800',
  'bg-fuchsia-100 text-fuchsia-800 dark:bg-fuchsia-950/80 dark:text-fuchsia-300 border-fuchsia-200 dark:border-fuchsia-800',
  'bg-sky-100 text-sky-800 dark:bg-sky-950/80 dark:text-sky-300 border-sky-200 dark:border-sky-800',
  'bg-rose-100 text-rose-800 dark:bg-rose-950/80 dark:text-rose-300 border-rose-200 dark:border-rose-800',
];

function getSpeakerBadgeClass(speakerId: string, allIds: string[]): string {
  if (speakerId === 'speaker_me') return SPEAKER_COLORS[0];
  const idx = Math.max(0, allIds.indexOf(speakerId));
  return SPEAKER_COLORS[(idx + 1) % SPEAKER_COLORS.length];
}

function getLangBadge(lang: TranscriptSegment['language']) {
  if (lang === 'mixed') {
    return {
      label: 'עברית + EN',
      cls: 'bg-violet-50 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300 border-violet-200 dark:border-violet-800',
    };
  }
  if (lang === 'he') {
    return {
      label: 'עברית',
      cls: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800',
    };
  }
  return {
    label: 'EN',
    cls: 'bg-sky-50 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300 border-sky-200 dark:border-sky-800',
  };
}

// ============================================================================
// CUSTOM SEEKABLE AUDIO PLAYER (handles WebM Infinity duration & .m4a cleanly)
// ============================================================================
interface MeetingAudioPlayerProps {
  audioDataUrl: string;
  fallbackDurationSec: number;
  seekRequest: { timeSec: number; seq: number } | null;
  onDeleteAudio: () => void;
}

const MeetingAudioPlayer: React.FC<MeetingAudioPlayerProps> = ({
  audioDataUrl,
  fallbackDurationSec,
  seekRequest,
  onDeleteAudio,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const fixingInfinityRef = useRef(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState<number>(Math.max(1, fallbackDurationSec || 1));
  const [rate, setRate] = useState<number>(1);
  const [isMuted, setIsMuted] = useState(false);

  useEffect(() => {
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(Math.max(1, fallbackDurationSec || 1));

    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(audioDataUrl);
        const buf = await res.arrayBuffer();
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        const decoded = await ctx.decodeAudioData(buf.slice(0));
        if (!cancelled && Number.isFinite(decoded.duration) && decoded.duration > 0) {
          setDuration(decoded.duration);
        }
        await ctx.close();
      } catch {
        // Fallback to metadata or fallbackDurationSec
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [audioDataUrl, fallbackDurationSec]);

  useEffect(() => {
    if (!seekRequest || !audioRef.current) return;
    const el = audioRef.current;
    const clamped = Math.max(0, Math.min(duration, seekRequest.timeSec));
    el.currentTime = clamped;
    setCurrentTime(clamped);
    el.play()
      .then(() => setIsPlaying(true))
      .catch(() => {});
  }, [seekRequest, duration]);

  const togglePlay = () => {
    const el = audioRef.current;
    if (!el) return;
    if (isPlaying) {
      el.pause();
      setIsPlaying(false);
    } else {
      el.play()
        .then(() => setIsPlaying(true))
        .catch(() => {});
    }
  };

  const cycleRate = () => {
    const rates = [1, 1.25, 1.5, 2];
    const next = rates[(rates.indexOf(rate) + 1) % rates.length];
    setRate(next);
    if (audioRef.current) audioRef.current.playbackRate = next;
  };

  const toggleMute = () => {
    const next = !isMuted;
    setIsMuted(next);
    if (audioRef.current) audioRef.current.muted = next;
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const t = Number(e.target.value);
    setCurrentTime(t);
    if (audioRef.current) audioRef.current.currentTime = t;
  };

  return (
    <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700/80 flex items-center gap-2.5">
      <audio
        ref={audioRef}
        src={audioDataUrl}
        preload="metadata"
        onLoadedMetadata={() => {
          const el = audioRef.current;
          if (!el) return;
          if (Number.isFinite(el.duration) && el.duration > 0) {
            setDuration(el.duration);
          } else {
            fixingInfinityRef.current = true;
            el.currentTime = 1e101;
          }
        }}
        onTimeUpdate={() => {
          const el = audioRef.current;
          if (!el) return;
          if (fixingInfinityRef.current) {
            fixingInfinityRef.current = false;
            el.currentTime = 0;
            if (Number.isFinite(el.duration) && el.duration > 0) {
              setDuration(el.duration);
            }
            setCurrentTime(0);
            return;
          }
          setCurrentTime(el.currentTime);
        }}
        onEnded={() => setIsPlaying(false)}
      />

      <button
        type="button"
        onClick={togglePlay}
        className="w-9 h-9 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white flex items-center justify-center shrink-0 transition shadow-2xs"
        title={isPlaying ? 'Pause' : 'Play'}
      >
        {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ms-0.5" />}
      </button>

      <div className="flex-1 min-w-0 space-y-1">
        <input
          type="range"
          min={0}
          max={Math.max(1, duration)}
          step={0.5}
          value={Math.min(currentTime, duration)}
          onChange={handleSeek}
          className="w-full accent-indigo-600 cursor-pointer h-1.5"
        />
        <div className="flex items-center justify-between text-[10px] font-mono text-slate-500">
          <span>{formatMmSs(currentTime)}</span>
          <span>{formatMmSs(duration)}</span>
        </div>
      </div>

      <button
        type="button"
        onClick={cycleRate}
        className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-mono font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
        title="Playback speed"
      >
        {rate}x
      </button>

      <button
        type="button"
        onClick={toggleMute}
        className="p-1.5 rounded-lg text-slate-500 hover:text-slate-800 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-700 shrink-0"
        title={isMuted ? 'Unmute' : 'Mute'}
      >
        {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
      </button>

      <button
        type="button"
        onClick={onDeleteAudio}
        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 shrink-0"
        title="Delete audio file (keep transcript)"
      >
        <Trash2 className="w-4 h-4" />
      </button>
    </div>
  );
};

// ============================================================================
// MAIN MEETING NOTES VIEW (RECORDING STUDIO + SAVED MEETING VIEWER)
// ============================================================================
export const MeetingNotesView: React.FC<MeetingNotesViewProps> = ({
  projectId,
  folderId,
  meetingId,
  isNewRecordingMode = false,
}) => {
  const {
    state,
    meetingTranscriptionProgress,
    createMeetingNote,
    retranscribeMeeting,
    updateMeetingNote,
    renameMeetingSpeaker,
    deleteMeetingOriginalAudio,
    handleMeetingTaskSuggestion,
    deleteMeetingToTrash,
    saveSpeakerProfile,
    deleteSpeakerProfile,
    setActiveProjectFile,
    setActiveNav,
  } = useWorkspace();

  const capabilities = useMemo(() => getRecorderPlatformCapabilities(), []);
  const hasGeminiKey = Boolean(state.settings.apiKeys.gemini?.trim());

  const activeMeeting: MeetingNote | null = useMemo(() => {
    if (isNewRecordingMode || !meetingId) return null;
    return state.meetings.find((m) => m.id === meetingId && !m.isDeleted) || null;
  }, [isNewRecordingMode, meetingId, state.meetings]);

  // --- Recording Studio State ---
  const [captureMode, setCaptureMode] = useState<MeetingCaptureMode>(
    capabilities.supportsSystemAudio ? 'mic_and_system_audio' : 'mic_only'
  );
  const [recorderStatus, setRecorderStatus] = useState<RecorderStatus>('idle');
  const [meters, setMeters] = useState<RecorderMeters>({
    micLevel: 0,
    systemLevel: 0,
    elapsedSec: 0,
  });
  const [recordingTitle, setRecordingTitle] = useState('');
  const [liveNotes, setLiveNotes] = useState('');
  const [bookmarks, setBookmarks] = useState<MeetingBookmark[]>([]);
  const [bookmarkLabelInput, setBookmarkLabelInput] = useState('');
  const [recorderWarning, setRecorderWarning] = useState<string | null>(null);
  const [recorderError, setRecorderError] = useState<string | null>(null);
  const [isImportingAudio, setIsImportingAudio] = useState(false);
  const [recoverableDraft, setRecoverableDraft] = useState<MeetingRecordingDraft | null>(null);

  const recorderRef = useRef<MeetingRecorderController | null>(null);
  const audioImportRef = useRef<HTMLInputElement | null>(null);

  // Refs for latest draft context so 10s checkpoint saves stay current
  const draftContextRef = useRef({
    projectId,
    folderId,
    title: recordingTitle,
    userLiveNotes: liveNotes,
    bookmarks,
  });
  draftContextRef.current = {
    projectId,
    folderId,
    title: recordingTitle,
    userLiveNotes: liveNotes,
    bookmarks,
  };

  // --- Saved Meeting Viewer State ---
  const [activeTab, setActiveTab] = useState<'summary' | 'transcript'>('summary');
  const [transcriptSearch, setTranscriptSearch] = useState('');
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [editingSpeakerId, setEditingSpeakerId] = useState<string | null>(null);
  const [speakerDraft, setSpeakerDraft] = useState('');
  const [savingVoiceForSpeakerId, setSavingVoiceForSpeakerId] = useState<string | null>(null);
  const [voiceProfileNotice, setVoiceProfileNotice] = useState<string | null>(null);
  const [copiedTranscript, setCopiedTranscript] = useState(false);
  const [seekRequest, setSeekRequest] = useState<{ timeSec: number; seq: number } | null>(null);

  // Check for any crash-recovered recording draft in IndexedDB when opening the recorder
  useEffect(() => {
    if (!isNewRecordingMode) return;
    let mounted = true;
    loadMeetingRecordingDraft().then((draft) => {
      if (mounted && draft) setRecoverableDraft(draft);
    });
    return () => {
      mounted = false;
    };
  }, [isNewRecordingMode]);

  // Clean up active recorder only if component unmounts while idle/cancelled
  useEffect(() => {
    return () => {
      if (recorderRef.current && recorderRef.current.getStatus() !== 'idle') {
        recorderRef.current.cancel();
      }
    };
  }, []);

  const defaultMeetingTitle = () =>
    `Meeting · ${new Date().toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
    })}, ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;

  const handleStartRecording = async () => {
    setRecorderError(null);
    setRecorderWarning(null);

    const controller = new MeetingRecorderController({
      onStatusChange: (status) => setRecorderStatus(status),
      onMeters: (m) => setMeters(m),
      onWarning: (msg) => setRecorderWarning(msg),
      onDraftContext: () => draftContextRef.current,
    });
    recorderRef.current = controller;

    try {
      const res = await controller.start(captureMode);
      setCaptureMode(res.captureMode);
    } catch (err: any) {
      setRecorderError(err?.message || 'Could not start recording.');
      setRecorderStatus('idle');
    }
  };

  const handleStopAndSave = async () => {
    const controller = recorderRef.current;
    if (!controller) return;
    setRecorderError(null);

    try {
      const recorded = await controller.stop();
      recorderRef.current = null;
      const finalTitle = recordingTitle.trim() || defaultMeetingTitle();

      const created = await createMeetingNote({
        projectId,
        folderId,
        title: finalTitle,
        captureMode: recorded.captureMode,
        durationSec: recorded.durationSec,
        userLiveNotes: liveNotes,
        bookmarks,
        audioDataUrl: recorded.audioDataUrl,
        audioMimeType: recorded.audioMimeType,
      });

      setRecordingTitle('');
      setLiveNotes('');
      setBookmarks([]);
      setMeters({ micLevel: 0, systemLevel: 0, elapsedSec: 0 });
      setActiveProjectFile({ type: 'meeting', id: created.id, folderId });
    } catch (err: any) {
      setRecorderError(err?.message || 'Failed to finalize recording.');
      setRecorderStatus('idle');
    }
  };

  const handleCancelRecording = () => {
    recorderRef.current?.cancel();
    recorderRef.current = null;
    setRecorderStatus('idle');
    setMeters({ micLevel: 0, systemLevel: 0, elapsedSec: 0 });
    setRecorderWarning(null);
  };

  const handleAddBookmark = () => {
    const timeSec = recorderRef.current?.getElapsedSec() ?? meters.elapsedSec;
    const label = bookmarkLabelInput.trim() || `Highlight at ${formatMmSs(timeSec)}`;
    setBookmarks((prev) => [
      ...prev,
      { id: `bm-${Date.now()}`, timeSec, label },
    ]);
    setBookmarkLabelInput('');
  };

  const handleRecoverDraft = async () => {
    if (!recoverableDraft) return;
    try {
      const blob = new Blob(recoverableDraft.chunks, { type: recoverableDraft.mimeType });
      const dataUrl = await blobToAudioDataUrl(blob);
      const created = await createMeetingNote({
        projectId: recoverableDraft.projectId || projectId,
        folderId: recoverableDraft.folderId ?? folderId,
        title: recoverableDraft.title.trim() || `${defaultMeetingTitle()} (Recovered)`,
        captureMode: recoverableDraft.captureMode,
        durationSec: Math.max(1, recoverableDraft.durationSec),
        userLiveNotes: recoverableDraft.userLiveNotes,
        bookmarks: recoverableDraft.bookmarks,
        audioDataUrl: dataUrl,
        audioMimeType: recoverableDraft.mimeType,
      });
      await clearMeetingRecordingDraft();
      setRecoverableDraft(null);
      setActiveProjectFile({ type: 'meeting', id: created.id, folderId });
    } catch (err: any) {
      setRecorderError(err?.message || 'Could not recover saved audio draft.');
    }
  };

  const handleImportAudioFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setIsImportingAudio(true);
    setRecorderError(null);
    try {
      const dataUrl = await blobToAudioDataUrl(file);
      let durationSec = 0;
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          const decoded = await ctx.decodeAudioData(await file.arrayBuffer());
          durationSec = Math.max(1, Math.round(decoded.duration));
          await ctx.close();
        }
      } catch {
        // Estimate duration fallback from file size if codec decode fails
        durationSec = Math.max(1, Math.round(file.size / 6000));
      }

      const cleanName = file.name.replace(/\.[^/.]+$/, '').trim();
      const created = await createMeetingNote({
        projectId,
        folderId,
        title: recordingTitle.trim() || cleanName || defaultMeetingTitle(),
        captureMode: 'mic_only',
        durationSec,
        userLiveNotes: liveNotes,
        bookmarks,
        audioDataUrl: dataUrl,
        audioMimeType: file.type || 'audio/mp4',
      });
      setActiveProjectFile({ type: 'meeting', id: created.id, folderId });
    } catch (err: any) {
      setRecorderError(err?.message || 'Could not import audio file.');
    } finally {
      setIsImportingAudio(false);
    }
  };

  // ============================================================================
  // MODE 1: NEW RECORDING STUDIO
  // ============================================================================
  if (isNewRecordingMode || !activeMeeting) {
    const isRecordingOrPaused = recorderStatus === 'recording' || recorderStatus === 'paused';
    const isBusy = recorderStatus === 'starting' || recorderStatus === 'stopping' || isImportingAudio;

    return (
      <div className="max-w-3xl mx-auto space-y-4">
        {/* Crash-recovery banner if an interrupted recording was found */}
        {recoverableDraft && recorderStatus === 'idle' && (
          <div className="p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="text-amber-900 dark:text-amber-200">
              <strong>Unsaved recording found</strong> ({formatMmSs(recoverableDraft.durationSec)})
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleRecoverDraft}
                className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-semibold"
              >
                Recover &amp; Transcribe
              </button>
              <button
                type="button"
                onClick={() => {
                  void clearMeetingRecordingDraft();
                  setRecoverableDraft(null);
                }}
                className="px-2.5 py-1.5 rounded-xl border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300"
              >
                Discard
              </button>
            </div>
          </div>
        )}

        {/* Gemini API Key Warning */}
        {!hasGeminiKey && (
          <div className="p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-amber-900 dark:text-amber-200 flex items-center gap-1.5">
              <AlertCircle className="w-4 h-4 shrink-0" />
              Add your Gemini API key in Settings for automatic multilingual transcription. You can still record now and transcribe later.
            </span>
            <button
              type="button"
              onClick={() => setActiveNav('settings')}
              className="px-2.5 py-1 rounded-lg bg-amber-600 text-white font-semibold shrink-0"
            >
              Open Settings
            </button>
          </div>
        )}

        {/* Main Recorder Card */}
        <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xs space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div
                className={`w-9 h-9 rounded-xl flex items-center justify-center ${
                  recorderStatus === 'recording'
                    ? 'bg-rose-600 text-white animate-pulse'
                    : 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400'
                }`}
              >
                <Mic className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  New Meeting Recording
                </h2>
              </div>
            </div>

            {recorderStatus === 'idle' && (
              <>
                <input
                  ref={audioImportRef}
                  type="file"
                  accept="audio/*,.m4a,.mp3,.wav,.webm,.ogg"
                  className="hidden"
                  onChange={handleImportAudioFile}
                />
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => audioImportRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 transition disabled:opacity-50"
                  title="Import existing audio recording"
                >
                  {isImportingAudio ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Upload className="w-3.5 h-3.5" />
                  )}
                  <span className="hidden sm:inline">Import Audio</span>
                </button>
              </>
            )}
          </div>

          {/* Meeting Title */}
          <input
            type="text"
            dir={detectTextDirection(recordingTitle)}
            value={recordingTitle}
            onChange={(e) => setRecordingTitle(e.target.value)}
            placeholder="Meeting title (e.g. Weekly Sync / הרצאה אלגוריתמים)..."
            className="w-full px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />

          {/* Audio Source Selector (locked while actively recording) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              disabled={isRecordingOrPaused || isBusy || !capabilities.supportsSystemAudio}
              onClick={() => setCaptureMode('mic_and_system_audio')}
              className={`p-3 rounded-xl border text-start transition flex items-start gap-2.5 disabled:opacity-60 ${
                captureMode === 'mic_and_system_audio'
                  ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/40 ring-1 ring-indigo-500'
                  : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/60'
              }`}
            >
              <MonitorSpeaker className="w-4 h-4 text-indigo-600 dark:text-indigo-400 mt-0.5 shrink-0" />
              <div className="min-w-0">
                <div className="text-xs font-bold text-slate-900 dark:text-white">
                  Mic + Device Audio
                </div>
                <p className="text-[11px] text-slate-500 leading-snug mt-0.5">
                  Stereo: your voice (Left) + Zoom/Meet/video audio (Right)
                </p>
              </div>
            </button>

            <button
              type="button"
              disabled={isRecordingOrPaused || isBusy}
              onClick={() => setCaptureMode('mic_only')}
              className={`p-3 rounded-xl border text-start transition flex items-start gap-2.5 disabled:opacity-60 ${
                captureMode === 'mic_only'
                  ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/40 ring-1 ring-indigo-500'
                  : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/60'
              }`}
            >
              <Mic className="w-4 h-4 text-rose-600 dark:text-rose-400 mt-0.5 shrink-0" />
              <div className="min-w-0">
                <div className="text-xs font-bold text-slate-900 dark:text-white">
                  Microphone Only
                </div>
                <p className="text-[11px] text-slate-500 leading-snug mt-0.5">
                  Best for in-person meetings, lectures &amp; voice memos
                </p>
              </div>
            </button>
          </div>

          {captureMode === 'mic_and_system_audio' && recorderStatus === 'idle' && (
            <p className="text-[11px] text-slate-500 dark:text-slate-400 px-1">
              {capabilities.systemAudioNote}
            </p>
          )}

          {/* Active Recording Status, Timer & Dual Audio Meters */}
          {isRecordingOrPaused && (
            <div className="p-4 rounded-2xl bg-slate-950 text-white space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-xs font-semibold">
                  <span
                    className={`w-2.5 h-2.5 rounded-full ${
                      recorderStatus === 'recording'
                        ? 'bg-rose-500 animate-pulse'
                        : 'bg-amber-400'
                    }`}
                  />
                  {recorderStatus === 'recording' ? 'Recording' : 'Paused'}
                </span>
                <span className="font-mono text-xl font-bold tracking-wider">
                  {formatMmSs(meters.elapsedSec)}
                </span>
              </div>

              {/* Dual Live Level Meters */}
              <div className="space-y-2 text-[11px]">
                <div className="flex items-center gap-2">
                  <span className="w-16 text-slate-300 shrink-0">Mic (L)</span>
                  <div className="flex-1 h-2 rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-emerald-400 transition-all duration-75"
                      style={{ width: `${Math.max(2, Math.round(meters.micLevel * 100))}%` }}
                    />
                  </div>
                </div>
                {captureMode === 'mic_and_system_audio' && (
                  <div className="flex items-center gap-2">
                    <span className="w-16 text-slate-300 shrink-0">Device (R)</span>
                    <div className="flex-1 h-2 rounded-full bg-slate-800 overflow-hidden">
                      <div
                        className="h-full bg-indigo-400 transition-all duration-75"
                        style={{
                          width: `${Math.max(2, Math.round(meters.systemLevel * 100))}%`,
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center gap-2">
            {recorderStatus === 'idle' ? (
              <button
                type="button"
                disabled={isBusy}
                onClick={handleStartRecording}
                className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-sm font-bold shadow-sm transition disabled:opacity-50"
              >
                <Mic className="w-4 h-4" />
                Start Recording
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() =>
                    recorderStatus === 'recording'
                      ? recorderRef.current?.pause()
                      : recorderRef.current?.resume()
                  }
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-700 transition"
                >
                  {recorderStatus === 'recording' ? (
                    <>
                      <Pause className="w-4 h-4" /> Pause
                    </>
                  ) : (
                    <>
                      <Play className="w-4 h-4" /> Resume
                    </>
                  )}
                </button>

                <button
                  type="button"
                  disabled={isBusy}
                  onClick={handleStopAndSave}
                  className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-bold shadow-sm transition disabled:opacity-50"
                >
                  {recorderStatus === 'stopping' ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Square className="w-4 h-4 fill-current" />
                  )}
                  {recorderStatus === 'stopping' ? 'Saving Audio...' : 'Stop & Transcribe'}
                </button>

                <button
                  type="button"
                  disabled={isBusy}
                  onClick={handleCancelRecording}
                  className="px-3 py-2.5 rounded-xl text-xs font-semibold text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition"
                >
                  Cancel
                </button>
              </>
            )}
          </div>

          {recorderWarning && (
            <p className="text-xs px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200">
              {recorderWarning}
            </p>
          )}
          {recorderError && (
            <p className="text-xs px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300">
              {recorderError}
            </p>
          )}
        </div>

        {/* Live Notes + Timestamp Bookmarks Card */}
        <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xs space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Live Notes &amp; Timestamp Bookmarks
            </h3>
            <span className="text-[11px] text-slate-400">
              Combined with Gemini&apos;s summary
            </span>
          </div>

          {/* Quick Bookmark Bar */}
          <div className="flex items-center gap-2">
            <input
              type="text"
              dir={detectTextDirection(bookmarkLabelInput)}
              value={bookmarkLabelInput}
              onChange={(e) => setBookmarkLabelInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddBookmark();
                }
              }}
              placeholder="Optional bookmark label (e.g. Exam question / API decision)..."
              className="flex-1 min-w-0 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            <button
              type="button"
              onClick={handleAddBookmark}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 text-xs font-semibold hover:bg-indigo-100 dark:hover:bg-indigo-950 shrink-0 transition"
            >
              <Bookmark className="w-3.5 h-3.5" />
              <span>{formatMmSs(meters.elapsedSec)}</span>
            </button>
          </div>

          {bookmarks.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {bookmarks.map((bm) => (
                <span
                  key={bm.id}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800 text-[11px] text-indigo-800 dark:text-indigo-200"
                >
                  <span className="font-mono font-bold">{formatMmSs(bm.timeSec)}</span>
                  <span dir={detectTextDirection(bm.label)}>{bm.label}</span>
                  <button
                    type="button"
                    onClick={() => setBookmarks((prev) => prev.filter((x) => x.id !== bm.id))}
                    className="text-indigo-400 hover:text-rose-500"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          <textarea
            rows={5}
            dir={detectTextDirection(liveNotes)}
            value={liveNotes}
            onChange={(e) => setLiveNotes(e.target.value)}
            placeholder="Jot down quick notes while listening (Hebrew or English)..."
            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm resize-y focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
        </div>
      </div>
    );
  }

  // ============================================================================
  // MODE 2: SAVED MEETING NOTE VIEWER
  // ============================================================================
  const progress = meetingTranscriptionProgress[activeMeeting.id];
  const allSpeakerIds = useMemo(() => {
    const set = new Set<string>(Object.keys(activeMeeting.speakerLabels || {}));
    activeMeeting.segments.forEach((s) => set.add(s.speakerId));
    return Array.from(set);
  }, [activeMeeting.speakerLabels, activeMeeting.segments]);

  const handleSaveSpeakerVoiceProfile = async (spkId: string, label: string) => {
    if (!activeMeeting.audioDataUrl) return;
    setSavingVoiceForSpeakerId(spkId);
    setVoiceProfileNotice(null);
    try {
      const sample = await extractSpeakerVoiceSampleFromMeeting({
        audioDataUrl: activeMeeting.audioDataUrl,
        segments: activeMeeting.segments,
        speakerId: spkId,
        captureMode: activeMeeting.captureMode,
        maxDurationSec: 10,
      });
      // "Me" / local mic speaker is saved globally across all projects; remote speakers are scoped to this project
      const isSelf = spkId === 'speaker_me' || label.trim().toLowerCase() === 'me';
      saveSpeakerProfile({
        name: label,
        projectIds: isSelf ? [] : [activeMeeting.projectId],
        sampleAudioDataUrl: sample.audioDataUrl,
        sampleAudioMimeType: sample.audioMimeType,
        sampleDurationSec: sample.durationSec,
        sourceMeetingId: activeMeeting.id,
      });
      setVoiceProfileNotice(
        `Saved ${sample.durationSec}s voice profile for "${label}". Future meetings will recognize this speaker automatically.`
      );
    } catch (err: any) {
      setVoiceProfileNotice(err?.message || 'Could not extract voice sample for this speaker.');
    } finally {
      setSavingVoiceForSpeakerId(null);
    }
  };

  const filteredSegments = useMemo(() => {
    const q = transcriptSearch.trim().toLowerCase();
    if (!q) return activeMeeting.segments;
    return activeMeeting.segments.filter((seg) => {
      const spk = (activeMeeting.speakerLabels[seg.speakerId] || seg.speakerId).toLowerCase();
      return seg.text.toLowerCase().includes(q) || spk.includes(q);
    });
  }, [activeMeeting.segments, activeMeeting.speakerLabels, transcriptSearch]);

  const jumpToTime = (sec: number) => {
    setSeekRequest({ timeSec: sec, seq: Date.now() });
  };

  const handleCopyTranscript = async () => {
    const lines = activeMeeting.segments.map(
      (s) =>
        `[${formatMmSs(s.startTimeSec)}] ${activeMeeting.speakerLabels[s.speakerId] || s.speakerId}: ${
          s.text
        }`
    );
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopiedTranscript(true);
      window.setTimeout(() => setCopiedTranscript(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleExportMarkdown = () => {
    const md = [
      `# ${activeMeeting.title}`,
      `Recorded: ${new Date(activeMeeting.recordedAt).toLocaleString()} (${formatMmSs(
        activeMeeting.durationSec
      )})`,
      '',
      '## Summary',
      activeMeeting.summary || '_No summary yet._',
      '',
      ...(activeMeeting.keyPoints.length > 0
        ? ['## Key Points', ...activeMeeting.keyPoints.map((p) => `- ${p}`), '']
        : []),
      ...(activeMeeting.decisions.length > 0
        ? ['## Decisions', ...activeMeeting.decisions.map((d) => `- ${d}`), '']
        : []),
      ...(activeMeeting.userLiveNotes.trim()
        ? ['## Live Notes', activeMeeting.userLiveNotes.trim(), '']
        : []),
      '## Transcript',
      ...activeMeeting.segments.map(
        (s) =>
          `- **[${formatMmSs(s.startTimeSec)}] ${
            activeMeeting.speakerLabels[s.speakerId] || s.speakerId
          }:** ${s.text}`
      ),
    ].join('\n');

    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeMeeting.title.replace(/[^\w\u0590-\u05FF\- ]+/g, '_')}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="max-w-4xl mx-auto space-y-4">
      {/* Compact Header Card */}
      <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xs space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-1">
            {editingTitle ? (
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  autoFocus
                  dir={detectTextDirection(titleDraft)}
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && titleDraft.trim()) {
                      updateMeetingNote(activeMeeting.id, { title: titleDraft.trim() });
                      setEditingTitle(false);
                    }
                    if (e.key === 'Escape') setEditingTitle(false);
                  }}
                  className="flex-1 min-w-0 px-2.5 py-1 rounded-lg border border-indigo-400 bg-slate-50 dark:bg-slate-800 text-base font-bold"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (titleDraft.trim()) {
                      updateMeetingNote(activeMeeting.id, { title: titleDraft.trim() });
                    }
                    setEditingTitle(false);
                  }}
                  className="p-1.5 rounded-lg bg-indigo-600 text-white"
                >
                  <Check className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setTitleDraft(activeMeeting.title);
                  setEditingTitle(true);
                }}
                className="group inline-flex items-center gap-1.5 text-start max-w-full"
              >
                <h2
                  dir={detectTextDirection(activeMeeting.title)}
                  className="text-lg font-extrabold text-slate-900 dark:text-white truncate"
                >
                  {activeMeeting.title}
                </h2>
                <Pencil className="w-3.5 h-3.5 text-slate-400 opacity-0 group-hover:opacity-100 shrink-0" />
              </button>
            )}

            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
              <span>{new Date(activeMeeting.recordedAt).toLocaleString()}</span>
              <span>•</span>
              <span className="font-mono font-semibold">
                {formatMmSs(activeMeeting.durationSec)}
              </span>
              <span>•</span>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-medium">
                {activeMeeting.captureMode === 'mic_and_system_audio' ? (
                  <>
                    <MonitorSpeaker className="w-3 h-3" /> Mic + Device
                  </>
                ) : (
                  <>
                    <Mic className="w-3 h-3" /> Mic
                  </>
                )}
              </span>
            </div>
          </div>

          {/* Short compact header action buttons */}
          <div className="flex items-center gap-1.5 shrink-0">
            {activeMeeting.audioDataUrl && activeMeeting.transcriptionStatus !== 'transcribing' && (
              <button
                type="button"
                onClick={() => void retranscribeMeeting(activeMeeting.id)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition"
                title="Transcribe / Re-transcribe with Gemini Native Audio"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span className="sm:hidden">Transcribe</span>
                <span className="hidden sm:inline">
                  {activeMeeting.segments.length > 0 ? 'Re-transcribe' : 'Transcribe'}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={handleExportMarkdown}
              className="p-1.5 sm:px-2.5 sm:py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold inline-flex items-center gap-1"
              title="Export Markdown"
            >
              <Download className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">.MD</span>
            </button>
            <button
              type="button"
              onClick={() => {
                deleteMeetingToTrash(activeMeeting.id);
                setActiveProjectFile(null);
              }}
              className="p-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
              title="Move meeting to Trash"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Status Banners (Transcribing / Offline / Error) */}
        {activeMeeting.transcriptionStatus === 'transcribing' && (
          <div className="p-3 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 flex items-center gap-2.5 text-xs text-indigo-800 dark:text-indigo-200">
            <Loader2 className="w-4 h-4 animate-spin shrink-0" />
            <div className="min-w-0">
              <div className="font-semibold">
                {progress?.message || 'Transcribing multilingual audio with Gemini Native Audio...'}
              </div>
              {progress?.totalChunks && progress.totalChunks > 1 && (
                <div className="text-[11px] opacity-80">
                  Chunk {progress.chunkIndex} / {progress.totalChunks}
                </div>
              )}
            </div>
          </div>
        )}

        {activeMeeting.transcriptionStatus === 'queued_offline' && (
          <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 flex items-center justify-between gap-2 text-xs text-amber-800 dark:text-amber-200">
            <span className="inline-flex items-center gap-2">
              <WifiOff className="w-4 h-4 shrink-0" />
              Saved offline — will transcribe automatically with Gemini when back online.
            </span>
            {navigator.onLine && (
              <button
                type="button"
                onClick={() => void retranscribeMeeting(activeMeeting.id)}
                className="px-2.5 py-1 rounded-lg bg-amber-600 text-white font-semibold shrink-0"
              >
                Transcribe Now
              </button>
            )}
          </div>
        )}

        {activeMeeting.transcriptionStatus === 'error' && (
          <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-700 dark:text-rose-300">
            <span className="inline-flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              {activeMeeting.transcriptionError || 'Transcription failed. Your audio is safely saved.'}
            </span>
            <div className="flex items-center gap-1.5">
              {!hasGeminiKey && (
                <button
                  type="button"
                  onClick={() => setActiveNav('settings')}
                  className="px-2.5 py-1 rounded-lg border border-rose-300 dark:border-rose-700 font-semibold"
                >
                  Settings
                </button>
              )}
              {activeMeeting.audioDataUrl && (
                <button
                  type="button"
                  onClick={() => void retranscribeMeeting(activeMeeting.id)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 text-white font-semibold"
                >
                  <RefreshCw className="w-3 h-3" /> Retry
                </button>
              )}
            </div>
          </div>
        )}

        {/* Audio Player */}
        {activeMeeting.audioDataUrl ? (
          <MeetingAudioPlayer
            audioDataUrl={activeMeeting.audioDataUrl}
            fallbackDurationSec={activeMeeting.durationSec}
            seekRequest={seekRequest}
            onDeleteAudio={() => deleteMeetingOriginalAudio(activeMeeting.id)}
          />
        ) : (
          <div className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-700/60 text-[11px] text-slate-400 flex items-center gap-2">
            <FileAudio className="w-3.5 h-3.5" />
            <span>Original audio removed or stored on another device — transcript &amp; summary preserved.</span>
          </div>
        )}

        {/* View Tabs */}
        <div className="flex items-center gap-1 pt-1 border-t border-slate-100 dark:border-slate-800">
          <button
            type="button"
            onClick={() => setActiveTab('summary')}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition ${
              activeTab === 'summary'
                ? 'bg-indigo-600 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            Summary &amp; Tasks
            {activeMeeting.taskSuggestions.filter((t) => t.status === 'pending').length > 0 && (
              <span className="ms-1.5 px-1.5 py-0.2 rounded-full bg-white/20 text-[10px]">
                {activeMeeting.taskSuggestions.filter((t) => t.status === 'pending').length}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('transcript')}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition ${
              activeTab === 'transcript'
                ? 'bg-indigo-600 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            Transcript ({activeMeeting.segments.length})
          </button>
        </div>
      </div>

      {/* TAB 1: SUMMARY, DECISIONS, BOOKMARKS, LIVE NOTES & ACTION ITEMS */}
      {activeTab === 'summary' && (
        <div className="space-y-4">
          {/* AI Summary + Key Points + Decisions */}
          <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
            <div className="space-y-1.5">
              <h3 className="text-xs font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" /> Executive Summary
              </h3>
              <p
                dir={detectTextDirection(activeMeeting.summary)}
                className="text-sm text-slate-800 dark:text-slate-200 leading-relaxed whitespace-pre-wrap"
              >
                {activeMeeting.summary || 'No summary generated yet.'}
              </p>
            </div>

            {activeMeeting.keyPoints.length > 0 && (
              <div className="space-y-1.5 pt-3 border-t border-slate-100 dark:border-slate-800">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                  Key Points
                </h4>
                <ul className="space-y-1.5 text-sm text-slate-700 dark:text-slate-300 list-disc ps-5">
                  {activeMeeting.keyPoints.map((pt, i) => (
                    <li key={i} dir={detectTextDirection(pt)}>
                      {pt}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {activeMeeting.decisions.length > 0 && (
              <div className="space-y-1.5 pt-3 border-t border-slate-100 dark:border-slate-800">
                <h4 className="text-xs font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                  Decisions
                </h4>
                <ul className="space-y-1.5 text-sm text-slate-700 dark:text-slate-300 list-disc ps-5">
                  {activeMeeting.decisions.map((dec, i) => (
                    <li key={i} dir={detectTextDirection(dec)}>
                      {dec}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {/* Clickable Bookmarks */}
          {activeMeeting.bookmarks && activeMeeting.bookmarks.length > 0 && (
            <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2.5">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                <Bookmark className="w-3.5 h-3.5 text-indigo-500" />
                Bookmarks ({activeMeeting.bookmarks.length})
              </h3>
              <div className="flex flex-wrap gap-2">
                {activeMeeting.bookmarks.map((bm) => (
                  <button
                    key={bm.id}
                    type="button"
                    onClick={() => jumpToTime(bm.timeSec)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800 hover:bg-indigo-100 dark:hover:bg-indigo-950 text-xs text-indigo-800 dark:text-indigo-200 transition"
                  >
                    <span className="font-mono font-bold">{formatMmSs(bm.timeSec)}</span>
                    <span dir={detectTextDirection(bm.label)}>{bm.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Action Items / Task Suggestions */}
          {activeMeeting.taskSuggestions.length > 0 && (
            <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                Suggested Action Items ({activeMeeting.taskSuggestions.length})
              </h3>
              <div className="space-y-2">
                {activeMeeting.taskSuggestions.map((ts) => (
                  <div
                    key={ts.id}
                    className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/70 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div
                        dir={detectTextDirection(ts.title)}
                        className="text-sm font-semibold text-slate-900 dark:text-white"
                      >
                        {ts.title}
                      </div>
                      {ts.description && (
                        <p
                          dir={detectTextDirection(ts.description)}
                          className="text-xs text-slate-500 mt-0.5"
                        >
                          {ts.description}
                        </p>
                      )}
                    </div>

                    {ts.status === 'pending' ? (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            handleMeetingTaskSuggestion(activeMeeting.id, ts.id, 'accept')
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
                        >
                          <Check className="w-3.5 h-3.5" /> Add Task
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleMeetingTaskSuggestion(activeMeeting.id, ts.id, 'reject')
                          }
                          className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-400 hover:text-rose-600"
                          title="Dismiss"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold ${
                          ts.status === 'accepted'
                            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                            : 'bg-slate-200 text-slate-500 dark:bg-slate-700 dark:text-slate-400'
                        }`}
                      >
                        {ts.status === 'accepted' ? (
                          <>
                            <CheckCircle2 className="w-3.5 h-3.5" /> Task Created
                          </>
                        ) : (
                          'Dismissed'
                        )}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* User Live Notes (Editable) */}
          <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
              Your Meeting Notes
            </h3>
            <textarea
              rows={4}
              dir={detectTextDirection(activeMeeting.userLiveNotes)}
              value={activeMeeting.userLiveNotes}
              onChange={(e) =>
                updateMeetingNote(activeMeeting.id, { userLiveNotes: e.target.value })
              }
              placeholder="Add or edit personal notes for this meeting..."
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>
        </div>
      )}

      {/* TAB 2: MULTILINGUAL SPEAKER-DIARIZED TRANSCRIPT */}
      {activeTab === 'transcript' && (
        <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
          {/* Speakers Bar (click to rename across entire transcript or save long-term voice profile) */}
          {allSpeakerIds.length > 0 && (
            <div className="space-y-2 pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1">
                  <UserCheck className="w-3.5 h-3.5" /> Speakers:
                </span>
                {allSpeakerIds.map((spkId) => {
                  const label = activeMeeting.speakerLabels[spkId] || spkId;
                  const isEditing = editingSpeakerId === spkId;
                  const existingProfile = (state.speakerProfiles || []).find(
                    (p) => p.name.trim().toLowerCase() === label.trim().toLowerCase()
                  );
                  const isGenericLabel = /^speaker\s*\d+$/i.test(label.trim());
                  const isSavingThis = savingVoiceForSpeakerId === spkId;

                  return isEditing ? (
                    <div key={spkId} className="inline-flex items-center gap-1">
                      <input
                        type="text"
                        autoFocus
                        value={speakerDraft}
                        onChange={(e) => setSpeakerDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && speakerDraft.trim()) {
                            renameMeetingSpeaker(activeMeeting.id, spkId, speakerDraft.trim());
                            setEditingSpeakerId(null);
                          }
                          if (e.key === 'Escape') setEditingSpeakerId(null);
                        }}
                        className="px-2 py-0.5 w-28 rounded-lg border border-indigo-400 bg-white dark:bg-slate-800 text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          if (speakerDraft.trim()) {
                            renameMeetingSpeaker(activeMeeting.id, spkId, speakerDraft.trim());
                          }
                          setEditingSpeakerId(null);
                        }}
                        className="p-1 rounded bg-indigo-600 text-white"
                      >
                        <Check className="w-3 h-3" />
                      </button>
                    </div>
                  ) : (
                    <div
                      key={spkId}
                      className={`inline-flex items-center rounded-full border text-xs font-semibold overflow-hidden ${getSpeakerBadgeClass(
                        spkId,
                        allSpeakerIds
                      )}`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setEditingSpeakerId(spkId);
                          setSpeakerDraft(label);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-0.5 hover:opacity-80 transition"
                        title="Click to rename speaker everywhere"
                      >
                        <span>{label}</span>
                        <Pencil className="w-2.5 h-2.5 opacity-60" />
                      </button>

                      {existingProfile ? (
                        <button
                          type="button"
                          onClick={() => deleteSpeakerProfile(existingProfile.id)}
                          className="inline-flex items-center gap-0.5 px-2 py-0.5 border-s border-current/20 text-[10px] hover:bg-rose-500/15 hover:text-rose-600 transition"
                          title="Voice profile saved (click to delete profile)"
                        >
                          <CheckCircle2 className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                          <X className="w-2.5 h-2.5 opacity-70" />
                        </button>
                      ) : activeMeeting.audioDataUrl && !isGenericLabel ? (
                        <button
                          type="button"
                          disabled={isSavingThis}
                          onClick={() => void handleSaveSpeakerVoiceProfile(spkId, label)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 border-s border-current/20 text-[10px] hover:bg-black/5 dark:hover:bg-white/10 transition disabled:opacity-50"
                          title={`Save ${label}'s voice profile for future meetings`}
                        >
                          {isSavingThis ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <UserPlus className="w-3 h-3" />
                          )}
                          <span>Save voice</span>
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>

              {voiceProfileNotice && (
                <p className="text-[11px] text-indigo-700 dark:text-indigo-300 bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200/70 dark:border-indigo-800/70 px-2.5 py-1.5 rounded-xl flex items-center justify-between gap-2">
                  <span>{voiceProfileNotice}</span>
                  <button
                    type="button"
                    onClick={() => setVoiceProfileNotice(null)}
                    className="text-indigo-400 hover:text-indigo-600 shrink-0"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </p>
              )}
            </div>
          )}

          {/* Search & Copy */}
          <div className="flex items-center gap-2">
            <div className="relative flex-1 min-w-0">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={transcriptSearch}
                onChange={(e) => setTranscriptSearch(e.target.value)}
                placeholder="Search transcript (Hebrew or English)..."
                className="w-full ps-8 pe-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
            {activeMeeting.segments.length > 0 && (
              <button
                type="button"
                onClick={handleCopyTranscript}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              >
                {copiedTranscript ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-500" /> Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" /> Copy
                  </>
                )}
              </button>
            )}
          </div>

          {/* Segments List */}
          {filteredSegments.length === 0 ? (
            <p className="text-center py-8 text-xs text-slate-400">
              {activeMeeting.segments.length === 0
                ? 'No transcript segments yet.'
                : 'No matching transcript lines found.'}
            </p>
          ) : (
            <div className="space-y-2.5">
              {filteredSegments.map((seg) => {
                const speakerName = activeMeeting.speakerLabels[seg.speakerId] || seg.speakerId;
                const langBadge = getLangBadge(seg.language);
                return (
                  <div
                    key={seg.id}
                    className="p-3 rounded-xl bg-slate-50/70 dark:bg-slate-800/40 border border-slate-200/70 dark:border-slate-800 space-y-1.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`px-2 py-0.5 rounded-full border text-[11px] font-bold ${getSpeakerBadgeClass(
                            seg.speakerId,
                            allSpeakerIds
                          )}`}
                        >
                          {speakerName}
                        </span>
                        <button
                          type="button"
                          onClick={() => jumpToTime(seg.startTimeSec)}
                          className="font-mono text-[11px] text-indigo-600 dark:text-indigo-400 hover:underline"
                          title="Jump audio to this moment"
                        >
                          {formatMmSs(seg.startTimeSec)}
                        </button>
                      </div>
                      <span
                        className={`px-1.5 py-0.2 rounded border text-[10px] font-medium ${langBadge.cls}`}
                      >
                        {langBadge.label}
                      </span>
                    </div>
                    <p
                      dir={detectTextDirection(seg.text)}
                      className="text-sm text-slate-800 dark:text-slate-100 leading-relaxed"
                    >
                      {seg.text}
                    </p>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
