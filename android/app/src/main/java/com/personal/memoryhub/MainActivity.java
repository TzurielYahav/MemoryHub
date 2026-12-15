package com.personal.memoryhub;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.ContextCompat;

import com.getcapacitor.BridgeActivity;
import com.personal.memoryhub.meeting.MeetingAudioService;
import com.personal.memoryhub.widget.MemoryHubTaskWidgetProvider;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

public class MainActivity extends BridgeActivity {

    private WidgetJsBridge jsBridge;
    private String pendingMeetingCaptureMode = "mic_only";

    private ActivityResultLauncher<String[]> meetingPermissionsLauncher;
    private ActivityResultLauncher<Intent> mediaProjectionLauncher;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // Register runtime permission launcher for Meeting Recording (RECORD_AUDIO + POST_NOTIFICATIONS)
        meetingPermissionsLauncher = registerForActivityResult(
            new ActivityResultContracts.RequestMultiplePermissions(),
            results -> {
                Boolean audioGranted = results.get(Manifest.permission.RECORD_AUDIO);
                boolean hasAudio = (audioGranted != null && audioGranted)
                    || ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                        == PackageManager.PERMISSION_GRANTED;

                if (!hasAudio) {
                    emitMeetingStateToJs("error", pendingMeetingCaptureMode, null, "Microphone permission was denied.");
                    return;
                }
                proceedAfterAudioPermission(pendingMeetingCaptureMode);
            }
        );

