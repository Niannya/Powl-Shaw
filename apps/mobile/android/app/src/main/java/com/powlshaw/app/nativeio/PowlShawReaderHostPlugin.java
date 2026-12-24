package com.powlshaw.app.nativeio;

import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import android.util.Base64;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.DataInputStream;
import java.io.FileInputStream;

@CapacitorPlugin(name = "PowlShawReaderHost")
public final class PowlShawReaderHostPlugin extends Plugin {
    private final Handler ui = new Handler(Looper.getMainLooper());
    // Single-slot session table. All mutations are on the UI thread, interception runs on IO.
    private volatile ReaderSession active;
    private int generation;
    private WebView isolated;
    private WebMessagePort port;
    private final Runnable expire = () -> invalidate(true);
    private static final int ASSET_LIMIT = 10 * 1024 * 1024;

    @Override public void load() {
        // Capacitor registers these unconditionally, before initial navigation.
        WebView shell = bridge.getWebView();
        shell.removeJavascriptInterface("CapacitorCookiesAndroidInterface");
        shell.removeJavascriptInterface("CapacitorHttpAndroidInterface");
    }

    public boolean isReaderHost(Uri uri) {
        return "psreader.androidplatform.net".equalsIgnoreCase(uri.getHost());
    }

    public WebResourceResponse intercept(WebResourceRequest request, boolean standalone) {
        ReaderSession session = active;
        Uri uri = request.getUrl();
        if (session == null || session.isolated != standalone || !"GET".equals(request.getMethod()) ||
            !"https".equals(uri.getScheme()) || !"psreader.androidplatform.net".equals(uri.getEncodedAuthority()) ||
            uri.getEncodedQuery() != null || uri.getEncodedPath() == null ||
            (request.isForMainFrame() && (!standalone || !session.controller.equals(uri.toString())))) {
            return ReaderSession.denied();
        }
        return session.resource(uri.getEncodedPath(), getContext().getAssets());
    }

    private boolean disabled(String plugin) {
        return !bridge.getConfig().getPluginConfiguration(plugin).getBoolean("enabled", false);
    }

