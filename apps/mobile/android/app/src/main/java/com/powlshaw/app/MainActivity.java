package com.powlshaw.app;

import android.annotation.TargetApi;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import com.powlshaw.app.nativeio.PowlShawReaderHostPlugin;
import com.powlshaw.app.nativeio.PowlShawSqlitePlugin;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.util.Collections;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends BridgeActivity {

    private static final String PREFS_NAME = "powlshaw_mobile_prefs";
    private static final String KEY_CUSTOM_HOST = "custom_mirror_host";
    private static final String KEY_CUSTOM_PORT = "custom_mirror_port";
    private static final String PARAM_SAVE_HOST = "ps_save_host";
    private static final String PARAM_RESET_HOST = "ps_reset_host";
    private static final String EXTRA_SHORTCUT_TARGET = "ps_shortcut_target";
    private static final String STATE_LAST_URL = "ps_last_known_url";
    private static final String RESET_HOST_ENDPOINT_PATH = "/__ps_reset_host";
    private static final String CRASH_PAGE_URL =
        "https://localhost/offline.html?reason=crash&code=renderer";
    private static final int MAX_TEMP_CACHE_FILES = 5;
    private static final long TEMP_CACHE_TTL_MS = 24L * 60L * 60L * 1000L;
    private static final long OFFLINE_REDIRECT_DEBOUNCE_MS = 750L;
    private static final long RENDERER_CRASH_WINDOW_MS = 30_000L;

    // Outlives recreate(): a page that keeps killing its renderer must not restart the app forever.
    private static long lastRendererCrashAtMs;

    private final ExecutorService ioExecutor = Executors.newSingleThreadExecutor(runnable -> {
        Thread thread = new Thread(runnable, "powlshaw-android-io");
        thread.setDaemon(true);
        return thread;
    });

    private SharedPreferences prefs;
    private String defaultHost;
    private String lastKnownUrl;
    private String lastOfflineFailedUrl;
    private long lastOfflineRedirectAtMs;
    private boolean bridgeReady;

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

    private boolean openExternalIntent(Uri target, boolean browsersOnly) {
        if (target == null) {
            return false;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, target);
            if (browsersOnly) {
                intent.addCategory(Intent.CATEGORY_BROWSABLE);
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
            return true;
        } catch (ActivityNotFoundException | SecurityException ignored) {
            return false;
        }
    }

    private boolean openInSystemBrowser(Uri target) {
        if (target == null) {
            return false;
        }
        String scheme = target.getScheme();
        if (!"https".equalsIgnoreCase(scheme) && !"http".equalsIgnoreCase(scheme)) {
            return false;
        }
        return openExternalIntent(target, true);
    }

    private static boolean isDirectAppDownloadUri(Uri uri) {
        if (uri == null) {
            return false;
        }
        String path = uri.getPath();
        return path != null && path.startsWith("/api/app/download/");
    }

    private String getValidatedCustomHost() {
        if (prefs == null) {
            return null;
        }
        String saved = prefs.getString(KEY_CUSTOM_HOST, null);
        if (saved == null) {
            return null;
        }
        String normalized = saved.trim().toLowerCase(Locale.ROOT);
        if (!PowlShawAndroidUtils.isValidCustomHost(normalized)) {
            clearCustomHost();
            return null;
        }
        return normalized;
    }

    private void clearCustomHost() {
        prefs.edit().remove(KEY_CUSTOM_HOST).remove(KEY_CUSTOM_PORT).apply();
    }

    private String getActiveOrigin() {
        if (bridge != null && bridge.getServerUrl() == null) return "https://localhost";
        String savedHost = getValidatedCustomHost();
        if (savedHost != null) {
            return PowlShawAndroidUtils.httpsOrigin(savedHost, prefs.getInt(KEY_CUSTOM_PORT, -1));
        }
        if (this.bridge != null) {
            String serverUrl = this.bridge.getServerUrl();
            if (serverUrl != null && !serverUrl.isEmpty()) {
                return serverUrl;
            }
        }
        return "https://powlshaw.com";
    }

    private void applySurfaceAppearance() {
        int bgColor = ContextCompat.getColor(this, R.color.ps_splash_bg);
        if (getWindow() != null && getWindow().getDecorView() != null) {
            getWindow().getDecorView().setBackgroundColor(bgColor);
        }
        if (this.bridge != null && this.bridge.getWebView() != null) {
            this.bridge.getWebView().setBackgroundColor(bgColor);
        }
    }

    private void disableForcedDarkening(WebSettings settings) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            settings.setAlgorithmicDarkeningAllowed(false);
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            disableLegacyForceDark(settings);
        }
    }

    @SuppressWarnings("deprecation")
    private static void disableLegacyForceDark(WebSettings settings) {
        settings.setForceDark(WebSettings.FORCE_DARK_OFF);
    }

    private void flushCookiesSafely() {
        try {
            CookieManager.getInstance().flush();
        } catch (Throwable ignored) {
            // Ignore on environments where WebView cookie store is unavailable.
        }
    }

    private void scheduleCacheHygiene() {
        final File cacheDir = getCacheDir();
        if (cacheDir == null || ioExecutor.isShutdown()) {
            return;
        }
        ioExecutor.execute(() -> {
            long now = System.currentTimeMillis();
            PowlShawAndroidUtils.pruneCacheDirectory(
                new File(cacheDir, "shares"),
                MAX_TEMP_CACHE_FILES,
                TEMP_CACHE_TTL_MS,
                now
            );
            PowlShawAndroidUtils.pruneCacheDirectory(
                new File(cacheDir, "clipboard"),
                MAX_TEMP_CACHE_FILES,
                TEMP_CACHE_TTL_MS,
                now
            );
        });
    }

    private void loadOfflineFallback(
        WebView view,
        String reason,
        String code,
        String description,
        String failedUrl
    ) {
        if (this.bridge == null) {
            return;
        }
        String errorBase = this.bridge.getErrorUrl();
        if (errorBase == null || errorBase.isEmpty()) {
            return;
        }
        String safeFailedUrl = failedUrl != null ? failedUrl : "";
        if (
            safeFailedUrl.startsWith(errorBase) ||
            safeFailedUrl.contains("/offline.html")
        ) {
            return;
        }
        long now = System.currentTimeMillis();
        if (
            safeFailedUrl.equals(lastOfflineFailedUrl) &&
            now - lastOfflineRedirectAtMs < OFFLINE_REDIRECT_DEBOUNCE_MS
        ) {
            return;
        }
        lastOfflineFailedUrl = safeFailedUrl;
        lastOfflineRedirectAtMs = now;
        String target =
            errorBase +
            "?reason=" +
            Uri.encode(reason) +
            "&code=" +
            Uri.encode(code) +
            "&desc=" +
            PowlShawAndroidUtils.extractNetErrorToken(description) +
            "&from=" +
            Uri.encode(safeFailedUrl);
        view.loadUrl(target);
    }

    private boolean handleShortcutIntent(Intent intent) {
        if (intent == null || this.bridge == null || this.bridge.getWebView() == null) {
            return false;
        }
        String shortcut = intent.getStringExtra(EXTRA_SHORTCUT_TARGET);
        if (shortcut == null || shortcut.isEmpty()) {
            return false;
        }
        String targetUrl;
        switch (shortcut) {
            case "offline_library":
                targetUrl = "https://localhost/offline.html#library";
                break;
            case "offline_network":
                targetUrl = "https://localhost/offline.html";
                break;
            case "reading":
                targetUrl = getActiveOrigin() + "/reading";
                break;
            case "salon":
                targetUrl = getActiveOrigin() + "/salon";
                break;
            default:
                return false;
        }
        intent.removeExtra(EXTRA_SHORTCUT_TARGET);
        lastKnownUrl = targetUrl;
        this.bridge.getWebView().loadUrl(targetUrl);
        return true;
    }

    private void delegateBackPressed(OnBackPressedCallback callback) {
        callback.setEnabled(false);
        try {
            getOnBackPressedDispatcher().onBackPressed();
        } finally {
            callback.setEnabled(true);
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(PowlShawClipboardPlugin.class);
        registerPlugin(PowlShawSqlitePlugin.class);
        registerPlugin(PowlShawReaderHostPlugin.class);
        super.onCreate(savedInstanceState);

        if (savedInstanceState != null) {
            lastKnownUrl = savedInstanceState.getString(STATE_LAST_URL);
        }

        if (this.bridge == null || this.bridge.getWebView() == null) {
            return;
        }

        prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        WebView webView = this.bridge.getWebView();
        PowlShawReaderHostPlugin reader = (PowlShawReaderHostPlugin)
            bridge.getPlugin("PowlShawReaderHost").getInstance();
        webView.removeJavascriptInterface("CapacitorCookiesAndroidInterface");
        webView.removeJavascriptInterface("CapacitorHttpAndroidInterface");
        WebSettings settings = webView.getSettings();
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        disableForcedDarkening(settings);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        applySurfaceAppearance();
        scheduleCacheHygiene();

        // Route binary attachment downloads (e.g. APK updates) to the user's full system
        // browser rather than trapping them in WebView or Chrome Custom Tab DownloadInterstitial.
        webView.setDownloadListener((url, userAgent, contentDisposition, mimetype, contentLength) -> {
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
        defaultHost = defaultServerUri != null ? defaultServerUri.getHost() : null;

        getOnBackPressedDispatcher().addCallback(
            this,
            new OnBackPressedCallback(true) {
                @Override
                public void handleOnBackPressed() {
                    if (reader.dismissIsolated()) return;
                    WebView wv = bridge != null ? bridge.getWebView() : null;
                    String currentUrl = wv != null ? wv.getUrl() : null;
                    if (wv != null && PowlShawAndroidUtils.isLocalOfflineShellUrl(currentUrl)) {
                        final String snapshotUrl = currentUrl;
                        wv.evaluateJavascript(
                            "(function(){return typeof window.__psHandleNativeBack==='function'?Boolean(window.__psHandleNativeBack()):false;})()",
                            value -> {
                                if ("true".equals(value)) {
                                    return;
                                }
                                if (
                                    PowlShawAndroidUtils.hasErrorReasonQuery(snapshotUrl) ||
                                    !wv.canGoBack()
                                ) {
                                    moveTaskToBack(true);
                                } else {
                                    wv.goBack();
                                }
                            }
                        );
                        return;
                    }
                    // Delegate all other back presses to Capacitor AppPlugin / default handler.
                    delegateBackPressed(this);
                }
            }
        );

        this.bridge.setWebViewClient(
            new BridgeWebViewClient(this.bridge) {
                @Override
                public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                    reader.invalidate();
                    super.onPageStarted(view, url, favicon);
                }

                @Override
                public WebResourceResponse shouldInterceptRequest(
                    WebView view,
                    WebResourceRequest request
                ) {
                    if (request != null && reader.isReaderHost(request.getUrl())) {
                        return reader.intercept(request, false);
                    }
                    if (request != null && "POST".equalsIgnoreCase(request.getMethod())) {
                        Uri url = request.getUrl();
                        if (
                            url != null &&
                            "https".equalsIgnoreCase(url.getScheme()) &&
                            "localhost".equalsIgnoreCase(url.getHost()) &&
                            RESET_HOST_ENDPOINT_PATH.equals(url.getPath())
                        ) {
                            clearCustomHost();
                            return new WebResourceResponse(
                                "text/plain",
                                "UTF-8",
                                204,
                                "No Content",
                                Collections.singletonMap("Cache-Control", "no-store"),
                                new ByteArrayInputStream(new byte[0])
                            );
                        }
                    }
                    return super.shouldInterceptRequest(view, request);
                }

                @Override
                public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    Uri target = request != null ? request.getUrl() : null;
                    if (target == null) {
                        return super.shouldOverrideUrlLoading(view, request);
                    }

                    String scheme = target.getScheme();
                    String host = target.getHost();
                    if (reader.isReaderHost(target)) return request.isForMainFrame();
                    if (!request.isForMainFrame()) return true;
                    String currentUrl = view.getUrl();
                    boolean isHttp =
                        "https".equalsIgnoreCase(scheme) || "http".equalsIgnoreCase(scheme);
                    boolean fromLocalShell = PowlShawAndroidUtils.isLocalShellEntryUrl(currentUrl);

                    if ("mailto".equalsIgnoreCase(scheme) || "tel".equalsIgnoreCase(scheme)) {
                        // Consumed even when nothing can handle it: the WebView would otherwise fail with
                        // ERR_UNKNOWN_URL_SCHEME and throw the reader out to the offline center.
                        openExternalIntent(target, false);
                        return true;
                    }

                    // Always hand app installer downloads directly to the full system browser so
                    // Chrome Custom Tab DownloadInterstitial cannot stall APK finalization.
                    if (isHttp && isDirectAppDownloadUri(target)) {
                        return openInSystemBrowser(target);
                    }

                    // Keep bundled local offline center always in-app.
                    if ("localhost".equalsIgnoreCase(host)) {
                        if ("1".equals(target.getQueryParameter(PARAM_RESET_HOST))) {
                            clearCustomHost();
                        }
                        return false;
                    }

                    // Only save/clear custom mirror host when offline.html explicitly signals it,
                    // preventing external links (e.g. GitHub Releases) from hijacking KEY_CUSTOM_HOST.
                    if (
                        defaultHost != null && fromLocalShell &&
                        request.isForMainFrame() &&
                        host != null &&
                        isHttp
                    ) {
                        boolean wantsSave = "1".equals(target.getQueryParameter(PARAM_SAVE_HOST));
                        boolean wantsReset = "1".equals(target.getQueryParameter(PARAM_RESET_HOST));
                        String normalizedHost = host.toLowerCase(Locale.ROOT);
                        boolean isDefaultHost =
                            defaultHost != null && defaultHost.equalsIgnoreCase(normalizedHost);

                        if (wantsReset || isDefaultHost) {
                            clearCustomHost();
                        } else if (wantsSave && PowlShawAndroidUtils.isValidCustomHost(normalizedHost)) {
                            prefs
                                .edit()
                                .putString(KEY_CUSTOM_HOST, normalizedHost)
                                .putInt(KEY_CUSTOM_PORT, target.getPort())
                                .apply();
                        }

                        if (wantsSave || wantsReset) {
                            Uri cleanTarget = stripHostControlParams(target);
                            lastKnownUrl = cleanTarget.toString();
                            view.loadUrl(cleanTarget.toString());
                            return true;
                        }
                    }

                    String savedHost = getValidatedCustomHost();
                    boolean isHttpsOrLocal =
                        "https".equalsIgnoreCase(scheme) ||
                        ("http".equalsIgnoreCase(scheme) &&
                            ("localhost".equalsIgnoreCase(host) || "127.0.0.1".equals(host)));
                    if (
                        defaultHost != null && savedHost != null &&
                        host != null &&
                        savedHost.equalsIgnoreCase(host) &&
                        isHttpsOrLocal
                    ) {
                        return false;
                    }

                    return super.shouldOverrideUrlLoading(view, request);
                }

                @Override
                public void onPageFinished(WebView view, String url) {
                    super.onPageFinished(view, url);
                    if (url != null && !url.isEmpty() && !PowlShawAndroidUtils.isLocalOfflineShellUrl(url)) {
                        lastOfflineFailedUrl = null;
                    }
                }

                // Client-side route changes never reach onPageFinished, but they do land here.
                @Override
                public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
                    super.doUpdateVisitedHistory(view, url, isReload);
                    if (PowlShawAndroidUtils.isRestorableUrl(url)) {
                        lastKnownUrl = url;
                    }
                }

                @Override
                public void onReceivedError(
                    WebView view,
                    WebResourceRequest request,
                    WebResourceError error
                ) {
                    if (request == null || !request.isForMainFrame()) {
                        return;
                    }
                    int errorCode = error != null ? error.getErrorCode() : PowlShawAndroidUtils.WEBVIEW_ERROR_UNKNOWN;
                    String description =
                        error != null && error.getDescription() != null
                            ? error.getDescription().toString()
                            : null;
                    // Only ignore benign ERR_ABORTED cancellations; real offline errors mapped to
                    // ERROR_UNKNOWN (ERR_INTERNET_DISCONNECTED, ERR_NETWORK_CHANGED, etc.) route to offline.html.
                    if (PowlShawAndroidUtils.shouldIgnoreWebViewError(errorCode, description)) {
                        return;
                    }
                    String failedUrl = request.getUrl() != null ? request.getUrl().toString() : "";
                    loadOfflineFallback(view, "net", String.valueOf(errorCode), description, failedUrl);
                }

                @Override
                public void onReceivedHttpError(
                    WebView view,
                    WebResourceRequest request,
                    WebResourceResponse errorResponse
                ) {
                    // Preserve the web app's own 403/404/500 pages instead of hijacking them to offline.html.
                    // Only route genuine upstream gateway outages (502/503/504) on main frame to offline.html.
                    if (request == null || !request.isForMainFrame() || errorResponse == null) {
                        return;
                    }
                    int status = errorResponse.getStatusCode();
                    if (status < 502 || status > 504) {
                        return;
                    }
                    String failedUrl = request.getUrl() != null ? request.getUrl().toString() : "";
                    loadOfflineFallback(view, "http", String.valueOf(status), null, failedUrl);
                }

                @Override
                @TargetApi(Build.VERSION_CODES.O)
                public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                    super.onRenderProcessGone(view, detail);
                    flushCookiesSafely();
                    long now = SystemClock.elapsedRealtime();
                    if (
                        PowlShawAndroidUtils.isRepeatedCrash(
                            lastRendererCrashAtMs,
                            now,
                            RENDERER_CRASH_WINDOW_MS
                        )
                    ) {
                        lastKnownUrl = CRASH_PAGE_URL;
                    }
                    lastRendererCrashAtMs = now;
                    runOnUiThread(() -> {
                        if (!isFinishing() && !isDestroyed()) {
                            recreate();
                        }
                    });
                    return true;
                }
            }
        );

        bridgeReady = true;

        // After a restore getIntent() is still the launch intent; replaying its shortcut would discard the saved page.
        boolean handledShortcut = savedInstanceState == null && handleShortcutIntent(getIntent());
        if (!handledShortcut && defaultHost != null) {
            if (savedInstanceState != null && lastKnownUrl != null && !lastKnownUrl.isEmpty()) {
                webView.loadUrl(lastKnownUrl);
            } else {
                String savedHost = getValidatedCustomHost();
                if (
                    savedHost != null &&
                    (defaultHost == null || !defaultHost.equalsIgnoreCase(savedHost))
                ) {
                    String mirrorUrl = getActiveOrigin();
                    lastKnownUrl = mirrorUrl;
                    webView.loadUrl(mirrorUrl);
                }
            }
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (bridgeReady) {
            handleShortcutIntent(intent);
        }
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        applySurfaceAppearance();
    }

    @Override
    public void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (lastKnownUrl != null && !lastKnownUrl.isEmpty()) {
            outState.putString(STATE_LAST_URL, lastKnownUrl);
        }
    }

    @Override
    public void onPause() {
        flushCookiesSafely();
        super.onPause();
    }

    @Override
    public void onDestroy() {
        ioExecutor.shutdownNow();
        super.onDestroy();
    }
}
