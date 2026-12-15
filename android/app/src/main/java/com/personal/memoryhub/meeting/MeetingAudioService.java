package com.personal.memoryhub.meeting;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioPlaybackCaptureConfiguration;
import android.media.AudioRecord;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import android.media.MediaRecorder;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.IBinder;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

import com.personal.memoryhub.MainActivity;

import java.io.File;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;

/**
 * Native Android Foreground Service for Meeting Audio Recording.
 *
 * Supports:
 * - Mic-Only Mode (16 kHz Mono AAC .m4a)
 * - Mic + Device Internal Audio Mode on Android 10+ (API 29+) using MediaProjection +
 *   AudioPlaybackCaptureConfiguration interleaved into Stereo AAC .m4a:
 *     Left channel  = User Microphone ("Me")
 *     Right channel = Device / Call / Lecture Audio ("Remote")
 *
 * Uses non-blocking reads on the internal playback capture stream so periods of device silence
 * never stall microphone recording.
 */
public class MeetingAudioService extends Service {

    public static final String ACTION_START = "com.personal.memoryhub.meeting.ACTION_START";
    public static final String ACTION_PAUSE = "com.personal.memoryhub.meeting.ACTION_PAUSE";
    public static final String ACTION_RESUME = "com.personal.memoryhub.meeting.ACTION_RESUME";
    public static final String ACTION_STOP = "com.personal.memoryhub.meeting.ACTION_STOP";

    public static final String EXTRA_CAPTURE_MODE = "capture_mode";
    public static final String EXTRA_RESULT_CODE = "result_code";
    public static final String EXTRA_RESULT_DATA = "result_data";

    private static final String CHANNEL_ID = "memoryhub_meeting_recorder";
    private static final int NOTIFICATION_ID = 4201;

    private static final int SAMPLE_RATE = 16000;
    private static final int FRAME_SAMPLES = 1024; // ~64ms per frame

    public interface RecordingCallback {
        void onStateChanged(String status, String captureMode, String warning, String error);
        void onMeterUpdate(double micLevel, double systemLevel, int elapsedSec);
        void onStopped(boolean success, String filePath, String mimeType, int durationSec, long sizeBytes, String captureMode, String error);
    }

    private static volatile RecordingCallback callback;

    public static void setCallback(RecordingCallback cb) {
        callback = cb;
    }

    private volatile boolean isRecording = false;
    private volatile boolean isPaused = false;
    private volatile boolean stopRequested = false;

