import React, { useEffect, useMemo, useState } from 'react';
import {
  Settings,
  Trash2,
  RotateCcw,
  KeyRound,
  Database,
  Globe,
  Laptop,
  Mic,
  Cloud,
  CheckCircle2,
  AlertCircle,
  ExternalLink,
  RefreshCw,
  Folder,
  Upload,
  Download,
  LogIn,
  LogOut,
  Mail,
  Calendar,
  HardDrive,
  HelpCircle,
  Copy,
  Check,
  Sparkles,
  Code,
  Bell,
  BellOff,
  PanelLeftOpen,
  Coins,
  Play,
  Square,
  UserCheck,
  Plus,
} from 'lucide-react';
import {
  LanguageCode,
  ThemeMode,
} from '../types/domain';
import { useWorkspace } from '../context/WorkspaceContext';
import { useTranslations } from '../i18n/translations';
import {
  ANDROID_LOOPBACK_REDIRECT_URI,
  checkGoogleServicesHealth,
  extractGoogleOAuthCredentials,
  extractGoogleClientId,
  GoogleServicesHealth,
} from '../services/googleAuthService';
import { getDaysRemainingInEmailTrash } from '../services/syncEngine';
import { blobToAudioDataUrl } from '../services/meetingRecorderService';

function parsePastedFirebaseConfig(raw: string): {
  projectId?: string;
  apiKey?: string;
  authDomain?: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId?: string;
} {
  const result: Record<string, string> = {};
  const pairs: Array<{ key: string; regex: RegExp }> = [
    { key: 'projectId', regex: /projectId:\s*["']([^"']+)["']/ },
    { key: 'apiKey', regex: /apiKey:\s*["']([^"']+)["']/ },
    { key: 'authDomain', regex: /authDomain:\s*["']([^"']+)["']/ },
    { key: 'storageBucket', regex: /storageBucket:\s*["']([^"']+)["']/ },
    { key: 'messagingSenderId', regex: /messagingSenderId:\s*["']([^"']+)["']/ },
    { key: 'appId', regex: /appId:\s*["']([^"']+)["']/ },
  ];

  for (const pair of pairs) {
    const match = raw.match(pair.regex);
    if (match && match[1]) {
      result[pair.key] = match[1].trim();
    }
  }

  if (Object.keys(result).length === 0) {
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed === 'object' && parsed !== null) {
        if (parsed.projectId) result.projectId = parsed.projectId;
        if (parsed.apiKey) result.apiKey = parsed.apiKey;
        if (parsed.authDomain) result.authDomain = parsed.authDomain;
        if (parsed.storageBucket) result.storageBucket = parsed.storageBucket;
        if (parsed.messagingSenderId) result.messagingSenderId = parsed.messagingSenderId;
        if (parsed.appId) result.appId = parsed.appId;
      }
    } catch {
      // Ignore
    }
  }

  return result;
}

interface SettingsAndTrashViewProps {
  mode: 'settings' | 'trash';
  isMainSidebarCollapsed?: boolean;
  onShowMainSidebar?: () => void;
}

