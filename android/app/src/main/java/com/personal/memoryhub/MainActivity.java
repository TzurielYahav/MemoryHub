package com.personal.memoryhub;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;
import com.personal.memoryhub.widget.MemoryHubTaskWidgetProvider;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (this.bridge != null && this.bridge.getWebView() != null) {
            WebView webView = this.bridge.getWebView();
            webView.addJavascriptInterface(
                new WidgetJsBridge(this, getApplicationContext()),
                "MemoryHubAndroidBridge"
            );
        }
    }

    private static class WidgetJsBridge {
        private final Activity activity;
        private final Context appContext;

        WidgetJsBridge(Activity activity, Context appContext) {
            this.activity = activity;
            this.appContext = appContext;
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
    }
}
