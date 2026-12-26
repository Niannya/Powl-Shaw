package com.powlshaw.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.webkit.*;
import androidx.activity.BackEventCompat;
import androidx.activity.OnBackPressedCallback;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.CapConfig;
import com.powlshaw.app.nativeio.*;
import java.io.File;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;
import org.json.JSONException;

public class MainActivity extends BridgeActivity {
    private static final int MAX_TEMP_CACHE_FILES = 5;
    private static final long TEMP_CACHE_TTL_MS = 24L * 60L * 60L * 1000L;
    private static final String LOCAL_ERROR = "https://localhost/offline.html";
    private static long lastRendererCrash;
    private final ExecutorService ioExecutor = Executors.newSingleThreadExecutor();
    private PowlShawDeviceBridgePlugin device;
    private PowlShawInboundImportPlugin inbound;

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

    private void applySurfaceAppearance() {
        int bgColor = ContextCompat.getColor(this, R.color.ps_splash_bg);
        if (getWindow() != null && getWindow().getDecorView() != null) {
            getWindow().getDecorView().setBackgroundColor(bgColor);
        }
        if (this.bridge != null && this.bridge.getWebView() != null) {
            this.bridge.getWebView().setBackgroundColor(bgColor);
        }
    }

    @SuppressWarnings("deprecation")
    private void disableForcedDarkening(WebSettings settings) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            settings.setAlgorithmicDarkeningAllowed(false);
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            settings.setForceDark(WebSettings.FORCE_DARK_OFF);
        }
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

    @SuppressWarnings("deprecation")
    private CapConfig localConfig() {
        CapConfig bundled = CapConfig.loadDefault(this);
        JSONObject plugins = bundled.getObject("plugins");
        if (plugins == null) plugins = new JSONObject();
        try {
            plugins.put("App", new JSONObject().put("disableBackButtonHandler", true));
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
        return new CapConfig.Builder(this)
            .setAndroidScheme("https").setHostname("localhost")
            .setPluginsConfiguration(plugins)
            .setErrorPath(bundled.getErrorPath())
            .setBackgroundColor(bundled.getBackgroundColor())
            .setAppendedUserAgentString(bundled.getAppendedUserAgentString())
            .setWebContentsDebuggingEnabled(bundled.isWebContentsDebuggingEnabled())
            .create();
    }

    @Override protected void onCreate(Bundle savedInstanceState) {
        // Do not let Capacitor capture an unchecked URI or Cordova deserialize its extras.
        Intent launch = getIntent();
        boolean callback = isCallback(launch);
        if (!callback) setIntent(new Intent(this, MainActivity.class).setAction(Intent.ACTION_MAIN));
        config = localConfig();
        registerPlugin(PowlShawInboundImportPlugin.class);
        registerPlugin(PowlShawDeviceBridgePlugin.class);
        registerPlugin(PowlShawClipboardPlugin.class);
        registerPlugin(PowlShawSqlitePlugin.class);
        registerPlugin(PowlShawReaderHostPlugin.class);
        super.onCreate(savedInstanceState);
        if (bridge == null) return;
        device = (PowlShawDeviceBridgePlugin) bridge.getPlugin("PowlShawDeviceBridge").getInstance();
        inbound = (PowlShawInboundImportPlugin) bridge.getPlugin("PowlShawInboundImport").getInstance();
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

        bridge.setWebViewClient(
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
                    return super.shouldInterceptRequest(view, request);
                }

                @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    Uri url = request.getUrl();
                    if (reader.isReaderHost(url)) return request.isForMainFrame();
                    if ("https".equals(url.getScheme()) && "localhost".equals(url.getEncodedAuthority())) return false;
                    if (request.isForMainFrame() && request.hasGesture()) openInSystemBrowser(url);
                    return true;
                }

                private void localError(WebView view, WebResourceRequest request, String reason) {
                    Uri uri = request.getUrl();
                    if (request.isForMainFrame() && "https".equals(uri.getScheme()) &&
                        "localhost".equals(uri.getEncodedAuthority()) && !"/offline.html".equals(uri.getPath())) {
                        view.loadUrl(LOCAL_ERROR + "?reason=" + Uri.encode(reason));
                    }
                }

                @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                    String description = String.valueOf(error.getDescription());
                    if (!PowlShawAndroidUtils.shouldIgnoreWebViewError(error.getErrorCode(), description))
                        localError(view, request, PowlShawAndroidUtils.extractNetErrorToken(description));
                }

                @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                    int status = response.getStatusCode();
                    if (status < 502 || status > 504) return;
                    localError(view, request, "http");
                }

                @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                    if (isFinishing() || isDestroyed()) return true;
                    long now = android.os.SystemClock.elapsedRealtime();
                    boolean repeated = PowlShawAndroidUtils.isRepeatedCrash(lastRendererCrash, now, 30_000L);
                    lastRendererCrash = now;
                    if (repeated) finish();
                    else recreate();
                    return true;
                }
            }
        );

        OnBackPressedCallback back = new OnBackPressedCallback(false) {
            @Override public void handleOnBackStarted(BackEventCompat event) {
                device.preview("backStart", event.getProgress());
            }
            @Override public void handleOnBackProgressed(BackEventCompat event) {
                device.preview("backProgress", event.getProgress());
            }
            @Override public void handleOnBackCancelled() {
                device.preview("backCancel", 0);
            }
            @Override public void handleOnBackPressed() { device.commitBack(); }
        };
        getOnBackPressedDispatcher().addCallback(this, back);
        device.bindBack(back);
        if (!callback && savedInstanceState == null) dispatch(launch, true);
    }

    private static boolean isCallback(Intent intent) {
        return intent != null && PowlShawAndroidUtils.isCallback(intent.getAction(), intent.getDataString());
    }

    @Override protected void onNewIntent(Intent intent) {
        // BridgeActivity.load also calls this method during super.onCreate.
        if (isCallback(intent)) {
            super.onNewIntent(intent);
            return;
        }
        if (inbound == null) return;
        super.onNewIntent(new Intent(Intent.ACTION_MAIN));
        dispatch(intent, false);
    }

    private void dispatch(Intent intent, boolean initial) {
        if (intent == null) return;
        try {
            if (PowlShawDeviceBridgePlugin.OPEN_BOOK.equals(intent.getAction())) {
                device.openShortcut(intent);
            } else {
                inbound.receive(intent, Build.VERSION.SDK_INT >= 35
                    ? (initial ? getInitialCaller() : getCurrentCaller()) : null);
            }
        } catch (RuntimeException invalidCaller) {
            inbound.requirePicker();
        }
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        applySurfaceAppearance();
    }

    @Override public void onPause() {
        if (device != null) device.cover();
        flushCookiesSafely();
        super.onPause();
    }

    @Override public void onResume() {
        super.onResume();
        if (device != null) device.uncover();
    }

    @Override public void onDestroy() {
        ioExecutor.shutdownNow();
        super.onDestroy();
    }
}
