package com.powlshaw.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import java.util.Locale;

public class MainActivity extends BridgeActivity {

    private static final String PREFS_NAME = "powlshaw_mobile_prefs";
    private static final String KEY_CUSTOM_HOST = "custom_mirror_host";
    private static final String PARAM_SAVE_HOST = "ps_save_host";
    private static final String PARAM_RESET_HOST = "ps_reset_host";

    private static Uri stripHostControlParams(Uri uri) {
        if (
            uri.getQueryParameter(PARAM_SAVE_HOST) == null &&
            uri.getQueryParameter(PARAM_RESET_HOST) == null
        ) {
            return uri;
        }
        Uri.Builder builder = uri.buildUpon().clearQuery();
        for (String name : uri.getQueryParameterNames()) {
            if (PARAM_SAVE_HOST.equals(name) || PARAM_RESET_HOST.equals(name)) {
                continue;
            }
            for (String value : uri.getQueryParameters(name)) {
                builder.appendQueryParameter(name, value);
            }
        }
        return builder.build();
    }

    private boolean openInSystemBrowser(Uri target) {
        if (target == null) {
            return false;
        }
        String scheme = target.getScheme();
        if (!"https".equalsIgnoreCase(scheme) && !"http".equalsIgnoreCase(scheme)) {
            return false;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, target);
            intent.addCategory(Intent.CATEGORY_BROWSABLE);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
            return true;
        } catch (ActivityNotFoundException ignored) {
            return false;
        }
    }

    private static boolean isDirectAppDownloadUri(Uri uri) {
        if (uri == null) {
            return false;
        }
        String path = uri.getPath();
        return path != null && path.startsWith("/api/app/download/");
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(PowlShawClipboardPlugin.class);
        super.onCreate(savedInstanceState);

        if (this.bridge == null || this.bridge.getWebView() == null) {
            return;
        }

        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        WebSettings settings = this.bridge.getWebView().getSettings();
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setDomStorageEnabled(true);

        // Route binary attachment downloads (e.g. APK updates) to the user's full system
        // browser rather than trapping them in WebView or Chrome Custom Tab DownloadInterstitial.
        this.bridge.getWebView().setDownloadListener((url, userAgent, contentDisposition, mimetype, contentLength) -> {
            if (url == null || url.isEmpty()) {
                return;
            }
            Uri parsed = Uri.parse(url);
            if ("https".equalsIgnoreCase(parsed.getScheme())) {
                openInSystemBrowser(parsed);
            }
        });

        String defaultServerUrl = this.bridge.getServerUrl();
        Uri defaultServerUri = defaultServerUrl != null ? Uri.parse(defaultServerUrl) : null;
        final String defaultHost = defaultServerUri != null ? defaultServerUri.getHost() : null;

        getOnBackPressedDispatcher().addCallback(
            this,
            new OnBackPressedCallback(true) {
                @Override
                public void handleOnBackPressed() {
                    WebView wv = bridge != null ? bridge.getWebView() : null;
                    String currentUrl = wv != null ? wv.getUrl() : null;
                    boolean onOfflinePage =
                        currentUrl != null &&
                        currentUrl.startsWith("https://localhost/offline.html");
                    if (onOfflinePage && (wv == null || !wv.canGoBack())) {
                        moveTaskToBack(true);
                        return;
                    }
                    // Delegate all other back presses to Capacitor AppPlugin / default handler.
                    setEnabled(false);
                    try {
                        getOnBackPressedDispatcher().onBackPressed();
                    } finally {
                        setEnabled(true);
                    }
                }
            }
        );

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
                    boolean isHttp =
                        "https".equalsIgnoreCase(scheme) || "http".equalsIgnoreCase(scheme);
                    boolean fromLocalShell =
                        currentUrl != null &&
                        (currentUrl.startsWith("https://localhost/offline.html") ||
                            currentUrl.startsWith("https://localhost/index.html") ||
                            "https://localhost/".equals(currentUrl));

                    // Always hand app installer downloads directly to the full system browser so
                    // Chrome Custom Tab DownloadInterstitial cannot stall APK finalization.
                    if (isHttp && isDirectAppDownloadUri(target)) {
                        return openInSystemBrowser(target);
                    }

                    // Keep bundled local offline center always in-app.
                    if ("localhost".equalsIgnoreCase(host)) {
                        if ("1".equals(target.getQueryParameter(PARAM_RESET_HOST))) {
                            prefs.edit().remove(KEY_CUSTOM_HOST).apply();
                        }
                        return false;
                    }

                    // Only save/clear custom mirror host when offline.html explicitly signals it,
                    // preventing external links (e.g. GitHub Releases) from hijacking KEY_CUSTOM_HOST.
                    if (
                        fromLocalShell &&
                        request.isForMainFrame() &&
                        host != null &&
                        isHttp
                    ) {
                        boolean wantsSave = "1".equals(target.getQueryParameter(PARAM_SAVE_HOST));
                        boolean wantsReset = "1".equals(target.getQueryParameter(PARAM_RESET_HOST));
                        boolean isDefaultHost =
                            defaultHost != null && defaultHost.equalsIgnoreCase(host);

                        if (wantsReset || isDefaultHost) {
                            prefs.edit().remove(KEY_CUSTOM_HOST).apply();
                        } else if (wantsSave) {
                            prefs
                                .edit()
                                .putString(KEY_CUSTOM_HOST, host.toLowerCase(Locale.ROOT))
                                .apply();
                        }

                        if (wantsSave || wantsReset) {
                            Uri cleanTarget = stripHostControlParams(target);
                            view.loadUrl(cleanTarget.toString());
                            return true;
                        }
                    }

                    String savedHost = prefs.getString(KEY_CUSTOM_HOST, null);
                    boolean isHttpsOrLocal =
                        "https".equalsIgnoreCase(scheme) ||
                        ("http".equalsIgnoreCase(scheme) &&
                            ("localhost".equalsIgnoreCase(host) || "127.0.0.1".equals(host)));
                    if (
                        savedHost != null &&
                        host != null &&
                        savedHost.equalsIgnoreCase(host) &&
                        isHttpsOrLocal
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
                        if (failedUrl.startsWith(errorBase) || failedUrl.contains("/offline.html")) {
                            return;
                        }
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
                        if (failedUrl.startsWith(errorBase) || failedUrl.contains("/offline.html")) {
                            return;
                        }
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
