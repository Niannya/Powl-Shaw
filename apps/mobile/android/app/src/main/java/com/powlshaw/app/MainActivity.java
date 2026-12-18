package com.powlshaw.app;

import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

public class MainActivity extends BridgeActivity {

    private static final String PREFS_NAME = "powlshaw_mobile_prefs";
    private static final String KEY_CUSTOM_HOST = "custom_mirror_host";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        if (this.bridge == null || this.bridge.getWebView() == null) {
            return;
        }

        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        WebSettings settings = this.bridge.getWebView().getSettings();
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setDomStorageEnabled(true);

        this.bridge.setWebViewClient(
            new BridgeWebViewClient(this.bridge) {
                @Override
                public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    Uri target = request != null ? request.getUrl() : null;
                    if (target == null) {
                        return super.shouldOverrideUrlLoading(view, request);
                    }

                    String scheme = target.getScheme();
                    String host = target.getHost();
                    String currentUrl = view.getUrl();

                    // Keep bundled local offline center always in-app.
                    if ("localhost".equalsIgnoreCase(host)) {
                        return false;
                    }

                    // If navigating from our bundled offline center to an explicit HTTPS/HTTP mirror,
                    // remember that single host so in-app browsing stays inside the WebView.
                    if (
                        currentUrl != null &&
                        currentUrl.startsWith("https://localhost/offline.html") &&
                        host != null &&
                        ("https".equalsIgnoreCase(scheme) || "http".equalsIgnoreCase(scheme))
                    ) {
                        prefs.edit().putString(KEY_CUSTOM_HOST, host.toLowerCase()).apply();
                        return false;
                    }

                    String savedHost = prefs.getString(KEY_CUSTOM_HOST, null);
                    if (
                        savedHost != null &&
                        host != null &&
                        savedHost.equalsIgnoreCase(host) &&
                        ("https".equalsIgnoreCase(scheme) || "http".equalsIgnoreCase(scheme))
                    ) {
                        return false;
                    }

                    return super.shouldOverrideUrlLoading(view, request);
                }

                @Override
                public void onReceivedError(
                    WebView view,
                    WebResourceRequest request,
                    WebResourceError error
                ) {
                    if (!request.isForMainFrame()) {
                        return;
                    }
                    int errorCode = error != null ? error.getErrorCode() : -1;
                    // Ignore benign aborted navigations (e.g. rapid taps / redirect cancellation).
                    if (errorCode == ERROR_UNKNOWN) {
                        return;
                    }
                    String errorBase = bridge.getErrorUrl();
                    if (errorBase != null) {
                        String failedUrl = request.getUrl() != null ? request.getUrl().toString() : "";
                        String target =
                            errorBase +
                            "?reason=net&code=" +
                            errorCode +
                            "&from=" +
                            Uri.encode(failedUrl);
                        view.loadUrl(target);
                    }
                }

                @Override
                public void onReceivedHttpError(
                    WebView view,
                    WebResourceRequest request,
                    WebResourceResponse errorResponse
                ) {
                    // Preserve the web app's own 403/404/500 pages instead of hijacking them to offline.html.
                    // Only route genuine upstream gateway outages (502/503/504) on main frame to offline.html.
                    if (!request.isForMainFrame() || errorResponse == null) {
                        return;
                    }
                    int status = errorResponse.getStatusCode();
                    if (status < 502 || status > 504) {
                        return;
                    }
                    String errorBase = bridge.getErrorUrl();
                    if (errorBase != null) {
                        String failedUrl = request.getUrl() != null ? request.getUrl().toString() : "";
                        String target =
                            errorBase +
                            "?reason=http&code=" +
                            status +
                            "&from=" +
                            Uri.encode(failedUrl);
                        view.loadUrl(target);
                    }
                }
            }
        );
    }
}