    private Thread recordingThread;
    private MediaProjection mediaProjection;
    private String activeCaptureMode = "mic_only";
    private File outputFile;
    private long recordedSamplesCount = 0;

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || intent.getAction() == null) {
            return START_NOT_STICKY;
        }

        String action = intent.getAction();
        if (ACTION_START.equals(action)) {
            if (isRecording) {
                return START_NOT_STICKY;
            }
            String mode = intent.getStringExtra(EXTRA_CAPTURE_MODE);
            if (mode == null) mode = "mic_only";
            int resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, 0);
            Intent resultData = intent.getParcelableExtra(EXTRA_RESULT_DATA);
            startRecordingInternal(mode, resultCode, resultData);
        } else if (ACTION_PAUSE.equals(action)) {
            if (isRecording && !isPaused) {
                isPaused = true;
                updateNotification("Meeting recording paused");
                emitState("paused", activeCaptureMode, null, null);
            }
        } else if (ACTION_RESUME.equals(action)) {
            if (isRecording && isPaused) {
                isPaused = false;
                updateNotification(
                    "mic_and_system_audio".equals(activeCaptureMode)
                        ? "Recording Mic + Device audio"
                        : "Recording Microphone"
                );
                emitState("recording", activeCaptureMode, null, null);
            }
        } else if (ACTION_STOP.equals(action)) {
            stopRequested = true;
            if (!isRecording) {
                stopForegroundCompat();
                stopSelf();
            }
        }

        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        stopRequested = true;
        super.onDestroy();
    }

    private void startRecordingInternal(String requestedMode, int resultCode, @Nullable Intent resultData) {
        boolean wantsInternalAudio =
            "mic_and_system_audio".equals(requestedMode)
                && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                && resultData != null;

        createNotificationChannel();
        Notification notif = buildNotification(
            wantsInternalAudio ? "Recording Mic + Device audio" : "Recording Microphone"
        );

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                int fgsType = wantsInternalAudio
                    ? (ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE | ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
                    : ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
                startForeground(NOTIFICATION_ID, notif, fgsType);
            } else {
                startForeground(NOTIFICATION_ID, notif);
            }
        } catch (Exception e) {
            emitState("error", "mic_only", null, "Could not start foreground recording service: " + e.getMessage());
            stopSelf();
            return;
        }

        String warning = null;
        if (wantsInternalAudio && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            try {
                MediaProjectionManager mpm =
                    (MediaProjectionManager) getSystemService(Context.MEDIA_PROJECTION_SERVICE);
                if (mpm != null) {
                    mediaProjection = mpm.getMediaProjection(resultCode, resultData);
                }
            } catch (Exception e) {
                mediaProjection = null;
                warning = "Internal audio capture unavailable on this session — recording Microphone only.";
            }
        }

        File dir = new File(getCacheDir(), "meetings");
        if (!dir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
        }
        outputFile = new File(dir, "meeting_" + System.currentTimeMillis() + ".m4a");

        isRecording = true;
        isPaused = false;
        stopRequested = false;
        recordedSamplesCount = 0;

        final String initialWarning = warning;
        recordingThread = new Thread(
            () -> runRecordingLoop(wantsInternalAudio, initialWarning),
            "MemoryHub-MeetingRecorder"
        );
        recordingThread.start();
    }

    @SuppressWarnings("MissingPermission")
    private void runRecordingLoop(boolean wantsInternalAudio, @Nullable String initialWarning) {
        AudioRecord micRecord = null;
        AudioRecord playbackRecord = null;
        MediaCodec codec = null;
        MediaMuxer muxer = null;
        boolean muxerStarted = false;
        int muxerTrackIndex = -1;
        String warning = initialWarning;
        String finalError = null;
        boolean succeeded = false;

        try {
            int minBuf = AudioRecord.getMinBufferSize(
                SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT
            );
            int bufBytes = Math.max(minBuf * 2, FRAME_SAMPLES * 2 * 4);

            micRecord = new AudioRecord(
                MediaRecorder.AudioSource.MIC,
                SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                bufBytes
            );

            if (micRecord.getState() != AudioRecord.STATE_INITIALIZED) {
                throw new IllegalStateException("Microphone AudioRecord failed to initialize.");
            }

            if (wantsInternalAudio && mediaProjection != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                try {
                    AudioPlaybackCaptureConfiguration config =
                        new AudioPlaybackCaptureConfiguration.Builder(mediaProjection)
                            .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
                            .addMatchingUsage(AudioAttributes.USAGE_GAME)
                            .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
                            .addMatchingUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                            .build();

                    AudioFormat format = new AudioFormat.Builder()
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setSampleRate(SAMPLE_RATE)
                        .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
                        .build();

                    playbackRecord = new AudioRecord.Builder()
                        .setAudioFormat(format)
                        .setBufferSizeInBytes(bufBytes)
                        .setAudioPlaybackCaptureConfig(config)
                        .build();

                    if (playbackRecord.getState() != AudioRecord.STATE_INITIALIZED) {
                        playbackRecord.release();
                        playbackRecord = null;
                        warning = "Device audio stream could not initialize — recording Microphone only.";
                    }
                } catch (Exception e) {
                    if (playbackRecord != null) {
                        try { playbackRecord.release(); } catch (Exception ignored) {}
                        playbackRecord = null;
                    }
                    warning = "Device audio capture unavailable — recording Microphone only.";
                }
            }

            final boolean stereo = (playbackRecord != null);
            final int channelCount = stereo ? 2 : 1;
            activeCaptureMode = stereo ? "mic_and_system_audio" : "mic_only";

            MediaFormat encFormat = MediaFormat.createAudioFormat(
                MediaFormat.MIMETYPE_AUDIO_AAC,
                SAMPLE_RATE,
                channelCount
            );
            encFormat.setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC);
            encFormat.setInteger(MediaFormat.KEY_BIT_RATE, stereo ? 64000 : 48000);
            encFormat.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, FRAME_SAMPLES * channelCount * 2 * 2);

            codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC);
            codec.configure(encFormat, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            codec.start();

            muxer = new MediaMuxer(outputFile.getAbsolutePath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);

            micRecord.startRecording();
            if (playbackRecord != null) {
                playbackRecord.startRecording();
            }

            emitState("recording", activeCaptureMode, warning, null);

            short[] micPcm = new short[FRAME_SAMPLES];
            short[] sysPcm = new short[FRAME_SAMPLES];
            byte[] pcmBytes = new byte[FRAME_SAMPLES * channelCount * 2];
            MediaCodec.BufferInfo bufferInfo = new MediaCodec.BufferInfo();
            long lastMeterEmitMs = 0;

            while (!stopRequested) {
                int micRead = micRecord.read(micPcm, 0, FRAME_SAMPLES);
                if (micRead <= 0) {
                    continue;
                }

                int sysRead = 0;
                if (playbackRecord != null) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        sysRead = playbackRecord.read(sysPcm, 0, micRead, AudioRecord.READ_NON_BLOCKING);
                    } else {
                        sysRead = playbackRecord.read(sysPcm, 0, micRead);
                    }
                    if (sysRead < 0) sysRead = 0;
                }

                if (isPaused) {
                    long nowMs = System.currentTimeMillis();
                    if (nowMs - lastMeterEmitMs >= 200) {
                        lastMeterEmitMs = nowMs;
                        emitMeter(0.0, 0.0, (int) (recordedSamplesCount / SAMPLE_RATE));
                    }
                    continue;
                }

                // Pack PCM bytes (Stereo interleaved: Left = Mic, Right = Device Audio; or Mono)
                ByteBuffer bb = ByteBuffer.wrap(pcmBytes).order(ByteOrder.LITTLE_ENDIAN);
                double micSumSq = 0;
                double sysSumSq = 0;

                for (int i = 0; i < micRead; i++) {
                    short mSample = micPcm[i];
                    double mNorm = mSample / 32768.0;
                    micSumSq += mNorm * mNorm;
                    bb.putShort(mSample);

                    if (stereo) {
                        short sSample = (i < sysRead) ? sysPcm[i] : 0;
                        double sNorm = sSample / 32768.0;
                        sysSumSq += sNorm * sNorm;
                        bb.putShort(sSample);
                    }
                }

                int bytesToEncode = micRead * channelCount * 2;
                long ptsUs = (recordedSamplesCount * 1_000_000L) / SAMPLE_RATE;
                recordedSamplesCount += micRead;

                int inIdx = codec.dequeueInputBuffer(10_000);
                if (inIdx >= 0) {
                    ByteBuffer inBuf = codec.getInputBuffer(inIdx);
                    if (inBuf != null) {
                        inBuf.clear();
                        inBuf.put(pcmBytes, 0, Math.min(bytesToEncode, inBuf.capacity()));
                        codec.queueInputBuffer(inIdx, 0, Math.min(bytesToEncode, inBuf.capacity()), ptsUs, 0);
                    }
                }

                // Drain encoded AAC output into MediaMuxer
                while (true) {
                    int outIdx = codec.dequeueOutputBuffer(bufferInfo, 0);
                    if (outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                        if (!muxerStarted) {
                            muxerTrackIndex = muxer.addTrack(codec.getOutputFormat());
                            muxer.start();
                            muxerStarted = true;
                        }
                    } else if (outIdx >= 0) {
                        ByteBuffer outBuf = codec.getOutputBuffer(outIdx);
                        if (outBuf != null && bufferInfo.size > 0 && muxerStarted && (bufferInfo.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0) {
                            outBuf.position(bufferInfo.offset);
                            outBuf.limit(bufferInfo.offset + bufferInfo.size);
                            muxer.writeSampleData(muxerTrackIndex, outBuf, bufferInfo);
                        }
                        codec.releaseOutputBuffer(outIdx, false);
                    } else {
                        break;
                    }
                }

                long nowMs = System.currentTimeMillis();
                if (nowMs - lastMeterEmitMs >= 120) {
                    lastMeterEmitMs = nowMs;
                    double micRms = Math.min(1.0, Math.sqrt(micSumSq / micRead) * 3.5);
                    double sysRms = stereo ? Math.min(1.0, Math.sqrt(sysSumSq / micRead) * 3.5) : 0.0;
                    emitMeter(micRms, sysRms, (int) (recordedSamplesCount / SAMPLE_RATE));
                }
            }

            // Signal EOS to MediaCodec and drain remaining frames
            int eosIdx = codec.dequeueInputBuffer(10_000);
            if (eosIdx >= 0) {
                long ptsUs = (recordedSamplesCount * 1_000_000L) / SAMPLE_RATE;
                codec.queueInputBuffer(eosIdx, 0, 0, ptsUs, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
            }
            for (int tries = 0; tries < 25; tries++) {
                int outIdx = codec.dequeueOutputBuffer(bufferInfo, 10_000);
                if (outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED && !muxerStarted) {
                    muxerTrackIndex = muxer.addTrack(codec.getOutputFormat());
                    muxer.start();
                    muxerStarted = true;
                } else if (outIdx >= 0) {
                    ByteBuffer outBuf = codec.getOutputBuffer(outIdx);
                    if (outBuf != null && bufferInfo.size > 0 && muxerStarted && (bufferInfo.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0) {
                        outBuf.position(bufferInfo.offset);
                        outBuf.limit(bufferInfo.offset + bufferInfo.size);
                        muxer.writeSampleData(muxerTrackIndex, outBuf, bufferInfo);
                    }
                    codec.releaseOutputBuffer(outIdx, false);
                    if ((bufferInfo.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) break;
                } else if (outIdx == MediaCodec.INFO_TRY_AGAIN_LATER) {
                    break;
                }
            }

            succeeded = muxerStarted && outputFile != null && outputFile.exists() && outputFile.length() > 0;
            if (!succeeded) {
                finalError = "Recording ended without captured audio samples.";
            }
        } catch (Exception e) {
            finalError = e.getMessage() != null ? e.getMessage() : "Android audio recording error.";
            emitState("error", activeCaptureMode, null, finalError);
        } finally {
            if (micRecord != null) {
                try { micRecord.stop(); } catch (Exception ignored) {}
                try { micRecord.release(); } catch (Exception ignored) {}
            }
            if (playbackRecord != null) {
                try { playbackRecord.stop(); } catch (Exception ignored) {}
                try { playbackRecord.release(); } catch (Exception ignored) {}
            }
            if (codec != null) {
                try { codec.stop(); } catch (Exception ignored) {}
                try { codec.release(); } catch (Exception ignored) {}
            }
            if (muxer != null) {
                if (muxerStarted) {
                    try { muxer.stop(); } catch (Exception ignored) {}
                }
                try { muxer.release(); } catch (Exception ignored) {}
            }
            if (mediaProjection != null) {
                try { mediaProjection.stop(); } catch (Exception ignored) {}
                mediaProjection = null;
            }

            isRecording = false;
            isPaused = false;

            int durationSec = Math.max(1, (int) Math.round(recordedSamplesCount / (double) SAMPLE_RATE));
            long sizeBytes = (outputFile != null && outputFile.exists()) ? outputFile.length() : 0;
            String filePath = outputFile != null ? outputFile.getAbsolutePath() : "";

            RecordingCallback cb = callback;
            if (cb != null) {
                cb.onStopped(succeeded, filePath, "audio/mp4", durationSec, sizeBytes, activeCaptureMode, finalError);
            }

            stopForegroundCompat();
            stopSelf();
        }
    }

    private void emitState(String status, String mode, @Nullable String warning, @Nullable String error) {
        RecordingCallback cb = callback;
        if (cb != null) {
            cb.onStateChanged(status, mode, warning, error);
        }
    }

    private void emitMeter(double micLevel, double systemLevel, int elapsedSec) {
        RecordingCallback cb = callback;
        if (cb != null) {
            cb.onMeterUpdate(micLevel, systemLevel, elapsedSec);
        }
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "Meeting Recording",
                NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Active Memory Hub meeting audio recording");
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.createNotificationChannel(channel);
            }
        }
    }

    private Notification buildNotification(String text) {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int pendingFlags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
            ? (PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)
            : PendingIntent.FLAG_UPDATE_CURRENT;
        PendingIntent contentIntent = PendingIntent.getActivity(this, 0, openIntent, pendingFlags);

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Memory Hub")
            .setContentText(text)
            .setSmallIcon(getApplicationInfo().icon)
            .setOngoing(true)
            .setContentIntent(contentIntent)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build();
    }

    private void updateNotification(String text) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(NOTIFICATION_ID, buildNotification(text));
        }
    }

    private void stopForegroundCompat() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
    }
}
