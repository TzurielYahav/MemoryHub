import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  dataUrlToBytes,
  detectTextLanguageTag,
  formatMmSs,
  normalizeGeminiAudioMime,
  transcribeMeetingWithGemini,
} from '../meetingTranscriptionService';
import { createEmptyWorkspaceState } from '../seedData';
import {
  AGENT_TOOL_DEFINITIONS,
  executeAgentToolWithGuardrails,
  ToolExecutionContext,
} from '../agentTools';
import { MeetingNote, SpeakerVoiceProfile } from '../../types/domain';
import {
  downsampleMonoPcm,
  encodeMonoPcmToWav,
  selectVoiceProfilesForProject,
} from '../speakerProfileService';
import { sanitizePayloadForFirestore } from '../firestoreSyncService';

describe('Gemini Native Audio Meeting Transcription Service', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('detects pure Hebrew, pure English, and same-sentence Hebrew+English code-switching', () => {
    expect(detectTextLanguageTag('צריך לסיים את הפגישה לפני הערב')).toBe('he');
    expect(detectTextLanguageTag('Please deploy the backend service today')).toBe('en');
    expect(detectTextLanguageTag('תעשה refactor ל-auth service לפני ה-deploy')).toBe('mixed');
  });

  it('normalizes audio MIME types and decodes data URLs', () => {
    expect(normalizeGeminiAudioMime('audio/webm;codecs=opus')).toBe('audio/webm');
    expect(normalizeGeminiAudioMime('audio/x-m4a')).toBe('audio/mp4');
    expect(normalizeGeminiAudioMime('audio/mp3')).toBe('audio/mpeg');
    expect(formatMmSs(65)).toBe('01:05');
    expect(formatMmSs(3661)).toBe('01:01:01');

    const decoded = dataUrlToBytes('data:audio/webm;codecs=opus;base64,SGVsbG8=');
    expect(decoded.mimeType).toBe('audio/webm');
    expect(decoded.bytes.byteLength).toBe(5);
  });

  it('fails cleanly with an actionable message when Gemini API key is missing', async () => {
    const settings = createEmptyWorkspaceState().settings;
    settings.apiKeys.gemini = '';

    await expect(
      transcribeMeetingWithGemini({
        audioDataUrl: 'data:audio/webm;base64,SGVsbG8=',
        durationSec: 30,
        captureMode: 'mic_only',
        title: 'Test',
        userLiveNotes: '',
        settings,
      })
    ).rejects.toThrow(/Gemini API key is missing/i);
  });

  it('transcribes a stereo code-switched meeting in a single Gemini Native Audio pass with bookmarks and token usage', async () => {
    const settings = createEmptyWorkspaceState().settings;
    settings.apiKeys.gemini = 'AIzaTestKey123';
    settings.selectedProvider = 'gemini';
    settings.selectedModelId = 'gemini-4-hydrogen';

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/models?')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            models: [
              {
                name: 'models/gemini-4-hydrogen',
                supportedGenerationMethods: ['generateContent'],
              },
            ],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      speakerLabels: { speaker_me: 'Me', speaker_1: 'Dani' },
                      segments: [
                        {
                          speakerId: 'speaker_me',
                          startTimeSec: 0,
                          endTimeSec: 12,
                          text: 'בוא נעשה refactor ל-auth service לפני ה-deploy',
                        },
                        {
                          speakerId: 'speaker_1',
                          startTimeSec: 13,
                          endTimeSec: 22,
                          text: 'Sounds great, let us finish it by Thursday.',
                        },
                      ],
                      summary: 'Agreed to refactor the auth service before Thursday deploy.',
                      keyPoints: ['Refactor auth service before deployment'],
                      decisions: ['Target Thursday for deploy'],
                      taskSuggestions: [
                        {
                          title: 'Refactor auth service',
                          description: 'Complete before Thursday deployment',
                          priority: 'high',
                          dueDate: '2026-12-17',
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
          usageMetadata: {
            promptTokenCount: 1200,
            candidatesTokenCount: 300,
            totalTokenCount: 1500,
          },
        }),
      };
    });

    vi.stubGlobal('fetch', fetchMock);

    const out = await transcribeMeetingWithGemini({
      audioDataUrl: 'data:audio/mp4;base64,SGVsbG8=',
      audioMimeType: 'audio/mp4',
      durationSec: 90,
      captureMode: 'mic_and_system_audio',
      title: 'Backend Sync',
      userLiveNotes: 'Check auth token expiry',
      bookmarks: [{ id: 'bm-1', timeSec: 10, label: 'Auth decision' }],
      settings,
    });

    expect(out.speakerLabels.speaker_me).toBe('Me');
    expect(out.speakerLabels.speaker_1).toBe('Dani');
    expect(out.segments).toHaveLength(2);
    expect(out.segments[0].language).toBe('mixed');
    expect(out.segments[1].language).toBe('en');
    expect(out.taskSuggestions).toHaveLength(1);
    expect(out.taskSuggestions[0].priority).toBe('high');
    expect(out.tokenUsage?.totalTokens).toBe(1500);
    expect(out.modelUsed).toBe('gemini:gemini-4-hydrogen');

    // Verify stereo channel instructions and bookmark were sent in the prompt
    const genCall = fetchMock.mock.calls.find(([u]) => String(u).includes(':generateContent'));
    expect(genCall).toBeDefined();
    const sentBody = JSON.parse(String(genCall![1].body));
    const promptText = sentBody.contents[0].parts[1].text as string;
    expect(promptText).toContain('STEREO DUAL-CHANNEL');
    expect(promptText).toContain('Auth decision');
    expect(promptText).toContain('Check auth token expiry');
  });
});