    private void inspect(java.util.function.Consumer<JSObject> done) {
        boolean listener = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER);
        String[] hosts = bridge.getConfig().getAllowNavigation();
        boolean restricted = (hosts == null || hosts.length == 0) &&
            bridge.getAllowedOriginRules().equals(java.util.Collections.singleton(ReaderSession.SHELL));
        // MessageHandler can silently fall back to addJavascriptInterface even on modern WebViews.
        bridge.getWebView().evaluateJavascript(
            "[typeof CapacitorCookiesAndroidInterface==='undefined'," +
            "typeof CapacitorHttpAndroidInterface==='undefined'," +
            "typeof androidBridge!=='undefined' && 'onmessage' in androidBridge," +
            "location.origin==='https://localhost'].map(Number).join('')", value -> {
                String flags = value != null && value.matches("\"[01]{4}\"") ? value.substring(1,5) : "0000";
                boolean cookies = disabled("CapacitorCookies") && flags.charAt(0) == '1';
                boolean http = disabled("CapacitorHttp") && flags.charAt(1) == '1';
                boolean modern = listener && !bridge.getConfig().isUsingLegacyBridge() && flags.charAt(2) == '1';
                done.accept(new JSObject().put("cookiesDisabled", cookies).put("httpDisabled", http)
                    .put("readerExcluded", restricted).put("webMessageListener", listener)
                    .put("modernBridge", modern).put("planC", cookies && http && restricted && modern && flags.charAt(3) == '1'));
            });
    }

    @PluginMethod public void runSecurityProbe(PluginCall call) {
        ui.post(() -> inspect(report -> {
            // Exercise the same capability check without revoking a live reading session.
            ReaderSession test = new ReaderSession(getContext().getCacheDir(), generation, false);
            boolean valid = test.matches(test.key, generation) && !test.matches(test.key, generation + 1);
            test.revoke();
            ReaderSession current = active;
            report.put("generationInvalidated", valid && !test.matches(test.key, generation) &&
                (current == null || !current.matches(current.key, current.generation - 1)));
            call.resolve(report);
        }));
    }

    // Check every component, including dangling symlinks that File.exists() misses.
    private static File child(File parent, String name) throws IOException {
        File file = new File(parent, name);
        try {
            if (OsConstants.S_ISLNK(Os.lstat(file.getPath()).st_mode)) throw new IOException();
        } catch (ErrnoException error) {
            if (error.errno != OsConstants.ENOENT) throw new IOException(error);
        }
        if (!file.equals(file.getCanonicalFile())) throw new IOException();
        return file;
    }

    private File bookDirectory(PluginCall call) throws IOException {
        File base = getContext().getNoBackupFilesDir().getCanonicalFile();
        File partition = PowlShawSqlitePlugin.partition(getContext(), call);
        if (!partition.getParentFile().equals(base)) child(base, "accounts");
        child(partition.getParentFile(), partition.getName());
        return child(child(partition, "books"), PowlShawSqlitePlugin.identifier(call.getString("bookId")));
    }

    private static void writeAtomic(File target, byte[] bytes) throws IOException {
        File dir = target.getParentFile();
        if (!dir.isDirectory() && !dir.mkdirs() && !dir.isDirectory()) throw new IOException();
        File tmp = File.createTempFile(".stage_", ".tmp", dir);
        try {
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(bytes);
                out.getFD().sync();
            }
            if (!tmp.renameTo(target)) throw new IOException();
        } finally {
            tmp.delete();
        }
    }

    @PluginMethod public void stageChapter(PluginCall call) { bookFile(call, true, true); }
    @PluginMethod public void stageAsset(PluginCall call) { bookFile(call, false, true); }
    @PluginMethod public void readAssetDataUrl(PluginCall call) { bookFile(call, false, false); }

    private void bookFile(PluginCall call, boolean chapter, boolean write) {
        ui.post(() -> bridge.getWebView().evaluateJavascript("location.origin==='https://localhost'", ok -> {
            if (!"true".equals(ok)) {
                call.reject("Untrusted origin");
                return;
            }
            execute(() -> {
                try {
                    String path = call.getString("path");
                    String mime = ReaderSession.assetMime(path);
                    if (chapter) {
                        if (path == null || path.contains("..") ||
                            !path.matches("[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,120}\\.(?:x?html|htm)"))
                            throw new IOException();
                    } else if (mime == null || !mime.equals(call.getString("mimeType"))) {
                        throw new IOException();
                    }
                    File target = bookDirectory(call);
                    for (String part : path.split("/")) target = child(target, part);
                    byte[] bytes;
                    if (!write) {
                        try (DataInputStream input = new DataInputStream(new FileInputStream(target))) {
                            long size = target.length();
                            if (!target.isFile() || size > ASSET_LIMIT) throw new IOException();
                            bytes = new byte[(int) size];
                            input.readFully(bytes);
                            if (input.read() != -1) throw new IOException();
                        }
                        call.resolve(new JSObject().put("dataUrl", "data:" + mime + ";base64," +
                            Base64.encodeToString(bytes, Base64.NO_WRAP)));
                        return;
                    }
                    if (chapter) {
                        bytes = call.getString("html").getBytes(java.nio.charset.StandardCharsets.UTF_8);
                        if (bytes.length > 2 * 1024 * 1024) throw new IOException();
                    } else {
                        String encoded = call.getString("base64");
                        if (encoded == null || encoded.length() > (ASSET_LIMIT + 2) / 3 * 4) throw new IOException();
                        bytes = Base64.decode(encoded, Base64.NO_WRAP);
                        if (bytes.length > ASSET_LIMIT ||
                            !Base64.encodeToString(bytes, Base64.NO_WRAP).equals(encoded)) throw new IOException();
                    }
                    writeAtomic(target, bytes);
                    call.resolve(new JSObject().put("bytes", bytes.length).put("urlPath", path));
                } catch (Exception error) {
                    call.reject("Invalid or unavailable reader file");
                }
            });
        }));
    }

    @PluginMethod public void renewSession(PluginCall call) {
        ui.post(() -> {
            ReaderSession session = active;
            if (session == null || !session.renew(call.getString("sessionKey"), call.getInt("generation", -1))) {
                call.reject("Inactive reader", "SESSION_EXPIRED");
                return;
            }
            ui.removeCallbacks(expire);
            ui.postDelayed(expire, ReaderSession.TTL_MS);
            call.resolve(new JSObject().put("sessionKey", session.key).put("generation", session.generation)
                .put("ttlMs", ReaderSession.TTL_MS));
        });
    }

    @PluginMethod public void openSession(PluginCall call) {
        ui.post(() -> inspect(report -> {
            String plan = call.getString("plan");
            if (!"C".equals(plan) && !"A-prime".equals(plan)) {
                call.reject("Unknown reader plan");
                return;
            }
            boolean standalone = !"C".equals(plan) || !report.optBoolean("planC");
            try {
                File book = bookDirectory(call);
                invalidate();
                ReaderSession session = new ReaderSession(book, ++generation, standalone);
                active = session;
                ui.postDelayed(expire, ReaderSession.TTL_MS);
                if (standalone) launch(session, call.getObject("insets"));
                call.resolve(new JSObject().put("sessionKey", session.key).put("generation", generation)
                    .put("controllerUrl", session.controller).put("baseUrl", ReaderSession.ORIGIN + session.prefix)
                    .put("nonce", session.nonce).put("plan", standalone ? "A-prime" : "C")
                    .put("ttlMs", ReaderSession.TTL_MS));
            } catch (RuntimeException | java.io.IOException error) {
                invalidate();
                call.reject("Unable to start reader");
            }
        }));
    }

    private void applyInsets(WebView view, JSObject values, WindowInsetsCompat window) {
        float density = view.getResources().getDisplayMetrics().density;
        FrameLayout.LayoutParams params = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
        if (values == null) {
            androidx.core.graphics.Insets safe = window == null ? androidx.core.graphics.Insets.NONE :
                window.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            params.setMargins(safe.left, safe.top + Math.round(52 * density),
                safe.right, safe.bottom + Math.round(56 * density));
        } else {
            int[] edges = new int[4];
            int index = 0;
            for (String name : new String[]{"left", "top", "right", "bottom"}) {
                double dp = values.optDouble(name, Double.NaN);
                if (!(dp >= 0 && dp <= 100000)) throw new IllegalArgumentException();
                edges[index++] = (int) Math.round(dp * density);
            }
            params.setMargins(edges[0], edges[1], edges[2], edges[3]);
        }
        view.setLayoutParams(params);
    }

    @PluginMethod public void setViewportInsets(PluginCall call) {
        ui.post(() -> {
            if (isolated == null || active == null || !active.live()) {
                call.reject("No standalone reader");
                return;
            }
            try {
                applyInsets(isolated, call.getData(), null);
                ViewCompat.setOnApplyWindowInsetsListener(isolated, null);
                call.resolve();
            } catch (IllegalArgumentException invalid) {
                call.reject("Invalid viewport insets");
            }
        });
    }

    private void launch(ReaderSession session, JSObject insets) {
        WebView view = isolated = new WebView(getActivity());
        WebSettings settings = view.getSettings();
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        // Only the fixed nonce-bearing controller is executable. Its child is sandboxed twice.
        settings.setJavaScriptEnabled(true);
        view.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest request) {
                return intercept(request, true);
            }

            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                return request.isForMainFrame() || !request.getUrl().toString().startsWith(ReaderSession.ORIGIN + session.prefix);
            }

            @Override public void onPageFinished(WebView v, String url) {
                if (session != active || !session.live() || !session.controller.equals(url) || port != null) return;
                WebMessagePort[] pair = v.createWebMessageChannel();
                port = pair[0];
                port.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
                    @Override public void onMessage(WebMessagePort source, WebMessage message) {
                        if (active != session || !session.live() || source != port) return;
                        try {
                            JSObject event = new JSObject(message.getData());
                            if (event.optInt("protocol") == 1 &&
                                session.matches(event.optString("sessionId"), event.optInt("generation"))) {
                                notifyListeners("readerEvent", event, false);
                            }
                        } catch (org.json.JSONException ignored) { /* malformed envelope */ }
                    }
                });
                v.postWebMessage(new WebMessage(session.nonce, new WebMessagePort[]{pair[1]}),
                    Uri.parse(ReaderSession.ORIGIN));
            }
        });
        applyInsets(view, insets, ViewCompat.getRootWindowInsets(bridge.getWebView()));
        if (insets == null) {
            ViewCompat.setOnApplyWindowInsetsListener(view, (v, window) -> {
                applyInsets(view, null, window);
                return window;
            });
        }
        getActivity().addContentView(view, view.getLayoutParams());
        view.loadUrl(session.controller);
    }

    @PluginMethod public void sendCommand(PluginCall call) {
        ui.post(() -> {
            JSObject data = call.getData();
            if (active != null && !active.live()) {
                invalidate(true);
                call.reject("Inactive reader", "SESSION_EXPIRED");
                return;
            }
            if (active == null || port == null || data.optInt("protocol") != 1 ||
                !active.matches(data.optString("sessionId"), data.optInt("generation"))) {
                call.reject("Inactive reader");
                return;
            }
            JSObject payload = data.optJSONObject("payload");
            String type = payload != null ? payload.optString("type", "") : "";
            if (isolated != null) {
                if ("suspend".equals(type)) isolated.setVisibility(android.view.View.GONE);
                else if ("resume".equals(type)) isolated.setVisibility(android.view.View.VISIBLE);
            }
            port.postMessage(new WebMessage(data.toString()));
            call.resolve();
        });
    }

    @PluginMethod public void closeSession(PluginCall call) {
        ui.post(() -> {
            if (active != null && active.owns(call.getString("sessionKey"), call.getInt("generation", -1))) {
                invalidate();
            }
            call.resolve();
        });
    }

    public boolean dismissIsolated() {
        if (isolated == null) return false;
        invalidate();
        return true;
    }

    public void invalidate() { invalidate(false); }

    private void invalidate(boolean expired) {
        ui.removeCallbacks(expire);
        ReaderSession session = active;
        active = null;
        if (session != null) session.revoke();
        if (port != null) {
            port.close();
            port = null;
        }
        if (isolated != null) {
            isolated.stopLoading();
            if (isolated.getParent() instanceof ViewGroup parent) parent.removeView(isolated);
            isolated.destroy();
            isolated = null;
        }
        if (session != null) notifyListeners("sessionClosed", new JSObject()
            .put("sessionKey", session.key).put("generation", session.generation).put("expired", expired));
    }

    @Override protected void handleOnResume() {
        // Handler delays use uptime, while the session clock includes deep sleep.
        if (active != null && !active.live()) invalidate(true);
    }

    @Override protected void handleOnDestroy() { invalidate(); }
}