export const SettingsAndTrashView: React.FC<SettingsAndTrashViewProps> = ({
  mode,
  isMainSidebarCollapsed,
  onShowMainSidebar,
}) => {
  const {
    state,
    updateSettings,
    resetAiTokenUsage,
    saveSpeakerProfile,
    deleteSpeakerProfile,
    restoreTrashItem,
    permanentlyPurgeTrashItem,
    restoreTrashedGmailMessage,
    permanentlyDeleteTrashedGmailMessage,
    ensureFreshGoogleAccessToken,
    signInWithGoogle,
    signOutGoogle,
    testGoogleDrive,
    syncDriveFiles,
    testFirestore,
    connectAndSyncFirestore,
    pushWorkspaceToFirestore,
    pullWorkspaceFromFirestore,
  } = useWorkspace();
  const t = useTranslations(state.settings.language);

  // --- Google & Firebase Action States ---
  const [isSigningInGoogle, setIsSigningInGoogle] = useState(false);
  const [googleStatusBanner, setGoogleStatusBanner] = useState<{
    success: boolean;
    message: string;
  } | null>(null);
  const [showGoogleHelp, setShowGoogleHelp] = useState(!state.settings.googleAccount.connected);
  const [copiedOrigin, setCopiedOrigin] = useState(false);
  const [copiedAndroidRedirect, setCopiedAndroidRedirect] = useState(false);
  const [manualTokenInput, setManualTokenInput] = useState('');

  const [isTestingDrive, setIsTestingDrive] = useState(false);
  const [driveTestStatus, setDriveTestStatus] = useState<{ success: boolean; message: string } | null>(null);
  const [isSyncingDrive, setIsSyncingDrive] = useState(false);
  const [driveSyncReport, setDriveSyncReport] = useState<string | null>(null);

  const [isConnectingFirestore, setIsConnectingFirestore] = useState(false);
  const [isTestingFirestore, setIsTestingFirestore] = useState(false);
  const [firestoreTestStatus, setFirestoreTestStatus] = useState<{ success: boolean; message: string } | null>(null);
  const [isPushingFirestore, setIsPushingFirestore] = useState(false);
  const [isPullingFirestore, setIsPullingFirestore] = useState(false);
  const [firestoreSyncReport, setFirestoreSyncReport] = useState<string | null>(null);

  const [showFirebaseGuide, setShowFirebaseGuide] = useState(!state.settings.firebaseConfig.connected);
  const [showConfigPasteModal, setShowConfigPasteModal] = useState(!state.settings.firebaseConfig.connected);
  const [rawPastedConfig, setRawPastedConfig] = useState('');
  const [notifPermission, setNotifPermission] = useState<NotificationPermission | 'unsupported'>(
    () => {
      if (typeof window === 'undefined' || typeof Notification === 'undefined') return 'unsupported';
      return Notification.permission;
    }
  );
  const [servicesHealth, setServicesHealth] = useState<GoogleServicesHealth | null>(null);
  const [isCheckingServices, setIsCheckingServices] = useState(false);

  // --- Long-Term Speaker Voice Profiles Manager State ---
  const [showNewProfileForm, setShowNewProfileForm] = useState(false);
  const [newProfileName, setNewProfileName] = useState('');
  const [newProfileRole, setNewProfileRole] = useState('');
  const [newProfileProjectId, setNewProfileProjectId] = useState(''); // '' = All Projects
  const [isRecordingSample, setIsRecordingSample] = useState(false);
  const [sampleElapsedSec, setSampleElapsedSec] = useState(0);
  const [sampleError, setSampleError] = useState<string | null>(null);
  const [playingProfileId, setPlayingProfileId] = useState<string | null>(null);
  const sampleRecorderRef = React.useRef<MediaRecorder | null>(null);
  const sampleStreamRef = React.useRef<MediaStream | null>(null);
  const sampleTimerRef = React.useRef<number | null>(null);
  const sampleChunksRef = React.useRef<Blob[]>([]);
  const profileAudioRef = React.useRef<HTMLAudioElement | null>(null);

  const stopPlayingProfileSample = () => {
    if (profileAudioRef.current) {
      profileAudioRef.current.pause();
      profileAudioRef.current = null;
    }
    setPlayingProfileId(null);
  };

  const togglePlayProfileSample = (profileId: string, dataUrl?: string) => {
    if (playingProfileId === profileId) {
      stopPlayingProfileSample();
      return;
    }
    stopPlayingProfileSample();
    if (!dataUrl) return;
    const audio = new Audio(dataUrl);
    profileAudioRef.current = audio;
    setPlayingProfileId(profileId);
    audio.onended = () => {
      profileAudioRef.current = null;
      setPlayingProfileId(null);
    };
    audio.play().catch(() => {
      profileAudioRef.current = null;
      setPlayingProfileId(null);
    });
  };

  const stopVoiceSampleRecording = () => {
    if (sampleTimerRef.current) {
      window.clearInterval(sampleTimerRef.current);
      sampleTimerRef.current = null;
    }
    if (sampleRecorderRef.current && sampleRecorderRef.current.state !== 'inactive') {
      try {
        sampleRecorderRef.current.stop();
      } catch {
        // ignore
      }
    }
  };

  const startVoiceSampleRecording = async () => {
    if (!newProfileName.trim()) {
      setSampleError('Enter the speaker name first.');
      return;
    }
    setSampleError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      sampleStreamRef.current = stream;
      sampleChunksRef.current = [];
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : 'audio/webm';
      const rec = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 48000 });
      sampleRecorderRef.current = rec;
      const startedMs = Date.now();

      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) sampleChunksRef.current.push(ev.data);
      };
      rec.onstop = async () => {
        const durSec = Math.max(1, Math.round((Date.now() - startedMs) / 1000));
        stream.getTracks().forEach((t) => t.stop());
        sampleStreamRef.current = null;
        sampleRecorderRef.current = null;
        setIsRecordingSample(false);
        setSampleElapsedSec(0);

        const blob = new Blob(sampleChunksRef.current, { type: mimeType });
        if (blob.size === 0) {
          setSampleError('No audio captured.');
          return;
        }
        try {
          const dataUrl = await blobToAudioDataUrl(blob);
          saveSpeakerProfile({
            name: newProfileName.trim(),
            roleOrNotes: newProfileRole.trim() || undefined,
            projectIds: newProfileProjectId ? [newProfileProjectId] : [],
            sampleAudioDataUrl: dataUrl,
            sampleAudioMimeType: mimeType.split(';')[0],
            sampleDurationSec: durSec,
          });
          setNewProfileName('');
          setNewProfileRole('');
          setNewProfileProjectId('');
          setShowNewProfileForm(false);
        } catch (err: any) {
          setSampleError(err?.message || 'Failed to save voice profile.');
        }
      };

      rec.start();
      setIsRecordingSample(true);
      setSampleElapsedSec(0);
      sampleTimerRef.current = window.setInterval(() => {
        const sec = Math.floor((Date.now() - startedMs) / 1000);
        setSampleElapsedSec(sec);
        if (sec >= 10) {
          stopVoiceSampleRecording();
        }
      }, 250);
    } catch (err: any) {
      setSampleError(err?.message || 'Microphone permission denied.');
    }
  };

  // --- AI Token Usage Aggregation (Synced Chats + Routine Logs + Stored Counters) ---
  const todayDateKey = useMemo(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
      d.getDate()
    ).padStart(2, '0')}`;
  }, []);
  const [selectedTokenDate, setSelectedTokenDate] = useState<string>(todayDateKey);

  const dailyModelUsageMap = useMemo(() => {
    type TokenBucket = {
      promptTokens: number;
      completionTokens: number;
      thoughtsTokens: number;
      totalTokens: number;
      requestsCount: number;
    };
    const toLocalDayKey = (iso?: string): string => {
      if (!iso) return todayDateKey;
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return iso.slice(0, 10) || todayDateKey;
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
        d.getDate()
      ).padStart(2, '0')}`;
    };

    const derived: Record<string, Record<string, TokenBucket>> = {};
    const addToDerived = (
      day: string,
      rawModel: string | undefined,
      tok: {
        promptTokens?: number;
        completionTokens?: number;
        thoughtsTokens?: number;
        totalTokens?: number;
      }
    ) => {
      const total = tok.totalTokens || 0;
      if (total <= 0) return;
      const model = (rawModel || 'unknown').replace(/^(gemini-live|gemini|openai|claude):/i, '');
      if (!derived[day]) derived[day] = {};
      if (!derived[day][model]) {
        derived[day][model] = {
          promptTokens: 0,
          completionTokens: 0,
          thoughtsTokens: 0,
          totalTokens: 0,
          requestsCount: 0,
        };
      }
      derived[day][model].promptTokens += tok.promptTokens || 0;
      derived[day][model].completionTokens += tok.completionTokens || 0;
      derived[day][model].thoughtsTokens += tok.thoughtsTokens || 0;
      derived[day][model].totalTokens += total;
      derived[day][model].requestsCount += 1;
    };

    for (const conv of state.conversations || []) {
      for (const m of conv.messages || []) {
        if (!m.tokenUsage || m.tokenUsage.totalTokens <= 0) continue;
        addToDerived(toLocalDayKey(m.timestamp), m.modelUsed, m.tokenUsage);
      }
    }

    for (const log of state.routineLogs || []) {
      if (!log.tokenUsage || log.tokenUsage.totalTokens <= 0) continue;
      addToDerived(toLocalDayKey(log.executedAt), log.modelUsed, log.tokenUsage);
    }

    const stored = state.aiTokenUsage?.dailyModelUsage;
    if (!stored) return derived;

    const merged: Record<string, Record<string, TokenBucket>> = {};
    const allDays = new Set([...Object.keys(derived), ...Object.keys(stored)]);
    for (const day of allDays) {
      merged[day] = {};
      const dDay = derived[day] || {};
      const sDay = stored[day] || {};
      const allModels = new Set([...Object.keys(dDay), ...Object.keys(sDay)]);
      for (const model of allModels) {
        const dB = dDay[model];
        const sB = sDay[model];
        if (dB && sB) {
          merged[day][model] = dB.totalTokens >= sB.totalTokens ? { ...dB } : { ...sB };
        } else if (dB) {
          merged[day][model] = { ...dB };
        } else if (sB) {
          merged[day][model] = { ...sB };
        }
      }
    }
    return merged;
  }, [state.aiTokenUsage?.dailyModelUsage, state.conversations, state.routineLogs, todayDateKey]);

  const availableTokenDates = useMemo(() => {
    const dates = Array.from(new Set([todayDateKey, ...Object.keys(dailyModelUsageMap)]));
    return dates.sort((a, b) => (a < b ? 1 : -1));
  }, [dailyModelUsageMap, todayDateKey]);

  const selectedDayModelEntries = useMemo(() => {
    const dayObj = dailyModelUsageMap[selectedTokenDate] || {};
    return Object.entries(dayObj).sort((a, b) => b[1].totalTokens - a[1].totalTokens);
  }, [dailyModelUsageMap, selectedTokenDate]);

  const selectedDayTotalTokens = useMemo(
    () => selectedDayModelEntries.reduce((sum, [, b]) => sum + b.totalTokens, 0),
    [selectedDayModelEntries]
  );

  const allTimeTokenTotals = useMemo(() => {
    let prompt = 0;
    let completion = 0;
    let total = 0;
    for (const dayObj of Object.values(dailyModelUsageMap)) {
      for (const b of Object.values(dayObj)) {
        prompt += b.promptTokens;
        completion += b.completionTokens;
        total += b.totalTokens;
      }
    }
    return {
      prompt,
      completion,
      total: Math.max(total, state.aiTokenUsage?.totalTokens || 0),
    };
  }, [dailyModelUsageMap, state.aiTokenUsage?.totalTokens]);

  useEffect(() => {
    if (mode !== 'settings') return;
    const { connected } = state.settings.googleAccount;
    if (!connected) {
      setServicesHealth({
        drive: { connected: false, error: 'Not connected' },
        calendar: { connected: false, error: 'Not connected' },
        gmail: { connected: false, error: 'Not connected' },
      });
      setIsCheckingServices(false);
      return;
    }

    const controller = new AbortController();
    setIsCheckingServices(true);
    (async () => {
      const freshToken = await ensureFreshGoogleAccessToken();
      if (controller.signal.aborted) return;
      if (!freshToken) {
        setServicesHealth({
          drive: { connected: false, error: 'Token expired' },
          calendar: { connected: false, error: 'Token expired' },
          gmail: { connected: false, error: 'Token expired' },
        });
        setIsCheckingServices(false);
        return;
      }
      const health = await checkGoogleServicesHealth(freshToken, controller.signal);
      if (controller.signal.aborted) return;
      setServicesHealth(health);
      setIsCheckingServices(false);
    })();
    return () => {
      controller.abort();
    };
  }, [
    mode,
    state.settings.googleAccount.connected,
    state.settings.googleAccount.accessToken,
    state.settings.googleAccount.refreshToken,
    state.settings.googleAccount.tokenExpiresAt,
    ensureFreshGoogleAccessToken,
  ]);

  const handleRequestNotifications = async () => {
    if (typeof window === 'undefined' || typeof Notification === 'undefined') return;
    try {
      const res = await Notification.requestPermission();
      setNotifPermission(res);
    } catch {
      // ignore
    }
  };

  // ============================================================================
  // TRASH & RESTORE VIEW (FR-1.7)
  // ============================================================================
  if (mode === 'trash') {
    const deletedItems: Array<{
      type: 'project' | 'subfolder' | 'task' | 'page' | 'file' | 'canvas' | 'meeting' | 'email';
      id: string;
      title: string;
      deletedAt?: string;
      subtitle?: string;
    }> = [
      ...state.projects
        .filter((x) => x.isDeleted)
        .map((x) => ({ type: 'project' as const, id: x.id, title: x.name, deletedAt: x.deletedAt })),
      ...state.subfolders
        .filter((x) => x.isDeleted)
        .map((x) => ({ type: 'subfolder' as const, id: x.id, title: x.name, deletedAt: x.deletedAt })),
      ...state.tasks
        .filter((x) => x.isDeleted)
        .map((x) => ({ type: 'task' as const, id: x.id, title: x.title, deletedAt: x.deletedAt })),
      ...state.pages
        .filter((x) => x.isDeleted)
        .map((x) => ({ type: 'page' as const, id: x.id, title: x.title, deletedAt: x.deletedAt })),
      ...state.files
        .filter((x) => x.isDeleted)
        .map((x) => ({ type: 'file' as const, id: x.id, title: x.name, deletedAt: x.deletedAt })),
      ...state.canvases
        .filter((x) => x.isDeleted)
        .map((x) => ({ type: 'canvas' as const, id: x.id, title: x.title, deletedAt: x.deletedAt })),
      ...state.meetings
        .filter((x) => x.isDeleted)
        .map((x) => ({ type: 'meeting' as const, id: x.id, title: x.title, deletedAt: x.deletedAt })),
      ...(state.trashedGmailMessages || []).map((em) => {
        const daysLeft = getDaysRemainingInEmailTrash(em.trashedAt);
        return {
          type: 'email' as const,
          id: em.id,
          title: em.subject,
          deletedAt: em.trashedAt,
          subtitle: `From ${em.fromName} • Auto-deletes in ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'}${
            em.trashedBy === 'agent' ? ' • Deleted by AI Agent' : ''
          }`,
        };
      }),
    ];

    return (
      <div className="space-y-5">
        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Trash2 className="w-5 h-5 text-rose-600" />
            {t.nav.trash}
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            Deleted items are kept here and can be restored. Trashed emails auto-delete after 30 days.
          </p>
        </div>

        {deletedItems.length === 0 ? (
          <div className="p-12 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center text-slate-400 text-sm">
            Trash is empty.
          </div>
        ) : (
          <div className="space-y-2">
            {deletedItems.map((item) => (
              <div
                key={`${item.type}-${item.id}`}
                className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="uppercase text-[10px] font-bold px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                      {item.type}
                    </span>
                    <span className="font-semibold text-sm text-slate-900 dark:text-white">
                      {item.title}
                    </span>
                  </div>
                  {item.subtitle && (
                    <p className="text-[11px] text-amber-700 dark:text-amber-300 mt-0.5">
                      {item.subtitle}
                    </p>
                  )}
                  {item.deletedAt && (
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Deleted at {new Date(item.deletedAt).toLocaleString()}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    onClick={() =>
                      item.type === 'email'
                        ? restoreTrashedGmailMessage(item.id)
                        : restoreTrashItem(item.type, item.id)
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition"
                  >
                    <RotateCcw className="w-3.5 h-3.5" /> Restore Item
                  </button>
                  <button
                    onClick={() =>
                      item.type === 'email'
                        ? permanentlyDeleteTrashedGmailMessage(item.id)
                        : permanentlyPurgeTrashItem(item.type, item.id)
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-rose-200 dark:border-rose-800 text-rose-600 hover:bg-rose-50 text-xs font-medium transition"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Purge Forever
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // ============================================================================
  // SETTINGS VIEW (FR-14.1 - FR-14.4, FR-13.1 - FR-13.3, Section 6.4)
  // ============================================================================
  const { settings, usageStats } = state;
  const readPct = Math.min(100, (usageStats.readsToday / usageStats.readLimit) * 100);
  const writePct = Math.min(100, (usageStats.writesToday / usageStats.writeLimit) * 100);

  return (
    <div className="flex flex-col w-full h-full">
      {/* Top Settings Header Bar — matches Home & Projects headers */}
      <header className="pt-safe md:pt-0 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 shrink-0 sticky top-0 z-20">
        <div className="h-14 px-4 sm:px-5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            {isMainSidebarCollapsed && onShowMainSidebar && (
              <button
                type="button"
                onClick={onShowMainSidebar}
                className="hidden md:inline-flex p-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition shrink-0"
                title="Show Main Navigation Sidebar"
              >
                <PanelLeftOpen className="w-4 h-4 text-indigo-600" />
              </button>
            )}
            <Settings className="w-4 h-4 text-indigo-600 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                {t.nav.settings}
              </h2>
              <p className="text-[11px] text-slate-500 truncate hidden sm:block">
                API keys and tokens are stored locally on this device.
              </p>
            </div>
          </div>
        </div>
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto p-3.5 sm:p-6">
        <div className="space-y-7 max-w-5xl">

      {/* =====================================================================
          1. APP SETTINGS
         ===================================================================== */}
      <section className="space-y-3">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 px-1">
          App Settings
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {/* Language & Theme */}
          <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
            <h4 className="font-bold text-sm flex items-center gap-2 text-slate-900 dark:text-white">
              <Globe className="w-4 h-4 text-indigo-600" />
              Language &amp; Theme
            </h4>

            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-500">Language</label>
              <div className="grid grid-cols-2 gap-2">
                {(['en', 'he'] as LanguageCode[]).map((lang) => (
                  <button
                    key={lang}
                    onClick={() => updateSettings({ language: lang })}
                    className={`py-2 px-3 rounded-xl text-xs font-semibold border transition ${
                      settings.language === lang
                        ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300'
                        : 'border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    {lang === 'he' ? '🇮🇱 עברית' : '🇺🇸 English'}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-500">Theme</label>
              <div className="grid grid-cols-3 gap-2">
                {(['light', 'dark', 'system'] as ThemeMode[]).map((th) => (
                  <button
                    key={th}
                    onClick={() => updateSettings({ theme: th })}
                    className={`py-2 px-3 rounded-xl text-xs font-semibold capitalize border transition ${
                      settings.theme === th
                        ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300'
                        : 'border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    {th}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* AI API Keys */}
          <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
            <h4 className="font-bold text-sm flex items-center gap-2 text-slate-900 dark:text-white">
              <KeyRound className="w-4 h-4 text-indigo-600" />
              AI API Keys
            </h4>

            <div className="space-y-2.5 text-xs">
              <div>
                <label className="block text-slate-500 mb-1">Gemini</label>
                <input
                  type="password"
                  value={settings.apiKeys.gemini}
                  onChange={(e) =>
                    updateSettings({
                      apiKeys: { ...settings.apiKeys, gemini: e.target.value },
                    })
                  }
                  placeholder="AIzaSy..."
                  className="w-full px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono"
                />
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-slate-500">Groq (Whisper)</label>
                  <a
                    href="https://console.groq.com/keys"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[11px] text-indigo-600 dark:text-indigo-400 hover:underline inline-flex items-center gap-0.5"
                  >
                    Free Key ↗
                  </a>
                </div>
                <input
                  type="password"
                  value={settings.apiKeys.groq || ''}
                  onChange={(e) =>
                    updateSettings({
                      apiKeys: { ...settings.apiKeys, groq: e.target.value },
                    })
                  }
                  placeholder="gsk_..."
                  className="w-full px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-500 mb-1">Claude</label>
                <input
                  type="password"
                  value={settings.apiKeys.claude}
                  onChange={(e) =>
                    updateSettings({
                      apiKeys: { ...settings.apiKeys, claude: e.target.value },
                    })
                  }
                  placeholder="sk-ant-..."
                  className="w-full px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-500 mb-1">OpenAI</label>
                <input
                  type="password"
                  value={settings.apiKeys.openai}
                  onChange={(e) =>
                    updateSettings({
                      apiKeys: { ...settings.apiKeys, openai: e.target.value },
                    })
                  }
                  placeholder="sk-..."
                  className="w-full px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono"
                />
              </div>
            </div>
          </div>

          {/* Meeting Transcription */}
          <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
            <h4 className="font-bold text-sm flex items-center gap-2 text-slate-900 dark:text-white">
              <Mic className="w-4 h-4 text-rose-600" />
              Meeting Transcription
            </h4>

            <div className="space-y-2.5 text-xs">
              <div>
                <label className="block text-slate-500 mb-1">Engine</label>
                <div className="w-full px-3 py-2 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/60 dark:bg-indigo-950/30 text-indigo-800 dark:text-indigo-200 font-semibold flex items-center justify-between gap-2">
                  <span>Gemini Native Audio</span>
                  <span className="text-[10px] font-medium opacity-80">HE + EN Code-Switching</span>
                </div>
              </div>

              <div>
                <label className="block text-slate-500 mb-1">Audio Retention</label>
                <select
                  value={settings.audioRetention}
                  onChange={(e) =>
                    updateSettings({
                      audioRetention: e.target.value as any,
                    })
                  }
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                >
                  <option value="keep_forever">Keep until deleted</option>
                  <option value="30_days">Delete after 30 days</option>
                  <option value="90_days">Delete after 90 days</option>
                  <option value="delete_after_summary">Delete after summary</option>
                </select>
              </div>

              {/* Saved Long-Term Speaker Voice Profiles */}
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5">
                    <UserCheck className="w-3.5 h-3.5 text-indigo-600" />
                    Speaker Voice Profiles ({(state.speakerProfiles || []).length})
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setShowNewProfileForm((v) => !v);
                      setSampleError(null);
                    }}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 text-[11px] font-semibold hover:bg-indigo-100 dark:hover:bg-indigo-950 transition"
                  >
                    <Plus className="w-3 h-3" /> Add Voice
                  </button>
                </div>

                {showNewProfileForm && (
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 space-y-2">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={newProfileName}
                        onChange={(e) => setNewProfileName(e.target.value)}
                        placeholder="Speaker name (e.g. Me, Dani)"
                        className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                      />
                      <input
                        type="text"
                        value={newProfileRole}
                        onChange={(e) => setNewProfileRole(e.target.value)}
                        placeholder="Role / note (optional)"
                        className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                      />
                    </div>
                    <select
                      value={newProfileProjectId}
                      onChange={(e) => setNewProfileProjectId(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                    >
                      <option value="">All Projects (Global)</option>
                      {state.projects
                        .filter((p) => !p.isDeleted)
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            Only in: {p.name}
                          </option>
                        ))}
                    </select>
                    <div className="flex items-center justify-between gap-2">
                      {isRecordingSample ? (
                        <button
                          type="button"
                          onClick={stopVoiceSampleRecording}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold animate-pulse"
                        >
                          <Square className="w-3 h-3 fill-current" />
                          Stop ({sampleElapsedSec}s / 10s)
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void startVoiceSampleRecording()}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold"
                        >
                          <Mic className="w-3 h-3" />
                          Record 8–10s Sample
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          if (isRecordingSample) stopVoiceSampleRecording();
                          setShowNewProfileForm(false);
                          setSampleError(null);
                        }}
                        className="text-[11px] text-slate-500 hover:text-slate-700"
                      >
                        Cancel
                      </button>
                    </div>
                    {sampleError && (
                      <p className="text-[11px] text-rose-600 dark:text-rose-400">{sampleError}</p>
                    )}
                  </div>
                )}

                {(state.speakerProfiles || []).length === 0 ? (
                  <p className="text-[11px] text-slate-400 leading-snug">
                    No saved voice profiles yet. Rename a speaker in any meeting transcript and click <strong>Save voice</strong>, or record a 10s sample here.
                  </p>
                ) : (
                  <div className="space-y-1.5 max-h-48 overflow-y-auto">
                    {(state.speakerProfiles || []).map((prof) => {
                      const scopeLabel =
                        !prof.projectIds || prof.projectIds.length === 0
                          ? 'All Projects'
                          : prof.projectIds
                              .map(
                                (pid) =>
                                  state.projects.find((p) => p.id === pid)?.name || 'Project'
                              )
                              .join(', ');
                      const isPlayingThis = playingProfileId === prof.id;
                      return (
                        <div
                          key={prof.id}
                          className="px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-800 dark:text-slate-100 truncate">
                              {prof.name}
                              {prof.roleOrNotes && (
                                <span className="font-normal text-slate-400">
                                  {' '}
                                  · {prof.roleOrNotes}
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] text-slate-400 truncate">
                              {prof.sampleDurationSec}s sample · {scopeLabel}
                            </div>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            {prof.sampleAudioDataUrl && (
                              <button
                                type="button"
                                onClick={() =>
                                  togglePlayProfileSample(prof.id, prof.sampleAudioDataUrl)
                                }
                                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 transition"
                                title={isPlayingThis ? 'Stop preview' : 'Play voice sample'}
                              >
                                {isPlayingThis ? (
                                  <Square className="w-3 h-3 fill-current" />
                                ) : (
                                  <Play className="w-3 h-3" />
                                )}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                if (isPlayingThis) stopPlayingProfileSample();
                                deleteSpeakerProfile(prof.id);
                              }}
                              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-400 hover:text-rose-600 hover:border-rose-300 dark:hover:border-rose-800 transition"
                              title="Delete voice profile"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Desktop & Shortcuts */}
          <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
            <h4 className="font-bold text-sm flex items-center gap-2 text-slate-900 dark:text-white">
              <Laptop className="w-4 h-4 text-indigo-600" />
              Desktop &amp; Shortcuts
            </h4>

            <div className="space-y-2.5 text-xs">
              <label className="flex items-center justify-between cursor-pointer">
                <span>Minimize to tray on close</span>
                <input
                  type="checkbox"
                  checked={settings.windowsSettings.minimizeToTray}
                  onChange={(e) =>
                    updateSettings({
                      windowsSettings: {
                        ...settings.windowsSettings,
                        minimizeToTray: e.target.checked,
                      },
                    })
                  }
                  className="w-4 h-4 rounded text-indigo-600"
                />
              </label>
              <label className="flex items-center justify-between cursor-pointer">
                <span>Launch at startup</span>
                <input
                  type="checkbox"
                  checked={settings.windowsSettings.launchAtStartup}
                  onChange={(e) =>
                    updateSettings({
                      windowsSettings: {
                        ...settings.windowsSettings,
                        launchAtStartup: e.target.checked,
                      },
                    })
                  }
                  className="w-4 h-4 rounded text-indigo-600"
                />
              </label>
              <div className="grid grid-cols-2 gap-2 pt-1">
                <div className="p-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                  <span className="block text-[10px] text-slate-400">Quick Task</span>
                  <span className="font-mono font-bold">
                    {settings.windowsSettings.shortcutQuickTask}
                  </span>
                </div>
                <div className="p-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                  <span className="block text-[10px] text-slate-400">Open Agent</span>
                  <span className="font-mono font-bold">
                    {settings.windowsSettings.shortcutOpenAgent}
                  </span>
                </div>
              </div>

              {notifPermission !== 'unsupported' && (
                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
                  <span className="text-slate-600 dark:text-slate-300">Desktop notifications</span>
                  {notifPermission === 'granted' ? (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-medium">
                      <Bell className="w-3.5 h-3.5 text-emerald-500" />
                      On
                    </span>
                  ) : notifPermission === 'default' ? (
                    <button
                      type="button"
                      onClick={handleRequestNotifications}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-indigo-200 dark:border-indigo-800 bg-indigo-50/50 dark:bg-indigo-950/30 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-950/60 font-medium transition"
                    >
                      <Bell className="w-3.5 h-3.5" />
                      Enable
                    </button>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-400">
                      <BellOff className="w-3.5 h-3.5" />
                      Blocked
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* =====================================================================
          2. AI TOKEN USAGE
         ===================================================================== */}
      <section className="space-y-3">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 px-1">
          AI Token Usage
        </h3>
        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
            <h4 className="font-bold text-sm flex items-center gap-2 text-slate-900 dark:text-white">
              <Coins className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              Token Usage Tracker
            </h4>
            <div className="flex items-center gap-2">
              <select
                value={selectedTokenDate}
                onChange={(e) => setSelectedTokenDate(e.target.value)}
                className="px-2.5 py-1 text-xs font-mono rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200"
                title="Select day for per-model token breakdown"
              >
                {availableTokenDates.map((d) => (
                  <option key={d} value={d}>
                    {d === todayDateKey ? `Today (${d})` : d}
                  </option>
                ))}
              </select>
              {allTimeTokenTotals.total > 0 && (
                <button
                  type="button"
                  onClick={resetAiTokenUsage}
                  className="px-2.5 py-1 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition"
                  title="Reset stored token usage counters"
                >
                  Reset
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className="p-3 rounded-xl bg-amber-50/60 dark:bg-amber-950/20 border border-amber-200/70 dark:border-amber-900/50">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                {selectedTokenDate === todayDateKey ? 'Today Total' : selectedTokenDate}
              </div>
              <div className="font-mono text-base font-bold text-amber-700 dark:text-amber-300 mt-0.5">
                {selectedDayTotalTokens.toLocaleString()}
              </div>
              <div className="text-[10px] text-slate-400 font-mono">
                {selectedDayModelEntries.length} model{selectedDayModelEntries.length === 1 ? '' : 's'}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">All-Time Total</div>
              <div className="font-mono text-base font-bold text-slate-900 dark:text-white mt-0.5">
                {allTimeTokenTotals.total.toLocaleString()}
              </div>
              <div className="text-[10px] text-slate-400 font-mono truncate">
                {allTimeTokenTotals.prompt.toLocaleString()} in ·{' '}
                {allTimeTokenTotals.completion.toLocaleString()} out
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            {selectedDayModelEntries.length === 0 ? (
              <p className="text-xs text-slate-400 text-center py-2">
                No tokens recorded for {selectedTokenDate === todayDateKey ? 'today' : selectedTokenDate}.
              </p>
            ) : (
              selectedDayModelEntries.map(([modelName, bucket]) => (
                <div
                  key={modelName}
                  className="px-3 py-2 rounded-xl bg-slate-50/80 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-700/60 flex items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-mono font-semibold text-slate-800 dark:text-slate-100 truncate">
                      {modelName}
                    </div>
                    <div className="text-[11px] text-slate-400 font-mono">
                      {bucket.requestsCount} turn{bucket.requestsCount === 1 ? '' : 's'} ·{' '}
                      {bucket.promptTokens.toLocaleString()} in ·{' '}
                      {bucket.completionTokens.toLocaleString()} out
                      {bucket.thoughtsTokens > 0
                        ? ` · ${bucket.thoughtsTokens.toLocaleString()} think`
                        : ''}
                    </div>
                  </div>
                  <span className="font-mono font-bold text-amber-700 dark:text-amber-300 shrink-0">
                    {bucket.totalTokens.toLocaleString()}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </section>

      {/* =====================================================================
          3. GOOGLE CONNECT
         ===================================================================== */}
      <section className="space-y-3">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 px-1">
          Google Connect
        </h3>
        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
            <div>
              <h4 className="font-bold text-sm flex items-center gap-2 text-slate-900 dark:text-white">
                <svg className="w-4 h-4" viewBox="0 0 24 24">
                  <path
                    fill="#4285F4"
                    d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.66-5.17 3.66-9.17z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.1-6.72-4.93H1.25v3.15C3.26 21.36 7.34 24 12 24z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.28 14.27c-.25-.72-.38-1.49-.38-2.27s.14-1.55.38-2.27V6.58H1.25C.45 8.18 0 9.99 0 12s.45 3.82 1.25 5.42l4.03-3.15z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.34 0 3.26 2.64 1.25 6.58l4.03 3.15c.95-2.83 3.6-4.98 6.72-4.98z"
                  />
                </svg>
                Google Account
              </h4>
              <p className="text-xs text-slate-500 mt-0.5">
                Sync Drive files, Calendar events, and allowlisted Gmail.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowGoogleHelp(!showGoogleHelp)}
                className="py-1 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium flex items-center gap-1.5 transition"
              >
                <HelpCircle className="w-3.5 h-3.5 text-indigo-600" />
                {showGoogleHelp ? 'Hide Guide' : 'Setup Guide'}
              </button>
              {settings.googleAccount.connected && (
                <button
                  type="button"
                  onClick={async () => {
                    await signOutGoogle();
                    setGoogleStatusBanner(null);
                  }}
                  className="py-1 px-2.5 rounded-lg border border-slate-300 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-medium flex items-center gap-1.5 transition"
                >
                  <LogOut className="w-3.5 h-3.5" /> Disconnect
                </button>
              )}
            </div>
          </div>

          {/* Step-by-Step Setup Guide */}
          {showGoogleHelp && (
            <div className="p-4 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-900 space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-indigo-950 dark:text-indigo-200 flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4 text-indigo-600" />
                  Google Setup (5 steps)
                </span>
                <a
                  href="https://console.cloud.google.com/apis/credentials"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 font-semibold hover:underline"
                >
                  Google Cloud Console <ExternalLink className="w-3 h-3" />
                </a>
              </div>
              <ol className="list-decimal list-inside space-y-1.5 text-slate-700 dark:text-slate-300">
                <li>
                  Open{' '}
                  <a
                    href="https://console.cloud.google.com/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-indigo-600 dark:text-indigo-400 underline font-medium"
                  >
                    Google Cloud Console
                  </a>{' '}
                  and pick or create a project.
                </li>
                <li>
                  Enable <strong>Drive API</strong> (plus <strong>Calendar</strong> &amp; <strong>Gmail</strong> APIs).
                </li>
                <li>
                  In <strong>OAuth consent screen / Audience</strong>, set <strong>External</strong> and add your email under <strong>Test users</strong>.
                </li>
                <li className="flex flex-wrap items-center gap-1.5">
                  <span>
                    Create a <strong>Web OAuth client ID</strong> and add this Authorized JS origin:
                  </span>
                  <code className="px-1.5 py-0.5 rounded bg-white/80 dark:bg-slate-800 border border-indigo-200 dark:border-indigo-800 font-mono text-[11px]">
                    {typeof window !== 'undefined' ? window.location.origin : 'http://localhost:5173'}
                  </code>
                  <button
                    type="button"
                    onClick={() => {
                      const origin =
                        typeof window !== 'undefined' ? window.location.origin : 'http://localhost:5173';
                      navigator.clipboard?.writeText(origin);
                      setCopiedOrigin(true);
                      window.setTimeout(() => setCopiedOrigin(false), 1800);
                    }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white dark:bg-slate-800 border border-indigo-200 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 text-[11px] font-medium hover:bg-indigo-100 transition"
                  >
                    {copiedOrigin ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    {copiedOrigin ? 'Copied' : 'Copy'}
                  </button>
                </li>
                <li className="flex flex-wrap items-center gap-1.5">
                  <span>
                    For <strong>Android</strong> (reusing the same Web Client ID), add this{' '}
                    <strong>Authorized redirect URI</strong> and leave <em>Android OAuth Client ID</em> blank:
                  </span>
                  <code className="px-1.5 py-0.5 rounded bg-white/80 dark:bg-slate-800 border border-indigo-200 dark:border-indigo-800 font-mono text-[11px] break-all">
                    {ANDROID_LOOPBACK_REDIRECT_URI}
                  </code>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(ANDROID_LOOPBACK_REDIRECT_URI);
                      setCopiedAndroidRedirect(true);
                      window.setTimeout(() => setCopiedAndroidRedirect(false), 1800);
                    }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white dark:bg-slate-800 border border-indigo-200 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 text-[11px] font-medium hover:bg-indigo-100 transition"
                  >
                    {copiedAndroidRedirect ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    {copiedAndroidRedirect ? 'Copied' : 'Copy'}
                  </button>
                </li>
                <li>
                  Paste the <strong>Client ID &amp; Secret</strong> (or the downloaded OAuth JSON) below and click <strong>Connect</strong>. Adding Client Secret keeps you signed in automatically without 1-hour disconnects.
                </li>
              </ol>
            </div>
          )}

          {/* Client ID + Client Secret + Connect */}
          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-indigo-200 dark:border-indigo-900 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-semibold text-slate-900 dark:text-white">
                OAuth Client ID *
              </label>
              <span className="text-[11px] text-slate-400">
                {settings.googleAccount.refreshToken ? (
                  <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                    Auto-refresh active
                  </span>
                ) : (
                  'Client ID or OAuth JSON'
                )}
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                value={settings.googleAccount.clientId}
                onChange={(e) => {
                  const raw = e.target.value;
                  const creds = extractGoogleOAuthCredentials(raw);
                  updateSettings({
                    googleAccount: {
                      ...settings.googleAccount,
                      clientId: creds.clientId || raw,
                      clientSecret: creds.clientSecret || settings.googleAccount.clientSecret,
                    },
                  });
                }}
                placeholder="123456789-abcdef.apps.googleusercontent.com"
                className="flex-1 min-w-[240px] px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono"
              />
              <button
                type="button"
                disabled={
                  isSigningInGoogle ||
                  (!settings.googleAccount.clientId.trim() &&
                    !settings.googleAccount.androidClientId?.trim())
                }
                onClick={async () => {
                  setIsSigningInGoogle(true);
                  setGoogleStatusBanner(null);
                  setDriveSyncReport(null);
                  const res = await signInWithGoogle();
                  setIsSigningInGoogle(false);
                  if (res.success) {
                    setShowGoogleHelp(false);
                    const folderName = (settings.googleAccount.driveFolderName || 'MemoryHub').replace(
                      /^\/+/,
                      ''
                    );
                    const warnNote =
                      res.driveErrors && res.driveErrors.length > 0
                        ? ` (${res.driveErrors[0]})`
                        : '';
                    setGoogleStatusBanner({
                      success: true,
                      message: `Connected as ${res.email || 'Google User'} · /${folderName} (${res.uploaded ?? 0} up, ${res.downloaded ?? 0} down)${warnNote}`,
                    });
                  } else {
                    setGoogleStatusBanner({
                      success: false,
                      message: res.error || 'Google Sign-In failed.',
                    });
                  }
                }}
                className="py-1.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm transition disabled:opacity-40"
              >
                {isSigningInGoogle ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <LogIn className="w-3.5 h-3.5" />
                )}
                {isSigningInGoogle
                  ? 'Connecting...'
                  : settings.googleAccount.connected
                  ? 'Reconnect'
                  : 'Connect'}
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-0.5">
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">
                  Client Secret (for permanent stay-signed-in)
                </label>
                <input
                  type="password"
                  value={settings.googleAccount.clientSecret || ''}
                  onChange={(e) =>
                    updateSettings({
                      googleAccount: {
                        ...settings.googleAccount,
                        clientSecret: e.target.value.trim(),
                      },
                    })
                  }
                  placeholder="GOCSPX-... (optional)"
                  className="w-full px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">
                  Android OAuth Client ID (for Android app)
                </label>
                <input
                  type="text"
                  value={settings.googleAccount.androidClientId || ''}
                  onChange={(e) => {
                    const raw = e.target.value;
                    const extracted = extractGoogleClientId(raw);
                    updateSettings({
                      googleAccount: {
                        ...settings.googleAccount,
                        androidClientId: extracted || raw,
                      },
                    });
                  }}
                  placeholder="Optional Android client ID"
                  className="w-full px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono"
                />
              </div>
            </div>
            {googleStatusBanner && (
              <p
                className={`text-xs p-2.5 rounded-lg border ${
                  googleStatusBanner.success
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                    : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
                }`}
              >
                {googleStatusBanner.message}
              </p>
            )}
          </div>

          {/* Account, Drive Folder & Services */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex flex-col justify-between space-y-3">
              <div>
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 block mb-2">
                  Account
                </span>
                {settings.googleAccount.connected ? (
                  <div className="flex items-center gap-3">
                    {settings.googleAccount.avatarUrl ? (
                      <img
                        src={settings.googleAccount.avatarUrl}
                        alt="Google Avatar"
                        className="w-10 h-10 rounded-full border border-slate-200 dark:border-slate-700 object-cover"
                      />
                    ) : (
                      <div className="w-10 h-10 rounded-full bg-indigo-600 text-white font-bold flex items-center justify-center text-sm shadow">
                        {settings.googleAccount.displayName
                          ? settings.googleAccount.displayName[0].toUpperCase()
                          : 'G'}
                      </div>
                    )}
                    <div className="overflow-hidden">
                      <p className="font-semibold text-xs text-slate-900 dark:text-white truncate">
                        {settings.googleAccount.displayName || 'Google User'}
                      </p>
                      <p className="text-[11px] text-slate-500 font-mono truncate">
                        {settings.googleAccount.email}
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="text-xs text-slate-500">Not signed in.</div>
                )}
              </div>
            </div>

            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                  <Folder className="w-3.5 h-3.5 text-indigo-500" /> Drive Folder
                </span>
                <span className="text-[10px] text-indigo-600 dark:text-indigo-400 font-mono">
                  {settings.googleAccount.driveFolderId ? 'Linked' : 'Auto'}
                </span>
              </div>

              <div>
                <label className="text-[11px] text-slate-500 block mb-1">Folder Name</label>
                <input
                  type="text"
                  value={settings.googleAccount.driveFolderName}
                  onChange={(e) =>
                    updateSettings({
                      googleAccount: {
                        ...settings.googleAccount,
                        driveFolderName: e.target.value,
                      },
                    })
                  }
                  placeholder="MemoryHub"
                  className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                />
              </div>

              <div className="flex items-center gap-2 pt-1">
                <button
                  disabled={isTestingDrive || !settings.googleAccount.connected}
                  onClick={async () => {
                    setIsTestingDrive(true);
                    setDriveTestStatus(null);
                    const res = await testGoogleDrive();
                    setIsTestingDrive(false);
                    setDriveTestStatus({
                      success: res.success,
                      message: res.success
                        ? `OK (${res.fileCount ?? 0} files)`
                        : res.error || 'Failed',
                    });
                  }}
                  className="flex-1 py-1 px-2 rounded-lg border border-slate-300 dark:border-slate-600 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 flex items-center justify-center gap-1 transition disabled:opacity-40"
                >
                  <RefreshCw className={`w-3 h-3 ${isTestingDrive ? 'animate-spin' : ''}`} />
                  Test
                </button>
                <button
                  disabled={isSyncingDrive || !settings.googleAccount.connected}
                  onClick={async () => {
                    setIsSyncingDrive(true);
                    setDriveSyncReport(null);
                    const res = await syncDriveFiles();
                    setIsSyncingDrive(false);
                    setDriveSyncReport(
                      `Synced: ${res.uploaded} up, ${res.downloaded} down` +
                        (res.errors.length > 0 ? ` (${res.errors.length} skipped)` : '')
                    );
                  }}
                  className="flex-1 py-1 px-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold flex items-center justify-center gap-1 transition disabled:opacity-40"
                >
                  <Upload className={`w-3 h-3 ${isSyncingDrive ? 'animate-spin' : ''}`} />
                  Sync
                </button>
              </div>

              {driveTestStatus && (
                <p
                  className={`text-[11px] ${
                    driveTestStatus.success ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-500'
                  }`}
                >
                  {driveTestStatus.message}
                </p>
              )}
              {driveSyncReport && (
                <p className="text-[11px] text-emerald-600 dark:text-emerald-400">{driveSyncReport}</p>
              )}
            </div>

            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2.5">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 block">
                Services
              </span>

              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700/60">
                  <div className="flex items-center gap-2">
                    <HardDrive className="w-3.5 h-3.5 text-blue-500" />
                    <span>Drive</span>
                  </div>
                  <span
                    className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                      isCheckingServices
                        ? 'bg-slate-300 dark:bg-slate-600 animate-pulse'
                        : servicesHealth?.drive.connected
                        ? 'bg-emerald-500'
                        : 'bg-slate-300 dark:bg-slate-600'
                    }`}
                    title={
                      isCheckingServices
                        ? 'Checking Drive API...'
                        : servicesHealth?.drive.connected
                        ? 'Drive API connected'
                        : servicesHealth?.drive.error || 'Not connected'
                    }
                  />
                </div>

                <div className="flex items-center justify-between p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700/60">
                  <div className="flex items-center gap-2">
                    <Calendar className="w-3.5 h-3.5 text-indigo-500" />
                    <span>Calendar</span>
                  </div>
                  <span
                    className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                      isCheckingServices
                        ? 'bg-slate-300 dark:bg-slate-600 animate-pulse'
                        : servicesHealth?.calendar.connected
                        ? 'bg-emerald-500'
                        : 'bg-slate-300 dark:bg-slate-600'
                    }`}
                    title={
                      isCheckingServices
                        ? 'Checking Calendar API...'
                        : servicesHealth?.calendar.connected
                        ? 'Calendar API connected'
                        : servicesHealth?.calendar.error || 'Not connected'
                    }
                  />
                </div>

                <div className="flex items-center justify-between p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700/60">
                  <div className="flex items-center gap-2">
                    <Mail className="w-3.5 h-3.5 text-rose-500" />
                    <span>Gmail</span>
                  </div>
                  <span
                    className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                      isCheckingServices
                        ? 'bg-slate-300 dark:bg-slate-600 animate-pulse'
                        : servicesHealth?.gmail.connected
                        ? 'bg-emerald-500'
                        : 'bg-slate-300 dark:bg-slate-600'
                    }`}
                    title={
                      isCheckingServices
                        ? 'Checking Gmail API...'
                        : servicesHealth?.gmail.connected
                        ? 'Gmail API connected'
                        : servicesHealth?.gmail.error || 'Not connected'
                    }
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Manual Access Token */}
          <div className="pt-1 border-t border-slate-100 dark:border-slate-800">
            <details className="text-xs text-slate-500">
              <summary className="cursor-pointer hover:text-slate-800 dark:hover:text-slate-200 text-[11px]">
                Manual Access Token
              </summary>
              <div className="flex gap-2 mt-2">
                <input
                  type="password"
                  value={manualTokenInput}
                  onChange={(e) => setManualTokenInput(e.target.value)}
                  placeholder="ya29.a0A..."
                  className="flex-1 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-mono"
                />
                <button
                  onClick={async () => {
                    if (manualTokenInput.trim()) {
                      const token = manualTokenInput.trim();
                      updateSettings({
                        googleAccount: {
                          ...settings.googleAccount,
                          connected: true,
                          accessToken: token,
                          displayName: settings.googleAccount.displayName || 'Authorized User',
                          email: settings.googleAccount.email || 'user@google.com',
                        },
                      });
                      setManualTokenInput('');
                      setShowGoogleHelp(false);
                      const syncRes = await syncDriveFiles({ accessToken: token });
                      setGoogleStatusBanner({
                        success: true,
                        message: `Token applied (${syncRes.uploaded} up, ${syncRes.downloaded} down).`,
                      });
                    }
                  }}
                  className="px-3 py-1.5 rounded-xl bg-slate-200 dark:bg-slate-700 text-xs font-semibold hover:bg-slate-300"
                >
                  Apply
                </button>
              </div>
            </details>
          </div>
        </div>
      </section>

      {/* =====================================================================
          3. FIREBASE SETTINGS
         ===================================================================== */}
      <section className="space-y-3">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 px-1">
          Firebase
        </h3>

        <div className="space-y-5">
          {/* Firebase Firestore Connection */}
          <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h4 className="font-bold text-sm flex items-center gap-2 text-slate-900 dark:text-white">
                    <Cloud className="w-4 h-4 text-indigo-600" />
                    Firestore Database
                  </h4>
                  {settings.firebaseConfig.connected && settings.firebaseConfig.enabled ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                      <CheckCircle2 className="w-3 h-3" />
                      Connected
                    </span>
                  ) : settings.firebaseConfig.projectId && settings.firebaseConfig.apiKey ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                      <AlertCircle className="w-3 h-3" />
                      Not Connected
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                      Not Set
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  Sync workspace data across devices.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowFirebaseGuide(!showFirebaseGuide)}
                  className="py-1 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium flex items-center gap-1.5 transition"
                >
                  <HelpCircle className="w-3.5 h-3.5 text-indigo-600" />
                  {showFirebaseGuide ? 'Hide Guide' : 'Setup Guide'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowConfigPasteModal(!showConfigPasteModal)}
                  className="py-1 px-2.5 rounded-lg border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/50 hover:bg-indigo-100 text-indigo-700 dark:text-indigo-300 text-xs font-medium flex items-center gap-1.5 transition"
                >
                  <Code className="w-3.5 h-3.5" />
                  {showConfigPasteModal ? 'Hide Paste' : 'Paste Config'}
                </button>
                <label className="flex items-center gap-2 cursor-pointer bg-slate-50 dark:bg-slate-800 px-3 py-1 rounded-lg border border-slate-200 dark:border-slate-700">
                  <input
                    type="checkbox"
                    checked={settings.firebaseConfig.enabled}
                    onChange={(e) =>
                      updateSettings({
                        firebaseConfig: {
                          ...settings.firebaseConfig,
                          enabled: e.target.checked,
                        },
                      })
                    }
                    className="w-4 h-4 rounded text-indigo-600"
                  />
                  <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    Auto-Save
                  </span>
                </label>
              </div>
            </div>

            {/* Setup Guide */}
            {showFirebaseGuide && (
              <div className="p-4 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-900 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-indigo-950 dark:text-indigo-200 flex items-center gap-1.5">
                    <Sparkles className="w-4 h-4 text-indigo-600" />
                    Firebase Setup (4 steps)
                  </span>
                  <a
                    href="https://console.firebase.google.com/"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 font-semibold hover:underline"
                  >
                    Firebase Console <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
                <ol className="list-decimal list-inside space-y-1.5 text-slate-700 dark:text-slate-300">
                  <li>
                    Create a project in{' '}
                    <a
                      href="https://console.firebase.google.com/"
                      target="_blank"
                      rel="noreferrer"
                      className="text-indigo-600 dark:text-indigo-400 underline font-medium"
                    >
                      Firebase Console
                    </a>
                    .
                  </li>
                  <li>
                    Open <strong>Build → Firestore Database → Create database</strong> (Test mode).
                  </li>
                  <li>
                    Go to <strong>Project settings → Your apps</strong> and add a <strong>Web</strong> app.
                  </li>
                  <li>
                    Copy <code className="px-1 py-0.5 rounded bg-white/80 dark:bg-slate-800 font-mono text-[11px]">firebaseConfig</code> and paste it below.
                  </li>
                </ol>
              </div>
            )}

            {/* Quick Paste Config */}
            {showConfigPasteModal && (
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-indigo-200 dark:border-indigo-900 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                    <Code className="w-3.5 h-3.5 text-indigo-600" />
                    Paste <code className="font-mono">firebaseConfig</code>
                  </span>
                  <span className="text-[11px] text-slate-400">
                    Project Settings → Your apps
                  </span>
                </div>
                <textarea
                  rows={4}
                  value={rawPastedConfig}
                  onChange={(e) => setRawPastedConfig(e.target.value)}
                  placeholder={'const firebaseConfig = {\n  apiKey: "AIzaSy...",\n  projectId: "memory-hub"\n};'}
                  className="w-full p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs"
                />
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={isConnectingFirestore || !rawPastedConfig.trim()}
                    onClick={async () => {
                      const parsed = parsePastedFirebaseConfig(rawPastedConfig);
                      if (!parsed.projectId || !parsed.apiKey) {
                        setFirestoreTestStatus({
                          success: false,
                          message: 'Missing projectId or apiKey in pasted config.',
                        });
                        return;
                      }
                      setIsConnectingFirestore(true);
                      setFirestoreTestStatus(null);
                      setFirestoreSyncReport(null);
                      const nextCfg = {
                        ...settings.firebaseConfig,
                        enabled: true,
                        projectId: parsed.projectId,
                        apiKey: parsed.apiKey,
                        appId: parsed.appId || settings.firebaseConfig.appId,
                        authDomain: parsed.authDomain || settings.firebaseConfig.authDomain,
                        storageBucket: parsed.storageBucket || settings.firebaseConfig.storageBucket,
                        messagingSenderId:
                          parsed.messagingSenderId || settings.firebaseConfig.messagingSenderId,
                      };
                      updateSettings({ firebaseConfig: nextCfg });
                      const res = await connectAndSyncFirestore(nextCfg);
                      setIsConnectingFirestore(false);
                      if (res.success) {
                        setShowConfigPasteModal(false);
                        setShowFirebaseGuide(false);
                        setRawPastedConfig('');
                        setFirestoreTestStatus({
                          success: true,
                          message: `Connected (${res.latencyMs ?? 0}ms) · ${res.readsCount} read, ${res.writesCount} saved.`,
                        });
                      } else {
                        setFirestoreTestStatus({
                          success: false,
                          message: res.error || 'Connection failed.',
                        });
                      }
                    }}
                    className="py-1.5 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40 transition"
                  >
                    {isConnectingFirestore ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Check className="w-3.5 h-3.5" />
                    )}
                    {isConnectingFirestore ? 'Connecting...' : 'Apply & Connect'}
                  </button>
                </div>
              </div>
            )}

            {/* Config Inputs */}
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 text-xs">
              <div>
                <label className="block text-slate-600 dark:text-slate-300 mb-1 font-semibold">
                  Project ID *
                </label>
                <input
                  type="text"
                  value={settings.firebaseConfig.projectId}
                  onChange={(e) =>
                    updateSettings({
                      firebaseConfig: {
                        ...settings.firebaseConfig,
                        projectId: e.target.value,
                      },
                    })
                  }
                  placeholder="memory-hub"
                  className="w-full px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono"
                />
              </div>

              <div>
                <label className="block text-slate-600 dark:text-slate-300 mb-1 font-semibold">
                  API Key *
                </label>
                <input
                  type="password"
                  value={settings.firebaseConfig.apiKey}
                  onChange={(e) =>
                    updateSettings({
                      firebaseConfig: {
                        ...settings.firebaseConfig,
                        apiKey: e.target.value,
                      },
                    })
                  }
                  placeholder="AIzaSy..."
                  className="w-full px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono"
                />
              </div>

              <div>
                <label className="block text-slate-500 mb-1">App ID</label>
                <input
                  type="text"
                  value={settings.firebaseConfig.appId}
                  onChange={(e) =>
                    updateSettings({
                      firebaseConfig: {
                        ...settings.firebaseConfig,
                        appId: e.target.value,
                      },
                    })
                  }
                  placeholder="1:123456:web:..."
                  className="w-full px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono"
                />
              </div>

              <div>
                <label className="block text-slate-500 mb-1">Auth Domain</label>
                <input
                  type="text"
                  value={settings.firebaseConfig.authDomain || ''}
                  onChange={(e) =>
                    updateSettings({
                      firebaseConfig: {
                        ...settings.firebaseConfig,
                        authDomain: e.target.value,
                      },
                    })
                  }
                  placeholder="project.firebaseapp.com"
                  className="w-full px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono"
                />
              </div>
            </div>

            {/* Actions */}
            <div className="pt-1 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  disabled={
                    isConnectingFirestore ||
                    !settings.firebaseConfig.projectId.trim() ||
                    !settings.firebaseConfig.apiKey.trim()
                  }
                  onClick={async () => {
                    setIsConnectingFirestore(true);
                    setFirestoreTestStatus(null);
                    setFirestoreSyncReport(null);
                    const res = await connectAndSyncFirestore();
                    setIsConnectingFirestore(false);
                    if (res.success) {
                      setShowFirebaseGuide(false);
                      setShowConfigPasteModal(false);
                      setFirestoreTestStatus({
                        success: true,
                        message: `Connected (${res.latencyMs ?? 0}ms) · ${res.readsCount} read, ${res.writesCount} saved.`,
                      });
                    } else {
                      setFirestoreTestStatus({
                        success: false,
                        message: res.error || 'Connection failed.',
                      });
                    }
                  }}
                  className="py-1.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold flex items-center gap-1.5 transition disabled:opacity-40"
                >
                  <Cloud className={`w-3.5 h-3.5 ${isConnectingFirestore ? 'animate-pulse' : ''}`} />
                  {isConnectingFirestore
                    ? 'Connecting...'
                    : settings.firebaseConfig.connected
                    ? 'Reconnect'
                    : 'Connect'}
                </button>

                <button
                  disabled={isTestingFirestore || !settings.firebaseConfig.projectId}
                  onClick={async () => {
                    setIsTestingFirestore(true);
                    setFirestoreTestStatus(null);
                    const res = await testFirestore();
                    setIsTestingFirestore(false);
                    setFirestoreTestStatus({
                      success: res.success,
                      message: res.success
                        ? `Connected (${res.latencyMs}ms)`
                        : res.error || 'Connection failed.',
                    });
                  }}
                  className="py-1.5 px-3 rounded-xl border border-slate-300 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 transition disabled:opacity-40"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isTestingFirestore ? 'animate-spin' : ''}`} />
                  Test
                </button>

                <button
                  disabled={isPushingFirestore || !settings.firebaseConfig.projectId}
                  onClick={async () => {
                    setIsPushingFirestore(true);
                    setFirestoreSyncReport(null);
                    const res = await pushWorkspaceToFirestore();
                    setIsPushingFirestore(false);
                    setFirestoreSyncReport(
                      res.success
                        ? `Pushed ${res.writesCount} docs.`
                        : `Push failed: ${res.error}`
                    );
                  }}
                  className="py-1.5 px-3 rounded-xl border border-slate-300 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 transition disabled:opacity-40"
                >
                  <Upload className={`w-3.5 h-3.5 ${isPushingFirestore ? 'animate-spin' : ''}`} />
                  Push
                </button>

                <button
                  disabled={isPullingFirestore || !settings.firebaseConfig.projectId}
                  onClick={async () => {
                    setIsPullingFirestore(true);
                    setFirestoreSyncReport(null);
                    const res = await pullWorkspaceFromFirestore();
                    setIsPullingFirestore(false);
                    setFirestoreSyncReport(
                      res.success
                        ? `Pulled ${res.readsCount} docs.`
                        : `Pull failed: ${res.error}`
                    );
                  }}
                  className="py-1.5 px-3 rounded-xl border border-indigo-300 dark:border-indigo-700 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 text-xs font-semibold flex items-center gap-1.5 transition disabled:opacity-40"
                >
                  <Download className={`w-3.5 h-3.5 ${isPullingFirestore ? 'animate-spin' : ''}`} />
                  Pull
                </button>
              </div>

              <div className="text-[11px] text-slate-400 font-mono">
                Last sync:{' '}
                {usageStats.lastSyncedAt
                  ? new Date(usageStats.lastSyncedAt).toLocaleTimeString()
                  : 'Never'}
              </div>
            </div>

            {firestoreTestStatus && (
              <p
                className={`text-xs p-2 rounded-lg border ${
                  firestoreTestStatus.success
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                    : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
                }`}
              >
                {firestoreTestStatus.message}
              </p>
            )}

            {firestoreSyncReport && (
              <p className="text-xs p-2 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300">
                {firestoreSyncReport}
              </p>
            )}
          </div>

          {/* Firestore Usage */}
          <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
            <h4 className="font-bold text-sm flex items-center gap-2 text-slate-900 dark:text-white">
              <Database className="w-4 h-4 text-emerald-600" />
              Firestore Quota
            </h4>

            <div className="space-y-3 text-xs">
              <div>
                <div className="flex justify-between mb-1">
                  <span className="text-slate-500">Daily Reads</span>
                  <span className="font-mono font-semibold">
                    {usageStats.readsToday.toLocaleString()} / {usageStats.readLimit.toLocaleString()}
                  </span>
                </div>
                <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-emerald-500 transition-all"
                    style={{ width: `${Math.max(2, readPct)}%` }}
                  />
                </div>
              </div>

              <div>
                <div className="flex justify-between mb-1">
                  <span className="text-slate-500">Daily Writes</span>
                  <span className="font-mono font-semibold">
                    {usageStats.writesToday.toLocaleString()} / {usageStats.writeLimit.toLocaleString()}
                  </span>
                </div>
                <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-indigo-500 transition-all"
                    style={{ width: `${Math.max(2, writePct)}%` }}
                  />
                </div>
              </div>

              <div className="pt-1 text-[11px] text-slate-500">
                <span>Storage: {(usageStats.estimatedBytesUsed / 1024).toFixed(1)} KB / 1 GiB</span>
              </div>
            </div>
          </div>
        </div>
      </section>
        </div>
      </div>
    </div>
  );
};