describe('AI Agent Meeting Tools', () => {
  const buildCtx = () => {
    const state = createEmptyWorkspaceState();
    state.projects.push({
      id: 'proj-uni',
      name: 'University',
      description: '',
      icon: '🎓',
      color: '#6366F1',
      order: 0,
      isArchived: false,
      excludeFromAgent: false,
      isDeleted: false,
      createdAt: '2026-12-15T00:00:00.000Z',
      updatedAt: '2026-12-15T00:00:00.000Z',
    });

    const meeting: MeetingNote = {
      id: 'meeting-101',
      projectId: 'proj-uni',
      folderId: null,
      title: 'Algorithms Lecture 5',
      recordedAt: '2026-12-15T10:00:00.000Z',
      durationSec: 1800,
      captureMode: 'mic_and_system_audio',
      transcriptionStatus: 'completed',
      transcriptionProvider: 'gemini_audio',
      speakerLabels: { speaker_me: 'Me', speaker_1: 'Speaker 1' },
      segments: [
        {
          id: 's1',
          speakerId: 'speaker_1',
          startTimeSec: 65,
          endTimeSec: 80,
          text: 'בשיעור הזה נלמד על Dynamic Programming ו-memoization',
          language: 'mixed',
        },
        {
          id: 's2',
          speakerId: 'speaker_me',
          startTimeSec: 90,
          endTimeSec: 100,
          text: 'Will this be in the final exam?',
          language: 'en',
        },
      ],
      bookmarks: [{ id: 'bm-1', timeSec: 65, label: 'DP intro' }],
      userLiveNotes: 'Remember recurrence formula',
      summary: 'Covered dynamic programming basics.',
      keyPoints: ['Memoization reduces exponential time'],
      decisions: ['Homework 3 due Sunday'],
      taskSuggestions: [
        {
          id: 'ts-1',
          title: 'Solve Homework 3',
          description: 'DP problems 1-4',
          priority: 'high',
          status: 'pending',
        },
      ],
      audioDataUrl: 'data:audio/mp4;base64,SGVsbG8=',
      audioDeleted: false,
      isDeleted: false,
      createdAt: '2026-12-15T10:00:00.000Z',
      updatedAt: '2026-12-15T10:00:00.000Z',
    };
    state.meetings.push(meeting);

    const renameSpy = vi.fn().mockReturnValue(true);
    const updateSpy = vi.fn().mockImplementation((_id, patch) => ({ ...meeting, ...patch }));
    const applyTaskSpy = vi.fn().mockReturnValue(true);
    const retranscribeSpy = vi.fn().mockResolvedValue({ success: true });

    const ctx: ToolExecutionContext = {
      state,
      allowedProjectIds: new Set(['proj-uni']),
      excludedProjectIds: new Set(),
      defaultProjectId: 'proj-uni',
      executors: {
        createTask: vi.fn() as any,
        editTask: vi.fn() as any,
        createPage: vi.fn() as any,
        renameFile: vi.fn() as any,
        createEvent: vi.fn() as any,
        editEvent: vi.fn() as any,
        saveMemory: vi.fn() as any,
        removeMemory: vi.fn() as any,
        renameMeetingSpeaker: renameSpy,
        updateMeetingNote: updateSpy,
        applyMeetingTaskSuggestion: applyTaskSpy,
        retranscribeMeeting: retranscribeSpy,
      },
      citations: [],
      createdItems: [],
      editProposals: [],
      seenToolSignatures: new Set(),
      onPlanCreated: vi.fn(),
      setDeletionSuggestion: vi.fn(),
    };

    return { ctx, meeting, renameSpy, updateSpy, applyTaskSpy, retranscribeSpy };
  };

  it('registers all meeting read & write tools in AGENT_TOOL_DEFINITIONS', () => {
    const names = AGENT_TOOL_DEFINITIONS.map((t) => t.name);
    expect(names).toContain('list_meetings');
    expect(names).toContain('search_meetings');
    expect(names).toContain('read_meeting');
    expect(names).toContain('rename_meeting_speaker');
    expect(names).toContain('update_meeting_notes');
    expect(names).toContain('apply_meeting_task_suggestion');
    expect(names).toContain('retranscribe_meeting');
  });

  it('searches across transcripts, reads full meeting metadata, renames speakers, updates notes, and accepts tasks', async () => {
    const { ctx, renameSpy, updateSpy, applyTaskSpy, retranscribeSpy } = buildCtx();

    const searchOut = await executeAgentToolWithGuardrails(
      'search_meetings',
      { query: 'Dynamic Programming' },
      ctx
    );
    expect(searchOut.ok).toBe(true);
    expect((searchOut.result as any).count).toBe(2); // 1 transcript match + 1 summary match
    expect((searchOut.result as any).matches[0].source).toBe('transcript');
    expect((searchOut.result as any).matches[0].timestamp).toBe('01:05');

    const readOut = await executeAgentToolWithGuardrails(
      'read_meeting',
      { meetingId: 'meeting-101' },
      ctx
    );
    expect(readOut.ok).toBe(true);
    expect((readOut.result as any).bookmarks).toHaveLength(1);
    expect((readOut.result as any).taskSuggestions).toHaveLength(1);
    expect((readOut.result as any).transcript).toContain('[01:05] Speaker 1 (speaker_1):');

    const renameOut = await executeAgentToolWithGuardrails(
      'rename_meeting_speaker',
      { meetingId: 'meeting-101', speakerIdOrCurrentLabel: 'Speaker 1', newName: 'Prof. Cohen' },
      ctx
    );
    expect(renameOut.ok).toBe(true);
    expect(renameSpy).toHaveBeenCalledWith('meeting-101', 'speaker_1', 'Prof. Cohen');

    const updateOut = await executeAgentToolWithGuardrails(
      'update_meeting_notes',
      {
        meetingId: 'meeting-101',
        appendLiveNote: 'Exam covers DP',
        addBookmark: { timeSec: 90, label: 'Exam question' },
      },
      ctx
    );
    expect(updateOut.ok).toBe(true);
    expect(updateSpy).toHaveBeenCalledWith(
      'meeting-101',
      expect.objectContaining({
        userLiveNotes: 'Remember recurrence formula\nExam covers DP',
      })
    );

    const taskOut = await executeAgentToolWithGuardrails(
      'apply_meeting_task_suggestion',
      { meetingId: 'meeting-101', applyAllPending: true, decision: 'accept' },
      ctx
    );
    expect(taskOut.ok).toBe(true);
    expect(applyTaskSpy).toHaveBeenCalledWith('meeting-101', 'ts-1', 'accept', undefined);

    const retranscribeOut = await executeAgentToolWithGuardrails(
      'retranscribe_meeting',
      { meetingId: 'meeting-101' },
      ctx
    );
    expect(retranscribeOut.ok).toBe(true);
    expect(retranscribeSpy).toHaveBeenCalledWith('meeting-101');
  });
});

