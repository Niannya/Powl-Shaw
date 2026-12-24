package com.powlshaw.app.nativeio;

import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.view.ViewGroup;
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

@CapacitorPlugin(name = "PowlShawReaderHost")
public final class PowlShawReaderHostPlugin extends Plugin {
    private final Handler ui = new Handler(Looper.getMainLooper());
    // Single-slot session table. All mutations are on the UI thread, interception runs on IO.
    private volatile ReaderSession active;
    private int generation;
    private WebView isolated;
    private WebMessagePort port;
    private final Runnable expire = this::invalidate;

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

    private static boolean isInsideCanonical(File child, File canonicalParent) throws java.io.IOException {
        String parentPath = canonicalParent.getPath();
        if (!parentPath.endsWith(File.separator)) parentPath = parentPath + File.separator;
        String childPath = child.getCanonicalPath();
        return childPath.startsWith(parentPath);
    }

    private static boolean isSymlink(File file) throws java.io.IOException {
        if (!file.exists()) return false;
        File parent = file.getParentFile();
        File canonicalParent = parent != null ? parent.getCanonicalFile() : null;
        File expected = canonicalParent != null ? new File(canonicalParent, file.getName()) : file;
        return !expected.getCanonicalFile().equals(expected.getAbsoluteFile());
    }

    @PluginMethod public void stageChapter(PluginCall call) {
        ui.post(() -> {
            bridge.getWebView().evaluateJavascript("location.origin==='https://localhost'", originOk -> {
                if (!"true".equals(originOk)) {
                    call.reject("Untrusted origin");
                    return;
                }
                try {
                    File baseNoBackup = getContext().getNoBackupFilesDir().getCanonicalFile();
                    File rawPartition = PowlShawSqlitePlugin.partition(getContext(), call);
                    if (isSymlink(rawPartition)) {
                        call.reject("Partition symlink rejected");
                        return;
                    }
                    File partitionRoot = rawPartition.getCanonicalFile();
                    if (!isInsideCanonical(partitionRoot, baseNoBackup)) {
                        call.reject("Partition escape rejected");
                        return;
                    }
                    String bookId = PowlShawSqlitePlugin.identifier(call.getString("bookId"));
                    String path = call.getString("path");
                    String html = call.getString("html");
                    if (path == null || html == null ||
                        !path.matches("[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,120}\\.(?:x?html|htm)") ||
                        path.contains("..")) {
                        call.reject("Invalid chapter payload");
                        return;
                    }
                    byte[] utf8 = html.getBytes(java.nio.charset.StandardCharsets.UTF_8);
                    if (utf8.length > 2 * 1024 * 1024) {
                        call.reject("Chapter exceeds 2 MiB UTF-8 budget");
                        return;
                    }
                    File booksDir = new File(partitionRoot, "books");
                    if (isSymlink(booksDir)) {
                        call.reject("Symlink rejected");
                        return;
                    }
                    if (!booksDir.exists() && !booksDir.mkdirs()) {
                        call.reject("Unable to create books directory");
                        return;
                    }
                    File canonicalBooksDir = booksDir.getCanonicalFile();
                    if (!isInsideCanonical(canonicalBooksDir, partitionRoot)) {
                        call.reject("Path escape rejected");
                        return;
                    }
                    File bookDir = new File(canonicalBooksDir, bookId);
                    if (isSymlink(bookDir)) {
                        call.reject("Symlink rejected");
                        return;
                    }
                    if (!bookDir.exists() && !bookDir.mkdirs()) {
                        call.reject("Unable to create book directory");
                        return;
                    }
                    File canonicalBookDir = bookDir.getCanonicalFile();
                    if (!isInsideCanonical(canonicalBookDir, canonicalBooksDir)) {
                        call.reject("Path escape rejected");
                        return;
                    }
                    File target = new File(canonicalBookDir, path);
                    if (isSymlink(target)) {
                        call.reject("Symlink rejected");
                        return;
                    }
                    File canonicalTarget = target.getCanonicalFile();
                    if (!isInsideCanonical(canonicalTarget, canonicalBookDir)) {
                        call.reject("Path escape rejected");
                        return;
                    }
                    File tmp = File.createTempFile(".stage_", ".tmp", canonicalBookDir);
                    try (java.io.FileOutputStream out = new java.io.FileOutputStream(tmp, false)) {
                        out.write(utf8);
                        out.getFD().sync();
                    }
                    if (!tmp.renameTo(canonicalTarget)) {
                        if (canonicalTarget.exists() && !canonicalTarget.delete()) {
                            tmp.delete();
                            call.reject("Unable to replace staged chapter");
                            return;
                        }
                        if (!tmp.renameTo(canonicalTarget)) {
                            tmp.delete();
                            call.reject("Unable to commit staged chapter");
                            return;
                        }
                    }
                    call.resolve(new JSObject().put("bytes", utf8.length));
                } catch (Exception error) {
                    call.reject("Unable to stage chapter", error.getClass().getSimpleName());
                }
            });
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
                File root = PowlShawSqlitePlugin.partition(getContext(), call);
                File book = new File(root, "books/" + PowlShawSqlitePlugin.identifier(call.getString("bookId")));
                invalidate();
                ReaderSession session = new ReaderSession(book, ++generation, standalone);
                active = session;
                ui.postDelayed(expire, ReaderSession.TTL_MS);
                if (standalone) launch(session);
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

    private void launch(ReaderSession session) {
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
        getActivity().addContentView(view, new ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        view.loadUrl(session.controller);
    }

    @PluginMethod public void sendCommand(PluginCall call) {
        ui.post(() -> {
            JSObject data = call.getData();
            if (active == null || port == null || data.optInt("protocol") != 1 ||
                !active.matches(data.optString("sessionId"), data.optInt("generation"))) {
                call.reject("Inactive reader");
                return;
            }
            port.postMessage(new WebMessage(data.toString()));
            call.resolve();
        });
    }

    @PluginMethod public void closeSession(PluginCall call) {
        ui.post(() -> {
            if (active != null && active.matches(call.getString("sessionKey"), call.getInt("generation", -1))) {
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

    public void invalidate() {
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
            .put("sessionKey", session.key).put("generation", session.generation));
    }

    @Override protected void handleOnDestroy() { invalidate(); }
}