        // Register MediaProjection screen/audio capture consent launcher for Android 10+ Device Audio
        mediaProjectionLauncher = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(),
            result -> {
                if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
                    launchMeetingService("mic_and_system_audio", result.getResultCode(), result.getData());
                } else {
                    emitMeetingStateToJs("cancelled", "mic_and_system_audio", null, "Device audio capture permission was cancelled.");
                }
            }
        );

        MeetingAudioService.setCallback(new MeetingAudioService.RecordingCallback() {
            @Override
            public void onStateChanged(String status, String captureMode, String warning, String error) {
                emitMeetingStateToJs(status, captureMode, warning, error);
            }

            @Override
            public void onMeterUpdate(double micLevel, double systemLevel, int elapsedSec) {
                emitMeetingMeterToJs(micLevel, systemLevel, elapsedSec);
            }

            @Override
            public void onStopped(
                boolean success,
                String filePath,
                String mimeType,
                int durationSec,
                long sizeBytes,
                String captureMode,
                String error
            ) {
                emitMeetingStoppedToJs(success, filePath, mimeType, durationSec, sizeBytes, captureMode, error);
            }
        });

        if (this.bridge != null && this.bridge.getWebView() != null) {
            WebView webView = this.bridge.getWebView();
            jsBridge = new WidgetJsBridge(this, getApplicationContext(), webView);
            webView.addJavascriptInterface(jsBridge, "MemoryHubAndroidBridge");
        }
    }

    @Override
    public void onDestroy() {
        MeetingAudioService.setCallback(null);
        if (jsBridge != null) {
            jsBridge.stopOAuthLoopbackServer();
        }
        super.onDestroy();
    }

    void requestStartMeetingRecording(String captureMode) {
        runOnUiThread(() -> {
            pendingMeetingCaptureMode = "mic_and_system_audio".equals(captureMode)
                ? "mic_and_system_audio"
                : "mic_only";

            List<String> needed = new ArrayList<>();
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED) {
                needed.add(Manifest.permission.RECORD_AUDIO);
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                needed.add(Manifest.permission.POST_NOTIFICATIONS);
            }

            if (!needed.isEmpty()) {
                meetingPermissionsLauncher.launch(needed.toArray(new String[0]));
            } else {
                proceedAfterAudioPermission(pendingMeetingCaptureMode);
            }
        });
    }

    private void proceedAfterAudioPermission(String mode) {
        if ("mic_and_system_audio".equals(mode) && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            MediaProjectionManager mpm =
                (MediaProjectionManager) getSystemService(Context.MEDIA_PROJECTION_SERVICE);
            if (mpm != null) {
                mediaProjectionLauncher.launch(mpm.createScreenCaptureIntent());
                return;
            }
        }
        launchMeetingService("mic_only", 0, null);
    }

    private void launchMeetingService(String mode, int resultCode, Intent resultData) {
        Intent svcIntent = new Intent(this, MeetingAudioService.class);
        svcIntent.setAction(MeetingAudioService.ACTION_START);
        svcIntent.putExtra(MeetingAudioService.EXTRA_CAPTURE_MODE, mode);
        if (resultData != null) {
            svcIntent.putExtra(MeetingAudioService.EXTRA_RESULT_CODE, resultCode);
            svcIntent.putExtra(MeetingAudioService.EXTRA_RESULT_DATA, resultData);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(svcIntent);
        } else {
            startService(svcIntent);
        }
    }

    void sendMeetingServiceAction(String action) {
        runOnUiThread(() -> {
            Intent svcIntent = new Intent(this, MeetingAudioService.class);
            svcIntent.setAction(action);
            startService(svcIntent);
        });
    }

    private void dispatchJsEvent(String eventName, JSONObject detail) {
        runOnUiThread(() -> {
            if (this.bridge == null || this.bridge.getWebView() == null) return;
            String js = "window.dispatchEvent(new CustomEvent("
                + JSONObject.quote(eventName)
                + ", { detail: "
                + detail.toString()
                + " }));";
            this.bridge.getWebView().evaluateJavascript(js, null);
        });
    }

    private void emitMeetingStateToJs(String status, String captureMode, String warning, String error) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("status", status);
            obj.put("captureMode", captureMode);
            if (warning != null) obj.put("warning", warning);
            if (error != null) obj.put("error", error);
            dispatchJsEvent("memoryhub-android-meeting-state", obj);
        } catch (Exception ignored) {
        }
    }

    private void emitMeetingMeterToJs(double micLevel, double systemLevel, int elapsedSec) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("micLevel", micLevel);
            obj.put("systemLevel", systemLevel);
            obj.put("elapsedSec", elapsedSec);
            dispatchJsEvent("memoryhub-android-meeting-meter", obj);
        } catch (Exception ignored) {
        }
    }

    private void emitMeetingStoppedToJs(
        boolean success,
        String filePath,
        String mimeType,
        int durationSec,
        long sizeBytes,
        String captureMode,
        String error
    ) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("success", success);
            obj.put("filePath", filePath != null ? filePath : "");
            obj.put("mimeType", mimeType != null ? mimeType : "audio/mp4");
            obj.put("durationSec", durationSec);
            obj.put("sizeBytes", sizeBytes);
            obj.put("captureMode", captureMode != null ? captureMode : "mic_only");
            if (error != null) obj.put("error", error);
            dispatchJsEvent("memoryhub-android-meeting-stopped", obj);
        } catch (Exception ignored) {
        }
    }

    private static class WidgetJsBridge {
        private final MainActivity activity;
        private final Context appContext;
        private final WebView webView;
        private volatile ServerSocket oauthServerSocket;

        WidgetJsBridge(MainActivity activity, Context appContext, WebView webView) {
            this.activity = activity;
            this.appContext = appContext;
            this.webView = webView;
        }

        @JavascriptInterface
        public void updateWidgetSnapshot(String jsonPayload) {
            if (jsonPayload == null) return;
            SharedPreferences prefs = appContext.getSharedPreferences(
                MemoryHubTaskWidgetProvider.PREFS_NAME,
                Context.MODE_PRIVATE
            );
            prefs.edit().putString(MemoryHubTaskWidgetProvider.SNAPSHOT_KEY, jsonPayload).apply();
            MemoryHubTaskWidgetProvider.refreshAllWidgets(appContext);
        }

        @JavascriptInterface
        public void closeApp() {
            activity.runOnUiThread(() -> activity.moveTaskToBack(true));
        }

        // --- Native Android Meeting Audio Recorder Bridge ---

        @JavascriptInterface
        public boolean isNativeMeetingRecorderAvailable() {
            return true;
        }

        @JavascriptInterface
        public boolean supportsAndroidInternalAudio() {
            return Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q;
        }

        @JavascriptInterface
        public void startNativeMeetingRecording(String mode) {
            activity.requestStartMeetingRecording(mode);
        }

        @JavascriptInterface
        public void pauseNativeMeetingRecording() {
            activity.sendMeetingServiceAction(MeetingAudioService.ACTION_PAUSE);
        }

        @JavascriptInterface
        public void resumeNativeMeetingRecording() {
            activity.sendMeetingServiceAction(MeetingAudioService.ACTION_RESUME);
        }

        @JavascriptInterface
        public void stopNativeMeetingRecording() {
            activity.sendMeetingServiceAction(MeetingAudioService.ACTION_STOP);
        }

        @JavascriptInterface
        public String readMeetingAudioChunkBase64(String filePath, long offset, int length) {
            if (filePath == null || filePath.isEmpty() || length <= 0) return "";
            try {
                File cacheDir = new File(appContext.getCacheDir(), "meetings").getCanonicalFile();
                File target = new File(filePath).getCanonicalFile();
                if (!target.getPath().startsWith(cacheDir.getPath()) || !target.exists()) {
                    return "";
                }
                long fileLen = target.length();
                if (offset < 0 || offset >= fileLen) return "";
                int toRead = (int) Math.min(length, fileLen - offset);
                byte[] buffer = new byte[toRead];
                try (RandomAccessFile raf = new RandomAccessFile(target, "r")) {
                    raf.seek(offset);
                    int read = raf.read(buffer, 0, toRead);
                    if (read <= 0) return "";
                    return Base64.encodeToString(buffer, 0, read, Base64.NO_WRAP);
                }
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public void deleteMeetingAudioFile(String filePath) {
            if (filePath == null || filePath.isEmpty()) return;
            try {
                File cacheDir = new File(appContext.getCacheDir(), "meetings").getCanonicalFile();
                File target = new File(filePath).getCanonicalFile();
                if (target.getPath().startsWith(cacheDir.getPath()) && target.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    target.delete();
                }
            } catch (Exception ignored) {
            }
        }

        /**
         * Starts a temporary localhost-only OAuth 2.0 loopback receiver on 127.0.0.1:<port>
         * so Android can sign in using a standard Google Web OAuth Client ID + Client Secret
         * (with Authorized Redirect URI http://127.0.0.1:42813/oauth2redirect).
         */
        @JavascriptInterface
        public synchronized boolean startOAuthLoopbackServer(int port) {
            stopOAuthLoopbackServer();
            try {
                ServerSocket server = new ServerSocket();
                server.setReuseAddress(true);
                server.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), port));
                server.setSoTimeout(300_000); // 5 minutes max
                oauthServerSocket = server;

                Thread worker = new Thread(() -> {
                    try {
                        while (!server.isClosed()) {
                            Socket client = server.accept();
                            client.setSoTimeout(5000);
                            try {
                                BufferedReader reader = new BufferedReader(
                                    new InputStreamReader(client.getInputStream(), StandardCharsets.UTF_8)
                                );
                                String requestLine = reader.readLine();
                                if (requestLine == null) {
                                    client.close();
                                    continue;
                                }
                                // Drain headers
                                String line;
                                while ((line = reader.readLine()) != null && !line.isEmpty()) {
                                    // ignore
                                }

                                String[] parts = requestLine.split(" ");
                                String pathWithQuery = parts.length >= 2 ? parts[1] : "/";

                                if (!pathWithQuery.startsWith("/oauth2redirect")) {
                                    String notFound = "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                                    client.getOutputStream().write(notFound.getBytes(StandardCharsets.UTF_8));
                                    client.close();
                                    continue;
                                }

                                String query = "";
                                int qIdx = pathWithQuery.indexOf('?');
                                if (qIdx >= 0 && qIdx + 1 < pathWithQuery.length()) {
                                    query = pathWithQuery.substring(qIdx + 1);
                                }
                                String deepLinkUrl = "com.personal.memoryhub:/oauth2redirect"
                                    + (query.isEmpty() ? "" : ("?" + query));

                                String htmlBody = "<!doctype html><html><head><meta charset=\"utf-8\">"
                                    + "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
                                    + "<title>Memory Hub</title></head>"
                                    + "<body style=\"font-family:sans-serif;background:#0f172a;color:#f8fafc;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center;\">"
                                    + "<div><p style=\"font-size:16px;\">Returning to Memory Hub...</p>"
                                    + "<a href=\"" + deepLinkUrl + "\" style=\"color:#818cf8;\">Tap here if not redirected</a></div>"
                                    + "<script>window.location.replace(" + JSONObject.quote(deepLinkUrl) + ");</script>"
                                    + "</body></html>";

                                byte[] bodyBytes = htmlBody.getBytes(StandardCharsets.UTF_8);
                                String response = "HTTP/1.1 302 Found\r\n"
                                    + "Location: " + deepLinkUrl + "\r\n"
                                    + "Content-Type: text/html; charset=utf-8\r\n"
                                    + "Content-Length: " + bodyBytes.length + "\r\n"
                                    + "Connection: close\r\n\r\n";

                                OutputStream out = client.getOutputStream();
                                out.write(response.getBytes(StandardCharsets.UTF_8));
                                out.write(bodyBytes);
                                out.flush();
                                client.close();

                                // Also deliver callback straight to WebView JS & bring MainActivity forward
                                final String callbackUrl = deepLinkUrl;
                                activity.runOnUiThread(() -> {
                                    try {
                                        if (webView != null) {
                                            String js = "window.dispatchEvent(new CustomEvent('memoryhub-oauth-callback', { detail: { url: "
                                                + JSONObject.quote(callbackUrl) + " } }));";
                                            webView.evaluateJavascript(js, null);
                                        }
                                        Intent resumeIntent = new Intent(activity, MainActivity.class);
                                        resumeIntent.setAction(Intent.ACTION_VIEW);
                                        resumeIntent.setData(Uri.parse(callbackUrl));
                                        resumeIntent.addFlags(
                                            Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP
                                        );
                                        activity.startActivity(resumeIntent);
                                    } catch (Exception ignored) {
                                        // Fallback: 302 redirect still opens MainActivity
                                    }
                                });
                                break;
                            } catch (Exception ignored) {
                                try {
                                    client.close();
                                } catch (Exception ignored2) {
                                    // ignore
                                }
                            }
                        }
                    } catch (Exception ignored) {
                        // Socket closed or timed out
                    } finally {
                        stopOAuthLoopbackServer();
                    }
                }, "MemoryHub-OAuthLoopback");
                worker.setDaemon(true);
                worker.start();
                return true;
            } catch (Exception e) {
                stopOAuthLoopbackServer();
                return false;
            }
        }

        @JavascriptInterface
        public synchronized void stopOAuthLoopbackServer() {
            ServerSocket s = oauthServerSocket;
            oauthServerSocket = null;
            if (s != null) {
                try {
                    s.close();
                } catch (Exception ignored) {
                    // ignore
                }
            }
        }
    }
}