describe('Long-Term Speaker Voice Profiles', () => {
  it('encodes mono PCM to valid 16 kHz RIFF WAV and downsamples accurately', () => {
    const raw48k = new Float32Array(48000); // 1 second at 48 kHz
    for (let i = 0; i < raw48k.length; i++) raw48k[i] = Math.sin((2 * Math.PI * 440 * i) / 48000);

    const down16k = downsampleMonoPcm(raw48k, 48000, 16000);
    expect(down16k.length).toBe(16000);

    const wav = encodeMonoPcmToWav(down16k, 16000);
    expect(wav.byteLength).toBe(44 + 16000 * 2);
    expect(String.fromCharCode(wav[0], wav[1], wav[2], wav[3])).toBe('RIFF');
    expect(String.fromCharCode(wav[8], wav[9], wav[10], wav[11])).toBe('WAVE');
  });

  it('prioritizes project-scoped voice profiles ahead of global profiles and strips binary audio for Firestore', () => {
    const profiles: SpeakerVoiceProfile[] = [
      {
        id: 'p-global',
        name: 'Me',
        projectIds: [],
        sampleAudioDataUrl: 'data:audio/wav;base64,AAAA',
        sampleAudioMimeType: 'audio/wav',
        sampleDurationSec: 8,
        createdAt: '2026-12-15T09:00:00.000Z',
        updatedAt: '2026-12-15T09:00:00.000Z',
      },
      {
        id: 'p-uni',
        name: 'Prof. Cohen',
        projectIds: ['proj-uni'],
        sampleAudioDataUrl: 'data:audio/wav;base64,BBBB',
        sampleAudioMimeType: 'audio/wav',
        sampleDurationSec: 10,
        createdAt: '2026-12-15T10:00:00.000Z',
        updatedAt: '2026-12-15T10:00:00.000Z',
      },
      {
        id: 'p-work',
        name: 'Sarah',
        projectIds: ['proj-work'],
        sampleAudioDataUrl: 'data:audio/wav;base64,CCCC',
        sampleAudioMimeType: 'audio/wav',
        sampleDurationSec: 9,
        createdAt: '2026-12-15T11:00:00.000Z',
        updatedAt: '2026-12-15T11:00:00.000Z',
      },
    ];

    const selected = selectVoiceProfilesForProject(profiles, 'proj-uni');
    expect(selected.map((p) => p.name)).toEqual(['Prof. Cohen', 'Me']);

    const sanitized = sanitizePayloadForFirestore('speaker_profiles', profiles[0]);
    expect(sanitized.name).toBe('Me');
    expect(sanitized.sampleAudioDataUrl).toBeUndefined();
  });

  it('attaches reference voice sample audio parts to Gemini Native Audio transcription requests', async () => {
    const settings = createEmptyWorkspaceState().settings;
    settings.apiKeys.gemini = 'AIzaTestKey123';
    settings.selectedProvider = 'gemini';
    settings.selectedModelId = 'gemini-4-hydrogen';

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/models?')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            models: [
              {
                name: 'models/gemini-4-hydrogen',
                supportedGenerationMethods: ['generateContent'],
              },
            ],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      speakerLabels: { speaker_1: 'Prof. Cohen' },
                      segments: [
                        {
                          speakerId: 'speaker_1',
                          startTimeSec: 0,
                          endTimeSec: 5,
                          text: 'שלום לכולם',
                        },
                      ],
                      summary: 'Lecture intro',
                      keyPoints: [],
                      decisions: [],
                      taskSuggestions: [],
                    }),
                  },
                ],
              },
            },
          ],
        }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    await transcribeMeetingWithGemini({
      audioDataUrl: 'data:audio/mp4;base64,SGVsbG8=',
      durationSec: 40,
      captureMode: 'mic_only',
      title: 'Algo',
      userLiveNotes: '',
      speakerProfiles: [
        {
          id: 'p-uni',
          name: 'Prof. Cohen',
          roleOrNotes: 'Lecturer',
          projectIds: ['proj-uni'],
          sampleAudioDataUrl: 'data:audio/wav;base64,SGVsbG8=',
          sampleAudioMimeType: 'audio/wav',
          sampleDurationSec: 8,
          createdAt: '2026-12-15T10:00:00.000Z',
          updatedAt: '2026-12-15T10:00:00.000Z',
        },
      ],
      settings,
    });

    const genCall = fetchMock.mock.calls.find(([u]) => String(u).includes(':generateContent'));
    const parts = JSON.parse(String(genCall![1].body)).contents[0].parts as any[];
    expect(parts.some((p) => typeof p.text === 'string' && p.text.includes('Prof. Cohen'))).toBe(true);
    expect(parts.filter((p) => p.inlineData)).toHaveLength(2); // 1 reference clip + 1 main meeting recording
  });
});
